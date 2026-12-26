/**
 * Leggio – Was am Vorschlag muss ein Mensch noch nachsehen? Statt allgemeiner Warnungen stehen hier einzelne
 * Fragen, die sich mit einem Blick auf den Druck beantworten lassen: Vorzeichen, Haltebögen, Notenköpfe.
 * Läuft ohne DOM (Node und Browser).
 */

import { readAccidental } from './accnet.js';
import { findNote, onsets, parsePitch } from './correct.js';
import { accidentalPatch, expectedAccidentals } from './inkcheck.js';
import { noteLabel } from './notes.js';
import { tr } from '../i18n.js';

const READ = 0.5, EMPTY = 0.8; // so sicher muss das Netz sein: „dieses Zeichen steht da“, „da steht nichts“
const ALTER = [null, 1, 0, -1]; // Reihenfolge der Ausgaben von readAccidental
const label = (pitch) => noteLabel(parsePitch(pitch));
const signName = (alter) => ({ '-1': tr('ein B'), 0: tr('ein Auflöser'), 1: tr('ein Kreuz') })[alter];

const keyName = (fifths) => { const n = Math.abs(fifths); return !n ? tr('ohne Vorzeichen') : fifths > 0 ? (n === 1 ? tr('mit 1 Kreuz') : tr`mit ${n} Kreuzen`) : n === 1 ? tr('mit 1 B') : tr`mit ${n} B`; };
/** Claude sieht eine andere Tonart als die Datei. Geändert wird sie vom Vorschlag nicht, darum ein Hinweis. */
export const keyDoubts = (fifths = 0, seen) => (!Number.isInteger(seen) || seen === fifths ? [] : [{ level: 'ask', text: tr`Claude liest die Tonart hier ${keyName(seen)}, Leggio rechnet ${keyName(fifths)}. Was steht im Druck?` }]);

/**
 * Geänderte Vorzeichen gegen den Druck halten.
 * @param {{diff:Array, measure:object, pm:object, img:{data:Uint8Array,width:number,height:number}}} o
 *   diff aus diffReadings, measure und pm: der Takt nach der Korrektur
 * @returns {Array<{level:'against'|'ask', text:string}>}
 */
export function signDoubts({ diff, measure, pm, img }) {
  if (!pm?.box || !img) return [];
  const need = expectedAccidentals(measure), used = new Set(), out = [];
  for (const { staff, from, to } of diff) {
    const p = to && parsePitch(to.pitch), old = from && parsePitch(from.pitch);
    if (!p || Math.abs(p.alter) > 1) continue;
    const note = findNote(measure, staff, to, used), at = note && pm.notes.find((n) => n.id === note.id);
    if (!at) continue;
    used.add(note.id);
    if (at.check !== 'ok' || at.grace) continue;
    const resigned = !!old && old.step === p.step && old.octave === p.octave && old.alter !== p.alter;
    if (!resigned && need.get(note.id) !== 'needed') continue;
    const odds = readAccidental(accidentalPatch(img, pm.staves[at.staff], at.x, at.y, pm.notes.filter((n) => n !== at && !n.rest)));
    const top = odds.indexOf(Math.max(...odds)), printed = top && odds[top] >= READ ? ALTER[top] : null;
    if (printed === p.alter) continue;
    if (printed !== null) out.push({ level: 'against', text: tr`${label(to.pitch)} vorgeschlagen, im Druck steht vor der Note aber anscheinend ${signName(printed)}.` });
    else if (odds[0] >= EMPTY) out.push({ level: 'ask', text: tr`Vor ${label(to.pitch)} steht kein Vorzeichen, es zählt also die Tonart. Leggio rechnet hier ${keyName(measure.keyFifths)}. Stimmt das?` });
  }
  return unique(out);
}

const ties = (reading) => reading.staves.flatMap((s) => s.voices.flatMap((v) => {
  const on = onsets(v);
  return v.flatMap((n, k) => (n.pitch === 'rest' || n.grace ? [] : [{ key: `${s.staff}|${n.pitch}|${Math.round(on[k] * 960)}`, pitch: n.pitch, stop: n.tie === 'stop' || n.tie === 'both', start: n.tie === 'start' || n.tie === 'both' }]));
}));

/**
 * Haltebögen, die dazukommen oder verschwinden. Verglichen wird das Ende eines Bogens, denn dort entscheidet sich,
 * ob ein Ton neu angeschlagen wird; ein Anfang zählt nur, wenn der Bogen in den nächsten Takt geht.
 */
export function tieDoubts(before, after) {
  const old = new Map(), out = [];
  for (const t of ties(before)) { const o = old.get(t.key); old.set(t.key, { stop: t.stop || !!o?.stop, start: t.start || !!o?.start }); }
  const now = ties(after);
  for (const t of now) {
    const o = old.get(t.key);
    if (!o) continue; // die Note selbst ist neu, da fällt der Bogen nicht getrennt auf
    if (t.stop && !o.stop) out.push({ level: 'ask', text: tr`${label(t.pitch)} wird neu gehalten statt angeschlagen. Steht dort ein Haltebogen von der Note davor?` });
    else if (!t.stop && o.stop && !now.some((x) => x.key === t.key && x.stop)) out.push({ level: 'ask', text: tr`${label(t.pitch)} wird neu angeschlagen statt gehalten. Ist der Bogen davor wirklich kein Haltebogen?` });
    else if (t.start && !o.start && !now.some((x) => x.pitch === t.pitch && x.stop)) out.push({ level: 'ask', text: tr`${label(t.pitch)} soll in den nächsten Takt hinüberklingen. Steht dort ein Haltebogen?` });
  }
  return unique(out);
}

const unique = (list) => list.filter((d, i) => list.findIndex((o) => o.text === d.text) === i);

/**
 * Wie viele Stellen passen nicht zu den gedruckten Köpfen: Noten ohne Kopf, Köpfe ohne Note, zwei Einsätze auf
 * demselben Kopf. 0 heißt, Köpfe und Noten gehen eins zu eins auf.
 * @param {object} pm gelegter Takt
 * @param {{hints:Array<{code:string}>}|null} suspicion
 */
export function headMisfits(pm, suspicion) {
  const heads = (pm?.notes || []).filter((n) => !n.rest && !n.grace);
  const stacked = heads.filter((a, i) => heads.slice(0, i).some((b) => a.staff === b.staff && Math.abs((a.note?.onset ?? 0) - (b.note?.onset ?? 0)) > 1e-3
    && Math.abs(a.x - b.x) < 0.6 * (pm.staves[a.staff]?.spacing || 10))).length;
  return heads.filter((n) => n.check !== 'ok').length + stacked + (suspicion?.hints || []).filter((h) => h.code === 'unclaimed').length;
}
