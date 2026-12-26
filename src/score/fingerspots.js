/**
 * Leggio – welche Fingersätze man aufschreiben würde: dort, wo die Hand umgreift oder wo die naheliegende Haltung
 * nicht zum nächsten Griff führt. Der Rest ergibt sich aus der Lage.
 *
 * Gelernt daran, zu welchen Noten Herausgeber eine Ziffer drucken und zu welchen nicht (docs/ARCHITECTURE.md, „Fingersätze
 * vorschlagen“). Dazu eigene Regeln: Liegt die Hand schon richtig, steht nichts da. Was genau so schon einmal kam, steht kein
 * zweites Mal da. Und je unsicherer der Finger, desto wichtiger muss die Stelle sein. Läuft ohne DOM.
 */
import { handPlace } from './fingering.js';

/** Merkmal → Gewicht. */
const WEIGHT = {
  afterRest: -0.361, move: -0.055, still: -0.064, moveNext: -0.394, last: -0.927, cross: 0.888, crossNext: 0.547, two: -2.316, chord: -2.949,
  newChord: 2.31, octave: -1.317, held: -0.747, beat: 0.623, surprise: 0.326, sure: -0.6, shape: -0.603, led: -0.661, close: -1.247,
};
const BASE = -0.367; // Achsenabschnitt
const SHOWN = -0.6;  // ab hier steht die Ziffer da: etwa jeder zehnte Anschlag
const LOSS = 0.2;    // Zuschlag je Punkt, den die naheliegende Haltung hinterher kostet

const top = (s, left) => (left ? 124 - s.notes[0].midi : s.notes.at(-1).midi);
const low = (s, left) => (left ? 124 - s.notes.at(-1).midi : s.notes[0].midi);

/**
 * Was an jedem Anschlag für oder gegen eine Ziffer spricht.
 * @param {import('./fingering.js').Stroke[]} list
 * @param {ReturnType<typeof import('./fingering.js').suggest>} found
 * @param {boolean} left
 */
export function signals(list, found, left) {
  const n = list.length, at = list.map((s, i) => handPlace(s, found[i].fingers, left)), seen = new Map();
  /** Kam die Figur von a bis b schon einmal vor? → vor wie vielen Anschlägen, sonst null. Ohne Tonhöhe zählt auch eine versetzte. */
  const again = (i, a, b, pitch) => {
    const from = pitch ? 0 : list[i].notes[0].midi;
    let key = `${a},${b},${pitch}`;
    for (let k = i + a; k <= i + b; k++) key += list[k] ? `|${list[k].notes.map((q) => q.midi - from)}:${found[k].fingers}` : '|';
    const was = seen.get(key);
    seen.set(key, i);
    return was === undefined ? null : i - was;
  };
  /** Finger und Ton gehen in verschiedene Richtungen: Daumen untersetzen, übersetzen. */
  const crosses = (i) => i > 0 && i < n && list[i].notes.length === 1 && list[i - 1].notes.length === 1
    && (top(list[i], left) - top(list[i - 1], left)) * (found[i].fingers[0] - found[i - 1].fingers[0]) < 0;
  let still = 0, since = 0; // Anschläge seit dem letzten Umgreifen, seit der letzten Pause
  return list.map((s, i) => {
    const o = list[i - 1], next = list[i + 1], many = s.notes.length, { sure, surprise, loss } = found[i];
    const paused = !o || s.t - o.end >= 0.5, move = o ? Math.abs(at[i] - at[i - 1]) : 0;
    since = paused ? 0 : since + 1;
    still = paused || move > 1.2 ? 0 : still + 1;
    const close = again(i, -1, 1, true);
    return {
      afterRest: +(since === 1), move: Math.min(8, move), still: Math.min(6, still), moveNext: +(!!next && Math.abs(at[i + 1] - at[i]) > 1.2),
      last: +(!next || next.t - s.end >= 0.5), cross: +crosses(i), crossNext: +crosses(i + 1),
      two: +(many === 2), chord: +(many > 2), newChord: +(many > 1 && !(o && o.notes.length === many && s.notes.every((q, k) => q.midi === o.notes[k].midi))),
      octave: +(top(s, left) - low(s, left) === 12), held: +(s.held.length > 0), beat: +(Math.abs(s.t - Math.round(s.t)) < 1e-3),
      surprise: Math.min(6, surprise), sure: Math.min(...sure),
      shape: +(again(i, -1, 1, false) !== null), led: +(again(i, -4, 0, true) !== null), close: +(close !== null && close <= 8),
      loss: Math.min(5, loss), copy: +(again(i, -2, 2, true) !== null),
      plain: +!(paused || move > 1.2 || surprise > 0 || crosses(i) || crosses(i + 1) || (many > 1 && close === null)),
    };
  });
}

/** @returns {boolean[]} je Anschlag: Hier lohnt die Ziffer. */
export function spots(list, found, left) {
  return signals(list, found, left).map((x) => {
    if (x.copy || x.plain) return false;
    let v = BASE + Math.log(x.sure) + LOSS * x.loss;
    for (const k in WEIGHT) v += WEIGHT[k] * x[k];
    return v > SHOWN;
  });
}
