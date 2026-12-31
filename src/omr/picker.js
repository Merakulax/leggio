/**
 * Leggio – ein Stück aus einer großen PDF auswählen („Noten einlesen“, Schritt 1).
 *
 * In der Mitte stehen alle Seiten klein nebeneinander, jede Notenzeile ist eine Taste: erste Zeile des Stücks, dann letzte.
 * In der Leiste stehen Titel und Seitenzahlen, rechts die vermuteten Stückanfänge (pieces.js). Die Seiten werden der Reihe nach
 * gezeichnet und in einem Worker angesehen; auswählen kann man schon währenddessen.
 */

import { tr } from '../i18n.js';
import { openPdf } from '../view/pdfhost.js';
import { openPdfDocument } from '../view/pdfjs.js';
import { openAnalysis } from '../view/pageanalysis.js';
import { pageTexts } from './pdfglyphs.js';
import { cutPdf } from './cutpdf.js';
import { before, endOf, partOf, suggestStarts } from './pieces.js';

const LOOK_WIDTH = 1200, SHOW_WIDTH = 520; // Pixel: zum Suchen der Zeilen, für das kleine Bild
const END = Infinity; // letzte Zeile einer Seite, auch wenn ihre Zeilen noch nicht bekannt sind

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const same = (a, b) => a.page === b.page && a.system === b.system;

/** @param {{onChange:() => void}} o  onChange: Auswahl oder Stand hat sich geändert */
export function createPicker({ onChange }) {
  let band = null; // { name, hash, bytes, libPath?, doc, pages, starts, outline, done, taken, urls }
  let sel = null;  // { from, to, half, auto }: half = der nächste Klick setzt das Ende, auto = Ende folgt den Vorschlägen
  let typed = false;

  const last = (page) => Math.max(0, (band.pages[page - 1]?.systems.length || 1) - 1);
  /** Dieselbe Stelle ohne END, sobald die Zeilen der Seite bekannt sind. */
  const exact = (pos) => (pos.system === END && band.pages[pos.page - 1] ? { page: pos.page, system: last(pos.page) } : pos);
  const startAt = (pos) => band.starts.find((s) => same(s, pos));

  function choose(from, to, { half = false, auto = false, title } = {}) {
    sel = { from, to, half, auto };
    if (title !== undefined) { $('#pickTitle').value = title; typed = false; } else if (!typed) $('#pickTitle').value = startAt(from)?.title || '';
    render();
  }
  function click(page, system) {
    const pos = { page, system: system === END ? 0 : system }, end = { page, system };
    if (sel?.half && !before(pos, sel.from)) { choose(sel.from, end); return; }
    typed = false;
    const next = band.starts.some((s) => before(pos, s));
    choose(pos, next ? endOf(pos, band.starts, band.pages) : end, { half: true, auto: next || !!startAt(pos) });
  }
  function chooseStart(s) {
    choose({ page: s.page, system: s.system }, endOf(s, band.starts, band.pages), { half: true, auto: true, title: s.title });
    $(`#pickGrid [data-page="${s.page}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  async function open(source) {
    if (band?.hash === source.hash) { render(); return; }
    close();
    const b = band = { ...source, pages: [], starts: [], outline: [], done: 0, taken: [], urls: [], view: null, look: null };
    const gone = () => band !== b;
    $('#pickGrid').replaceChildren(); $('#pickTitle').value = '';
    b.doc = await openPdfDocument(b.bytes, { fontExtraProperties: true });
    if (gone()) { b.doc.loadingTask.destroy(); return; }
    b.pages = Array(b.doc.numPages).fill(null);
    for (const id of ['#pickFrom', '#pickTo']) { $(id).max = b.pages.length; $(id).value = ''; }
    $('#pickGrid').append(...b.pages.map((_, i) => {
      const f = el('figure', 'pick-page'), sheet = el('div', 'sheet');
      f.dataset.page = i + 1;
      f.append(sheet, el('figcaption', '', tr`Seite ${i + 1}`));
      return f;
    }));
    render();
    scan(b, gone).catch((e) => { if (!gone()) console.error('Seiten ansehen:', e); });
  }

  async function scan(b, gone) {
    b.view = await openPdf(b.bytes);
    if (gone()) { b.view.destroy(); return; }
    b.view.sizes.forEach((s, i) => { $(`#pickGrid [data-page="${i + 1}"] .sheet`).style.aspectRatio = `${s.w} / ${s.h}`; });
    b.look = openAnalysis();
    b.outline = await readOutline(b.doc).catch(() => []);
    for (let p = 1; p <= b.pages.length && !gone(); p++) {
      let found = { systems: [] };
      try {
        const page = await b.doc.getPage(p);
        const vp = page.getViewport({ scale: LOOK_WIDTH / page.getViewport({ scale: 1 }).width });
        const bitmap = await b.view.render(p, vp.scale);
        const url = await smallImage(bitmap);
        if (gone()) { URL.revokeObjectURL(url); return; }
        b.urls.push(url);
        const img = el('img');
        img.src = url; img.alt = ''; img.draggable = false;
        $(`#pickGrid [data-page="${p}"] .sheet`).prepend(img);
        await page.getOperatorList(); // erst danach sind die Namen der Schriften bekannt
        const texts = await pageTexts(page, vp);
        found = await b.look.call('describe', [bitmap, texts], [bitmap]);
        page.cleanup();
      } catch (e) { if (gone()) return; console.warn(`Seite ${p}:`, e); }
      if (gone()) return;
      b.pages[p - 1] = found; b.done = p;
      b.starts = suggestStarts(b.pages, b.outline);
      if (sel?.auto) { sel.to = endOf(sel.from, b.starts, b.pages); if (!typed) $('#pickTitle').value = startAt(sel.from)?.title || ''; }
      render();
    }
    b.view.destroy(); b.look.close(); b.view = b.look = null;
  }

  /** Steht die Auswahl fest? Ein vorgeschlagenes Ende gilt erst, wenn der nächste Anfang gefunden oder alles angesehen ist. */
  const ready = () => !!sel && (!sel.auto || band.done === band.pages.length || band.starts.some((s) => before(sel.from, s)));

  const taken = () => sel && band.taken.find((t) => same(exact(t.origin.from), exact(sel.from)) && same(exact(t.origin.to), exact(sel.to)));

  function render() {
    if (!band) return;
    const { pages, starts, done } = band;
    const inside = (pos) => sel && !before(pos, sel.from) && !before(sel.to, pos);
    for (const f of $('#pickGrid').children) {
      const p = +f.dataset.page, sheet = f.firstChild, systems = pages[p - 1]?.systems || [];
      const n = Math.max(1, systems.length);
      if (sheet.querySelectorAll('button').length !== n || !sheet.dataset.ready === !!pages[p - 1]) {
        sheet.dataset.ready = pages[p - 1] ? '1' : '';
        for (const b of sheet.querySelectorAll('button')) b.remove();
        for (let k = 0; k < n; k++) {
          const b = el('button'), top = systems[k]?.cut || 0, bottom = systems[k + 1]?.cut ?? 1;
          b.style.top = `${100 * top}%`; b.style.height = `${100 * (bottom - top)}%`;
          b.title = systems.length ? tr`Seite ${p}, Zeile ${k + 1}` : tr`Seite ${p}`;
          b.setAttribute('aria-label', b.title);
          b.onclick = () => click(p, systems.length ? k : END);
          sheet.append(b);
        }
      }
      [...sheet.querySelectorAll('button')].forEach((b, k) => {
        const pos = { page: p, system: k };
        b.setAttribute('aria-pressed', String(!!inside(pos)));
        b.classList.toggle('start', !!startAt(pos));
      });
      f.classList.toggle('off', !!sel && !sheet.querySelector('[aria-pressed="true"]'));
    }
    // Leiste: Auswahl; rechts: Vorschläge
    const part = sel && ready() ? { from: exact(sel.from), to: exact(sel.to) } : null;
    if (sel) for (const [id, v] of [['#pickFrom', sel.from.page], ['#pickTo', sel.to.page]]) if (document.activeElement !== $(id)) $(id).value = v;
    $('#pickTitle').placeholder = sel ? fallbackTitle() : '';
    $('#pickSay').textContent = !sel ? tr('Klick auf die erste Zeile des Stücks, oder nimm eins aus der Liste.') : !ready() ? tr('Leggio sucht noch, wo das Stück aufhört. Du kannst auch gleich auf die letzte Zeile klicken.') : sel.half ? tr('Hört es woanders auf? Dann klick auf die letzte Zeile.') : '';
    $('#pickMeta').textContent = part ? tr`Seite ${part.from.page}, Zeile ${part.from.system + 1} bis Seite ${part.to.page}, Zeile ${Number.isFinite(part.to.system) ? part.to.system + 1 : '…'}` : '';
    $('#pickFound').textContent = done < pages.length ? tr`Suche Stückanfänge: Seite ${done + 1} von ${pages.length}` : starts.length === 1 ? tr('Ein Anfang gefunden') : starts.length ? tr`${starts.length} Anfänge gefunden` : tr('Keine Notenzeilen gefunden. Gib die Seiten von Hand an.');
    $('#pickList').replaceChildren(...starts.map((s) => {
      const li = el('li'), b = el('button', 'key two');
      const got = band.taken.some((t) => same(exact(t.origin.from), s));
      const place = s.system ? tr`Seite ${s.page}, Zeile ${s.system + 1}` : tr`Seite ${s.page}`;
      b.append(el('span', '', s.title || place), el('small', '', [s.title && place, got && tr('schon geholt')].filter(Boolean).join(' · ')));
      b.setAttribute('aria-pressed', String(!!sel && same(sel.from, s)));
      b.onclick = () => chooseStart(s);
      li.append(b);
      return li;
    }));
    onChange();
  }

  function fallbackTitle() {
    const name = band.name.replace(/\.[^.]+$/, ''), { from, to } = sel;
    return from.page === to.page ? tr`${name} S. ${from.page}` : tr`${name} S. ${from.page}–${to.page}`;
  }

  /** Seitenzahlen von Hand: ganze Seiten. */
  function byNumber() {
    if (!band) return;
    const n = band.pages.length, num = (id) => { const v = Math.round(+$(id).value); return v ? Math.min(n, Math.max(1, v)) : 0; };
    const a = num('#pickFrom') || num('#pickTo'), b = num('#pickTo') || a;
    if (!a) return;
    $('#pickFrom').value = a; $('#pickTo').value = Math.max(a, b);
    choose({ page: a, system: 0 }, { page: Math.max(a, b), system: END });
  }
  $('#pickFrom').onchange = $('#pickTo').onchange = byNumber;
  $('#pickTitle').oninput = () => { typed = true; };

  function close() {
    if (!band) return;
    for (const u of band.urls) URL.revokeObjectURL(u);
    band.view?.destroy(); band.look?.close(); band.doc?.loadingTask.destroy();
    band = null; sel = null; typed = false;
    $('#pickGrid').replaceChildren(); $('#pickList').replaceChildren();
  }

  return {
    open, close, ready, taken, render,
    get band() { return band; },
    title: () => $('#pickTitle').value.trim() || fallbackTitle(),
    /** Schon geholte Stücke dieses Bands (Einträge aus store.js mit `origin`). */
    setTaken(list) { if (band) { band.taken = list.filter((e) => e.origin?.hash === band.hash); render(); } },
    /** Die gewählten Zeilen als eigene PDF. @returns {Promise<{bytes:Uint8Array, origin:object}>} */
    async cut() {
      const from = exact(sel.from), to = exact(sel.to);
      const bytes = await cutPdf(band.doc, partOf(from, to, band.pages));
      return { bytes, origin: { hash: band.hash, name: band.name, libPath: band.libPath, first: from.page, last: to.page, from, to } };
    },
  };
}

async function smallImage(bitmap) {
  const c = el('canvas');
  c.width = SHOW_WIDTH; c.height = Math.round((SHOW_WIDTH * bitmap.height) / bitmap.width);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, c.width, c.height);
  const blob = await new Promise((done) => c.toBlob(done, 'image/webp', 0.8));
  c.width = c.height = 0;
  return URL.createObjectURL(blob);
}

/** Lesezeichen der PDF mit Seite und, falls angegeben, Höhe. */
async function readOutline(doc) {
  const flat = (items) => (items || []).flatMap((i) => [i, ...flat(i.items)]);
  const out = [];
  for (const { title, dest } of flat(await doc.getOutline()).slice(0, 300)) {
    try {
      const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      if (!d || !title?.trim()) continue;
      const page = typeof d[0] === 'number' ? d[0] + 1 : (await doc.getPageIndex(d[0])) + 1;
      let y;
      if (d[1]?.name === 'XYZ' && d[3] != null) { const vp = (await doc.getPage(page)).getViewport({ scale: 1 }); y = vp.convertToViewportPoint(d[2] || 0, d[3])[1] / vp.height; }
      out.push({ page, y, title: title.trim() });
    } catch { /* Lesezeichen ohne gültiges Ziel */ }
  }
  return out;
}
