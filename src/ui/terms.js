/**
 * Leggio – „Begriffe“: Welche Spielanweisungen stehen in diesem Stück, was heißen sie und wie spielt man sie?
 *
 * Solange das Deck offen ist, sind die gefundenen Wörter im Blatt markiert und lassen sich antippen. Die Suche geht über
 * das Stück und das ganze Wörterbuch (src/score/glossary.js). Alles läuft auf diesem Gerät, ohne Netz und ohne KI.
 *
 *   doc.words = { v, pages: { Seite: PageTerm[] } }   aus Scans Gelesenes (src/view/scantext.js); Schrift in der PDF wird
 *                                                      nicht gespeichert, sie ist sofort wieder gelesen
 */
import { JOINING, entryOf } from '../score/glossary.js';
import { findEntries, plain, readTerm, termsInScore } from '../score/terms.js';
import { exampleOf } from '../score/termsound.js';
import { hitMeasure } from '../score/layout.js';
import { playNotes, resumeSynth } from '../input/synth.js';
import { WORDS_VERSION, createTermReader } from '../view/scantext.js';
import { lang, said, tr } from '../i18n.js';
import { placeCard } from './chordcard.js';

const MOST = 40;       // so viele Treffer aus dem Wörterbuch zeigt die Suche
const BARS = 8;        // stehen es mehr Takte, nennt die Karte Seiten
const REACH = { mouse: 2, touch: 12, pen: 6 };

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (cls, text, onclick) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };

/** Name eines Eintrags; Gezeichnetes heißt in jeder Sprache anders. */
export const nameOf = (e) => (e.sign ? e.names[lang() === 'en' ? 1 : 0] : e.names[0]);
export const meaning = (e) => e.text[lang()] || e.text.de;
/** Kurz, was eine Wendung heißt. Ein Beiwort davor gehört dazu, denn „meno mosso“ ist das Gegenteil von „mosso“; „und“ und „aber“ nicht. */
export function short(ids) {
  const out = [];
  let before = [], last = null;
  for (const e of ids.map(entryOf)) {
    const what = meaning(e)[0];
    if (e.group === 'little') { if (!JOINING.has(e.id)) before.push(e); continue; }
    // Bei allem, was sich ändert, passt die zweite Bedeutung: „viel lauter“, „plötzlich leise“; und „più dim.“ hieße „mehr leiser“
    const change = e.group === 'loud' || e.group === 'change';
    out.push([...before.filter((b) => !(e.group === 'loud' && b.id === 'più')).map((b) => meaning(b)[0].split(', ').at(change ? -1 : 0)), what].join(' '));
    before = []; last = change;
  }
  // „diminuendo molto“ ist dasselbe wie „molto diminuendo“
  if (last && out.length === 1 && before.length === 1 && ['molto', 'poco', 'assai'].includes(before[0].id)) return `${meaning(before[0])[0].split(', ').at(-1)} ${out[0]}`;
  out.push(...(out.length ? before.map((b) => meaning(b)[0].split(',')[0]) : [])); // „ma non troppo“ steht dahinter
  return out.length ? out.join(', ') : ids.map((id) => meaning(entryOf(id))[0]).join(', ');
}
/** Gleiches gehört in eine Zeile: „rit.“ und „rit“, jede Fermate. */
const keyOf = (t) => (t.text ? plain(t.text) || t.text : t.ids.join('+'));

/**
 * @param {{list:HTMLElement, search:HTMLInputElement, say:HTMLElement}} els
 * @param {object} app
 * @param {() => object} app.state           S aus app.js: view, kind, xmlText, doc, layout
 * @param {() => void} app.saveDoc
 * @param {(mi:number) => string} app.labelFor
 * @param {() => boolean} app.listening   Leggio hört zu oder spielt: Ein Beispiel brächte es durcheinander
 * @param {(text:string, opt?:object) => void} app.toast
 * @param {(mi:number) => void} app.showBar   zu einem Takt blättern  @param {(page:number) => void} app.showPage
 */
export function createTerms(els, app) {
  let open = false, found = [], marks = [], piece = null, job = 0, reading = '', trouble = '';
  let picked = null;     // { key, ids, text, at } was die Karte erklärt; at: Kasten auf dem Bildschirm, wenn es nicht im Blatt steht

  let sounding = null;   // { stop, timer } das Klangbeispiel, das gerade läuft

  const card = el('section', 'grip-card term-card');
  card.hidden = true;
  document.body.append(card);

  // ---- Suchen ----

  /** Alles im Stück finden, einmal je Stück; was schon gelesen ist, bleibt. */
  async function read() {
    const S = app.state(), { view, doc } = S, mine = ++job, gone = () => mine !== job || app.state().view !== view;
    if (!view || !doc) return;
    if (piece?.view !== view || piece.xmlText !== S.xmlText) piece = { view, xmlText: S.xmlText, pages: new Map(), own: new Map(), score: null };
    const now = piece;
    trouble = '';
    try { now.score ||= S.xmlText ? termsInScore(S.xmlText) : []; } catch (e) { console.warn('Begriffe:', e); now.score = []; }
    reading = S.kind === 'pdf' && now.pages.size < view.pageCount ? tr('Leggio sucht im Blatt.') : '';
    collect();
    if (S.kind !== 'pdf') return;
    const reader = createTermReader(view.doc), n = view.pageCount, here = view.visiblePages();
    // Die Seiten, die man gerade sieht, zuerst
    const order = [...here, ...Array.from({ length: n }, (_, i) => i + 1).filter((p) => !here.includes(p))];
    const saved = (p) => (doc.words?.v === WORDS_VERSION && Array.isArray(doc.words.pages[p]) ? doc.words.pages[p].filter((t) => Array.isArray(t?.ids) && t.box?.length === 4) : null);
    try {
      const scans = [];
      for (const p of order) {
        if (now.pages.has(p)) continue;
        const { terms, scan } = await reader.printed(p);
        if (gone()) return;
        if (scan && !saved(p)) scans.push([p, terms]); else now.pages.set(p, [...terms, ...((scan && saved(p)) || [])]);
        if (here.includes(p)) collect();
      }
      collect();
      for (const [i, [p, terms]] of scans.entries()) {
        reading = tr`Leggio liest die Seiten: ${i + 1} von ${scans.length}`;
        render();
        await view.whenIdle();
        if (gone()) return;
        const more = saved(p) || await reader.scanned(p, terms); // am Tablet kann der Laptop schneller gewesen sein
        if (gone()) return;
        now.pages.set(p, [...terms, ...more]);
        if (doc.words?.v !== WORDS_VERSION) doc.words = { v: WORDS_VERSION, pages: {} };
        doc.words.pages[p] = more;
        app.saveDoc();
        collect();
      }
      await readOwn(reader, now, gone);
    } catch (e) {
      if (!gone()) { console.warn('Begriffe:', e); trouble = tr`Die Schrift im Bild ließ sich nicht lesen: ${said(e)}`; }
    } finally {
      reader.close();
      if (mine === job) { reading = ''; collect(); }
    }
  }

  /** Mit dem Stift in Leggio Geschriebenes, je Seite nur, wenn sich dort etwas geändert hat. */
  async function readOwn(reader, now, gone) {
    const S = app.state(), pages = new Map();
    for (const it of S.doc.items) if (it.kind === 'ink' && it.tool !== 'marker' && it.anchor.mode === 'pdf') pages.set(it.anchor.page, [...(pages.get(it.anchor.page) || []), it]);
    for (const p of now.own.keys()) if (!pages.has(p)) now.own.delete(p);
    for (const [p, strokes] of pages) {
      const mark = JSON.stringify(strokes.map((s) => [s.id, s.anchor, s.points?.length]));
      if (now.own.get(p)?.mark === mark) continue;
      const system = S.layout?.systems.find((s) => s.page === p);
      const terms = await reader.own(p, strokes, system ? (system.spacing * sizeOf(p).h) / sizeOf(p).w : undefined);
      if (gone()) return;
      now.own.set(p, { mark, terms });
    }
  }
  const sizeOf = (p) => app.state().view.doc.sizes[p - 1];

  /** Alle Fundstellen in eine Liste, dazu die eigenen Notizen; danach neu zeigen. */
  function collect() {
    const S = app.state();
    found = [];
    if (piece && S.view === piece.view) {
      const onPage = [...piece.pages].sort((a, b) => a[0] - b[0]).flatMap(([page, terms]) => [...terms, ...(piece.own.get(page)?.terms || [])].sort((a, b) => a.box[1] - b.box[1]).map((t) => ({ ...t, page })));
      const seen = new Set(onPage.flatMap((t) => t.ids));
      // Die MusicXML ergänzt, was im Bild niemand liest, etwa Gabeln
      found = [...onPage, ...(piece.score || []).filter((t) => S.kind === 'xml' || !t.ids.some((id) => seen.has(id)))];
      for (const it of S.doc.items) {
        const hit = !['ink', 'finger'].includes(it.kind) && readTerm(it.value, { own: true });
        if (hit) found.push({ ids: hit.entries.map((e) => e.id), text: it.value, whole: hit.whole, own: it.id, ...(it.anchor.mode === 'pdf' ? { page: it.anchor.page } : { bar: it.anchor.measureIndex }) });
      }
      found = found.filter((t) => t.ids.every(entryOf));
    }
    render(); draw();
  }

  // ---- Liste im Pult ----

  /** Zeilen des Stücks: Geschriebenes in der Reihenfolge der Noten, dann Gezeichnetes. */
  function rows() {
    const all = new Map();
    for (const t of found) { const k = keyOf(t); if (all.has(k)) all.get(k).places.push(t); else all.set(k, { key: k, ids: t.ids, text: t.text, places: [t] }); }
    return [...all.values()].sort((a, b) => !a.text - !b.text);
  }
  const title = (r) => r.text || nameOf(entryOf(r.ids[0]));

  function row(r, count) {
    const b = button('key two', null, () => { if (picked?.key === r.key) pick(null); else pick(r, b); });
    b.append(el('span', '', title(r)), el('small', '', `${count > 1 ? `${count}× ` : ''}${short(r.ids)}`));
    b.setAttribute('aria-pressed', String(picked?.key === r.key));
    return b;
  }

  function render() {
    if (!open) return;
    const q = els.search.value.trim(), all = rows(), hits = q ? findEntries(q, lang()) : [], ids = new Set(hits.map((e) => e.id)), text = plain(q);
    const here = q ? all.filter((r) => r.ids.some((id) => ids.has(id)) || (text && plain(r.text).includes(text))) : all;
    const other = hits.filter((e) => !here.some((r) => r.ids.includes(e.id))).slice(0, MOST);
    const list = here.map((r) => row(r, r.places.length)), signs = here.findIndex((r) => !r.text);
    if (signs > 0) list.splice(signs, 0, el('p', 'say', tr('Zeichen')));
    if (other.length) {
      if (here.length) list.push(el('p', 'say', tr('Nicht im Stück')));
      list.push(...other.map((e) => row({ key: `=${e.id}`, ids: [e.id], text: e.sign ? '' : nameOf(e), places: [] }, 0)));
    }
    els.list.replaceChildren(...list);
    els.say.textContent = reading || trouble || (list.length ? (q || !all.length ? '' : tr('Im Blatt markiert. Antippen erklärt, was es heißt.'))
      : q ? tr('Das kennt Leggio nicht.') : tr('Hier steht keine Anweisung, die Leggio kennt. Suchen geht trotzdem.'));
  }

  // ---- Im Blatt ----

  function draw() {
    for (const m of marks) if (!m.t.own) m.el.remove();
    marks = [];
    const { view: v, kind } = app.state();
    if (!open || !v) return;
    const put = (layer, x, y, w, h, t) => {
      const e = el('div', `term-mark${t.text ? '' : ' sign'}${keyOf(t) === picked?.key ? ' on' : ''}`);
      e.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      layer.append(e);
      marks.push({ el: e, t });
    };
    for (const t of found) {
      if (!t.box) continue;
      const [x0, y0, x1, y1] = t.box, loc = v.locateAnchor({ mode: 'pdf', page: t.page, x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
      if (!loc) continue;
      const size = sizeOf(t.page), w = (x1 - x0) * loc.unit * 1000 + 6, h = ((y1 - y0) * loc.unit * 1000 * size.h) / size.w + 4;
      put(loc.layer, loc.x - w / 2, loc.y - h / 2, w, h, t);
    }
    // Eigener Notensatz: Die Wörter stehen als Text im Bild
    if (kind === 'xml') for (const sheet of v.sheets) {
      const at = sheet.annot.getBoundingClientRect();
      for (const node of sheet.svg.querySelectorAll('text')) {
        const hit = !node.closest('.osmd-chord-symbol') && readTerm(node.textContent), r = hit && node.getBoundingClientRect();
        if (r?.width) put(sheet.annot, r.left - at.left - 3, r.top - at.top - 2, r.width + 6, r.height + 4, { ids: hit.entries.map((e) => e.id), text: node.textContent.trim(), whole: hit.whole });
      }
    }
    // Eigene Notizen sind schon da, sie brauchen kein zweites Element
    for (const t of found) if (t.own) { const note = document.querySelector(`.annot[data-id="${CSS.escape(t.own)}"]`); if (note) marks.push({ el: note, t }); }
  }

  function tap(ev) {
    if (!open) return false;
    const reach = REACH[ev.pointerType] ?? REACH.mouse;
    let best = null, least = reach + 1e-3;
    for (const m of marks) {
      const r = m.el.getBoundingClientRect(), d = Math.hypot(Math.max(r.left - ev.clientX, 0, ev.clientX - r.right), Math.max(r.top - ev.clientY, 0, ev.clientY - r.bottom));
      if (r.width && (d < least || (d === least && r.width < best.el.getBoundingClientRect().width))) { least = d; best = m; }
    }
    if (best) { const r = rows().find((x) => x.key === keyOf(best.t)); pick(r || { key: keyOf(best.t), ids: best.t.ids, text: best.t.text, places: [] }, best.el, best.t); return true; }
    if (picked) { pick(null); return true; } // daneben getippt: nur zu, nicht blättern
    return false;
  }

  // ---- Karte ----

  /** @param {object|null} r  Zeile aus rows()  @param {HTMLElement} [from]  worauf getippt wurde  @param {object} [t]  diese Fundstelle */
  function pick(r, from, t) {
    hush();
    picked = r && { ...r, from };
    if (r && !t && r.places.length) { // aus der Liste: hinblättern, wenn es nicht zu sehen ist
      const pages = app.state().view.visiblePages();
      go(r.places.find((p) => pages.includes(pageOf(p))) || r.places[0]);
    } else { picked && (picked.t = t); show(); }
  }
  const pageOf = (t) => t.page ?? app.state().view.pageOfMeasure?.(t.bar);
  function go(t) {
    picked.t = t;
    const S = app.state(), bar = barOf(t);
    if (!S.view.visiblePages().includes(pageOf(t)) || S.view.continuous) { if (bar != null) app.showBar(bar); else app.showPage(t.page); }
    show();
  }
  /** Notierter Takt einer Fundstelle, oder null */
  function barOf(t) {
    if (t.bar != null) return t.bar;
    const S = app.state(), at = t.box ? [(t.box[0] + t.box[2]) / 2, (t.box[1] + t.box[3]) / 2] : null;
    return at && S.layout ? hitMeasure(S.layout, t.page, ...at)?.measureIndex ?? null : null;
  }

  function show() {
    render(); draw();
    card.hidden = !picked;
    if (!picked) return;
    const head = el('header'), x = button('grip-x', '✕', () => pick(null)), entries = picked.ids.map(entryOf);
    card.setAttribute('aria-label', tr('Erklärung'));
    x.setAttribute('aria-label', tr('Schließen'));
    head.append(el('strong', 'grip-name term-name', title(picked)));
    card.replaceChildren(head);
    const sound = exampleOf(picked.ids);
    if (sound) head.append(hearButton(sound));
    head.append(x);
    for (const e of entries) {
      const [what, how] = meaning(e), p = el('p', 'term-text');
      // Der Name nur, wo er nicht schon darüber steht
      if (entries.length > 1 || (!e.sign && plain(nameOf(e)) !== plain(title(picked)))) p.append(el('i', '', nameOf(e)), ' ');
      p.append(el('b', '', what));
      if (how) p.append(el('span', '', how));
      card.append(p);
    }
    if (sound?.compared || sound?.taste) card.append(el('p', 'grip-tones', sound.compared ? tr('Anhören: erst ohne, dann mit.') : tr('Anhören: eine Möglichkeit von vielen.')));
    places();
    placeCard(card, spot());
  }

  // ---- Klangbeispiel ----

  function hush() {
    if (!sounding) return;
    clearTimeout(sounding.timer); sounding.stop?.();
    sounding = null;
    const b = card.querySelector('.term-hear');
    if (b) b.textContent = tr('Anhören');
  }
  function hearButton(sound) {
    const b = button('term-hear', sounding ? tr('Stopp') : tr('Anhören'), async () => {
      if (sounding) { hush(); return; }
      if (app.listening()) { app.toast(tr('Erst das Zuhören beenden, sonst hört Leggio das Beispiel mit.')); return; }
      const mine = sounding = {};
      b.textContent = tr('Stopp');
      try {
        await resumeSynth();
        if (sounding !== mine) return; // inzwischen gestoppt oder weitergeblättert
        mine.stop = playNotes(sound.notes);
        mine.timer = setTimeout(hush, sound.length * 1000 + 400);
      } catch (e) { hush(); app.toast(tr`Kein Ton: ${said(e)}`, { error: true }); }
    });
    return b;
  }

  /** Wo es noch steht: Takte, bei vielen nur Seiten */
  function places() {
    const all = new Map(), byBar = new Map();
    for (const t of picked.places) { const b = barOf(t); byBar.set(b == null ? `s${pageOf(t)}` : `t${b}`, t); }
    const bars = byBar.size <= BARS && picked.places.every((t) => barOf(t) != null);
    for (const t of picked.places) { const k = bars ? tr`Takt ${app.labelFor(barOf(t))}` : tr`Seite ${pageOf(t)}`; if (!all.has(k) || t === picked.t) all.set(k, t); }
    if (!all.size) return;
    const p = el('div', 'grip-also');
    for (const [name, t] of all) { const b = button('', name, () => go(t)); if (t === picked.t) b.setAttribute('aria-current', 'true'); p.append(b); }
    card.append(p);
  }

  /** Neben welchem Kasten die Karte steht: die Stelle im Blatt, sonst die Taste */
  function spot() {
    const same = (m) => { const r = m.el.getBoundingClientRect(); return keyOf(m.t) === picked.key && r.width && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; };
    const m = marks.find((q) => q.t === picked.t && same(q)) || marks.find(same);
    const at = (m?.el || (picked.from?.isConnected ? picked.from : els.search)).getBoundingClientRect();
    return { name: at, notes: at };
  }

  els.search.addEventListener('input', () => { if (picked) pick(null); render(); });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); if (els.search.value) { els.search.value = ''; render(); } else els.search.blur(); }
    else if (e.key === 'Enter') els.list.querySelector('button')?.click();
  });

  return {
    /** Das Deck ging auf oder zu. */
    show(on) {
      if (on === open) return;
      open = on;
      if (on) { collect(); read(); return; }
      hush();
      job++; reading = ''; picked = null; card.hidden = true;
      draw();
    },
    /** Seiten neu gezeichnet oder geblättert */
    refresh() {
      const S = app.state();
      if (!open) return;
      if (S.view && S.doc && (piece?.view !== S.view || piece.xmlText !== S.xmlText)) { this.reload(); return; }
      draw();
      if (picked) placeCard(card, spot());
    },
    /** Eintragungen oder Sprache haben sich geändert */
    changed() { if (open) { collect(); if (picked) show(); } },
    /** Anderes Stück, andere Noten */
    reload() { if (open) { if (picked) pick(null); collect(); read(); } },
    tap,
    key(k) { if (k !== 'Escape' || !picked) return false; pick(null); return true; },
  };
}
