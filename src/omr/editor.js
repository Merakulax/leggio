/**
 * Leggio – Fenster „Takt bearbeiten“: der gedruckte Takt groß, darüber die gelesenen Noten zum
 * Anklicken, darunter Knöpfe für Notenwert, Tonhöhe, Pause usw. Die eigentlichen Änderungen macht
 * readingedit.js; hier stehen nur Anzeige und Bedienung. Geschrieben wird erst mit „Übernehmen“.
 *
 * render(mi, reading) (kommt aus studio.js) legt die Lesung auf die Seite und liefert
 *   { canvas, toPage(x, y), pm, measure, lines, checks }, oder wirft mit deutscher Meldung.
 */

import * as E from './readingedit.js';
import { num, said, tr } from '../i18n.js';
import { noteLabel } from './notes.js';
import { parsePitch } from './correct.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STEPS = 'CDEFGAB';

export function createEditor({ render, onAccept, toast }) {
  const dlg = $('#dlgEdit'), stage = $('#edStage');
  let ed = null; // { mi, number, reading, start, at, undo, view, ids, insert, value, timeSig, fifths, … }

  function open(o) {
    ed = { ...o, reading: structuredClone(o.reading), start: JSON.stringify(o.reading), undo: [], insert: false, value: 'eighth', at: null, view: null, ids: new Map() };
    $('#edTitle').textContent = tr`Takt ${o.number} bearbeiten`;
    $('#edHint').textContent = o.fromProposal ? tr('Ausgangspunkt ist Claudes Vorschlag.') : tr('Ausgangspunkt ist die jetzige Partitur.');
    dlg.hidden = false;
    ed.at = E.step(ed.reading, null, 0);
    refresh();
    $('#edAccept').focus();
  }
  function close() { dlg.hidden = true; ed = null; stage.replaceChildren(); }
  const dirty = () => JSON.stringify(ed.reading) !== ed.start;
  function cancel() {
    if (dirty() && !window.confirm(tr('Änderungen an diesem Takt verwerfen?'))) return;
    close();
  }

  /** Lesung zeichnen. Lässt sie sich nicht schreiben, bleibt das letzte Bild stehen und die Meldung erscheint. */
  function refresh() {
    let error = '';
    try {
      const view = render(ed.mi, ed.reading, { selected: (measure) => { ed.ids = E.idsOf(ed.reading, measure); return ed.at ? ed.ids.get(key(ed.at)) : null; } });
      ed.view = view;
      stage.replaceChildren(view.canvas);
    } catch (e) { error = said(e); }
    ed.error = error;
    const whereOf = (staff, voice) => (many.has(staff) ? tr`Zeile ${staff}, Stimme ${voice + 1}` : tr`Zeile ${staff}`);
    const many = new Set(ed.reading.staves.filter((s) => s.voices.length > 1).map((s) => s.staff));
    const len = E.lengths(ed.reading, ed.timeSig).map((l) => {
      const d = l.sum - l.want, ok = Math.abs(d) < 1e-6;
      const text = ok ? tr('Länge stimmt') : d > 0 ? tr`${amount(d)} zu viel` : tr`${amount(-d)} zu wenig`;
      return `<li class="${ok ? 'ok' : 'bad'}">${esc(whereOf(l.staff, l.voice))}: ${esc(text)}</li>`;
    });
    if (error) len.push(`<li class="bad">${esc(error)}</li>`);
    $('#edLengths').innerHTML = len.join('');
    const lines = error ? [] : ed.view?.lines || [];
    $('#edLines').innerHTML = lines.length ? lines.map((l) => `<li>${esc(l)}</li>`).join('') : `<li class="muted">${tr('Noch keine Änderung gegenüber der Partitur.')}</li>`;
    const n = E.noteAt(ed.reading, ed.at), rest = n?.pitch === 'rest';
    $('#edSel').textContent = !n ? tr('Nichts ausgewählt') : `${rest ? tr('Pause') : noteLabel(parsePitch(n.pitch))}, ${whereOf(ed.at.staff, ed.at.voice)}`;
    for (const b of dlg.querySelectorAll('[data-value]')) b.classList.toggle('active', (ed.insert ? ed.value : n?.duration) === b.dataset.value);
    const on = { dot: !!n?.dots, triplet: !!n?.tuplet, rest, tie: n?.tie === 'start' || n?.tie === 'both', insert: ed.insert };
    for (const b of dlg.querySelectorAll('[data-ed]')) {
      const a = b.dataset.ed;
      b.classList.toggle('active', !!on[a]);
      b.setAttribute('aria-pressed', a in on ? String(!!on[a]) : 'false');
      b.disabled = a === 'undo' ? !ed.undo.length : a === 'insert' ? !ed.view : !n || (rest && ['up', 'down', 'sharp', 'flat', 'tie'].includes(a));
    }
    $('#edAccept').disabled = !!error || !dirty() && !ed.fromProposal;
    stage.classList.toggle('inserting', ed.insert);
  }
  const key = (at) => `${at.staff}:${at.voice}:${at.index}`;
  function amount(q) {
    const e = q * 2; // Achtel
    if (Math.abs(q - Math.round(q)) < 1e-6) return tr`${Math.round(q)} Viertel`;
    if (Math.abs(e - Math.round(e)) < 1e-6) return tr`${Math.round(e)} Achtel`;
    return tr`${num(Math.round(q * 4 * 100) / 100)} Sechzehntel`;
  }

  function change(fn) {
    if (!E.noteAt(ed.reading, ed.at)) return;
    const r = fn(ed.reading, ed.at);
    if (JSON.stringify(r.reading) === JSON.stringify(ed.reading)) { ed.at = r.at; refresh(); return; }
    ed.undo.push({ reading: ed.reading, at: ed.at });
    ed.reading = r.reading; ed.at = r.at;
    refresh();
  }

  /** Tonhöhe für neue Noten: die letzte Note davor, sonst die mittlere Linie. */
  function pitchNear() {
    const v = ed.reading.staves.find((s) => s.staff === ed.at.staff).voices[ed.at.voice];
    const near = [...v.slice(0, ed.at.index + 1).reverse(), ...v.slice(ed.at.index + 1)].find((n) => n.pitch !== 'rest');
    if (near) return near.pitch;
    const c = ed.view?.measure.clefs[ed.at.staff - 1];
    return c?.sign === 'F' ? 'D3' : c?.sign === 'C' ? 'C4' : 'B4';
  }

  const actions = {
    up: () => change((r, at) => E.movePitch(r, at, 1, ed.fifths)),
    down: () => change((r, at) => E.movePitch(r, at, -1, ed.fifths)),
    sharp: () => change((r, at) => E.alterPitch(r, at, 1)),
    flat: () => change((r, at) => E.alterPitch(r, at, -1)),
    dot: () => change(E.toggleDot),
    triplet: () => change(E.toggleTriplet),
    rest: () => change((r, at) => E.toggleRest(r, at, pitchNear())),
    tie: () => change(E.toggleTie),
    after: () => change((r, at) => { const n = E.noteAt(r, at); return E.insertNote(r, at, { pitch: n.pitch, duration: n.duration }); }),
    before: () => change((r, at) => { const n = E.noteAt(r, at); return E.insertNote(r, at, { pitch: n.pitch, duration: n.duration }, { before: true }); }),
    delete: () => change(E.removeNote),
    insert: () => { ed.insert = !ed.insert; refresh(); },
    undo: () => { const u = ed.undo.pop(); if (u) { ed.reading = u.reading; ed.at = u.at; refresh(); } },
  };
  function setValue(d) {
    if (ed.insert) { ed.value = d; refresh(); } else change((r, at) => E.setDuration(r, at, d));
  }

  // Klick ins Bild: Note auswählen, im Einfüge-Modus eine neue setzen
  function atOf(id) { for (const [k, v] of ed.ids) if (v === id) { const [staff, voice, index] = k.split(':').map(Number); return { staff, voice, index }; } return null; }
  stage.addEventListener('pointerdown', (e) => {
    if (!ed?.view || e.target.tagName !== 'CANVAS') return;
    const box = e.target.getBoundingClientRect();
    const { x, y } = ed.view.toPage((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    const { pm } = ed.view, s = pm.staves[0].spacing;
    let best = null, d0 = Infinity;
    for (const n of pm.notes) {
      const d = Math.hypot((n.x - x) / (n.rest ? 1 : 1.3), n.rest ? Math.max(0, Math.abs(n.y - y) - s) : n.y - y);
      if (d < d0 && atOf(n.id)) { best = n; d0 = d; }
    }
    if (!ed.insert) { if (best && d0 < s * 2) { ed.at = atOf(best.id); refresh(); } return; }
    place(pm, x, y, s);
  });
  function place(pm, x, y, s) {
    // Nächste Notenzeile, dann Stufe aus der Höhe
    const k = pm.staves.reduce((b, st, i) => (gap(st, y) < gap(pm.staves[b], y) ? i : b), 0), st = pm.staves[k];
    const clef = ed.view.measure.clefs[k] || { sign: 'G', line: 2 };
    const pitch = pitchAt(st, y, clef);
    const here = pm.notes.filter((n) => n.staff === k && !n.grace).sort((a, b) => a.x - b.x);
    const on = here.filter((n) => Math.abs(n.x - x) < s * 0.9).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
    const prev = here.filter((n) => n.x < x).pop(), next = here.find((n) => n.x >= x);
    const target = atOf((on || prev || next)?.id);
    if (!target) { toast(tr('In dieser Zeile ist noch nichts, woran sich die Note hängen lässt.')); return; }
    ed.at = target;
    if (on) change((r, at) => E.addChordTone(r, at, pitch));
    else change((r, at) => E.insertNote(r, at, { pitch, duration: ed.value }, { before: !prev }));
  }
  const gap = (st, y) => Math.max(st.top - y, y - st.bottom, 0);
  function pitchAt(st, y, clef) {
    const base = { G: { step: 4, octave: 4 }, F: { step: 3, octave: 3 }, C: { step: 0, octave: 4 } }[clef.sign] || { step: 4, octave: 4 };
    const half = (st.bottom - st.top) / 8;
    const up = Math.round((st.bottom - y) / half) - (clef.line - 1) * 2;
    const abs = base.octave * 7 + base.step + up + 7 * (clef.octaveChange || 0);
    const p = { step: STEPS[((abs % 7) + 7) % 7], octave: Math.floor(abs / 7), alter: 0 };
    const sharps = 'FCGDAEB', f = ed.fifths;
    if (f > 0 && sharps.slice(0, f).includes(p.step)) p.alter = 1;
    if (f < 0 && [...sharps].reverse().slice(0, -f).includes(p.step)) p.alter = -1;
    return E.pitchName(p);
  }

  dlg.addEventListener('click', (e) => {
    if (!ed) return;
    if (e.target.closest('[data-close]')) { cancel(); return; }
    const b = e.target.closest('[data-ed]'), v = e.target.closest('[data-value]');
    if (b) actions[b.dataset.ed]();
    else if (v) setValue(v.dataset.value);
  });
  $('#edAccept').onclick = accept;
  function accept() {
    if (!ed || $('#edAccept').disabled) return;
    const o = { mi: ed.mi, reading: ed.reading, fromProposal: ed.fromProposal, changed: dirty() };
    if (onAccept(o) !== false) close();
  }

  window.addEventListener('keydown', (e) => {
    if (!ed) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); actions.undo(); return; }
    if (mod || e.altKey) return;
    if (e.key === 'Enter' && e.target.closest?.('button') && e.target.id !== 'edAccept') return;
    const act = { ArrowUp: e.shiftKey ? 'sharp' : 'up', ArrowDown: e.shiftKey ? 'flat' : 'down', '.': 'dot', 0: 'rest', Delete: 'delete', Backspace: 'delete', t: 'tie', T: 'tie', n: 'insert', N: 'insert', '+': 'after' }[e.key];
    if (E.DURATIONS_BY_KEY[e.key]) setValue(E.DURATIONS_BY_KEY[e.key]);
    else if (act) { if (!dlg.querySelector(`[data-ed="${act}"]`)?.disabled) actions[act](); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { ed.at = E.step(ed.reading, ed.at, e.key === 'ArrowLeft' ? -1 : 1); refresh(); }
    else if (e.key === 'Enter') accept();
    else if (e.key === 'Escape') { if (ed.insert) actions.insert(); else cancel(); }
    else return;
    e.preventDefault();
  });

  return { open, get isOpen() { return !!ed; } };
}
