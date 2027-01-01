/**
 * Leggio – Laptop-Seite von „Noten fotografieren“ und „Takt genauer scannen“ (am Tablet: src/ui/kamera.js).
 *
 * Neues Stück: Fotos beim eigenen Server abholen, eine PDF daraus machen, in den Noten-Ordner legen, nebenbei einlesen lassen und
 * dem Tablet sagen, wie weit es ist. Takt: das Nahfoto auf der Seite wiederfinden, homr geben und die Lesung zum Vergleichen
 * hinüberschicken. Geschrieben wird erst, wenn jemand am Tablet „Übernehmen“ tippt.
 *
 * Auf Wunsch (Schalter „Scans zum Auswerten aufheben“) landet zu jedem Scan alles in einem Ordner, siehe tools/scanlog.mjs.
 */
import { marked, said, tr } from '../i18n.js';
import { isOpen, loadQueue } from '../omr/queue.js';
import { toGray } from '../omr/staffdetect.js';
import { imagePdf } from '../scan/imagepdf.js';

const POLL_MS = 1500, READ_MS = 4 * 60e3;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const call = async (path, opts = {}) => {
  const r = await fetch(path, { ...opts, headers: { 'X-Leggio': '1' } });
  if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => null))?.error || `HTTP ${r.status}`), { status: r.status });
  return r;
};

/** Warum ein Nahfoto nicht zu gebrauchen ist. */
const PROBLEM = marked({
  lines: 'Auf dem Foto sind keine passenden Notenlinien zu erkennen. Geh näher heran und fotografier die ganze Notenzeile.',
  other: 'Auf dem Foto ist dieser Takt nicht zu finden. Nimm ihn zusammen mit den Takten daneben auf.',
  cut: 'Der Takt ist auf dem Foto abgeschnitten. Lass links und rechts etwas mehr stehen.',
  shifted: 'Leggio hat die Takte dieser Zeile auf der Seite falsch gezählt. Rück die Taktkästen zuerst am Laptop unter „Prüfen“ zurecht.',
  page: 'Leggio kennt die Lage dieses Takts auf der Seite nicht.',
});

/**
 * @param {object} app
 * @param {(m:object) => void} app.send   ans Tablet
 * @param {(name:string, bytes:Uint8Array) => Promise<{path:string, hash:string, name:string}>} app.store  neues Stück ins Regal und zum Einlesen anstellen
 * @param {(piece:object, name:string) => Promise<boolean>} app.open
 * @param {() => {page:(num:number) => Promise<object>, layout:object, xmlText:string, own:() => Promise<boolean>}|null} app.notes  das offene Stück mit PDF und Noten; own: Stammen sie aus „Noten einlesen“?
 * @param {(m:{n:number, of:number}) => void} app.coming  so viele Seiten eines Scans sind da
 * @param {(mi:number, reading:object, xmlText:string) => Promise<void>} app.putBar
 * @param {() => boolean} app.keep  Scans zum Auswerten aufheben?
 * @param {(hash:string) => Promise<object|undefined>} app.entry  gespeicherter Stand eines Stücks aus „Noten einlesen“
 */
export function createScans(app) {
  const pieces = new Map(); // Kennung → abgelegtes Stück
  const bars = new Map();   // Kennung → { mi, reading, xmlText }
  let waiting = 0;          // so viele Stücke vom Tablet werden gerade eingelesen

  /** Protokoll eines Scans. Alles hier geschieht nebenher und darf den Scan nie aufhalten. */
  function journal(id, kind) {
    const about = { kind, start: Date.now(), browser: navigator.userAgent, events: [] };
    let last = Promise.resolve();
    const file = (name, data) => { if (app.keep()) last = last.then(async () => call(`/api/tablet/trace?id=${encodeURIComponent(id)}&file=${name}`, { method: 'POST', body: await data })).catch((e) => console.warn('Test-Scan:', e)); };
    return {
      file, json: (name, o) => file(name, JSON.stringify(o, (k, v) => (v instanceof Blob || ArrayBuffer.isView(v) || v instanceof ArrayBuffer ? undefined : v), 1)),
      /** Etwas dazuschreiben; das Protokoll wird jedes Mal ganz neu abgelegt. */
      note(event, more = {}) { about.events.push({ at: Date.now(), event, ...more }); this.json('laptop.json', about); },
      about,
    };
  }

  async function photo(id, n) {
    return new Uint8Array(await (await call(`/api/tablet/photo?id=${encodeURIComponent(id)}&n=${n}`)).arrayBuffer());
  }

  /** @param {object} m  piece: Ein anderes Fenster hat es schon abgelegt (Seite gewechselt, neu geladen); over: und fertig gelesen */
  async function take({ id, n, kind, name, piece: old, over }) {
    if (pieces.has(id)) return;
    if (over) { pieces.set(id, old); return; }
    const log = journal(id, 'piece');
    const tell = (state, more) => { log.note(state, more); app.send({ t: 'scanned', id, state, ...more }); };
    pieces.set(id, null);
    try {
      const pages = [];
      for (let i = 0; i < n && !old; i++) pages.push(await photo(id, i));
      const piece = old || await app.store(name, kind === 'pdf' ? pages[0] : imagePdf(pages), kind !== 'pdf');
      pieces.set(id, piece);
      Object.assign(log.about, { name: piece.name, path: piece.path, hash: piece.hash, pages: n });
      log.note('stored');
      app.send({ t: 'scanned', id, state: 'stored', name: piece.name, piece: { name: piece.name, path: piece.path, hash: piece.hash } });
      waiting++;
      try { await follow(piece, tell); } finally { waiting--; }
      const entry = app.keep() && await app.entry(piece.hash);
      if (entry) { const { xml, ...rest } = entry; if (xml) log.file('gelesen.musicxml', xml); log.json('eintrag.json', rest); }
    } catch (e) {
      console.warn('Foto vom Tablet:', e);
      if (!pieces.get(id)) { pieces.delete(id); tell('failed', { say: said(e) }); }
    }
  }
  /** Bis zum Ende des Einlesens mitgehen. */
  async function follow(piece, tell) {
    for (;;) {
      const item = loadQueue().find((i) => i.key === piece.hash);
      if (!item) return; // am Laptop abgebrochen
      if (!isOpen(item)) { tell(item.state === 'done' ? 'done' : 'unread', { name: piece.name, say: item.say ? said(item.say) : '' }); return; }
      await sleep(POLL_MS);
    }
  }

  // ---- Ein Takt ----

  const pngOf = (img) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }), ctx = canvas.getContext('2d'), out = ctx.createImageData(img.width, img.height);
    img.data.forEach((v, i) => { out.data.set([v, v, v, 255], 4 * i); });
    ctx.putImageData(out, 0, 0);
    return new Promise((done) => canvas.toBlob(done, 'image/png'));
  };
  /** Streifen lesen lassen. @returns {Promise<string>} MusicXML */
  async function readStrip({ lines }, png) {
    const size = new DataView(new ArrayBuffer(4)), extra = new Blob([JSON.stringify([lines])]), until = Date.now() + READ_MS;
    size.setUint32(0, png.size);
    let job;
    while (!job) {
      try { ({ job } = await (await call(`/api/homr?name=takt&seiten=1&zeilen=${extra.size}`, { method: 'POST', body: new Blob([size.buffer, png, extra]) })).json()); } catch (e) {
        if (e.status !== 409 || Date.now() > until) throw e; // jemand liest am Laptop gerade von Hand ein
        await sleep(2 * POLL_MS);
      }
    }
    try {
      for (;;) {
        const st = await (await call(`/api/omr/${job}`)).json();
        if (st.state === 'done') return st.results[0].musicxml;
        if (st.state === 'error') return '';
        if (Date.now() > until) throw new Error(tr('Das Einlesen hing fest.'));
        await sleep(500);
      }
    } finally { call(`/api/omr/${job}`, { method: 'DELETE' }).catch(() => {}); }
  }

  async function takeBar({ id, mi }) {
    if (bars.has(id)) return;
    const log = journal(id, 'bar');
    const tell = (state, more) => { log.note(state, more); app.send({ t: 'bar', id, state, ...more }); };
    bars.set(id, null);
    try {
      const notes = app.notes();
      Object.assign(log.about, { mi, hash: notes?.hash, path: notes?.path });
      if (notes) { log.file('vorher.musicxml', notes.xmlText); log.json('takte.json', notes.layout); }
      if (!notes?.layout) throw new Error(tr(PROBLEM.page));
      if (!await notes.own()) throw new Error(tr('Diese Noten hat Leggio nicht selbst eingelesen. Ändere den Takt am Laptop unter „Prüfen“.'));
      const [{ barFrom, compareBar, prepareBar }, jpg] = await Promise.all([import('../scan/refine.js'), photo(id, 0)]);
      const { layout, xmlText } = notes, num = layout.systems[layout.measures[mi]?.system]?.page;
      if (!num) throw new Error(tr(PROBLEM.page));
      tell('busy');
      const [page, near] = await Promise.all([notes.page(num), createImageBitmap(new Blob([jpg], { type: 'image/jpeg' })).then(grayOf)]);
      if (app.keep()) log.file(`seite-${num}.png`, pngOf(page));
      const found = prepareBar({ page, photo: near, layout, mi, xml: xmlText });
      log.note('gesucht', { page: num, problem: found.problem, scores: found.scores, place: found.place, strips: found.strips?.map(({ bars: on, lines, start }) => ({ bars: on, lines, start })) });
      if (found.problem) throw new Error(tr(PROBLEM[found.problem]));
      let reading = null;
      for (const [k, strip] of found.strips.entries()) {
        const png = await pngOf(strip.img);
        log.file(`streifen-${k + 1}.png`, png);
        const xml = await readStrip(strip, png);
        const got = xml ? barFrom(xml, strip, mi, xmlText) : {};
        if (xml) log.file(`streifen-${k + 1}.musicxml`, xml);
        log.note('gelesen', { strip: k + 1, problem: xml ? got.problem : 'nothing' });
        if (got.problem === 'shifted') throw new Error(tr(PROBLEM.shifted));
        reading = got.reading;
        if (reading) break;
      }
      if (!reading) throw new Error(tr('Auch aus der Nähe ließ sich der Takt nicht lesen. Hilft oft: mehr Licht, das Tablet gerade darüber halten.'));
      const { lines } = compareBar(xmlText, mi, reading);
      bars.set(id, { mi, reading, xmlText, log });
      tell(lines.length ? 'new' : 'same', { mi, reading, lines });
    } catch (e) {
      console.warn('Takt vom Tablet:', e);
      bars.delete(id);
      tell('failed', { say: said(e) });
    }
  }

  async function settle({ id, on }) {
    const bar = bars.get(id);
    bars.delete(id);
    bar?.log.note(on ? 'angenommen' : 'abgelehnt');
    if (!bar || !on) return;
    try {
      if (app.notes()?.xmlText !== bar.xmlText) throw new Error(tr('Das Stück hat sich inzwischen geändert. Bitte noch einmal scannen.'));
      await app.putBar(bar.mi, bar.reading, bar.xmlText);
      app.send({ t: 'bar', id, state: 'put' });
    } catch (e) { console.warn('Takt übernehmen:', e); app.send({ t: 'bar', id, state: 'failed', say: said(e) }); }
  }

  return {
    /** @returns {boolean} gehörte die Nachricht hierher? */
    on(m) {
      if (m.t === 'scan') take(m);
      else if (m.t === 'coming') app.coming(m);
      else if (m.t === 'barscan') takeBar(m);
      else if (m.t === 'takebar') settle(m);
      else if (m.t === 'openscan') { const p = pieces.get(m.id); if (p) app.open(p, p.name).then((ok) => { if (!ok) app.send({ t: 'openfail', id: m.id }); }); }
      else return false;
      return true;
    },
    /** Wartet am Tablet jemand auf ein eben fotografiertes Stück? */
    get waiting() { return waiting > 0; },
  };
}

/** Bild → grau; das Bild ist danach verbraucht. */
export function grayOf(bitmap) {
  const { width, height } = bitmap, canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return { data: toGray(ctx.getImageData(0, 0, width, height).data, width, height), width, height };
}
