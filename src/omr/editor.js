/**
 * Leggio – Fenster „Takt bearbeiten“. Links der gedruckte Takt, darüber die gelesenen Noten als durchsichtige
 * Köpfe; rechts Reparaturen, die der Rechner aus dem Bild ableitet (repairs.js). Zeigen heißt Vorschau im Bild,
 * Antippen übernimmt. Alles andere geht von Hand: Noten auswählen (Klick, Rahmen, Umschalt), dann ein Werkzeug.
 *
 * Hier stehen nur Anzeige und Bedienung. Gerechnet wird in readingedit.js und repairs.js, geschrieben erst mit
 * „Übernehmen“. Aus studio.js kommen
 *   begin(mi, reading) → { reading, next, marks, canvas, view: {x0, y0, x1, y1, box, s, top, bottom}, staves }
 *   render(mi, reading, marks) → { facts, pic? }; wirft mit deutscher Meldung, wenn es nicht geht
 *   hear(key, reading, { onMark }) spielt eine Lesung (derselbe key noch einmal hält an), hush() hält an
 *   onNext(mi) öffnet den nächsten auffälligen Takt
 *
 * Ohne gedruckte Vorlage (importierte MusicXML, src/edit/page.js) ist `engraved` gesetzt: Dann bringt jedes render sein
 * eigenes, frisch gesetztes Bild mit (pic = { canvas, view, staves }), und alles, was mit dem Druck vergleicht, entfällt.
 */

import * as E from './readingedit.js';
import * as R from './repairs.js';
import { addSlur, bowCurve, curvePath, dropSlurs, followSlurs, slursIn } from './bows.js';
import { applyShown, openPoints, signDiffs } from './editcheck.js';
import { onsets, parsePitch, quarters } from './correct.js';
import { tupletSpans } from './rhythmstrip.js';
import { staffAt, stepAt, stepOffset } from './staffdetect.js';
import { nameOf } from './chordsigns.js';
import { chordName, isGerman, readChord } from '../score/chords.js';
import { quarterText } from '../score/rhythmcheck.js';
import { loadSettings } from '../annot/storage.js';
import { marked, said, tr } from '../i18n.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const EPS = 1e-6;
const SHORT = marked({ whole: 'Ganze', half: 'Halbe', quarter: 'Viertel', eighth: 'Achtel', '16th': '16tel', '32nd': '32tel', '64th': '64tel' });
const FRAC = { whole: '1/1', half: '1/2', quarter: '1/4', eighth: '1/8', '16th': '1/16', '32nd': '1/32', '64th': '1/64' };
const ACC = { '-2': '♭♭', '-1': '♭', 0: '♮', 1: '♯', 2: '×' };
const FIRST = 6, MIN_RANK = 50; // so viele Vorschläge zeigt die Liste gleich; schwächer belegte erst auf Wunsch
const valueText = (n) => { if (n.grace) return tr('Vorschlagsnote ohne eigene Zeit'); const d = tr(SHORT[n.duration]); return `${n.dots > 1 ? tr`${d} doppelt punktiert` : n.dots ? tr`${d} punktiert` : d}${n.tuplet ? `, ${R.tupletName(n.tuplet)}` : ''}`; };
const print = (n) => [n.pitch, n.duration, n.dots, n.grace, n.tuplet, n.tie, n.clef?.sign, n.clef?.octaveChange || 0, !!n.hidden, n.x?.toFixed(1)].join('|');
const bowKey = (s) => [s.from, s.to, s.far].join('>');
const plain = (r) => JSON.stringify([r.staves.map((s) => s.voices.map((v) => v.map((n) => `${print(n)}|${n.chord}`))), (r.slurs || []).map(bowKey).sort(), r.chords || []]);

export function createEditor({ begin, render, onAccept, onNext, toast, hear, hush, engraved = false }) {
  const dlg = $('#dlgEdit'), stage = $('#edStage'), page = $('#edPage'), side = $('#edFixes');
  let ed = null;
  dlg.classList.toggle('engraved', engraved);

  // -------------------------------------------------------------------------------------------
  // Öffnen und Schließen

  function open(o) {
    let start;
    try { start = begin(o.mi, structuredClone(o.reading)); } catch (e) { toast(said(e), { error: true }); return; }
    ed = { ...o, before: o.before || o.reading, ...start, start: start.reading, sel: new Set(), undo: [], redo: [], multi: false, insert: null, more: false, caret: -1, chord: null, german: loadSettings().chordGerman, spots: new Map(), back: document.activeElement };
    $('#edTitle').textContent = tr`Takt ${o.number} bearbeiten`;
    $('#edHint').textContent = o.fromProposal ? tr('Ausgangspunkt ist Claudes Vorschlag.') : '';
    for (const t of document.querySelectorAll('.toast')) t.classList.add('before'); // alte Meldungen verdecken sonst die Kopfzeile
    ed.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    if (!engraved) put(ed);
    dlg.hidden = false;
    $('.ed-under').style.minHeight = '';
    try { ed.now = look(ed.reading); } catch (e) { toast(said(e), { error: true }); close(); return; }
    if (engraved) put(ed.now.pic);
    update();
    fit();
    dlg.focus({ preventScroll: true });
  }
  /** Bild des Takts zeigen, samt Ausschnitt und Lage der Notenzeilen. */
  function put({ canvas, view, staves }) {
    Object.assign(ed, { canvas, view, staves });
    const { x0, y0, x1, y1 } = view;
    ed.svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
    page.replaceChildren(canvas, ed.svg);
  }
  function close() { const from = ed?.back; hush(); clearTimeout(ed?.timer); clearTimeout(ed?.flashing); ed = null; drag = null; dlg.hidden = true; page.replaceChildren(); side.replaceChildren(); if (from?.isConnected) from.focus({ preventScroll: true }); }
  const dirty = () => plain(ed.reading) !== plain(ed.start);
  function cancel() {
    if (dirty() && !window.confirm(tr('Änderungen an diesem Takt verwerfen?'))) return;
    close();
  }
  const writes = () => dirty() || ed.fromProposal;
  /** Schreiben und schließen; mit `next` gleich den nächsten auffälligen Takt öffnen (ohne Änderung wird nichts geschrieben). */
  function accept(next = false) {
    if (!ed || !chordDone() || (!next && !writes())) return;
    const { mi, number } = ed, wrote = writes();
    if (wrote && onAccept({ mi, reading: ed.reading, fromProposal: ed.fromProposal, changed: dirty() }) === false) return;
    close();
    if (!next) return;
    onNext(mi);
    if (ed && wrote) $('#edHint').textContent = tr`Takt ${number} übernommen`;
  }
  function fit() {
    if (!ed) return;
    const { x0, y0, x1, y1 } = ed.view, k = Math.min((stage.clientWidth - 16) / (x1 - x0), (stage.clientHeight - 8) / (y1 - y0), 2.4);
    page.style.width = `${(x1 - x0) * k}px`; page.style.height = `${(y1 - y0) * k}px`;
    ed.scale = k;
  }
  new ResizeObserver(fit).observe(stage);
  window.addEventListener('resize', () => { if (ed) { ed.low = 0; $('.ed-under').style.minHeight = ''; strip(); } });

  /** Lesung legen und mit dem Bild zusammenbringen. */
  const factsOf = (reading) => lay(reading).facts;
  function lay(reading) {
    const { facts, pic } = render(ed.mi, reading, ed.marks);
    // Von Hand gesetzte Vorschlagsnoten stehen, wo geklickt wurde, nicht wo die Seitenlage sie vermutet
    for (const [u, x] of ed.spots) { const p = facts.pos.get(u); if (p) facts.pos.set(u, { ...p, x, small: true }); }
    return { facts, pic };
  }
  function look(next) { const reading = { ...followSlurs(ed.now?.reading, next), chords: next.chords || ed.now?.reading.chords || [] }, { facts, pic } = lay(reading); return { reading, facts, pic, ctx: R.makeContext(facts) }; }

  // -------------------------------------------------------------------------------------------
  // Ändern

  /** Neue Lesung übernehmen, als ein Schritt. Lässt sie sich nicht schreiben, bleibt alles, wie es war. */
  function commit(reading, sel = ed.sel) {
    endPreview();
    if (plain(reading) === plain(ed.reading)) { ed.sel = alive(sel, ed.reading); update(false); return false; }
    let now;
    try { now = look(reading); } catch (e) { toast(tr`Das geht hier nicht: ${said(e)}`, { error: true }); return false; }
    ed.undo.push({ now: ed.now, sel: ed.sel }); ed.redo = []; ed.flash = null;
    hush();
    show(now, alive(sel, reading));
    return true;
  }
  /** Was ein angetippter Vorschlag geändert hat, blinkt kurz: Am Tablet gibt es vorher keine Vorschau. */
  function flash(before) {
    const old = changedFrom(before), me = ed;
    ed.flash = new Set(E.allNotes(ed.reading).filter((x) => old.get(x.n.u) !== print(x.n)).map((x) => x.n.u));
    clearTimeout(ed.flashing);
    ed.flashing = setTimeout(() => { if (ed === me) { ed.flash = null; draw(); } }, 2800);
    draw();
  }

  // -------------------------------------------------------------------------------------------
  // Anhören

  /** Die Noten, die gerade klingen, im Bild und im Streifen hervorheben. */
  function light(us) {
    const on = new Set(us);
    for (const el of dlg.querySelectorAll('#edPage [data-u], #edStrip [data-cell]')) el.classList.toggle('sounding', (el.dataset.u || el.dataset.cell).split(' ').some((u) => on.has(u)));
  }
  /** Was zu sehen ist: in der Vorschau der Vorschlag, sonst die jetzige Lesung. `before`: der Takt, wie er in der Partitur steht. */
  function listen(before = false) {
    if (before) hear('ed-before', ed.before);
    else hear('ed-now', (ed.preview || ed.now).reading, { onMark: light, onEnd: () => { if (ed) light([]); } });
  }

  const alive = (sel, reading) => { const all = new Set(E.allNotes(reading).map((x) => x.n.u)); return new Set([...sel].filter((u) => all.has(u))); };
  function show(now, sel) { ed.now = now; ed.reading = now.reading; ed.sel = sel; if (now.pic) { put(now.pic); fit(); } update(); }
  function back(from, to) {
    endPreview();
    const s = ed[from].pop();
    if (!s) return;
    ed[to].push({ now: ed.now, sel: ed.sel });
    show(s.now, s.sel);
  }
  const change = (fn) => { if (ed.sel.size) commit(fn(ed.reading, ed.sel)); };
  const chosen = () => E.allNotes(ed.reading).filter((x) => ed.sel.has(x.n.u));
  const tones = () => chosen().filter((x) => !E.isRest(x.n));
  /** Ganze Akkorde zu den ausgewählten Tönen. */
  const whole = () => new Set(ed.reading.staves.flatMap((s) => s.voices.flatMap((v) => E.groups(v).filter((g) => g.notes.some((n) => ed.sel.has(n.u))).flatMap((g) => g.notes.map((n) => n.u)))));
  const tied = (n) => n.tie === 'start' || n.tie === 'both';

  const actions = {
    undo: () => back('undo', 'redo'),
    redo: () => back('redo', 'undo'),
    up: () => change((r, s) => E.moveSteps(r, s, 1, ed.fifths)),
    down: () => change((r, s) => E.moveSteps(r, s, -1, ed.fifths)),
    octUp: () => change((r, s) => E.moveOctave(r, s, 1)),
    octDown: () => change((r, s) => E.moveOctave(r, s, -1)),
    dot: () => { if (ed.insert) { ed.insert.dots = ed.insert.dots ? 0 : 1; if (ed.insert.value === 'auto') ed.insert.value = 'quarter'; tools(); } else { const all = chosen(), d = all.length && all.every((x) => x.n.dots === all[0].n.dots) ? (all[0].n.dots + 1) % 3 : 1; change((r, s) => E.setValues(r, s, { dots: d })); } },
    tie: () => { const on = tones().every((x) => tied(x.n)); change((r, s) => E.setTies(r, s, !on)); },
    /** Bindebogen über die Auswahl; liegt dort schon einer, verschwindet er. */
    slur: () => {
      if (!tones().length) return;
      const have = slursIn(ed.reading, ed.sel), next = have.length ? dropSlurs(ed.reading, have) : addSlur(ed.reading, ed.sel, ed.next);
      if (next) commit(next); else toast(tr('Für einen Bindebogen den ersten und den letzten Ton auswählen.'));
    },
    grace: () => graceAct(),
    // Bei Pausen: im Druck sichtbar oder nur Füllung
    rest: () => { if (tones().length) commit(E.removeNotes(ed.reading, whole(), true)); else change((r, s) => E.setHidden(r, s, !chosen().every((x) => x.n.hidden))); },
    delete: () => { if (!ed.sel.size) return; ed.caret = E.allNotes(ed.reading).findIndex((x) => ed.sel.has(x.n.u)) - 1; change((r, s) => E.removeNotes(r, s)); },
    multi: () => { ed.multi = !ed.multi; if (ed.multi) ed.insert = null; tools(); },
    listen: () => listen(),
    before: () => listen(true),
    insert: () => { ed.insert = ed.insert ? null : { value: 'auto', dots: 0, grace: false, rest: false }; if (ed.insert) { ed.multi = false; ed.sel = new Set(); } ghost(null); update(false); },
    asPrinted: () => { const s = ed.signs; commit(E.mapNotes(ed.reading, new Set([...ed.sel].filter((u) => s.has(u))), (n) => ({ pitch: E.pitchName({ ...parsePitch(n.pitch), alter: s.get(n.u) }) }))); },
    newGrace: () => { ed.insert.grace = !ed.insert.grace; ed.insert.rest = false; tools(); },
    newRest: () => { ed.insert.rest = !ed.insert.rest; ed.insert.grace = false; tools(); },
  };
  function setValue(d) {
    if (ed.insert) { ed.insert.value = d; tools(); } else change((r, s) => E.setValues(r, s, { duration: d, dots: 0 }));
  }
  function readAs(how) {
    if (!ed.sel.size) return;
    change((r, s) => E.readWithClef(r, s, (n) => ({ ...(how === 'G' ? E.TREBLE : E.BASS), octaveChange: n.clef?.octaveChange || 0 }), ed.fifths));
  }
  const shifted = (n, by) => (n.clef?.octaveChange || 0) === by;
  /** 8va (1) oder 8vb (−1) über die Auswahl; liegt die Linie schon dort, verschwindet sie. */
  const ottava = (by) => { const on = tones().every((x) => shifted(x.n, by)); change((r, s) => E.setOttava(r, s, on ? 0 : by, ed.fifths)); };
  /** Auswahl in eine andere Stimme. */
  const xOf = (u) => ed.now.ctx.pos.get(u)?.x;
  /** Vorschlagsnote oder zählende Note. Weiß ein Vorschlag rechts schon, wie lang die Note ist und was danach rückt, gilt der. */
  function graceAct() {
    if (chosen().some((x) => !E.isRest(x.n) && !x.n.grace)) { change((r, s) => E.setGrace(r, s, true)); return; }
    const f = ed.fixes?.find((x) => x.kind === 'small' && x.notes.every((u) => ed.sel.has(u)) && x.notes.length === ed.sel.size);
    if (f) commit(settled(f), new Set(ed.sel)); else change((r, s) => E.setGrace(r, s, false));
  }
  function voiceAct(what) {
    change((r, s) => E.toVoice(r, s, Number(what)));
  }

  // -------------------------------------------------------------------------------------------
  // Klick, Rahmen und neue Noten im Bild

  function at(e) {
    const b = page.getBoundingClientRect(), { x0, y0, x1, y1 } = ed.view;
    return { x: x0 + ((e.clientX - b.left) / b.width) * (x1 - x0), y: y0 + ((e.clientY - b.top) / b.height) * (y1 - y0) };
  }
  /** Was liegt unter dem Zeiger? Trefferkreis mindestens 17 Bildschirmpixel, das Nächste gewinnt. */
  function under(p) {
    const r = Math.max(17 / ed.scale, 0.9 * ed.view.s), hits = [];
    for (const { n } of E.allNotes(ed.reading)) {
      const q = ed.now.ctx.pos.get(n.u);
      if (!q) continue;
      const d = Math.hypot(q.x - p.x, E.isRest(n) ? Math.max(0, Math.abs(q.y - p.y) - ed.view.s) : q.y - p.y) + (E.isRest(n) ? 0.35 * r : 0);
      if (d < r) hits.push({ u: n.u, d });
    }
    for (const h of ed.free) { const d = Math.hypot(h.x - p.x, h.y - p.y); if (d < r) hits.push({ head: h, d }); }
    return hits.sort((a, b) => a.d - b.d);
  }
  let drag = null;
  page.addEventListener('pointerdown', (e) => {
    if (!ed || e.button) return;
    e.preventDefault();
    closeMenus(); endPreview();
    const from = at(e), add = e.shiftKey || e.ctrlKey || e.metaKey || ed.multi, own = under(from)[0];
    const grab = !add && !ed.insert && own?.u && own.d < Math.max(0.75 * ed.view.s, 13 / ed.scale) && E.find(ed.reading, own.u);
    drag = { grab: grab && !E.isRest(grab.n) ? grab : null, from, cx: e.clientX, cy: e.clientY, add, base: new Set(ed.sel), box: false };
    page.setPointerCapture(e.pointerId);
  });
  page.addEventListener('pointermove', (e) => {
    if (!ed) return;
    const p = at(e);
    if (!drag) { hover(p); return; }
    if (ed.insert) { ghost(p); return; }
    if (drag.pull) { pull(p); return; }
    if (drag.slide) { slide(p); return; }
    const dx = Math.abs(e.clientX - drag.cx), dy = Math.abs(e.clientY - drag.cy);
    if (!drag.box && Math.hypot(dx, dy) < 5) return;
    if (!drag.box && drag.grab && dy >= dx) { const { n } = drag.grab; if (!ed.sel.has(n.u)) { ed.sel = new Set([n.u]); update(false); } drag.pull = tones(); pull(p); return; }
    if (!drag.box && canSlide(drag.grab)) { const { n } = drag.grab; if (!ed.sel.has(n.u)) { ed.sel = new Set([n.u]); update(false); } drag.slide = tones(); slide(p); return; }
    drag.box = true;
    const [xa, xb] = [drag.from.x, p.x].sort((a, b) => a - b), [ya, yb] = [drag.from.y, p.y].sort((a, b) => a - b);
    // Wer gedruckte Köpfe umrahmt, meint die Noten, die dorthin gehören
    const mates = new Set(ed.free.filter((h) => h.x > xa && h.x < xb && h.y > ya && h.y < yb).map((h) => mate(h)?.n.u));
    const inside = E.allNotes(ed.reading).filter(({ n }) => { if (mates.has(n.u)) return true; const q = ed.now.ctx.pos.get(n.u); return q && q.x > xa && q.x < xb && q.y > ya && q.y < yb; });
    // Pausen nur, wenn im Rahmen sonst nichts liegt: Sie sind selten gemeint
    const some = inside.some(({ n }) => !E.isRest(n)) ? inside.filter(({ n }) => !E.isRest(n)) : inside;
    ed.sel = new Set([...(drag.add ? drag.base : []), ...some.map((x) => x.n.u)]);
    drag.rect = `<rect class="band" x="${xa}" y="${ya}" width="${xb - xa}" height="${yb - ya}"/>`;
    update(false);
  });
  page.addEventListener('pointerup', (e) => {
    if (!ed || !drag) return;
    const d = drag, p = at(e);
    drag = null;
    if (d.pull || d.slide) { ed.ghost = null; if (d.to) commit(d.to); else update(false); return; }
    if (d.box) { update(false); return; }
    if (ed.insert) { place(p); return; }
    const hits = under(p);
    if (!hits.length) { if (!d.add) ed.sel = new Set(); update(false); return; }
    if (hits[0].head) { take(hits[0].head); return; }
    const notes = hits.filter((h) => h.u && h.d < hits[0].d + 0.25 * ed.view.s);
    // Zweiter Klick auf dieselbe Stelle: der andere Ton, der dort liegt
    const i = notes.findIndex((h) => ed.sel.has(h.u)), u = (d.add ? notes[0] : notes[(i + 1) % notes.length]).u;
    if (!d.add) ed.sel = new Set([u]);
    else { ed.sel = new Set(ed.sel); if (!ed.sel.delete(u)) ed.sel.add(u); }
    update(false);
  });
  page.addEventListener('pointercancel', stopDrag);
  function stopDrag() { drag = null; if (ed) { ed.ghost = null; update(false); } }
  /** Waagerecht ziehen verschiebt Noten, die auf keinem Kopf sitzen, und ausgewählte; sonst zieht man einen Rahmen auf. */
  const canSlide = (x) => !engraved && !!x && (ed.sel.has(x.n.u) || ['nohead', 'offstep', 'weak'].includes(ed.now.ctx.pos.get(x.n.u)?.check));
  /** Nur die Lage im Bild ändern (places.js): Ton, Notenwert und Zählzeit bleiben. Rastet auf einem freien gedruckten Kopf derselben Höhe ein. */
  function slide(p) {
    const { n, staff } = drag.grab, { ctx } = ed.now, { s, box } = ed.view, q = ctx.pos.get(n.u), k = E.stepOf(n.pitch, n.clef);
    const want = Math.min(box.x1, Math.max(box.x0, q.x + p.x - drag.from.x));
    const h = ed.free.filter((o) => o.staff === staff - 1 && o.k === k && Math.abs(o.x - want) < 0.8 * s).sort((a, b) => Math.abs(a.x - want) - Math.abs(b.x - want))[0];
    const by = (h ? h.x : want) - q.x;
    drag.to = Math.abs(by) < 0.1 * s ? null : E.mapNotes(ed.reading, new Set(drag.slide.map((x) => x.n.u)), (o) => (ctx.pos.has(o.u) ? { x: ctx.pos.get(o.u).x + by } : {}));
    ed.ghost = drag.slide.map((x) => { const o = ctx.pos.get(x.n.u); return o ? ledgers(staffAt(ed.staves[x.staff - 1], o.x + by), E.stepOf(x.n.pitch, x.n.clef), o.x + by) + head(o.x + by, o.y, 'ghost', x.n.grace ? 0.65 : 1) : ''; }).join('');
    $('#edSel').innerHTML = `${esc(R.name(n.pitch))} <small>${tr('Nur die Lage im Bild ändert sich, Ton und Zählzeit bleiben.')}</small>`;
    draw();
  }
  /** Kopf senkrecht ziehen: Er rastet auf den Stufen ein, bei einem gedruckten Kopf in der Spalte auf diesem. Ausgewählte gehen mit. */
  function pull(p) {
    const { n, staff } = drag.grab, { ctx } = ed.now, { s } = ed.view, q = ctx.pos.get(n.u), k0 = E.stepOf(n.pitch, n.clef);
    const st = staffAt(ed.staves[staff - 1], q.x), y = q.y + p.y - drag.from.y;
    const h = ed.free.find((o) => o.staff === staff - 1 && Math.abs(o.x - q.x) < 1.3 * s && Math.abs(o.y - y) < 0.75 * s), k = h ? h.k : k0 + Math.round(stepAt(st, y) - stepAt(st, q.y)), by = k0 - k;
    drag.to = !by ? null : drag.pull.length > 1 ? E.moveSteps(ed.reading, ed.sel, by, ed.fifths) : E.mapNotes(ed.reading, ed.sel, () => ({ pitch: R.pitchOfHead(ctx, { staff: staff - 1, x: q.x, y: h ? h.y : st.top + stepOffset(k, st), k }).pitch }));
    // Den Ton gibt es im Akkord schon: dort lässt sich der Kopf nicht ablegen
    if (drag.to && drag.pull.length === 1) { const { pitch } = E.find(drag.to, n.u).n; if (E.groups(ed.reading.staves.find((o) => o.staff === staff).voices[drag.grab.voice]).some((g) => g.notes.some((o) => o.u === n.u) && g.notes.some((o) => o.u !== n.u && o.pitch === pitch))) drag.to = null; }
    ed.ghost = drag.pull.map((x) => {
      const o = ctx.pos.get(x.n.u);
      if (!o) return '';
      const at = staffAt(ed.staves[x.staff - 1], o.x), a = E.stepOf(x.n.pitch, x.n.clef), b = a - by;
      return ledgers(at, b, o.x) + head(o.x, o.y + stepOffset(b, at) - stepOffset(a, at), 'ghost', x.n.grace ? 0.65 : 1);
    }).join('');
    const to = drag.to && E.find(drag.to, n.u).n.pitch;
    $('#edSel').textContent = to ? `${R.name(n.pitch)} → ${R.name(to)}${drag.pull.length > 1 ? tr`, ${drag.pull.length - 1} weitere mit` : ''}` : describe(drag.grab);
    draw();
  }
  page.addEventListener('pointerleave', () => { if (ed && !drag) { ghost(null); hover(null); } });
  page.addEventListener('dblclick', (e) => {
    if (!ed || ed.insert) return;
    const h = under(at(e)).find((x) => x.u), one = h && E.find(ed.reading, h.u);
    if (!one || E.isRest(one.n)) return;
    const k = E.stepOf(one.n.pitch, one.n.clef);
    ed.sel = new Set(E.allNotes(ed.reading).filter((x) => x.staff === one.staff && !E.isRest(x.n) && E.stepOf(x.n.pitch, x.n.clef) === k).map((x) => x.n.u));
    update(false);
  });
  function hover(p) {
    if (ed.insert) { ghost(p); return; }
    const h = p && under(p)[0];
    page.classList.toggle('hit', !!h); page.classList.toggle('pull', !!h?.u && !E.isRest(E.find(ed.reading, h.u).n));
    const hot = h?.head || null;
    if (hot !== ed.hot) { ed.hot = hot; draw(); }
    if (ed.sel.size) return;
    if (!h) { idle(); return; }
    const say = (t) => { $('#edSel').innerHTML = `<small>${esc(t)}</small>`; };
    const m = h.head && mate(h.head);
    if (m) say(tr`Klick rückt ${R.name(m.n.pitch)} auf diesen Kopf (${R.name(R.pitchOfHead(ed.now.ctx, h.head).pitch)}).`);
    else if (h.head?.small) say(tr`Kleiner Kopf, nicht gelesen. Klick ergänzt ihn als Vorschlagsnote ${R.name(R.pitchOfHead(ed.now.ctx, h.head).pitch)}.`);
    else if (h.head) { const t = R.takeHead(ed.now.ctx, h.head); say(tr`Gedruckt, aber nicht gelesen. Klick ergänzt ${R.name(t.pitch)} auf Zählzeit ${beat(t.at)} (${valueText({ ...t.value, grace: false })}).`); } else say(describe(E.find(ed.reading, h.u)));
  }

  /** Neue Noten als Unterschied zweier Lesungen. */
  const added = (r) => { const old = new Set(E.allNotes(ed.reading).map((x) => x.n.u)); return new Set(E.allNotes(r).filter((x) => !old.has(x.n.u) && !E.isRest(x.n)).map((x) => x.n.u)); };
  /** Gelesene Note in derselben Spalte, die auf keinem Kopf sitzt: Sie gehört vermutlich zu diesem Kopf. */
  function mate(h) {
    if (h.small) return null;
    const { ctx } = ed.now, far = (x) => Math.abs(ctx.pos.get(x.n.u).y - h.y);
    const lost = E.allNotes(ed.reading).filter((x) => x.staff === h.staff + 1 && !E.isRest(x.n) && !x.n.grace && ['nohead', 'offstep'].includes(ctx.pos.get(x.n.u)?.check)), aside = (x) => Math.abs(ctx.pos.get(x.n.u).x - h.x);
    return lost.filter((x) => aside(x) < 1.3 * ctx.s).sort((a, b) => far(a) - far(b))[0]
      || lost.filter((x) => sameStep(x, h)).sort((a, b) => aside(a) - aside(b))[0] || null; // richtig gelesen, nur waagerecht daneben
  }
  const sameStep = (x, h) => E.stepOf(x.n.pitch, x.n.clef) === h.k;
  /** Gedruckten Kopf übernehmen: eine danebenliegende Note dorthin rücken, sonst eine neue setzen. */
  function take(h) {
    if (h.small) { addGrace(h); return; }
    const m = mate(h);
    if (m && sameStep(m, h)) { commit(E.mapNotes(ed.reading, new Set([m.n.u]), () => ({ x: h.x })), new Set([m.n.u])); return; }
    if (m) { commit(E.mapNotes(ed.reading, new Set([m.n.u]), () => ({ pitch: R.pitchOfHead(ed.now.ctx, h).pitch })), new Set([m.n.u])); return; }
    const r = R.takeHead(ed.now.ctx, h).reading;
    commit(r, added(r));
  }

  /** Kleinen gedruckten Kopf als Vorschlagsnote eintragen. */
  function addGrace(h) {
    const { ctx } = ed.now, { pitch, clef } = R.pitchOfHead(ctx, h), like = E.allNotes(ctx.reading).find((q) => q.n.grace);
    const r = sortGrace(E.placeAt(ctx.reading, h.staff + 1, R.onsetAt(ctx, h.staff + 1, h.x).at, { pitch, clef, grace: true, duration: like?.n.duration || '16th', dots: 0, tuplet: 0 }), ctx, h.x), fresh = added(r);
    for (const u of fresh) ed.spots.set(u, h.x);
    commit(r, fresh);
  }

  /** Stelle für eine neue Note: Zeile und Stufe aus der Höhe, Zählzeit aus den Nachbarn. */
  function spot(p) {
    const { ctx } = ed.now, ins = ed.insert, near = !ins.rest && !ins.grace && under(p).find((h) => h.head)?.head;
    const value = ins.value === 'auto' ? null : { duration: ins.value, dots: ins.dots, tuplet: 0 };
    if (near) { const t = R.takeHead(ctx, near, value); return { ...t, x: near.x, y: near.y }; }
    const st = ed.staves.map((s) => staffAt(s, p.x)), gap = (s) => Math.max(s.top - p.y, p.y - s.bottom, 0);
    const i = st.reduce((b, s, j) => (gap(s) < gap(st[b]) ? j : b), 0);
    const k = Math.round(stepAt(st[i], p.y)), y = st[i].top + stepOffset(k, st[i]);
    const { pitch, clef } = R.pitchOfHead(ctx, { staff: i, x: p.x, y, k }), o = R.onsetAt(ctx, i + 1, p.x);
    let v = value || (o.like ? { duration: o.like.duration, dots: o.like.dots, tuplet: o.like.tuplet } : { duration: 'quarter', dots: 0, tuplet: 0 });
    // In eine Gruppe gesetzte Noten gehören dazu
    if (value && o.like?.tuplet && o.like.duration === value.duration) v = { ...value, tuplet: o.like.tuplet };
    if (ins.grace) { const g = E.allNotes(ctx.reading).find((q) => q.n.grace); v = { duration: value?.duration || g?.n.duration || '16th', dots: 0, tuplet: 0 }; }
    const note = { pitch: ins.rest ? 'rest' : pitch, clef, grace: ins.grace, ...v };
    let reading = E.placeAt(ctx.reading, i + 1, o.at, note, o.full && !o.column && !ins.grace ? { insert: o.voice } : {});
    if (ins.grace) reading = sortGrace(reading, ctx, p.x);
    return { reading, pitch: note.pitch, value: { ...v, grace: ins.grace }, at: o.at, x: p.x, y, k, st: st[i] };
  }
  /** Mehrere Vorschlagsnoten vor derselben Note stehen in der Reihenfolge des Bilds. */
  function sortGrace(r, ctx, x) {
    const xOf = (g) => ctx.pos.get(g.notes[0].u)?.x ?? x;
    for (const s of r.staves) s.voices.forEach((v, i) => {
      const gs = E.groups(v), at = gs.findIndex((g) => g.grace && !ctx.pos.has(g.notes[0].u) && !E.find(ctx.reading, g.notes[0].u));
      if (at < 0) return;
      let a = at, b = at;
      while (gs[a - 1]?.grace) a--;
      while (gs[b + 1]?.grace) b++;
      s.voices[i] = [...gs.slice(0, a), ...gs.slice(a, b + 1).sort((p, q) => xOf(p) - xOf(q)), ...gs.slice(b + 1)].flatMap((g) => g.notes);
    });
    return r;
  }
  function place(p) {
    let q;
    try { q = spot(p); } catch (e) { toast(said(e), { error: true }); return; }
    const fresh = added(q.reading);
    if (ed.insert.grace && !engraved) for (const u of fresh) ed.spots.set(u, p.x);
    if (commit(q.reading, fresh)) { ghost(null); idle(); }
  }
  /** Hilfslinien für die Druckstelle k. */
  function ledgers(st, k, x) {
    const s = ed.view.s;
    let out = '';
    for (let i = k < 0 ? -2 : 10; k < 0 ? i >= k : i <= k; i += k < 0 ? -2 : 2) out += `<path class="ledger" d="M${x - s} ${st.top + stepOffset(i, st)}h${2 * s}"/>`;
    return out;
  }
  function ghost(p) {
    ed.ghost = null;
    if (ed.insert && p) try {
      const q = spot(p);
      ed.ghost = (q.st ? ledgers(q.st, q.k, q.x) : '') + head(q.x, q.y, 'ghost', q.value.grace ? 0.65 : 1);
      ed.say = tr`${R.name(q.pitch)} auf Zählzeit ${beat(q.at)}, ${valueText(q.value)}`;
    } catch { ed.ghost = null; }
    if (ed.insert) { idle(); draw(); }
  }

  // -------------------------------------------------------------------------------------------
  // Zeichnen

  const beat = (q) => ed.now.ctx.beat(q);
  function head(x, y, cls, f = 1, more = '') { const s = ed.view.s; return `<ellipse class="${cls}"${more} cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${(0.7 * s * f).toFixed(1)}" ry="${(0.52 * s * f).toFixed(1)}" transform="rotate(-20 ${x.toFixed(1)} ${y.toFixed(1)})"/>`; }
  const changedFrom = (r) => new Map(E.allNotes(r).map((x) => [x.n.u, print(x.n)]));

  /** Gelesene Noten über das Bild legen. In der Vorschau zählt der Unterschied zur jetzigen Lesung als „geändert“. */
  function draw() {
    const v = ed.preview || ed.now, { s, box, x0, x1, y0, y1, top, bottom } = ed.view, from = ed.preview ? ed.reading : ed.start, old = changedFrom(from), out = [], over = [], bows = [];
    const tieOf = new Map(E.allNotes(from).map((x) => [x.n.u, x.n.tie])), arc = (b, fresh) => { const d = curvePath(bowCurve(b, box, s)); return `<path class="halo" d="${d}"/><path class="${b.kind}${fresh ? ' new' : ''}" d="${d}"/>`; };
    out.push(`<rect class="beyond" x="${x0}" y="${y0}" width="${Math.max(0, box.x0 - x0 - 0.3 * s)}" height="${y1 - y0}"/><rect class="beyond" x="${box.x1 + 0.3 * s}" y="${y0}" width="${Math.max(0, x1 - box.x1)}" height="${y1 - y0}"/>`);
    for (const x of [box.x0, box.x1]) out.push(`<path class="edge" d="M${x} ${y0}V${top - 3 * s}M${x} ${bottom + 3 * s}V${y1}"/>`);
    for (const st of v.reading.staves) for (const voice of st.voices) {
      const gs = E.groups(voice).filter((g) => !g.grace);
      for (const n of voice) {
        const p = v.ctx.pos.get(n.u);
        if (!p) continue;
        const fresh = old.get(n.u) !== print(n), lit = ` data-u="${n.u}"`, wink = ed.flash?.has(n.u) ? ' flash' : '', on = !ed.preview && ed.sel.has(n.u);
        if (E.isRest(n)) {
          out.push(`<rect class="rest${n.hidden ? ' unseen' : ''}${fresh ? ' new' : ''}${wink}"${lit} x="${p.x - 0.8 * s}" y="${p.y - 1.4 * s}" width="${1.6 * s}" height="${2.8 * s}" rx="${0.4 * s}"/>`);
          if (on) over.push(`<rect class="sel" x="${p.x - 1.1 * s}" y="${p.y - 1.7 * s}" width="${2.2 * s}" height="${3.4 * s}" rx="${0.5 * s}"/>`);
          continue;
        }
        out.push(head(p.x, p.y, `hd${p.check === 'nohead' || p.check === 'offstep' ? ' bad' : fresh ? ' new' : p.check === 'weak' ? ' weak' : ''}${wink}`, n.grace ? 0.95 : 1.35, lit));
        if (on) over.push(`<circle class="sel" cx="${p.x}" cy="${p.y}" r="${(n.grace ? 0.95 : 1.2) * s}"/>`);
        const a = parsePitch(n.pitch), key = E.keyAlter(a.step, ed.fifths);
        const print1 = ed.preview ? undefined : ed.signs.get(n.u); // im Druck gilt ein anderes: das gedruckte in Orange
        if (!engraved && (print1 !== undefined || a.alter !== key)) over.push(`<text class="acc${print1 !== undefined ? ' diff' : fresh ? ' new' : ''}" x="${p.x + 0.65 * s}" y="${p.y - 0.55 * s}" font-size="${1.25 * s}">${ACC[print1 ?? a.alter]}</text>`);
        const i = gs.findIndex((g) => g.notes.includes(n)), chord = gs[i]?.notes || [n], held = chord.filter((m) => m.tie !== 'none').sort((a, b) => v.ctx.pos.get(a.u)?.y - v.ctx.pos.get(b.u)?.y);
        const up = held.length > 1 ? held.indexOf(n) < held.length / 2 : E.stepOf(n.pitch, n.clef) <= 4, mate = (g, t) => g?.notes.find((m) => m.pitch === n.pitch && (m.tie === t || m.tie === 'both'));
        const was = tieOf.get(n.u) || 'none', bow = (a, b, t) => bows.push(arc({ kind: 'tie', a, b, up }, was !== t && was !== 'both'));
        if (tied(n)) bow(p, v.ctx.pos.get(mate(gs[i + 1], 'stop')?.u) || null, 'start');
        // Das Ende eines Bogens aus dem vorigen Takt
        if ((n.tie === 'stop' || n.tie === 'both') && !mate(gs[i - 1], 'start')) bow(null, p, 'stop');
      }
    }
    // Was der Vorschlag wegnimmt, blinkt rot an seinem alten Platz
    if (ed.preview) {
      const kept = new Set(E.allNotes(v.reading).map((x) => x.n.u));
      for (const { n } of E.allNotes(ed.reading)) { const p = !kept.has(n.u) && !E.isRest(n) && ed.now.ctx.pos.get(n.u); if (p) out.push(head(p.x, p.y, 'hd gone', n.grace ? 0.95 : 1.35)); }
    }
    // Bindebögen: über alle Köpfe dazwischen hinweg, auf der Seite, auf der die Köpfe liegen
    const slurs = new Set((from.slurs || []).map(bowKey)), staffOf = new Map(E.allNotes(v.reading).map((x) => [x.n.u, x]));
    for (const sl of v.reading.slurs || []) {
      const a = v.ctx.pos.get(sl.from), b = v.ctx.pos.get(sl.to), rows = new Set([sl.from, sl.to].map((u) => staffOf.get(u)?.staff));
      if (!a && !b) continue;
      const between = [...staffOf.values()].filter((x) => rows.has(x.staff) && !E.isRest(x.n) && v.ctx.pos.has(x.n.u)).map((x) => ({ x: v.ctx.pos.get(x.n.u).x, y: v.ctx.pos.get(x.n.u).y, k: E.stepOf(x.n.pitch, x.n.clef) })).filter((o) => o.x > (a ? a.x - 1 : -Infinity) && o.x < (b ? b.x + 1 : Infinity));
      bows.push(arc({ kind: 'slur', a: a || null, b: b || null, up: between.reduce((sum, o) => sum + o.k - 4, 0) <= 0, over: between }, !slurs.has(bowKey(sl))));
    }
    out.push(...bows);
    // 8va-Klammern der Lesung, je zusammenhängendem Bereich; im frisch gesetzten Bild stehen sie schon
    if (!engraved) for (const st of v.reading.staves) {
      const row = E.allNotes(v.reading).filter((x) => x.staff === st.staff && !E.isRest(x.n) && v.ctx.pos.has(x.n.u)).map((x) => ({ ...v.ctx.pos.get(x.n.u), by: Math.sign(x.n.clef?.octaveChange || 0) })).sort((a, b) => a.x - b.x);
      for (let i = 0, j; i < row.length; i = j) {
        for (j = i + 1; j < row.length && row[j].by === row[i].by;) j++;
        const { by } = row[i], ys = row.slice(i, j).map((o) => o.y), xa = row[i].x, xb = row[j - 1].x + 0.9 * s;
        if (!by) continue;
        // Steht die Klammer im Druck, wird sie eingefärbt wie ein gelesener Kopf
        const d = v.ctx.dashes.find((o) => o.staff === st.staff && o.dir === by && o.x0 < xb && o.x1 > xa);
        if (d) { out.push(`<path class="ottava read" d="M${xa - 0.6 * s} ${d.y}H${xb}"/>`); continue; }
        const y = by > 0 ? Math.max(y0 + 1.1 * s, Math.min(...ys) - 1.9 * s) : Math.min(y1 - 0.5 * s, Math.max(...ys) + 2.1 * s);
        over.push(`<path class="ottava" d="M${xa + 1.4 * s} ${y}H${Math.max(xb, xa + 1.8 * s)}v${by * 0.7 * s}"/><text class="acc" x="${xa - 0.9 * s}" y="${y + 0.35 * s}" font-size="${1.1 * s}">${by > 0 ? '8va' : '8vb'}</text>`);
      }
    }
    if (!ed.preview) for (const h of ed.free) over.push(`<circle class="free${h === ed.hot || ed.blink ? ' hot' : ''}" cx="${h.x}" cy="${h.y}" r="${(h.small ? 0.65 : 0.95) * s}"/>`);
    ed.svg.innerHTML = out.join('') + over.join('') + (drag?.rect || '') + (ed.ghost || '');
    stage.classList.toggle('preview', !!ed.preview);
    page.classList.toggle('inserting', !!ed.insert);
  }

  /** Jede Stimme als Zeitachse: Jede Note so breit wie ihr Wert. Klick wählt aus, die rote Lücke füllt sich mit Pausen. */
  function strip() {
    const v = ed.preview || ed.now, { reading } = v, want = v.ctx.want, old = changedFrom(ed.preview ? ed.reading : ed.start);
    const total = Math.max(want, ...v.ctx.voices.map((x) => x.sum)), pct = (q) => `${((100 * q) / total).toFixed(3)}%`, [beats, type] = ed.timeSig;
    const marks = Array.from({ length: Math.ceil(beats) }, (_, i) => `<span style="left:${pct((i * 4) / type)}">${i + 1}</span>`).join('');
    const cell = (g, cls, style) => {
      const n = g[0], names = g.map((m) => R.name(m.pitch)).join(' '), c = [...cls, E.isRest(n) && 'rest', n.hidden && 'unseen', g.some((m) => old.get(m.u) !== print(m)) && 'new', !ed.preview && g.some((m) => ed.sel.has(m.u)) && 'on'].filter(Boolean).join(' ');
      return `<button type="button" tabindex="-1" class="${c}" data-cell="${g.map((m) => m.u).join(' ')}" style="${style}" title="${esc(`${names}, ${valueText(n)}${n.hidden ? `, ${tr('nicht gedruckt')}` : ''}`)}">${esc(names)}<small>${n.grace ? tr('klein') : FRAC[n.duration] + '.'.repeat(n.dots)}</small></button>`;
    };
    const row = (x, many) => {
      const cells = [], d = x.sum - want;
      // Eine Nebenstimme darf vor dem Taktende aufhören
      const side = v.ctx.voices.some((y) => y !== x && y.staff === x.staff && Math.abs(y.sum - want) < EPS), bad = d > EPS || (d < -EPS && !side);
      let on = 0, lead = 0; // Vorschlagsnoten stehen schmal am Anfang ihrer Note
      for (const g of E.groups(x.v)) {
        if (g.grace) { cells.push(cell(g.notes, ['grace'], `left:calc(${pct(on)} + ${28 * lead++}px)`)); continue; }
        const q = x.lone ? want : quarters(g.notes[0]);
        cells.push(cell(g.notes, [on + q > want + EPS && 'over'], `left:${pct(on)};width:${pct(q)}${lead ? `;padding-left:${28 * lead}px` : ''}`));
        on += q; lead = 0;
      }
      if (d < -EPS) cells.push(`<button type="button" tabindex="-1" class="gap${side ? ' calm' : ''}" data-gap="${x.staff}:${x.voice}" style="left:${pct(x.sum)};width:${pct(-d)}" title="${side ? tr('Diese Nebenstimme hört früher auf. Das ist erlaubt. Klick füllt mit Pausen auf.') : tr('Hier fehlt etwas. Klick füllt mit Pausen auf.')}">${side ? tr('frei') : tr('fehlt')}<small>${quarterText(-d)}</small></button>`);
      const t = tupletSpans(x.v).map((o) => `<i style="left:calc(${pct(o.from)} + 2px);width:calc(${pct(o.to - o.from)} - 4px)"><b>${o.tuplet}</b></i>`).join('');
      return `<button type="button" tabindex="-1" class="btn${bad ? ' bad' : ''}" data-row="${x.staff}:${x.voice}" title="${tr('Alle Noten dieser Stimme auswählen')}">${many ? tr`St. ${x.voice + 1}` : tr('alle')}${d > EPS ? ` +${quarterText(d)}` : ''}</button><div class="ed-cells">${cells.join('')}${t}${d > EPS ? `<u style="left:${pct(want)}" title="${tr('Taktende')}"></u>` : ''}</div>${many ? `<button type="button" tabindex="-1" class="btn" data-drop="${x.staff}:${x.voice}" title="${tr('Diese Stimme löschen')}" aria-label="${tr`Stimme ${x.voice + 1} in Zeile ${x.staff} löschen`}">${icon('close')}</button>` : '<span></span>'}`;
    };
    const box = $('#edStrip');
    box.classList.toggle('dense', v.ctx.voices.length > 4);
    if (ed.chord) ed.chord.moving = true; // Neuzeichnen nimmt dem Feld kurz den Fokus, das ist kein Verlassen
    box.innerHTML = `<div class="ed-beats">${marks}</div>${chordRow(v, total, pct)}${reading.staves.map((st) => {
      const mine = v.ctx.voices.filter((x) => x.staff === st.staff), many = mine.length > 1;
      return `<div class="ed-voices"><div class="ed-name" style="grid-row:span ${mine.length || 1}">${reading.staves.length > 1 ? tr`Zeile ${st.staff}` : tr('Takt')}${many ? `<button type="button" tabindex="-1" class="btn" data-merge="${st.staff}" title="${tr('Alle Noten dieser Zeile der Reihe nach in eine einzige Stimme legen')}">${tr('Zu einer Stimme')}</button>` : ''}</div>${mine.map((x) => row(x, many)).join('') || `<small class="ed-none">${tr('keine Noten gelesen')}</small>`}</div>`;
    }).join('')}`;
    if (ed.chord) { $('#edChordAt').replaceWith(ed.chord.input); ed.chord.input.style.left = pct(ed.chord.beat); ed.chord.input.focus({ preventScroll: true }); ed.chord.moving = false; }
    // Fällt eine Stimme weg, bleibt ihr Platz: Das Bild soll nicht unter dem Zeiger springen
    const low = $('.ed-under');
    low.style.minHeight = `${ed.low = Math.max(ed.low || 0, low.offsetHeight)}px`;
  }

  // Akkorde: eine eigene Zeile über den Stimmen. Antippen ändert einen, eine freie Stelle setzt einen neuen

  /** Stellen für neue Akkorde: jeder Einsatz und jede Zählzeit. */
  function chordBeats() {
    const { reading, ctx: { want } } = ed.now, [, type] = ed.timeSig, at = reading.staves.flatMap((s) => s.voices.flatMap((v) => onsets(v)));
    for (let b = 0; b < want - EPS; b += 4 / type) at.push(b);
    return at.filter((b) => b < want - EPS);
  }
  function chordRow(v, total, pct) {
    const { chords } = v.reading, old = new Map((ed.preview ? ed.reading : ed.start).chords?.map((c) => [c.beat.toFixed(3), c.name]));
    const chip = ({ beat: b, name }) => { const c = readChord(name), text = c ? chordName(c, { german: ed.german }) : name; return `<button type="button" tabindex="-1" class="btn${old.get(b.toFixed(3)) !== name ? ' new' : ''}" data-chord="${b}" style="left:${pct(b)}" title="${tr`Akkord auf Zählzeit ${beat(b)} ändern`}">${esc(text)}</button>`; };
    const empty = chords.length || ed.chord ? '' : `<small>${tr('Antippen setzt einen Akkord')}</small>`;
    return `<div class="ed-voices ed-chords"><div class="ed-name">${tr('Akkorde')}</div><span></span><div class="ed-cells" id="edChords" data-total="${total}" title="${tr('Auf eine freie Stelle tippen: dort einen Akkord eintragen')}">${chords.filter((c) => Math.abs(c.beat - (ed.chord?.beat ?? -1)) > EPS).map(chip).join('')}${empty}${ed.chord ? `<span id="edChordAt" style="left:${pct(ed.chord.beat)}"></span>` : ''}</div><span></span></div>`;
  }
  function editChord(b) {
    if (!chordDone()) return;
    const have = ed.reading.chords.find((c) => Math.abs(c.beat - b) < EPS), chord = have && readChord(have.name), input = document.createElement('input');
    Object.assign(input, { type: 'text', value: have ? (chord ? chordName(chord, { german: ed.german }) : have.name) : '', placeholder: 'Am7, F#/C#', autocomplete: 'off', spellcheck: false });
    input.setAttribute('aria-label', tr`Akkord auf Zählzeit ${beat(b)}`);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // Buchstaben und Entf gelten hier dem Text, nicht den Noten
      if (e.key === 'Enter') { e.preventDefault(); chordDone(); } else if (e.key === 'Escape') { ed.chord = null; strip(); dlg.focus({ preventScroll: true }); }
    });
    input.addEventListener('blur', () => { if (ed?.chord?.input === input && !ed.chord.moving) chordDone({ quiet: true }); });
    ed.chord = { beat: b, input };
    strip();
    input.select();
  }
  /** Eingabe abschließen; leer heißt entfernen. false: Das ist kein Akkord, das Feld bleibt offen. quiet: dann lieber den alten Stand behalten. */
  function chordDone({ quiet = false } = {}) {
    if (!ed.chord) return true;
    const { beat: b, input } = ed.chord, text = input.value.trim(), chord = text && readChord(text[0].toUpperCase() + text.slice(1), { german: ed.german || isGerman([text]) });
    if (text && !chord) {
      toast(tr`„${text}“ ist kein Akkordname, den Leggio kennt. Beispiele: Am7, F#m7b5, Bb/D, N.C.`, { error: true });
      if (quiet) { ed.chord = null; strip(); }
      return false;
    }
    ed.chord = null;
    const chords = ed.reading.chords.filter((c) => Math.abs(c.beat - b) >= EPS);
    if (chord) chords.push({ beat: b, name: nameOf(chord) });
    if (!commit({ ...ed.reading, chords: chords.sort((p, q) => p.beat - q.beat) })) strip();
    dlg.focus({ preventScroll: true });
    return true;
  }

  /** Zeile unter dem Bild: was von der Lesung noch nicht zum Druck passt. Antippen zeigt die Stellen. Sie gibt nie Entwarnung. */
  function openLine() {
    const { heads, lost, signs, length, order, none } = ed.points, chip = (k, cls, n, one, many, title) => (n ? `<button type="button" class="btn" data-open="${k}" title="${title}"><i class="${cls}"></i>${n} ${n === 1 ? one : many}</button>` : '');
    const all = length.length > 1 && R.sharedGap(ed.now.ctx); // allen Stimmen fehlt dasselbe: ein Fehler, nicht einer je Stimme
    $('#edOpen').innerHTML = (engraved && !length.length ? tr('Die Taktlänge geht auf.') : none ? !ed.fixes ? tr('Vergleiche mit dem Druck …') : ed.fixes.some((f) => f.sure || f.rank >= MIN_RANK) ? tr('Noch offen: siehe Vorschläge rechts.') : tr('Taktlänge, Einsätze, große Köpfe und Vorzeichen: keine Abweichung gefunden.') + (E.allNotes(ed.reading).some((x) => x.n.grace) ? ` <b>${tr('Vorschlagsnoten bitte selbst vergleichen.')}</b>` : '') : tr('Noch offen:')
      + chip('heads', 'free', heads.length, tr('Kopf nicht gelesen'), tr('Köpfe nicht gelesen'), tr('Gedruckt, aber ohne gelesene Note. Den Kopf im Bild anklicken ergänzt ihn'))
      + chip('lost', 'bad', lost.length, tr('Note ohne Kopf'), tr('Noten ohne Kopf'), tr('Gelesen, aber an dieser Stelle ist kein Kopf zu erkennen. Antippen wählt aus'))
      + chip('signs', 'sign', signs.length, tr('Vorzeichen anders'), tr('Vorzeichen anders'), tr('Am Kopf steht das gedruckte Vorzeichen in Orange. Antippen wählt aus'))
      + (all ? `<button type="button" class="btn" data-open="length" title="${tr('Alle Stimmen sind gleich viel zu kurz: Die Zeit fehlt an einer einzigen Stelle. Antippen wählt alles aus')}"><i class="len"></i>${tr`Dem Takt fehlt ${quarterText(all)}`}</button>` : chip('length', 'len', length.length, tr('Stimme falsch lang'), tr('Stimmen falsch lang'), tr('Zu kurz oder zu lang für die Taktart. Antippen wählt aus')))
      + (order && !engraved ? `<span title="${tr('Im Druck steht nacheinander, was hier gleichzeitig klingt, oder umgekehrt. Meist stimmt ein Notenwert oder eine Gruppe nicht')}"><i class="len"></i>${tr('Einsätze passen nicht zum Bild')}</span>` : ''))
      + (engraved ? '' : `<small>${tr('Nicht geprüft: Vorschlagsnoten, Bögen, Pausen')}</small>`);
  }
  function showOpen(k) {
    if (k === 'heads') { const me = ed; ed.blink = true; draw(); setTimeout(() => { if (ed === me) { ed.blink = false; draw(); } }, 1200); return; }
    ed.insert = null;
    ed.sel = new Set(k === 'length' ? ed.points.length.flatMap((l) => E.allNotes(ed.reading).filter((x) => x.staff === l.staff && x.voice === l.voice).map((x) => x.n.u)) : ed.points[k]);
    update(false);
  }

  function describe(x) {
    const n = x.n, on = onsets(ed.reading.staves.find((s) => s.staff === x.staff).voices[x.voice])[x.index];
    return [R.name(n.pitch), valueText(n), n.hidden && tr('nicht gedruckt'), tr`Zählzeit ${beat(on)}`, n.clef?.octaveChange && (n.clef.octaveChange > 0 ? '8va' : '8vb'), ed.signs.has(n.u) && tr`im Druck ${ACC[ed.signs.get(n.u)]}`].filter(Boolean).join(' · ');
  }
  function idle() {
    if (ed.insert) $('#edSel').innerHTML = `${tr('Neue Note')} <small>${esc(ed.ghost ? tr`Klick setzt ${ed.say}` : ed.sel.size ? tr`Eben gesetzt: ${chosen().map((x) => R.name(x.n.pitch)).join(', ')}. Vorzeichen und Höhe lassen sich gleich ändern` : ed.insert.rest ? tr('Ins Bild klicken, wo die Pause hin soll') : ed.insert.grace ? tr('Ins Bild klicken: kleine Note vor der nächsten') : tr('Ins Bild klicken. Über oder unter einer Note entsteht ein Akkordton, mit anderem Wert eine eigene Stimme'))}</small>`;
    else if (engraved) $('#edSel').innerHTML = `<small>${tr('Note anklicken. Hoch/runter ziehen: Tonhöhe. Doppelklick: alle gleichen Töne.')}</small>`;
    else $('#edSel').innerHTML = `<small>${tr('Kopf anklicken. Hoch/runter ziehen: Tonhöhe. Ausgewählt zur Seite ziehen: nur die Lage. Doppelklick: alle gleichen Töne.')}</small>`;
  }
  /** Werkzeugleiste: nur zeigen, was für Auswahl oder Modus gilt. */
  function tools() {
    const sel = chosen(), notes = sel.filter((x) => !E.isRest(x.n)), ins = ed.insert, any = !!sel.length && !ins, one = (f, list = sel) => { const s = new Set(list.map((x) => f(x.n))); return s.size === 1 ? [...s][0] : null; };
    const names = [...new Set(notes.map((x) => R.name(x.n.pitch)))];
    if (any) $('#edSel').innerHTML = sel.length === 1 ? esc(describe(sel[0])) : `${tr`${sel.length} ausgewählt`} <small>${esc(names.slice(0, 8).join(' · '))}${names.length > 8 ? ' …' : ''}</small>`;
    // Jedes Werkzeug behält seinen Platz und ist nur blass, wenn es nichts zu tun hat. Im Setzmodus gilt die zweite Zeile der eben gesetzten Note
    for (const b of dlg.querySelectorAll('#edTools1 .btn, #edTools2 .btn')) b.disabled = !sel.length && !(ins && b.closest('#edTools1'));
    for (const g of dlg.querySelectorAll('[data-for]')) g.hidden = (g.dataset.for === 'insert') !== !!ins;
    const wrong = sel.filter((x) => ed.signs.has(x.n.u)), as = dlg.querySelector('[data-ed="asPrinted"]');
    as.hidden = !wrong.length; as.textContent = tr`Wie gedruckt: ${[...new Set(wrong.map((x) => ACC[ed.signs.get(x.n.u)]))].join(' ')}`;
    const value = ins ? ins.value : one((n) => n.duration), tup = one((n) => n.tuplet), alt = one((n) => parsePitch(n.pitch).alter, notes);
    for (const b of dlg.querySelectorAll('[data-value]')) b.classList.toggle('active', b.dataset.value === value);
    for (const b of dlg.querySelectorAll('[data-tuplet]')) b.classList.toggle('active', tup !== null && Number(b.dataset.tuplet) === tup && tup > 0);
    for (const b of dlg.querySelectorAll('[data-alter]')) { b.classList.toggle('active', alt !== null && Number(b.dataset.alter) === alt); b.disabled = !notes.length; }
    for (const b of dlg.querySelectorAll('[data-ottava]')) { b.disabled = !notes.length; b.classList.toggle('active', !!notes.length && notes.every((x) => shifted(x.n, Number(b.dataset.ottava)))); }
    const on = { dot: ins ? !!ins.dots : any && sel.every((x) => x.n.dots), tie: !!notes.length && notes.every((x) => tied(x.n)), slur: !ins && !!notes.length && slursIn(ed.reading, ed.sel).length > 0, multi: ed.multi, grace: !ins && !!notes.length && notes.every((x) => x.n.grace), insert: !!ins, newGrace: !!ins?.grace, newRest: !!ins?.rest };
    for (const b of dlg.querySelectorAll('[data-ed]')) {
      const a = b.dataset.ed;
      if (!b.dataset.hear) b.classList.toggle('active', !!on[a]); // ob es gerade klingt, weiß studio.js
      if (a in on) b.setAttribute('aria-pressed', String(!!on[a]));
      if (a === 'undo' || a === 'redo') b.disabled = !ed[a].length;
      else if (a === 'before') b.disabled = !writes();
      else if (['up', 'down', 'octUp', 'octDown', 'tie', 'slur', 'grace'].includes(a)) b.disabled = !notes.length;
      else if (a === 'rest') b.textContent = !sel.length || notes.length ? tr('Zu Pause') : sel.every((x) => x.n.hidden) ? tr('Pause zeigen') : tr('Pause ausblenden');
    }
    const sign = one((n) => n.clef?.sign, notes), oct = one((n) => Math.sign(n.clef?.octaveChange || 0), notes);
    for (const b of dlg.querySelectorAll('[data-clef]')) b.classList.toggle('active', !!notes.length && (b.dataset.clef === sign || (oct !== null && Math.sign(Number(b.dataset.clef)) === oct)));
    dlg.querySelector('[data-ed="insert"]').innerHTML = ins ? tr('Fertig') : icon('plus') + tr('Note setzen');
    if (sel.length) {
      const staff = one0(sel.map((x) => x.staff)), count = staff ? ed.reading.staves.find((s) => s.staff === staff).voices.length : 0, voice = one0(sel.map((x) => x.voice));
      $('#edVoices').innerHTML = `<button class="btn" data-back title="${tr('Zurück zu den Werkzeugen')}" aria-label="${tr('Zurück')}">${icon('back')}</button>`
        + (staff ? Array.from({ length: count }, (_, i) => (i === voice ? '' : `<button class="btn" data-voice="${i}">${tr`In Stimme ${i + 1} legen`}</button>`)).join('') + `<button class="btn" data-voice="${count}">${tr('In eine neue Stimme legen')}</button>` : `<small>${tr('Für einen Stimmwechsel nur Noten einer Zeile auswählen.')}</small>`);
    }
    $('#edAccept').disabled = !writes();
    $('#edNext').innerHTML = (writes() ? tr('Übernehmen, weiter') : tr('Weiter')) + icon('next');
    page.classList.toggle('inserting', !!ins);
    if (!any) idle();
  }
  const one0 = (a) => (new Set(a).size === 1 ? a[0] : null);

  function update(changed = true) {
    if (changed) { const { ctx } = ed.now; const big = engraved ? [] : R.freeHeads(ctx); ed.free = engraved ? [] : [...big, ...R.freeSmall(ctx)]; ed.signs = engraved ? new Map() : signDiffs(ctx); ed.points = openPoints(ctx, big, ed.signs); ed.hot = null; ed.all = null; ed.fixes = null; openLine(); clearTimeout(ed.timer); const me = ed; if (!engraved) ed.timer = setTimeout(() => { if (ed === me) { ed.fixes = R.findRepairs(ed.now.facts); listFixes(); } }, 0); }
    draw(); strip(); tools();
  }

  // -------------------------------------------------------------------------------------------
  // Reparaturen

  function listFixes() {
    const all = ed.fixes, good = all.filter((f) => f.sure || f.rank >= MIN_RANK), shown = ed.more ? all : good.slice(0, Math.max(FIRST, good.filter((f) => f.sure).length)), sure = all.filter((f) => f.sure).length, hidden = all.length - shown.length;
    $('#edFixHint').textContent = shown.length ? tr('Aus dem Bild berechnet. Zeigen: Vorschau. Antippen: übernehmen.') : hidden ? tr('Nichts Deutliches gefunden.') : tr('Kein Vorschlag. Was noch offen ist, steht unter dem Bild.');
    openLine();
    side.innerHTML = (sure > 1 ? `<button type="button" class="btn primary" id="edAll" title="${tr`Genau die ${sure} Vorschläge, die mit „passt“ markiert sind`}">${tr`Die ${sure} passenden übernehmen`}</button>` : '')
      + shown.map((f) => `<button type="button" class="ed-fix${f.sure ? ' sure' : ''}" data-fix="${all.indexOf(f)}">${esc(f.title)}<small><em>${f.sure ? tr('passt') : tr('unsicher')}</em> · ${esc(f.why)}</small></button>`).join('')
      + (hidden ? `<button type="button" class="btn quiet ed-more" data-more>${tr`${hidden} schwächere zeigen`}</button>` : '');
  }
  const settled = (f) => (f.done ||= R.settle(f, factsOf));
  function preview(f) {
    if (ed.shown === f) return;
    try { ed.preview = f.view ||= look(settled(f)); ed.shown = f; draw(); strip(); } catch (e) { endPreview(); }
  }
  function endPreview() { if (ed?.preview) { ed.preview = null; ed.shown = null; draw(); strip(); } }
  /** Alle angezeigten sicheren zusammen, als ein Vorschlag mit eigener Vorschau und ein Schritt für „Rückgängig“. */
  function sureOnes() {
    return (ed.all ||= { done: applyShown(ed.reading, ed.fixes.filter((f) => f.sure), (r) => R.findRepairs(factsOf(r)), (f) => R.settle(f, factsOf)) });
  }
  const fixAt = (e) => { if (ed?.fixes && e.target.closest?.('#edAll')) return sureOnes(); const b = e.target.closest?.('[data-fix]'); return b && ed?.fixes?.[Number(b.dataset.fix)]; };
  // Nach dem Antippen rückt der nächste Vorschlag unter den stehenden Zeiger. Erst Bewegung zeigt ihn, sonst sähe man das Ergebnis nicht
  let still = null;
  const point = (e) => {
    if (!ed || e.pointerType === 'touch' || (still && Math.hypot(e.clientX - still.x, e.clientY - still.y) < 4)) return;
    still = null;
    const f = fixAt(e);
    if (f) preview(f); else endPreview();
  };
  side.addEventListener('pointerover', point);
  side.addEventListener('pointermove', point);
  side.addEventListener('pointerleave', endPreview);
  side.addEventListener('focusin', (e) => { const f = ed && fixAt(e); if (f) preview(f); });
  side.addEventListener('focusout', endPreview);
  side.addEventListener('click', (e) => {
    if (!ed || e.detail > 1) return; // Doppelklick soll nicht auch den nächsten Vorschlag nehmen
    const f = fixAt(e);
    still = { x: e.clientX, y: e.clientY };
    if (f) { const was = ed.reading; if (commit(settled(f), new Set())) flash(was); }
    else if (e.target.closest('[data-more]')) { ed.more = true; listFixes(); }
  });

  // -------------------------------------------------------------------------------------------
  // Knöpfe und Tasten

  function closeMenus(except = null) { for (const b of dlg.querySelectorAll('[data-menu]')) if (b !== except) { b.nextElementSibling.hidden = true; b.setAttribute('aria-expanded', 'false'); } }
  // Mit der Maus gedrückte Knöpfe nehmen den Fokus nicht: So bleiben Eingabetaste und Pfeile beim Takt
  dlg.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  dlg.addEventListener('click', (e) => {
    if (!ed) return;
    if (ed.chord) { if (e.target === ed.chord.input || !chordDone()) return; if (e.target.closest('#edChords')) return; }
    const b = e.target.closest('button'), lane = !b && e.target.closest('#edChords');
    if (lane) {
      const r = lane.getBoundingClientRect(), want = ((e.clientX - r.left) / r.width) * Number(lane.dataset.total);
      editChord(chordBeats().reduce((p, q) => (Math.abs(q - want) < Math.abs(p - want) ? q : p), 0));
      return;
    }
    if (!b) { closeMenus(); return; }
    const d = b.dataset;
    if ('menu' in d) { const p = b.nextElementSibling; closeMenus(b); p.hidden = !p.hidden; b.setAttribute('aria-expanded', String(!p.hidden)); return; }
    closeMenus();
    const at2 = (t) => t.split(':').map(Number);
    if ('back' in d) return;
    if (d.open) { showOpen(d.open); return; }
    if (d.chord) { editChord(Number(d.chord)); return; }
    if ('close' in d) cancel();
    else if (d.ed) actions[d.ed]();
    else if (d.value) setValue(d.value);
    else if (d.tuplet) change((r, s) => E.setTupletAcross(r, s, Number(d.tuplet), xOf, 0.95 * ed.view.s, ed.now.ctx.want));
    else if (d.alter) change((r, s) => E.setAlter(r, s, Number(d.alter)));
    else if (d.clef) readAs(d.clef);
    else if (d.ottava) ottava(Number(d.ottava));
    else if (d.voice) voiceAct(d.voice);
    else if (d.gap) { const [s, v] = at2(d.gap); commit(E.fillVoice(ed.reading, s, v, ed.now.ctx.want)); }
    else if (d.merge) { ed.insert = null; const st = Number(d.merge), r = E.mergeVoices(ed.reading, st, xOf, 0.95 * ed.view.s, ed.now.ctx.want); commit(r, new Set(E.allNotes(r).filter((x) => x.staff === st && !E.isRest(x.n) && !x.n.grace).map((x) => x.n.u))); }
    else if (d.drop) { const [s, v] = at2(d.drop); commit(E.removeVoice(ed.reading, s, v)); }
    else if (d.row) { const [s, v] = at2(d.row); ed.insert = null; pick(E.allNotes(ed.reading).filter((x) => x.staff === s && x.voice === v).map((x) => x.n.u), e); }
    else if (d.cell) { ed.insert = null; pick(d.cell.split(' '), e); }
  });
  function pick(us, e) {
    if (e.shiftKey || e.ctrlKey || e.metaKey || ed.multi) { const all = us.every((u) => ed.sel.has(u)); ed.sel = new Set(ed.sel); for (const u of us) if (all) ed.sel.delete(u); else ed.sel.add(u); } else ed.sel = new Set(us);
    update(false);
  }
  $('#edAccept').onclick = () => accept();
  $('#edNext').onclick = () => accept(true);
  // Der Längenstreifen rollt auch, wenn der Zeiger über dem Bild steht
  stage.addEventListener('wheel', (e) => { $('#edStrip').scrollTop += e.deltaY; }, { passive: true });

  function walk(dir, extend) {
    const all = E.allNotes(ed.reading), idx = all.map((x, i) => (ed.sel.has(x.n.u) ? i : -1)).filter((i) => i >= 0);
    const from = idx.length ? (dir > 0 ? idx[idx.length - 1] : idx[0]) : dir > 0 ? ed.caret : ed.caret < 0 ? all.length : ed.caret + 1, to = all[Math.max(0, Math.min(all.length - 1, from + dir))];
    ed.insert = null; ed.sel = new Set([...(extend ? ed.sel : []), to.n.u]); ed.caret = -1;
    update(false);
  }
  window.addEventListener('keydown', (e) => {
    if (!ed) return;
    if (e.key === 'Tab') { // Der Fokus bleibt im Fenster
      const all = [...dlg.querySelectorAll('button:not([disabled]):not([tabindex="-1"])')].filter((b) => b.offsetParent), i = all.indexOf(document.activeElement);
      if (e.shiftKey ? i <= 0 : i === all.length - 1) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0]?.focus(); }
      return;
    }
    const mod = e.ctrlKey || e.metaKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && k === 'z') { e.preventDefault(); actions[e.shiftKey ? 'redo' : 'undo'](); return; }
    if (mod && k === 'y') { e.preventDefault(); actions.redo(); return; }
    if (mod && k === 'a') { e.preventDefault(); ed.insert = null; ed.sel = new Set(E.allNotes(ed.reading).filter((x) => !E.isRest(x.n)).map((x) => x.n.u)); update(false); return; }
    if (mod || e.altKey) return;
    if ((k === 'Enter' || k === ' ') && e.target.closest?.('button')) return;
    const act = { ArrowUp: e.shiftKey ? 'octUp' : 'up', ArrowDown: e.shiftKey ? 'octDown' : 'down', '.': 'dot', 0: 'rest', Delete: 'delete', Backspace: 'delete', t: 'tie', s: 'slur', n: 'insert' }[k];
    if (E.DURATIONS_BY_KEY[k]) setValue(E.DURATIONS_BY_KEY[k]);
    else if (act) actions[act]();
    else if (k === 'ArrowLeft' || k === 'ArrowRight') walk(k === 'ArrowLeft' ? -1 : 1, e.shiftKey);
    else if (k === ' ') listen();
    else if (k === 'Enter') accept(e.shiftKey);
    else if (k === 'Escape') { if (drag) stopDrag(); else if (dlg.querySelector('.ed-pop:not([hidden])')) closeMenus(); else if (ed.insert) actions.insert(); else if (ed.multi) actions.multi(); else if (ed.sel.size) { ed.sel = new Set(); update(false); } else cancel(); }
    else return;
    e.preventDefault();
  });

  return { open, get isOpen() { return !!ed; } };
}
