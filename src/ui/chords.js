/**
 * Leggio – Akkorde in der Notenansicht: rechnen, anzeigen, Griff öffnen, auf Wunsch von Claude genau bestimmen lassen.
 *
 * Drei Quellen, in dieser Reihenfolge: gedruckte Akkordnamen aus der MusicXML, Claudes Antwort (liegt beim Stück in
 * doc.chords, weil sie Geld gekostet hat), sonst die Rechnung (wird nie gespeichert, sie kostet nichts).
 *
 *   doc.chords = { model, off?, bars: ([Kennung, [Schlag, Name], …] | null)[] }   je Takt eine Antwort, siehe readAnswer
 */
import { extractNotes } from '../omr/notes.js';
import { findChords, mergeAnswer, notesIn, notesText, printedChords, readAnswer, sameChord } from '../score/harmony.js';
import { ChordBand, LOOKS, PLACES } from '../view/chordband.js';
import { createChordCard } from './chordcard.js';
import { lang, said, tr } from '../i18n.js';

const PRICE = { in: 2, out: 10 }; // Sonnet 5.6, $ je 1 Mio. Token
const cents = (n) => n.toLocaleString(lang(), { maximumFractionDigits: n < 10 ? 1 : 0 });

/** Was ein Aufruf ungefähr kostet, in Cent: Notentext braucht etwa ein Token je Zeichen, die Antwort 40 je Takt und Nachdenken. */
export function guessCents(lines) {
  const chars = lines.reduce((n, l) => n + l.length + 1, 0);
  return ((chars + 700) * PRICE.in + (1500 + lines.length * 40) * PRICE.out) / 1e4;
}
export const paidCents = (usage) => ((usage?.input_tokens || 0) * PRICE.in + (usage?.output_tokens || 0) * PRICE.out) / 1e4;

/**
 * @param {object} app
 * @param {() => object} app.state     S aus app.js: view, kind, xmlText, doc, layoutStatus
 * @param {object} app.settings        chords (an/aus), chordPlace, chordLook, chordGerman, chordTint
 * @param {() => void} app.persist     Einstellungen sichern
 * @param {() => void} app.saveDoc     Stück sichern (auch zum Tablet)
 * @param {(mi:number) => string} app.labelFor
 * @param {(mi:number) => void} app.reveal  zu einem Takt blättern
 * @param {(text:string, opt?:object) => void} app.toast
 * @param {boolean} app.tablet
 */
export function createChords(app) {
  const $ = (s) => document.querySelector(s);
  const { settings } = app, band = new ChordBand();
  let piece = null;    // { xmlText, x, auto, printed, lines }
  let list = [], stale = 0, busy = false, claude = false, selected = -1, jumping = 0, settle = 0;

  const card = createChordCard({
    onStep: (dir) => pick(selected + dir, true),
    onGo: (i) => pick(i, true),
    onClose: () => pick(-1),
    onError: (e) => app.toast(said(e), { error: true }),
  });

  /** Noten lesen und rechnen, einmal je Fassung der Partitur. */
  function read() {
    const { xmlText } = app.state();
    if (!xmlText) return null;
    if (piece?.xmlText === xmlText) return piece;
    try {
      const x = extractNotes(xmlText), printed = printedChords(x);
      piece = { xmlText, x, printed, auto: printed ? [] : findChords(x), lines: notesText(x) };
    } catch (e) { console.warn('Akkorde:', e); piece = { xmlText, failed: true }; }
    return piece;
  }
  const answer = () => { const c = app.state().doc?.chords; return Array.isArray(c?.bars) ? c : null; };

  /** Im eigenen Notensatz gedruckte Namen stehen über den Noten und bleiben dort, bis man eine andere Stelle wählt. */
  const placeKey = () => (app.state().kind === 'xml' && piece?.printed ? 'chordPlacePrinted' : 'chordPlace');

  /** Alles neu bestimmen und zeichnen: anderes Stück, andere Noten, andere Einstellung, neuer Satz der Seiten. */
  function refresh() {
    const S = app.state(), on = settings.chords && !!S.view && !!S.xmlText;
    const p = on ? read() : null, old = list[selected];
    list = []; stale = 0;
    if (p && !p.failed) {
      const saved = answer();
      if (p.printed) list = p.printed;
      else if (saved && !saved.off) ({ list, stale } = mergeAnswer(saved.bars, p.x, p.auto));
      else list = p.auto;
    }
    // Stehen die Namen im eigenen Notensatz schon da, treten die antippbaren an ihre Stelle, statt sie zu verdoppeln
    S.view?.replaceChords?.(list.length > 0 && !!p.printed);
    if (!list.length || !S.view.chordLines) band.clear();
    else band.show(S.view, { list, measures: p.x.measures, place: settings[placeKey()], look: settings.chordLook, german: settings.chordGerman, tint: settings.chordTint, labelFor: app.labelFor });
    // Dieselbe Stelle bleibt offen, auch wenn der Akkord jetzt anders heißt
    selected = old ? list.findLastIndex((f) => f.from.measureIndex < old.from.measureIndex || (f.from.measureIndex === old.from.measureIndex && f.from.beat <= old.from.beat + 1e-6)) : -1;
    if (selected < 0) card.hide(); else { band.select(selected); openCard(); }
    updateUi();
  }

  function openCard() {
    const f = list[selected], where = app.labelFor(f.from.measureIndex);
    const seen = new Set(), also = [];
    list.forEach((o, i) => {
      const mi = o.from.measureIndex;
      if (!sameChord(o.chord, f.chord) || (seen.has(mi) && i !== selected)) return;
      if (seen.has(mi)) also.pop();
      seen.add(mi); also.push({ index: i, label: app.labelFor(mi), here: i === selected });
    });
    card.show({
      chord: f.chord, german: settings.chordGerman, notes: notesIn(piece.x, f), also, where: tr`Takt ${where}`,
      before: list[selected - 1]?.chord, after: list[selected + 1]?.chord, extra: f.sure ? null : doubt(),
    }, () => band.anchor());
  }
  function doubt() {
    const p = document.createElement('p');
    p.className = 'say';
    p.textContent = answer() && !answer().off ? tr('Gepunktet: Claude und die Rechnung sind sich hier nicht einig.') : tr('Gepunktet: Hier ist die Rechnung unsicher.');
    return p;
  }

  function pick(i, go = false) {
    selected = i >= 0 && i < list.length ? i : -1;
    band.select(selected);
    if (selected < 0) { card.hide(); return; }
    if (go) { jumping = performance.now() + 600; app.reveal(list[selected].from.measureIndex); setTimeout(card.place, 450); }
    openCard();
  }

  /** Hat jemand einen Akkord angetippt? Der Stift meldet als Ziel nur die Notenfläche, darum nach dem Ort fragen. */
  function tap(ev) {
    const hit = ev.target.closest?.('.chord') || (ev.clientX || ev.clientY ? document.elementsFromPoint(ev.clientX, ev.clientY).find((e) => e.classList.contains('chord')) : null);
    if (hit) { const i = +hit.dataset.chord; pick(i === selected ? -1 : i); return true; }
    if (selected >= 0) { pick(-1); return true; } // daneben getippt: nur zu, nicht blättern
    return false;
  }
  function key(k) {
    if (selected < 0) return false;
    if (k === 'Escape') pick(-1);
    else if (k === 'ArrowRight' || k === 'ArrowLeft') { const n = selected + (k === 'ArrowRight' ? 1 : -1); if (list[n]) pick(n, true); }
    else return false;
    return true;
  }

  // ---- Claude ----

  async function ask() {
    const S = app.state(), p = read(), doc = S.doc;
    if (busy || !p || p.failed) return;
    busy = true; updateUi();
    try {
      const res = await fetch('/api/chords', { method: 'POST', headers: { 'X-Leggio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: p.lines, lang: lang() }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      const bars = readAnswer(out.data?.bars || [], p.x), got = bars.filter(Boolean).length;
      if (!got) throw new Error(tr('Claude hat keine Akkorde geschickt, mit denen Leggio etwas anfangen kann.'));
      if (app.state().doc !== doc) return; // inzwischen liegt ein anderes Stück auf dem Pult
      doc.chords = { model: out.model, bars };
      app.saveDoc();
      app.toast(tr`Akkorde bestimmt, das hat ${cents(paidCents(out.usage))} Cent gekostet.`, { ms: 5000 });
    } catch (e) { app.toast(tr`Akkorde nicht bestimmt: ${said(e)}`, { error: true, ms: 6000 }); }
    finally { busy = false; refresh(); }
  }

  // ---- Deck „Akkorde“ ----

  const press = (b, on) => b.setAttribute('aria-pressed', String(on));
  function updateUi() {
    const S = app.state(), on = settings.chords, p = on && S.xmlText ? piece : null, saved = answer(), free = !!p && !p.failed && !p.printed;
    $('#chkChords').checked = on;
    $('#chordsText').textContent = on ? tr('an') : tr('aus');
    if (S.score) $('#viewText').textContent = on ? tr('Akkorde an') : tr('Akkorde aus');
    $('#chordSet').hidden = !on;
    for (const b of document.querySelectorAll('[data-chord-place]')) press(b, b.dataset.chordPlace === settings[placeKey()]);
    for (const b of document.querySelectorAll('[data-chord-look]')) press(b, b.dataset.chordLook === settings.chordLook);
    for (const b of document.querySelectorAll('[data-chord-german]')) press(b, (b.dataset.chordGerman === '1') === settings.chordGerman);
    for (const b of document.querySelectorAll('[data-chord-tint]')) press(b, (b.dataset.chordTint === '1') === settings.chordTint);
    $('#chordFrom').hidden = !free || !saved || app.tablet;
    press($('#btnChordsAuto'), !!saved?.off); press($('#btnChordsClaude'), !!saved && !saved.off);
    const askable = free && !app.tablet && (!saved || (!saved.off && stale > 0));
    $('#btnChordsAsk').hidden = !askable;
    $('#btnChordsAsk').disabled = busy || !claude;
    $('#chordsAskText').textContent = !askable ? '' : busy ? tr('Claude liest das Stück …') : !claude ? tr('braucht Claude-Zugang') : tr`einmal etwa ${cents(Math.ceil(guessCents(p.lines)))} Cent`;
    $('#chordsSay').textContent = !on || !S.xmlText ? '' : p?.failed ? tr('Die Akkorde ließen sich aus diesen Noten nicht lesen.')
      : S.kind === 'pdf' && S.layoutStatus === 'searching' ? tr('Takte werden gesucht …')
      : p?.printed ? tr('So stehen die Akkorde in den Noten.')
      : saved && !saved.off ? (stale ? tr`Von Claude. Takte mit geänderten Noten: ${stale}, dort gerechnet.` : tr('Von Claude bestimmt.'))
      : tr('Sofort gerechnet, kostenlos. Gepunktet heißt unsicher.');
  }

  const set = (patch) => { Object.assign(settings, patch); app.persist(); refresh(); };
  $('#chkChords').onchange = (e) => { e.target.blur(); set({ chords: e.target.checked }); };
  for (const b of document.querySelectorAll('[data-chord-place]')) b.onclick = () => set({ [placeKey()]: b.dataset.chordPlace });
  for (const b of document.querySelectorAll('[data-chord-look]')) b.onclick = () => set({ chordLook: b.dataset.chordLook });
  for (const b of document.querySelectorAll('[data-chord-german]')) b.onclick = () => set({ chordGerman: b.dataset.chordGerman === '1' });
  for (const b of document.querySelectorAll('[data-chord-tint]')) b.onclick = () => set({ chordTint: b.dataset.chordTint === '1' });
  const use = (off) => { const c = answer(); if (!c || !!c.off === off) return; if (off) c.off = true; else delete c.off; app.saveDoc(); refresh(); };
  $('#btnChordsAuto').onclick = () => use(true);
  $('#btnChordsClaude').onclick = () => use(false);
  $('#btnChordsAsk').onclick = ask;
  if (!PLACES.includes(settings.chordPlace)) settings.chordPlace = 'under';
  if (!PLACES.includes(settings.chordPlacePrinted)) settings.chordPlacePrinted = 'over';
  if (!LOOKS.includes(settings.chordLook)) settings.chordLook = 'band';

  updateUi();
  return {
    refresh, tap, key,
    toggle: () => set({ chords: !settings.chords }),
    /** Eine Seite ist fertig gezeichnet: Jetzt ist bekannt, wo Platz ist. */
    pageDrawn: (page) => { if (list.length) band.pageDrawn(page); },
    /** Geblättert oder gescrollt: Die Karte geht mit; ist ihr Akkord nicht mehr zu sehen, geht sie zu. */
    moved() {
      if (selected < 0 || performance.now() < jumping) return;
      clearTimeout(settle);
      settle = setTimeout(() => {
        const at = band.anchor()?.name;
        if (at && at.bottom > 0 && at.top < innerHeight && at.right > 0 && at.left < innerWidth) card.place(); else pick(-1);
      }, 350);
    },
    setClaude(on) { claude = on; updateUi(); },
    get list() { return list; },
    get piece() { return piece; },
  };
}
