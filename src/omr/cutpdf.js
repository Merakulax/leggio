/**
 * Leggio – ein Stück aus einer großen PDF herausholen: nur seine Seiten, und auf der ersten und letzten nur seine Zeilen.
 *
 * Die Seiten kopiert pdf.js (`extractPages`), mit allem, was darin steckt: Zeichen bleiben Zeichen, Scans bleiben
 * unverändert. Teilt sich das Stück eine Seite mit einem anderen, bekommt sie eine CropBox. Alle Programme zeigen und
 * lesen dann nur diesen Ausschnitt, auch Audiveris.
 */

const latin = (bytes, from, to) => { let s = ''; for (let i = from; i < Math.min(to, bytes.length); i++) s += String.fromCharCode(bytes[i]); return s; };
const bad = (what) => new Error(`Seite lässt sich nicht beschneiden (${what})`);

/** Wo die Objekte stehen: aus dem Verzeichnis (XRef-Stream) am Ende der Datei. */
async function readIndex(bytes) {
  const start = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(latin(bytes, bytes.length - 60, bytes.length))?.[1]);
  const m = Number.isInteger(start) && /^\d+ 0 obj\n(<<[\s\S]*?>>) stream\n/.exec(latin(bytes, start, start + 100000));
  if (!m) throw bad('Verzeichnis');
  const nums = (key) => (new RegExp(`/${key} \\[([\\d ]+)\\]`).exec(m[1])?.[1] || '').split(' ').map(Number);
  const num = (key) => Number(new RegExp(`/${key} (\\d+)`).exec(m[1])?.[1]);
  let rows = bytes.subarray(start + m[0].length, start + m[0].length + num('Length'));
  const filter = /\/Filter \[?\/(\w+)/.exec(m[1])?.[1];
  if (filter === 'FlateDecode') rows = new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  else if (filter) throw bad(filter);
  const w = nums('W'), index = nums('Index'), offsets = new Map();
  let at = 0;
  const read = (n) => { let v = 0; while (n--) v = v * 256 + rows[at++]; return v; };
  for (let i = 0; i < index.length; i += 2) {
    for (let k = 0; k < index[i + 1]; k++) {
      const type = read(w[0]), offset = read(w[1]);
      read(w[2]);
      if (type === 1) offsets.set(index[i] + k, offset);
    }
  }
  // Was das neue Verzeichnis übernimmt: Wurzel, Angaben, Verschlüsselung und Kennung
  const keep = ['Root', 'Info', 'Encrypt'].map((key) => new RegExp(`/${key} \\d+ 0 R`).exec(m[1])?.[0]);
  keep.push(/\/ID \[[\s\S]*?\](?= \/(Filter|Length)\b)/.exec(m[1])?.[0]);
  return { start, size: num('Size'), root: num('Root'), keep: keep.filter(Boolean).join(' '), offsets };
}

/**
 * Setzt Seiten einer von pdf.js geschriebenen PDF eine CropBox. Die Datei wird dafür nur verlängert, wie es das
 * Format für Änderungen vorsieht: geänderte Seiten noch einmal, dahinter ein neues Verzeichnis.
 * @param {Uint8Array} bytes
 * @param {Array<{index:number, box:number[]}>} crops  index 0-basiert, box in PDF-Punkten [x0, y0, x1, y1]
 * @returns {Promise<Uint8Array>}
 */
export async function cropPages(bytes, crops) {
  if (!crops.length) return bytes;
  const dir = await readIndex(bytes);
  const dict = (n) => {
    const from = dir.offsets.get(n);
    if (from === undefined) throw bad(`Objekt ${n}`);
    for (let len = 4000; ; len *= 8) {
      const m = /^\d+ 0 obj\n([\s\S]*?)\nendobj\n/.exec(latin(bytes, from, from + len));
      if (m) return m[1];
      if (from + len > bytes.length) throw bad(`Objekt ${n}`);
    }
  };
  const leaves = (n) => {
    const kids = /\/Type \/Pages\b/.test(dict(n)) && /\/Kids \[([^\]]*)\]/.exec(dict(n));
    return kids ? [...kids[1].matchAll(/(\d+) 0 R/g)].flatMap((k) => leaves(Number(k[1]))) : [n];
  };
  const pages = leaves(Number(/\/Pages (\d+) 0 R/.exec(dict(dir.root))?.[1]));
  let tail = bytes[bytes.length - 1] === 10 ? '' : '\n';
  const changed = [];
  for (const { index, box } of crops) {
    const n = pages[index], text = dict(n);
    if (!/^<<[\s\S]*\/Type \/Page\b[\s\S]*>>$/.test(text)) throw bad(`Seite ${index + 1}`);
    changed.push([n, bytes.length + tail.length]);
    // Die übrigen Rahmen (TrimBox usw.) gehören zur ganzen Seite und fallen weg
    const rest = text.slice(2).replace(/ \/(CropBox|BleedBox|TrimBox|ArtBox) \[[^\]]*\]/g, '');
    tail += `${n} 0 obj\n<< /CropBox [${box.map((v) => +v.toFixed(3)).join(' ')}]${rest}\nendobj\n`;
  }
  const xref = bytes.length + tail.length;
  changed.push([dir.size, xref]);
  changed.sort((a, b) => a[0] - b[0]);
  const rows = changed.map(([, offset]) => String.fromCharCode(1, (offset >>> 24) & 255, (offset >>> 16) & 255, (offset >>> 8) & 255, offset & 255, 0)).join('');
  tail += `${dir.size} 0 obj\n<< /Size ${dir.size + 1} /Type /XRef /Prev ${dir.start} ${dir.keep} /Index [${changed.map(([n]) => `${n} 1`).join(' ')}] /W [1 4 1] /Length ${rows.length}>> stream\n${rows}\nendstream\nendobj\nstartxref\n${xref}\n%%EOF\n`;
  const out = new Uint8Array(bytes.length + tail.length);
  out.set(bytes);
  for (let i = 0; i < tail.length; i++) out[bytes.length + i] = tail.charCodeAt(i);
  return out;
}

/**
 * @param {object} doc  geöffnete PDF (pdf.js)
 * @param {{first:number, last:number, top?:number, bottom?:number}} part  Seiten 1-basiert; top und bottom sind Anteile
 *   der Seitenhöhe: ab wo auf der ersten und bis wo auf der letzten Seite
 * @returns {Promise<Uint8Array>}
 */
export async function cutPdf(doc, { first, last, top = 0, bottom = 1 }) {
  const bytes = await doc.extractPages([{ document: null, includePages: Array.from({ length: last - first + 1 }, (_, i) => first - 1 + i) }]);
  if (!bytes?.length) throw new Error('Die Seiten lassen sich nicht herauslösen.');
  const crops = [];
  for (const num of new Set([first, last])) {
    const y0 = num === first ? top : 0, y1 = num === last ? bottom : 1;
    if (y0 <= 0 && y1 >= 1) continue;
    const vp = (await doc.getPage(num)).getViewport({ scale: 1 }); // kennt Drehung und bisherige CropBox
    const a = vp.convertToPdfPoint(0, y0 * vp.height), b = vp.convertToPdfPoint(vp.width, y1 * vp.height);
    crops.push({ index: num - first, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] });
  }
  return cropPages(bytes, crops);
}
