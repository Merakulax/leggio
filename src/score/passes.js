/**
 * Leggio – Durchgänge: Ein notierter Takt kann im Ablauf mehrfach vorkommen (Wiederholung, D.C./D.S.).
 * Rein rechnend, auch in Node.
 */

import { performanceFrom, unfoldSteps } from './musicxml.js';
import { tr } from '../i18n.js';

/** Ablauf der Partitur neu setzen (ändert `score` an Ort und Stelle); true, wenn sich etwas geändert hat. */
export function applyPlayOrder(score, { skipRepeats = false } = {}) {
  if (!!score.skipRepeats === !!skipRepeats) return false;
  Object.assign(score, performanceFrom(score.measures, score.events, unfoldSteps(score.measures, { skipRepeats })));
  score.skipRepeats = !!skipRepeats;
  return true;
}

/** Ändert „ohne Wiederholungen“ an diesem Stück überhaupt etwas? */
export function hasRepeats(score) {
  const ms = score?.measures || [];
  return unfoldSteps(ms).length !== unfoldSteps(ms, { skipRepeats: true }).length;
}

/**
 * Alle Durchgänge, in denen ein notierter Takt gespielt wird, in Spielreihenfolge.
 * @param {number} beat  Schlag im Takt: Es zählt der letzte Anschlag bis dorthin
 * @returns {{perfIndex:number, label:string}[]}  leer, wenn der Takt nicht gespielt wird
 */
export function passesOf(score, measureIndex, beat = 0) {
  const { performance: perf, performanceMeasures: pm } = score;
  const out = [];
  if (!perf.length) return out;
  let n = 0;
  pm.forEach((m, k) => {
    if (m.measureIndex !== measureIndex) return;
    // Takt ohne Anschlag (Pause): perfIndex zeigt schon auf den nächsten Anschlag im Ablauf
    const end = k + 1 < pm.length ? pm[k + 1].perfIndex : perf.length;
    let i = m.perfIndex;
    while (i + 1 < end && perf[i + 1].perfBeat - m.perfBeat <= beat + 0.05) i++;
    out.push({
      perfIndex: Math.min(i, perf.length - 1),
      label: m.after === 'dacapo' ? tr('Nach D.C.') : m.after === 'dalsegno' ? tr('Nach D.S.') : tr`${++n}. Durchgang`,
    });
  });
  return out;
}

/**
 * Takt und Schlag zu einer Stelle des Followers. Beginnt der nächste Takt ohne Anschlag (Haltebogen, Pause), gehört die
 * Zeit nach dem Taktstrich schon ihm, auch wenn der letzte Anschlag noch im Takt davor liegt.
 * @param {{perfIndex:number, perfBeat?:number}} st
 * @returns {{measureIndex:number, beat:number}|null}
 */
export function placeAt(score, st) {
  const pm = score?.performanceMeasures, pe = score?.performance?.[st?.perfIndex];
  if (!pe || !pm?.length) return null;
  const now = st.perfBeat ?? pe.perfBeat;
  let k = Math.max(0, pm.findLastIndex((m) => m.perfIndex <= st.perfIndex));
  while (k + 1 < pm.length && now > pm[k + 1].perfBeat + 0.01) k++;
  const mi = pm[k].measureIndex;
  return { measureIndex: mi, beat: Math.max(0, Math.min(score.measures[mi].beats, now - pm[k].perfBeat)) };
}

/** Durchgang, der einer Stelle im Ablauf am nächsten liegt. */
export function nearestPass(passes, perfIndex) {
  let best = null;
  for (const p of passes) if (!best || Math.abs(p.perfIndex - perfIndex) < Math.abs(best.perfIndex - perfIndex)) best = p;
  return best;
}
