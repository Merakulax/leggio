/**
 * Leggio – wo in einer großen PDF Stücke anfangen, und wo man zwischen zwei Zeilen schneiden kann.
 *
 * Rechnet ohne Browser und ohne KI. Hinweise auf einen Anfang: eine Überschrift über der Zeile, eine eingerückte erste
 * Zeile, das Inhaltsverzeichnis der PDF. In Scans gibt es keinen Text; dort bleiben Einrückung und Abstand. Es sind
 * Vorschläge: Wo das Stück wirklich anfängt, sagt der Mensch mit einem Klick.
 */

const DARK = 170;
const TITLE = 3.2, SUBTITLE = 2.1; // Schrifthöhe in Linienabständen: sicher eine Überschrift, mit Einrückung auch kleinere
const INDENT = 2; // Linienabstände
const letters = (t) => new Set(t.toLowerCase().match(/\p{L}/gu)).size; // verschiedene: manche Notenschriften schreiben Köpfe als Buchstaben
const isWord = (l) => letters(l.text) >= 3 && l.text.length <= 80;
const median = (list) => { const v = [...list].sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 0; };

/**
 * Was die Vorschläge von einer Seite brauchen. Höhen sind Anteile der Seitenhöhe, `size` und `x` in Linienabständen.
 * @param {{data:Uint8Array, width:number, height:number}} gray
 * @param {{systems:Array, staves:Array}} analysis  analyzePage
 * @param {Array<{text:string, x:number, y:number, x0:number, x1:number, size:number, music:boolean}>} texts  Textstücke in Pixeln
 */
export function describePage(gray, analysis, texts = []) {
  const { width, height } = gray;
  const systems = analysis.systems.map((s) => {
    const staves = s.staffIdx.map((k) => analysis.staves[k]);
    return { top: Math.min(...staves.map((q) => q.top)), bottom: Math.max(...staves.map((q) => q.bottom)), x0: Math.min(...staves.map((q) => q.x0)), x1: Math.max(...staves.map((q) => q.x1)), sp: staves[0].spacing };
  });
  const lines = textLines(texts);
  const ink = systems.length ? inkRows(gray, Math.min(...systems.map((s) => s.x0)), Math.max(...systems.map((s) => s.x1))) : null;
  const out = systems.map((s, k) => {
    const from = k ? systems[k - 1].bottom : 0;
    const above = lines.filter((l) => l.y > from && l.y < s.top).map((l) => ({ text: l.text, y: l.y / height, size: l.size / s.sp }));
    // Bis hierher reicht, was über der Zeile gedruckt ist: zählt nur, was mehr als eine Hilfslinie ist
    let inked = 0;
    for (let y = Math.round(from + (k ? 2 * s.sp : 0)); y < s.top - 2 * s.sp; y++) if (ink[y] > 0) inked++;
    return { top: s.top / height, bottom: s.bottom / height, x: s.x0 / s.sp, gap: (s.top - from) / s.sp, inked: inked / s.sp, above, cut: k ? cutBetween(ink, from, s.top, s.sp, above.filter((l) => isWord(l) && l.size >= TITLE).map((l) => l.y * height)) / height : 0 };
  });
  return { systems: out };
}

/** Schwarze Pixel je Bildzeile, nur im Bereich der Notenzeilen (Scanränder zählen nicht); einzelne Flecken gelten als leer. */
function inkRows({ data, width, height }, x0, x1) {
  const rows = new Float32Array(height), least = Math.max(2, (x1 - x0) * 0.002);
  for (let y = 0; y < height; y++) {
    let n = 0;
    for (let x = Math.max(0, Math.round(x0)), o = y * width; x <= Math.min(width - 1, x1); x++) if (data[o + x] < DARK) n++;
    rows[y] = n < least ? 0 : n;
  }
  return rows;
}

/**
 * Schnitthöhe zwischen zwei Zeilen: mitten durch den breitesten leeren Streifen. Eine Überschrift dazwischen
 * (`textAt`) gehört zur unteren Zeile, geschnitten wird dann möglichst darüber.
 */
function cutBetween(ink, from, to, sp, textAt) {
  const a = Math.round(from + sp * 0.5), b = Math.round(to - sp * 0.5);
  const widest = (lo, hi) => {
    let best = null;
    for (let y = lo; y < hi;) {
      if (ink[y]) { y++; continue; }
      const y0 = y;
      while (y < hi && !ink[y]) y++;
      if (!best || y - y0 > best[1] - best[0]) best = [y0, y];
    }
    return best;
  };
  const head = textAt.length ? Math.min(...textAt) : null;
  const above = head ? widest(a, Math.min(b, Math.round(head))) : null;
  const band = above && above[1] - above[0] >= sp * 0.3 ? above : widest(a, b);
  if (band) return (band[0] + band[1]) / 2;
  let y = a; // nichts frei: dort, wo am wenigsten steht
  for (let k = a; k < b; k++) if (ink[k] < ink[y]) y = k;
  return y;
}

/** Textstücke zu Zeilen fügen, ohne Notenzeichen. */
function textLines(texts) {
  const lines = [];
  for (const t of texts) {
    if (t.music || !t.text.trim()) continue;
    const l = lines.find((o) => Math.abs(o.y - t.y) < 0.4 * Math.max(o.size, t.size) && Math.abs(o.size - t.size) < 0.35 * Math.max(o.size, t.size) && t.x0 - o.x1 < 2 * o.size && o.x0 - t.x1 < 2 * o.size);
    if (l) { l.items.push(t); l.x0 = Math.min(l.x0, t.x0); l.x1 = Math.max(l.x1, t.x1); l.size = Math.max(l.size, t.size); } else lines.push({ y: t.y, size: t.size, x0: t.x0, x1: t.x1, items: [t] });
  }
  return lines.map(({ items, ...l }) => {
    items.sort((a, b) => a.x0 - b.x0);
    let text = '';
    items.forEach((t, i) => { text += (i && t.x0 - items[i - 1].x1 > 0.15 * l.size ? ' ' : '') + t.text; });
    return { ...l, text: text.replace(/\s+/g, ' ').trim() };
  });
}

/**
 * Vermutliche Stückanfänge in Lesereihenfolge.
 * @param {Array<{systems:Array}|null>} pages  describePage je Seite, null = noch nicht angesehen
 * @param {Array<{page:number, y?:number, title:string}>} [outline]  Lesezeichen der PDF, y als Anteil der Seitenhöhe
 * @returns {Array<{page:number, system:number, title:string}>}  page 1-basiert, system 0-basiert
 */
export function suggestStarts(pages, outline = []) {
  const all = pages.flatMap((p, i) => (p?.systems || []).map((s, k) => ({ ...s, page: i + 1, k })));
  if (!all.length) return [];
  // Linker Rand der normalen Zeilen: auf Seiten mit vielen kurzen Stücken ist fast jede zweite eingerückt, darum nicht der Median
  const margin = (systems) => systems.map((s) => s.x).sort((a, b) => a - b)[Math.floor((systems.length - 1) / 4)];
  const leftOf = pages.map((p) => ((p?.systems.length || 0) >= 3 ? margin(p.systems) : null));
  const left = margin(all), gaps = median(all.filter((s) => s.k).map((s) => s.gap)), tops = median(all.filter((s) => !s.k).map((s) => s.gap));
  // Kopfzeilen, die auf vielen Seiten in gleicher Höhe wiederkehren (Titel des Bands), sind keine Überschrift
  const same = (l) => `${l.text.toLowerCase().replace(/\d+/g, '')}|${Math.round(l.y * 50)}`;
  const heads = new Map();
  for (const s of all) if (!s.k) for (const l of s.above) heads.set(same(l), (heads.get(same(l)) || 0) + 1);

  const found = [];
  for (const s of all) {
    const indent = s.x - (leftOf[s.page - 1] ?? left) >= INDENT;
    const words = s.above.filter((l) => isWord(l) && (indent || s.k || heads.get(same(l)) < 3));
    if (words.some((l) => /^(to )?coda\b/i.test(l.text))) continue; // eine eingerückte Coda gehört zum Stück davor
    const titles = words.filter((l) => l.size >= TITLE);
    const room = s.k ? s.gap > 1.15 * gaps && s.inked > 1 : s.gap > tops + 2 || s.inked > 1.5;
    const first = !found.length && s === all[0];
    if (!first && !titles.length && !(indent && (room || words.some((l) => l.size >= SUBTITLE)))) continue;
    found.push({ s, titles: titles.length ? titles : words.filter((l) => l.size >= SUBTITLE) });
  }
  // Stehen mehrere Zeilen da (Titel des Bands, Titel des Stücks), gilt die, die so groß ist wie bei den anderen Stücken
  const usual = median(found.filter((f) => f.titles.length === 1).map((f) => f.titles[0].size));
  const out = found.map(({ s, titles }) => {
    const best = [...titles].sort((a, b) => (usual ? Math.abs(a.size - usual) - Math.abs(b.size - usual) : b.size - a.size) || b.y - a.y)[0];
    return { page: s.page, system: s.k, title: best?.text || '' };
  });
  for (const o of outline) {
    const systems = pages[o.page - 1]?.systems;
    if (!systems?.length) continue;
    const k = Math.max(0, o.y === undefined ? 0 : systems.findIndex((s) => s.bottom > o.y));
    // Das Lesezeichen zeigt oft nur auf die Seite: dann nimmt es den ersten Anfang dort, der noch keinen Namen hat
    const here = out.find((f) => f.page === o.page && (o.y === undefined ? !f.named : f.system === k));
    if (here) { if (!here.title || !here.named) here.title = o.title; here.named = true; } else if (!out.some((f) => f.page === o.page && f.system === k)) out.push({ page: o.page, system: k, title: o.title, named: true });
  }
  return out.map(({ named, ...f }) => f).sort((a, b) => a.page - b.page || a.system - b.system);
}

/** Lesereihenfolge zweier Stellen { page, system }. */
export const before = (a, b) => a.page < b.page || (a.page === b.page && a.system < b.system);

/** Ende des Stücks, das bei `start` anfängt: die Zeile vor dem nächsten Anfang, sonst die letzte Zeile der PDF. */
export function endOf(start, starts, pages) {
  const next = starts.find((s) => before(start, s));
  return next ? previous(next, pages) : previous({ page: pages.length + 1, system: 0 }, pages);
}
function previous({ page, system }, pages) {
  if (system > 0) return { page, system: system - 1 };
  for (let p = page - 1; p > 0; p--) if (pages[p - 1]?.systems.length) return { page: p, system: pages[p - 1].systems.length - 1 };
  return { page: 1, system: 0 };
}

/** Auswahl von Zeile zu Zeile → Seiten und Schnitthöhen für cutPdf. */
export function partOf(from, to, pages) {
  const below = pages[to.page - 1]?.systems[to.system + 1];
  return { first: from.page, last: to.page, top: pages[from.page - 1]?.systems[from.system]?.cut || 0, bottom: below ? below.cut : 1 };
}
