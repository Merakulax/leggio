/**
 * Leggio – einen Takt anhören, wie er gelesen ist. Rechnet auf der Lesung (src/score/takt.js), damit auch ein
 * Vorschlag oder ein halb bearbeiteter Takt klingt, der noch nicht in der Partitur steht.
 *
 * Jede Note klingt so lang, wie sie notiert ist; Haltebögen werden nicht neu angeschlagen, Vorschlagsnoten stehen
 * kurz vor ihrer Note. Geht eine Stimme nicht auf, hört man das: Gespielt wird, was dasteht.
 */
import { onsets, parsePitch, quarters } from './correct.js';

const EPS = 1e-4, GRACE = 0.09, LEAD = 0.06; // Sekunden je Vorschlagsnote und Vorlauf bis zum ersten Ton
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const midiOf = (pitch) => { const p = parsePitch(pitch); return p ? 12 * (p.octave + 1) + SEMI[p.step] + p.alter : null; };
const starts = (n) => n.tie === 'start' || n.tie === 'both', stops = (n) => n.tie === 'stop' || n.tie === 'both';

/**
 * Töne eines Takts: {midi, at, len, before, us}. at und len in Vierteln; before = so viele Vorschlagslängen vor `at`;
 * us = Kennungen (`u`) aller Noten, die in diesem Ton stecken, jede mit ihrem Einsatz.
 */
export function tonesOf(reading) {
  const all = [];
  for (const st of reading.staves) for (const v of st.voices) {
    const on = onsets(v);
    let run = [];
    v.forEach((n, i) => {
      const midi = midiOf(n.pitch);
      if (n.grace) {
        if (!n.chord) run.push([]);
        if (midi !== null && run.length) { const t = { midi, staff: st.staff, at: on[i], len: 0, before: 0, us: [{ u: n.u, at: on[i] }] }; run[run.length - 1].push(t); all.push(t); }
        return;
      }
      run.forEach((c, k) => { for (const t of c) t.before = run.length - k; });
      run = [];
      if (midi !== null) all.push({ midi, staff: st.staff, at: on[i], len: quarters(n), before: 0, us: [{ u: n.u, at: on[i] }], tie: n });
    });
    run.forEach((c, k) => { for (const t of c) t.before = run.length - k; });
  }
  all.sort((a, b) => a.at - b.at || b.before - a.before || a.midi - b.midi);
  const out = [];
  for (const t of all) {
    // Ein Haltebogen zählt nur, wenn der gleiche Ton davor genau hier endet; sonst wird angeschlagen
    const held = t.tie && stops(t.tie) && out.find((o) => o.tie && starts(o.tie) && o.midi === t.midi && o.staff === t.staff && Math.abs(o.at + o.len - t.at) < EPS);
    if (held) { held.len += t.len; held.us.push(...t.us); held.tie = t.tie; } else out.push(t);
  }
  return out.map(({ midi, at, len, before, us }) => ({ midi, at, len, before, us }));
}

/** Zeitplan in Sekunden: [{time, type: 'on'|'off'|'mark', midi?, us?}]. `mark` meldet die Noten, die ab jetzt klingen. */
export function planOf(tones, bpm) {
  const q = 60 / bpm, begin = Math.min(0, ...tones.map((t) => t.at * q - t.before * GRACE)), out = [];
  const marks = new Map();
  for (const t of tones) {
    const from = t.at * q - t.before * GRACE - begin + LEAD, to = from + (t.before ? GRACE : Math.max(0.08, t.len * q - 0.03));
    out.push({ time: from, type: 'on', midi: t.midi }, { time: to, type: 'off', midi: t.midi });
    for (const { u, at } of t.us) { const m = from + (at - t.at) * q, k = m.toFixed(3); if (!marks.has(k)) marks.set(k, { time: m, type: 'mark', us: [] }); marks.get(k).us.push(u); }
  }
  const order = { off: 0, mark: 1, on: 2 };
  return [...out, ...marks.values()].sort((a, b) => a.time - b.time || order[a.type] - order[b.type]);
}

/** Abspieler für einen Takt. `synth` wie src/input/synth.js. Es klingt immer nur einer; ein neuer beendet den alten. */
export function createListener(synth, { now = () => performance.now() / 1000, later = setTimeout, cancel = clearTimeout } = {}) {
  let run = null;
  function stop() {
    if (!run) return;
    const r = run;
    run = null;
    cancel(r.timer); synth.allOff(); r.onEnd?.();
  }
  /** key: woran der Aufrufer seinen Knopf wiedererkennt. Derselbe Schlüssel noch einmal hält an. */
  async function play(key, reading, { bpm = 100, onMark, onEnd } = {}) {
    const same = run?.key === key;
    stop();
    if (same) return;
    const r = run = { key, onEnd, timer: 0 }, plan = planOf(tonesOf(reading), bpm);
    try { await synth.resumeSynth(); } catch (e) { if (run === r) stop(); throw e; }
    if (run !== r) return;
    const t0 = now();
    let i = 0;
    const tick = () => {
      if (run !== r) return;
      const t = now() - t0 + 0.002;
      for (; i < plan.length && plan[i].time <= t; i++) {
        const e = plan[i];
        if (e.type === 'on') synth.noteOn(e.midi, 80); else if (e.type === 'off') synth.noteOff(e.midi); else onMark?.(e.us);
      }
      if (i >= plan.length) { stop(); return; }
      r.timer = later(tick, Math.min(20, Math.max(1, (plan[i].time - t) * 1000)));
    };
    tick();
  }
  return { play, stop, get key() { return run?.key ?? null; } };
}
