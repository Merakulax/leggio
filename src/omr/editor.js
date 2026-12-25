/**
 * Leggio – Fenster „Takt bearbeiten“. Links der gedruckte Takt, darüber die gelesenen Noten als durchsichtige
 * Köpfe; rechts Reparaturen, die der Rechner aus dem Bild ableitet (repairs.js). Zeigen heißt Vorschau im Bild,
 * Antippen übernimmt. Alles andere geht von Hand: Noten auswählen (Klick, Rahmen, Umschalt), dann ein Werkzeug.
 *
 * Hier stehen nur Anzeige und Bedienung. Gerechnet wird in readingedit.js und repairs.js, geschrieben erst mit
 * „Übernehmen“. Aus studio.js kommen
 *   begin(mi, reading) → { reading, marks, canvas, view: {x0, y0, x1, y1, box, s, top, bottom}, staves }
 *   render(mi, reading, marks) → { pm, measure, facts }; wirft mit deutscher Meldung, wenn es nicht geht
 */

import * as E from './readingedit.js';
import * as R from './repairs.js';
import { onsets, parsePitch, quarters } from './correct.js';
import { tupletSpans } from './rhythmstrip.js';
import { staffAt } from './staffdetect.js';
import { quarterText } from '../score/rhythmcheck.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EPS = 1e-6;
const SHORT = { whole: 'Ganze', half: 'Halbe', quarter: 'Viertel', eighth: 'Achtel', '16th': '16tel', '32nd': '32tel', '64th': '64tel' };
const FRAC = { whole: '1/1', half: '1/2', quarter: '1/4', eighth: '1/8', '16th': '1/16', '32nd': '1/32', '64th': '1/64' };
const ACC = { '-2': '♭♭', '-1': '♭', 0: '♮', 1: '♯', 2: '×' };
const TUPLET = { 3: 'Triole', 5: 'Quintole', 6: 'Sextole', 7: 'Septole' };
const FIRST = 6, MIN_RANK = 50; // so viele Vorschläge zeigt die Liste gleich; schwächer belegte erst auf Wunsch
const valueText = (n) => `${SHORT[n.duration]}${n.dots ? ' punktiert' : ''}${n.grace ? ', Vorschlag' : n.tuplet ? `, ${TUPLET[n.tuplet] || `${n.tuplet}er-Gruppe`}` : ''}`;
const print = (n) => [n.pitch, n.duration, n.dots, n.grace, n.tuplet, n.tie, n.clef?.sign, n.clef?.octaveChange || 0].join('|');
const plain = (r) => JSON.stringify(r.staves.map((s) => s.voices.map((v) => v.map((n) => `${print(n)}|${n.chord}`))));

export function createEditor({ begin, render, onAccept, toast }) {
  const dlg = $('#dlgEdit'), stage = $('#edStage'), page = $('#edPage'), side = $('#edFixes');
  let ed = null;

  // -------------------------------------------------------------------------------------------
  // Öffnen und Schließen

  function open(o) {
    let start;
    try { start = begin(o.mi, structuredClone(o.reading)); } catch (e) { toast(e.message, { error: true }); return; }
    ed = { ...o, ...start, start: start.reading, sel: new Set(), undo: [], redo: [], multi: false, insert: null, more: false, caret: -1, spots: new Map() };
    $('#edTitle').textContent = `Takt ${o.number} bearbeiten`;
    $('#edHint').textContent = o.fromProposal ? 'Ausgangspunkt ist Claudes Vorschlag' : '';
    ed.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const { x0, y0, x1, y1 } = ed.view;
    ed.svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
    page.replaceChildren(ed.canvas, ed.svg);
    dlg.hidden = false;
    try { ed.now = look(ed.reading); } catch (e) { toast(e.message, { error: true }); close(); return; }
    update();
    fit();
    dlg.focus({ preventScroll: true });
  }
  function close() { clearTimeout(ed?.timer); ed = null; dlg.hidden = true; page.replaceChildren(); side.replaceChildren(); }
  const dirty = () => plain(ed.reading) !== plain(ed.start);
  function cancel() {
    if (dirty() && !window.confirm('Änderungen an diesem Takt verwerfen?')) return;
    close();
  }
  function accept() {
    if (!ed || $('#edAccept').disabled) return;
    if (onAccept({ mi: ed.mi, reading: ed.reading, fromProposal: ed.fromProposal, changed: dirty() }) !== false) close();
  }
  function fit() {
    if (!ed) return;
    const { x0, y0, x1, y1 } = ed.view, k = Math.min((stage.clientWidth - 16) / (x1 - x0), (stage.clientHeight - 8) / (y1 - y0), 2.4);
    page.style.width = `${(x1 - x0) * k}px`; page.style.height = `${(y1 - y0) * k}px`;
    ed.scale = k;
  }
  new ResizeObserver(fit).observe(stage);

  /** Lesung legen und mit dem Bild zusammenbringen. */
  function factsOf(reading) {
    const { facts } = render(ed.mi, reading, ed.marks);
    // Von Hand gesetzte Vorschlagsnoten stehen, wo geklickt wurde, nicht wo die Seitenlage sie vermutet
    for (const [u, x] of ed.spots) { const p = facts.pos.get(u); if (p) facts.pos.set(u, { ...p, x, small: true }); }
    return facts;
  }
  function look(reading) { const facts = factsOf(reading); return { reading, facts, ctx: R.makeContext(facts) }; }

  // -------------------------------------------------------------------------------------------
  // Ändern

  /** Neue Lesung übernehmen, als ein Schritt. Lässt sie sich nicht schreiben, bleibt alles, wie es war. */
  function commit(reading, sel = ed.sel) {
    endPreview();
    if (plain(reading) === plain(ed.reading)) { ed.sel = alive(sel, ed.reading); update(false); return false; }
    let now;
    try { now = look(reading); } catch (e) { toast(`Das geht hier nicht: ${e.message}`, { error: true }); return false; }
    ed.undo.push({ now: ed.now, sel: ed.sel }); ed.redo = [];
    show(now, alive(sel, reading));
    return true;
  }
  const alive = (sel, reading) => { const all = new Set(E.allNotes(reading).map((x) => x.n.u)); return new Set([...sel].filter((u) => all.has(u))); };
  function show(now, sel) { ed.now = now; ed.reading = now.reading; ed.sel = sel; update(); }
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
    dot: () => { if (ed.insert) { ed.insert.dots = ed.insert.dots ? 0 : 1; if (ed.insert.value === 'auto') ed.insert.value = 'quarter'; tools(); } else { const on = chosen().every((x) => x.n.dots); change((r, s) => E.setValues(r, s, { dots: on ? 0 : 1 })); } },
    tie: () => { const on = tones().every((x) => tied(x.n)); change((r, s) => E.setTies(r, s, !on)); },
    rest: () => { if (tones().length) commit(E.removeNotes(ed.reading, whole(), true)); },
    delete: () => { if (!ed.sel.size) return; ed.caret = E.allNotes(ed.reading).findIndex((x) => ed.sel.has(x.n.u)) - 1; change((r, s) => E.removeNotes(r, s)); },
    multi: () => { ed.multi = !ed.multi; if (ed.multi) ed.insert = null; tools(); },
    insert: () => { ed.insert = ed.insert ? null : { value: 'auto', dots: 0, grace: false, rest: false }; if (ed.insert) { ed.multi = false; ed.sel = new Set(); } ghost(null); update(false); },
    newGrace: () => { ed.insert.grace = !ed.insert.grace; ed.insert.rest = false; tools(); },
    newRest: () => { ed.insert.rest = !ed.insert.rest; ed.insert.grace = false; tools(); },
  };
  function setValue(d) {
    if (ed.insert) { ed.insert.value = d; tools(); } else if (d !== 'auto') change((r, s) => E.setValues(r, s, { duration: d, dots: 0 }));
  }
  function readAs(how) {
    if (!ed.sel.size) return;
    if (how === 'G' || how === 'F') change((r, s) => E.readWithClef(r, s, (n) => ({ ...(how === 'G' ? E.TREBLE : E.BASS), octaveChange: n.clef?.octaveChange || 0 }), ed.fifths));
    else change((r, s) => E.setOttava(r, s, Math.sign(Number(how)), ed.fifths));
  }
  /** Auswahl in eine andere Stimme, als Vorschlag oder zurück. */
  function voiceAct(what) {
    if (what === 'grace' || what === 'normal') change((r, s) => E.setGrace(r, s, what === 'grace'));
    else change((r, s) => E.toVoice(r, s, Number(what)));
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
    drag = { from: at(e), cx: e.clientX, cy: e.clientY, add: e.shiftKey || e.ctrlKey || e.metaKey || ed.multi, base: new Set(ed.sel), box: false };
    page.setPointerCapture(e.pointerId);
  });
  page.addEventListener('pointermove', (e) => {
    if (!ed) return;
    const p = at(e);
    if (!drag) { hover(p); return; }
    if (ed.insert) { ghost(p); return; }
    if (!drag.box && Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 5) return;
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
  page.addEventListener('pointercancel', () => { drag = null; if (ed) update(false); });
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
    page.classList.toggle('hit', !!h);
    const hot = h?.head || null;
    if (hot !== ed.hot) { ed.hot = hot; draw(); }
    if (ed.sel.size) return;
    if (!h) { idle(); return; }
    const m = h.head && mate(h.head);
    if (m) $('#edIdle').textContent = `Klick rückt ${R.name(m.n.pitch)} auf diesen Kopf (${R.name(R.pitchOfHead(ed.now.ctx, h.head).pitch)}).`;
    else if (h.head) { const t = R.takeHead(ed.now.ctx, h.head); $('#edIdle').textContent = `Gedruckt, aber nicht gelesen. Klick ergänzt ${R.name(t.pitch)} auf Zählzeit ${beat(t.at)} (${valueText({ ...t.value, grace: false })}).`; } else $('#edIdle').textContent = describe(E.find(ed.reading, h.u));
  }

  /** Neue Noten als Unterschied zweier Lesungen. */
  const added = (r) => { const old = new Set(E.allNotes(ed.reading).map((x) => x.n.u)); return new Set(E.allNotes(r).filter((x) => !old.has(x.n.u) && !E.isRest(x.n)).map((x) => x.n.u)); };
  /** Gelesene Note in derselben Spalte, die auf keinem Kopf sitzt: Sie gehört vermutlich zu diesem Kopf. */
  function mate(h) {
    const { ctx } = ed.now, far = (x) => Math.abs(ctx.pos.get(x.n.u).y - h.y);
    return E.allNotes(ed.reading).filter((x) => x.staff === h.staff + 1 && !E.isRest(x.n) && !x.n.grace && ['nohead', 'offstep'].includes(ctx.pos.get(x.n.u)?.check) && Math.abs(ctx.pos.get(x.n.u).x - h.x) < 1.3 * ctx.s).sort((a, b) => far(a) - far(b))[0] || null;
  }
  /** Gedruckten Kopf übernehmen: eine danebenliegende Note dorthin rücken, sonst eine neue setzen. */
  function take(h) {
    const m = mate(h);
    if (m) { commit(E.mapNotes(ed.reading, new Set([m.n.u]), () => ({ pitch: R.pitchOfHead(ed.now.ctx, h).pitch })), new Set([m.n.u])); return; }
    const r = R.takeHead(ed.now.ctx, h).reading;
    commit(r, added(r));
  }

  /** Stelle für eine neue Note: Zeile und Stufe aus der Höhe, Zählzeit aus den Nachbarn. */
  function spot(p) {
    const { ctx } = ed.now, ins = ed.insert, near = !ins.rest && !ins.grace && under(p).find((h) => h.head)?.head;
    const value = ins.value === 'auto' ? null : { duration: ins.value, dots: ins.dots, tuplet: 0 };
    if (near) { const t = R.takeHead(ctx, near, value); return { ...t, x: near.x, y: near.y }; }
    const st = ed.staves.map((s) => staffAt(s, p.x)), gap = (s) => Math.max(s.top - p.y, p.y - s.bottom, 0);
    const i = st.reduce((b, s, j) => (gap(s) < gap(st[b]) ? j : b), 0), half = (st[i].bottom - st[i].top) / 8;
    const k = Math.round((p.y - st[i].top) / half), y = st[i].top + k * half;
    const { pitch, clef } = R.pitchOfHead(ctx, { staff: i, x: p.x, y, k }), o = R.onsetAt(ctx, i + 1, p.x);
    let v = value || (o.like ? { duration: o.like.duration, dots: o.like.dots, tuplet: o.like.tuplet } : { duration: 'quarter', dots: 0, tuplet: 0 });
    // In eine Gruppe gesetzte Noten gehören dazu
    if (value && o.like?.tuplet && o.like.duration === value.duration) v = { ...value, tuplet: o.like.tuplet };
    if (ins.grace) { const g = E.allNotes(ctx.reading).find((q) => q.n.grace); v = { duration: value?.duration || g?.n.duration || '16th', dots: 0, tuplet: 0 }; }
    const note = { pitch: ins.rest ? 'rest' : pitch, clef, grace: ins.grace, ...v };
    let reading = E.placeAt(ctx.reading, i + 1, o.at, note, o.full && !o.column && !ins.grace ? { insert: o.voice } : {});
    if (ins.grace) reading = sortGrace(reading, ctx, p.x);
    return { reading, pitch: note.pitch, value: { ...v, grace: ins.grace }, at: o.at, x: p.x, y, k, st: st[i], half };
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
    try { q = spot(p); } catch (e) { toast(e.message, { error: true }); return; }
    const fresh = added(q.reading);
    if (ed.insert.grace) for (const u of fresh) ed.spots.set(u, p.x);
    if (commit(q.reading, fresh)) { ghost(null); idle(); }
  }
  function ghost(p) {
    ed.ghost = null;
    if (ed.insert && p) try {
      const q = spot(p), s = ed.view.s;
      let lines = '';
      if (q.st) for (let k = q.k < 0 ? -2 : 10; q.k < 0 ? k >= q.k : k <= q.k; k += q.k < 0 ? -2 : 2) { const y = q.st.top + k * q.half; lines += `<path class="ledger" d="M${q.x - s} ${y}h${2 * s}"/>`; }
      ed.ghost = lines + head(q.x, q.y, 'ghost', q.value.grace ? 0.65 : 1);
      ed.say = `${R.name(q.pitch)} auf Zählzeit ${beat(q.at)}, ${valueText(q.value)}`;
    } catch { ed.ghost = null; }
    if (ed.insert) { idle(); draw(); }
  }

  // -------------------------------------------------------------------------------------------
  // Zeichnen

  const beat = (q) => ed.now.ctx.beat(q);
  function head(x, y, cls, f = 1) { const s = ed.view.s; return `<ellipse class="${cls}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${(0.7 * s * f).toFixed(1)}" ry="${(0.52 * s * f).toFixed(1)}" transform="rotate(-20 ${x.toFixed(1)} ${y.toFixed(1)})"/>`; }
  const changedFrom = (r) => new Map(E.allNotes(r).map((x) => [x.n.u, print(x.n)]));

  /** Gelesene Noten über das Bild legen. In der Vorschau zählt der Unterschied zur jetzigen Lesung als „geändert“. */
  function draw() {
    const v = ed.preview || ed.now, { s, box, x0, x1, y0, y1, top, bottom } = ed.view, old = changedFrom(ed.preview ? ed.reading : ed.start), out = [], over = [];
    out.push(`<rect class="beyond" x="${x0}" y="${y0}" width="${Math.max(0, box.x0 - x0 - 0.3 * s)}" height="${y1 - y0}"/><rect class="beyond" x="${box.x1 + 0.3 * s}" y="${y0}" width="${Math.max(0, x1 - box.x1)}" height="${y1 - y0}"/>`);
    for (const x of [box.x0, box.x1]) out.push(`<path class="edge" d="M${x} ${y0}V${top - 3 * s}M${x} ${bottom + 3 * s}V${y1}"/>`);
    for (const st of v.reading.staves) for (const voice of st.voices) {
      const gs = E.groups(voice).filter((g) => !g.grace);
      for (const n of voice) {
        const p = v.ctx.pos.get(n.u);
        if (!p) continue;
        const fresh = old.get(n.u) !== print(n), on = !ed.preview && ed.sel.has(n.u);
        if (E.isRest(n)) {
          out.push(`<rect class="rest${fresh ? ' new' : ''}" x="${p.x - 0.8 * s}" y="${p.y - 1.4 * s}" width="${1.6 * s}" height="${2.8 * s}" rx="${0.4 * s}"/>`);
          if (on) over.push(`<rect class="sel" x="${p.x - 1.1 * s}" y="${p.y - 1.7 * s}" width="${2.2 * s}" height="${3.4 * s}" rx="${0.5 * s}"/>`);
          continue;
        }
        out.push(head(p.x, p.y, `hd${p.check === 'nohead' || p.check === 'offstep' ? ' bad' : fresh ? ' new' : p.check === 'weak' ? ' weak' : ''}`, n.grace ? 0.95 : 1.35));
        if (on) over.push(`<circle class="sel" cx="${p.x}" cy="${p.y}" r="${(n.grace ? 0.95 : 1.2) * s}"/>`);
        const a = parsePitch(n.pitch), key = E.keyAlter(a.step, ed.fifths);
        if (a.alter !== key) over.push(`<text class="acc${fresh ? ' new' : ''}" x="${p.x + 0.65 * s}" y="${p.y - 0.55 * s}" font-size="${1.25 * s}">${ACC[a.alter]}</text>`);
        if (tied(n)) {
          const i = gs.findIndex((g) => g.notes.includes(n)), q = v.ctx.pos.get(gs[i + 1]?.notes.find((m) => m.pitch === n.pitch)?.u), xb = q ? q.x : box.x1 + s, dir = E.stepOf(n.pitch, n.clef) > 4 ? 1 : -1;
          out.push(`<path class="tie${fresh ? ' new' : ''}" d="M${p.x + 0.5 * s} ${p.y + dir * 0.8 * s}Q${(p.x + xb) / 2} ${p.y + dir * 2 * s} ${xb - 0.5 * s} ${p.y + dir * 0.8 * s}"/>`);
        }
      }
    }
    if (!ed.preview) for (const h of ed.free) over.push(`<circle class="free${h === ed.hot ? ' hot' : ''}" cx="${h.x}" cy="${h.y}" r="${0.95 * s}"/>`);
    ed.svg.innerHTML = out.join('') + over.join('') + (drag?.rect || '') + (ed.ghost || '');
    stage.classList.toggle('preview', !!ed.preview);
    page.classList.toggle('inserting', !!ed.insert);
  }

  /** Jede Stimme als Zeitachse: Jede Note so breit wie ihr Wert. Klick wählt aus, die rote Lücke füllt sich mit Pausen. */
  function strip() {
    const v = ed.preview || ed.now, { reading } = v, want = v.ctx.want, old = changedFrom(ed.preview ? ed.reading : ed.start), rows = [];
    const total = Math.max(want, ...v.ctx.voices.map((x) => x.sum)), pct = (q) => `${((100 * q) / total).toFixed(3)}%`, [beats, type] = ed.timeSig;
    const marks = Array.from({ length: beats }, (_, i) => `<span style="left:${pct((i * 4) / type)}">${i + 1}</span>`).join('');
    for (const x of v.ctx.voices) {
      const st = reading.staves.find((s) => s.staff === x.staff), on = onsets(x.v), cells = [], d = x.sum - want;
      // Eine Nebenstimme darf vor dem Taktende aufhören
      const side = v.ctx.voices.some((y) => y !== x && y.staff === x.staff && Math.abs(y.sum - want) < EPS), bad = d > EPS || (d < -EPS && !side);
      x.v.forEach((n, i) => {
        if (n.chord || n.grace) return;
        const g = [n]; for (let j = i + 1; x.v[j]?.chord; j++) g.push(x.v[j]);
        const q = x.lone ? want : quarters(n), cls = [E.isRest(n) && 'rest', g.some((m) => old.get(m.u) !== print(m)) && 'new', on[i] + q > want + EPS && 'over', !ed.preview && g.some((m) => ed.sel.has(m.u)) && 'on'].filter(Boolean).join(' ');
        const names = g.map((m) => R.name(m.pitch)).join(' ');
        cells.push(`<button type="button" tabindex="-1" class="${cls}" data-cell="${g.map((m) => m.u).join(' ')}" style="left:${pct(on[i])};width:${pct(q)}" title="${esc(`${names}, ${valueText(n)}`)}">${esc(names)}<small>${FRAC[n.duration]}${n.dots ? '.' : ''}</small></button>`);
      });
      if (d < -EPS) cells.push(`<button type="button" tabindex="-1" class="gap${side ? ' calm' : ''}" data-gap="${x.staff}:${x.voice}" style="left:${pct(x.sum)};width:${pct(-d)}" title="${side ? 'Diese Nebenstimme hört früher auf. Das ist erlaubt.' : 'Hier fehlt etwas.'} Klick füllt mit Pausen auf.">${side ? 'frei' : 'fehlt'} ${quarterText(-d)}<small>mit Pause füllen</small></button>`);
      const t = tupletSpans(x.v).map((o) => `<i style="left:calc(${pct(o.from)} + 2px);width:calc(${pct(o.to - o.from)} - 4px)"><b>${o.tuplet}</b></i>`).join('');
      const label = `${ed.now.ctx.reading.staves.length > 1 ? `Zeile ${x.staff}` : 'Takt'}${st.voices.length > 1 ? `, St. ${x.voice + 1}` : ''}`;
      rows.push(`<div class="ed-row"><button type="button" tabindex="-1" class="btn${bad ? ' bad' : ''}" data-row="${x.staff}:${x.voice}" title="Alle Noten dieser Stimme auswählen">${label}${d > EPS ? `: +${quarterText(d)}` : ''}</button><div class="ed-cells">${cells.join('')}${t}${d > EPS ? `<u style="left:${pct(want)}" title="Taktende"></u>` : ''}</div>${st.voices.length > 1 ? `<button type="button" tabindex="-1" class="btn" data-drop="${x.staff}:${x.voice}" title="Diese Stimme löschen" aria-label="Stimme ${x.voice + 1} in Zeile ${x.staff} löschen">✕</button>` : ''}</div>`);
    }
    $('#edStrip').innerHTML = `<div class="ed-beats">${marks}</div>${rows.join('')}`;
  }

  function describe(x) {
    const n = x.n, on = onsets(ed.reading.staves.find((s) => s.staff === x.staff).voices[x.voice])[x.index];
    return `${R.name(n.pitch)} · ${valueText(n)} · Zählzeit ${beat(on)}${n.clef?.octaveChange ? ` · unter ${n.clef.octaveChange > 0 ? '8va' : '8vb'}` : ''}`;
  }
  function idle() {
    if (ed.insert) $('#edSel').innerHTML = `Neue Note <small>${esc(ed.ghost ? `Klick setzt ${ed.say}` : ed.sel.size ? `Eben gesetzt: ${chosen().map((x) => R.name(x.n.pitch)).join(', ')}. Vorzeichen und Höhe lassen sich gleich ändern` : ed.insert.rest ? 'Ins Bild klicken, wo die Pause hin soll' : ed.insert.grace ? 'Ins Bild klicken: kleine Note vor der nächsten' : 'Ins Bild klicken. Über oder unter einer Note entsteht ein Akkordton, mit anderem Wert eine eigene Stimme')}</small>`;
    else $('#edIdle').textContent = 'Note anklicken oder einen Rahmen um mehrere ziehen, dann erscheinen hier die Werkzeuge. Doppelklick wählt alle gleichen Töne.';
  }
  /** Werkzeugleiste: nur zeigen, was für Auswahl oder Modus gilt. */
  function tools() {
    const sel = chosen(), notes = sel.filter((x) => !E.isRest(x.n)), ins = ed.insert, any = !!sel.length && !ins, one = (f, list = sel) => { const s = new Set(list.map((x) => f(x.n))); return s.size === 1 ? [...s][0] : null; };
    const names = [...new Set(notes.map((x) => R.name(x.n.pitch)))];
    if (!ins) $('#edSel').innerHTML = sel.length === 1 ? esc(describe(sel[0])) : sel.length ? `${sel.length} ausgewählt <small>${esc(names.slice(0, 8).join(', '))}${names.length > 8 ? ' …' : ''}</small>` : 'Nichts ausgewählt';
    $('#edIdle').hidden = any || !!ins; $('#edTools1').hidden = !any && !ins; $('#edTools2').hidden = !sel.length;
    // Im Setzmodus gilt die zweite Zeile der eben gesetzten Note
    for (const g of dlg.querySelectorAll('[data-for]')) g.hidden = (g.dataset.for === 'insert') !== !!ins;
    dlg.querySelector('[data-value="auto"]').hidden = !ins;
    const value = ins ? ins.value : one((n) => n.duration), tup = one((n) => n.tuplet), alt = one((n) => parsePitch(n.pitch).alter, notes);
    for (const b of dlg.querySelectorAll('[data-value]')) b.classList.toggle('active', b.dataset.value === value);
    for (const b of dlg.querySelectorAll('[data-tuplet]')) b.classList.toggle('active', tup !== null && Number(b.dataset.tuplet) === tup && tup > 0);
    for (const b of dlg.querySelectorAll('[data-alter]')) { b.classList.toggle('active', alt !== null && Number(b.dataset.alter) === alt); b.disabled = !notes.length; }
    const on = { dot: ins ? !!ins.dots : any && sel.every((x) => x.n.dots), tie: !!notes.length && notes.every((x) => tied(x.n)), multi: ed.multi, insert: !!ins, newGrace: !!ins?.grace, newRest: !!ins?.rest };
    for (const b of dlg.querySelectorAll('[data-ed]')) {
      const a = b.dataset.ed;
      b.classList.toggle('active', !!on[a]);
      if (a in on) b.setAttribute('aria-pressed', String(!!on[a]));
      b.disabled = a === 'undo' ? !ed.undo.length : ['up', 'down', 'octUp', 'octDown', 'tie', 'rest'].includes(a) && !notes.length;
    }
    const sign = one((n) => n.clef?.sign, notes), oct = one((n) => Math.sign(n.clef?.octaveChange || 0), notes);
    for (const b of dlg.querySelectorAll('[data-clef]')) b.classList.toggle('active', !!notes.length && (b.dataset.clef === sign || (oct !== null && Math.sign(Number(b.dataset.clef)) === oct)));
    dlg.querySelector('[data-ed="insert"]').textContent = ins ? 'Fertig' : '＋ Note setzen';
    if (sel.length) {
      const staff = one0(sel.map((x) => x.staff)), count = staff ? ed.reading.staves.find((s) => s.staff === staff).voices.length : 0, voice = one0(sel.map((x) => x.voice));
      $('#edVoices').innerHTML = '<button class="btn" data-back title="Zurück zu den Werkzeugen" aria-label="Zurück">‹</button>' + (notes.some((x) => x.n.grace) ? '<button class="btn" data-voice="normal">Normale Note daraus machen</button>' : '') + (notes.some((x) => !x.n.grace) ? '<button class="btn" data-voice="grace">Vorschlagsnote daraus machen</button>' : '')
        + (staff ? Array.from({ length: count }, (_, i) => (i === voice ? '' : `<button class="btn" data-voice="${i}">In Stimme ${i + 1} legen</button>`)).join('') + `<button class="btn" data-voice="${count}">In eine neue Stimme legen</button>` : '<small>Für einen Stimmwechsel nur Noten einer Zeile auswählen.</small>');
    }
    $('#edAccept').disabled = !dirty() && !ed.fromProposal;
    page.classList.toggle('inserting', !!ins);
    if (!any) idle();
  }
  const one0 = (a) => (new Set(a).size === 1 ? a[0] : null);

  function update(changed = true) {
    if (changed) { ed.free = R.freeHeads(ed.now.ctx); ed.hot = null; ed.fixes = null; clearTimeout(ed.timer); const me = ed; ed.timer = setTimeout(() => { if (ed === me) { ed.fixes = R.findRepairs(ed.now.facts); listFixes(); } }, 0); }
    draw(); strip(); tools();
  }

  // -------------------------------------------------------------------------------------------
  // Reparaturen

  function listFixes() {
    const all = ed.fixes, good = all.filter((f) => f.sure || f.rank >= MIN_RANK), shown = ed.more ? all : good.slice(0, Math.max(FIRST, good.filter((f) => f.sure).length)), sure = all.filter((f) => f.sure).length, hidden = all.length - shown.length;
    const { ctx } = ed.now, fine = !ed.free.length && ctx.voices.every((x) => x.sum < ctx.want + EPS && ctx.voices.some((y) => y.staff === x.staff && Math.abs(y.sum - ctx.want) < EPS)) && [...ctx.pos.values()].every((p) => p.check !== 'nohead');
    $('#edFixHint').textContent = shown.length ? 'Aus dem Bild berechnet. Zeigen: Vorschau. Antippen: übernehmen.' : hidden ? 'Nichts Deutliches gefunden.' : fine ? 'Nichts mehr zu tun gefunden: Die Taktlänge geht auf, alle großen Köpfe sind gelesen. Vorschlagsnoten und Bögen selbst vergleichen.' : 'Keine gefunden. Was noch nicht stimmt, geht von Hand.';
    side.innerHTML = (sure > 1 ? `<button type="button" class="btn primary" id="edAll">Alle sicheren übernehmen</button>` : '')
      + shown.map((f) => `<button type="button" class="ed-fix${f.sure ? ' sure' : ''}" data-fix="${all.indexOf(f)}">${esc(f.title)}<small><em>${f.sure ? 'passt' : 'unsicher'}</em> · ${esc(f.why)}</small></button>`).join('')
      + (hidden ? `<button type="button" class="btn quiet ed-more" data-more>${hidden} schwächere zeigen</button>` : '');
  }
  const settled = (f) => (f.done ||= R.settle(f, factsOf));
  function preview(f) {
    if (ed.shown === f) return;
    try { ed.preview = f.view ||= look(settled(f)); ed.shown = f; draw(); strip(); } catch (e) { endPreview(); }
  }
  function endPreview() { if (ed?.preview) { ed.preview = null; ed.shown = null; draw(); strip(); } }
  /** Sichere Vorschläge nacheinander anwenden und nach jedem neu rechnen; ein Schritt für „Rückgängig“. */
  function applySure() {
    let r = ed.reading;
    const seen = new Set();
    try {
      for (let i = 0; i < 12; i++) {
        const f = R.findRepairs(factsOf(r)).find((x) => x.sure && !seen.has(x.title));
        if (!f) break;
        seen.add(f.title);
        r = R.settle(f, factsOf);
      }
    } catch (e) { console.warn('Reparatur:', e); }
    commit(r, new Set());
  }
  const fixAt = (e) => { const b = e.target.closest?.('[data-fix]'); return b && ed?.fixes?.[Number(b.dataset.fix)]; };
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
    if (f) commit(settled(f), new Set());
    else if (e.target.id === 'edAll') applySure();
    else if (e.target.closest('[data-more]')) { ed.more = true; listFixes(); }
  });

  // -------------------------------------------------------------------------------------------
  // Knöpfe und Tasten

  function closeMenus(except = null) { for (const b of dlg.querySelectorAll('[data-menu]')) if (b !== except) { b.nextElementSibling.hidden = true; b.setAttribute('aria-expanded', 'false'); } }
  // Mit der Maus gedrückte Knöpfe nehmen den Fokus nicht: So bleiben Eingabetaste und Pfeile beim Takt
  dlg.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  dlg.addEventListener('click', (e) => {
    if (!ed) return;
    const b = e.target.closest('button');
    if (!b) { closeMenus(); return; }
    const d = b.dataset;
    if ('menu' in d) { const p = b.nextElementSibling; closeMenus(b); p.hidden = !p.hidden; b.setAttribute('aria-expanded', String(!p.hidden)); return; }
    closeMenus();
    const at2 = (t) => t.split(':').map(Number);
    if ('back' in d) return;
    if ('close' in d) cancel();
    else if (d.ed) actions[d.ed]();
    else if (d.value) setValue(d.value);
    else if (d.tuplet) change((r, s) => E.setTuplet(r, s, Number(d.tuplet)));
    else if (d.alter) change((r, s) => E.setAlter(r, s, Number(d.alter)));
    else if (d.clef) readAs(d.clef);
    else if (d.voice) voiceAct(d.voice);
    else if (d.gap) { const [s, v] = at2(d.gap); commit(E.fillVoice(ed.reading, s, v, ed.now.ctx.want)); }
    else if (d.drop) { const [s, v] = at2(d.drop); commit(E.removeVoice(ed.reading, s, v)); }
    else if (d.row) { const [s, v] = at2(d.row); ed.insert = null; pick(E.allNotes(ed.reading).filter((x) => x.staff === s && x.voice === v).map((x) => x.n.u), e); }
    else if (d.cell) { ed.insert = null; pick(d.cell.split(' '), e); }
  });
  function pick(us, e) {
    if (e.shiftKey || e.ctrlKey || e.metaKey || ed.multi) { const all = us.every((u) => ed.sel.has(u)); ed.sel = new Set(ed.sel); for (const u of us) if (all) ed.sel.delete(u); else ed.sel.add(u); } else ed.sel = new Set(us);
    update(false);
  }
  $('#edAccept').onclick = accept;

  function walk(dir, extend) {
    const all = E.allNotes(ed.reading), idx = all.map((x, i) => (ed.sel.has(x.n.u) ? i : -1)).filter((i) => i >= 0);
    const from = idx.length ? (dir > 0 ? idx[idx.length - 1] : idx[0]) : dir > 0 ? ed.caret : ed.caret < 0 ? all.length : ed.caret + 1, to = all[Math.max(0, Math.min(all.length - 1, from + dir))];
    ed.insert = null; ed.sel = new Set([...(extend ? ed.sel : []), to.n.u]); ed.caret = -1;
    update(false);
  }
  window.addEventListener('keydown', (e) => {
    if (!ed) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && k === 'z') { e.preventDefault(); actions[e.shiftKey ? 'redo' : 'undo'](); return; }
    if (mod && k === 'y') { e.preventDefault(); actions.redo(); return; }
    if (mod && k === 'a') { e.preventDefault(); ed.insert = null; ed.sel = new Set(E.allNotes(ed.reading).filter((x) => !E.isRest(x.n)).map((x) => x.n.u)); update(false); return; }
    if (mod || e.altKey) return;
    if ((k === 'Enter' || k === ' ') && e.target.closest?.('button')) return;
    const act = { ArrowUp: e.shiftKey ? 'octUp' : 'up', ArrowDown: e.shiftKey ? 'octDown' : 'down', '.': 'dot', 0: 'rest', Delete: 'delete', Backspace: 'delete', t: 'tie', n: 'insert' }[k];
    if (E.DURATIONS_BY_KEY[k]) setValue(E.DURATIONS_BY_KEY[k]);
    else if (act) actions[act]();
    else if (k === 'ArrowLeft' || k === 'ArrowRight') walk(k === 'ArrowLeft' ? -1 : 1, e.shiftKey);
    else if (k === 'Enter') accept();
    else if (k === 'Escape') { if (dlg.querySelector('.ed-pop:not([hidden])')) closeMenus(); else if (ed.insert) actions.insert(); else if (ed.multi) actions.multi(); else if (ed.sel.size) { ed.sel = new Set(); update(false); } else cancel(); }
    else return;
    e.preventDefault();
  });

  return { open, get isOpen() { return !!ed; } };
}
