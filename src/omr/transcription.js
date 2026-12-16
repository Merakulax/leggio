/**
 * Leggio – KI-Transkription (Claude liest ein System als JSON) → neutrale Notenliste → MusicXML.
 * Gedacht für handschriftliche Lead Sheets (Real-Book-Stil), bei denen klassische OMR scheitert.
 * Experimentell: Rhythmen mit Triolen werden auf das Sechzehntelraster gerundet.
 */

import { neutralToMusicXML } from '../score/writer.js';

const DUR = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125 };
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "F#4" → 66, "Bb3" → 58; null bei Pause/Slash/unlesbar. */
export function sciToMidi(p) {
  const m = /^([A-Ga-g])(##|#|♯|bb|b|♭|x)?(-?\d)$/.exec(String(p || '').trim());
  if (!m) return null;
  const acc = { '#': 1, '♯': 1, '##': 2, x: 2, b: -1, '♭': -1, bb: -2 }[m[2] || ''] || 0;
  return 12 * (Number(m[3]) + 1) + SEMI[m[1].toUpperCase()] + acc;
}

function durOf(n) {
  let d = DUR[n.duration] ?? 1;
  let add = d / 2;
  for (let k = 0; k < (n.dots || 0); k++) { d += add; add /= 2; }
  if (n.triplet) d *= 2 / 3;
  return d;
}

/**
 * @param {Array<object>} systems  Antworten von /api/transcribe in Lesereihenfolge
 * @param {{title?:string}} [opts]
 * @returns {{xml:string, measureCount:number, uncertain:string[]}}
 */
export function transcriptionToMusicXML(systems, opts = {}) {
  const staffCount = Math.max(1, ...systems.map((s) => s.clefs?.length || 1));
  const staves = Array.from({ length: staffCount }, (_, k) => ({ clef: systems[0]?.clefs?.[k] === 'F' ? 'F' : 'G', notes: [] }));
  const timeSigs = [];
  const harmonies = [];
  const uncertain = [];
  let pos = 0, measureCount = 0, lastSig = '';
  let keyFifths = null;
  systems.forEach((sys, si) => {
    if (keyFifths === null && Number.isFinite(sys.keyFifths)) keyFifths = sys.keyFifths;
    const num = sys.timeNum > 0 ? sys.timeNum : 4, den = sys.timeDen > 0 ? sys.timeDen : 4;
    for (const u of sys.uncertain || []) uncertain.push(`System ${si + 1}: ${u}`);
    for (const m of sys.measures || []) {
      const sig = `${num}/${den}`;
      if (sig !== lastSig) { timeSigs.push({ beat: pos, num, den }); lastSig = sig; }
      const nominal = (num * 4) / den;
      let len = 0;
      for (const st of m.staves || []) {
        const k = Math.min(staffCount - 1, Math.max(0, (st.staff || 1) - 1));
        let t = 0, prevOnset = 0, prevDur = 0;
        for (const n of st.notes || []) {
          const d = durOf(n);
          const onset = n.chordWithPrevious ? prevOnset : t;
          if (!n.chordWithPrevious) { prevOnset = t; prevDur = d; t += d; }
          const midi = sciToMidi(n.pitch);
          if (midi !== null) staves[k].notes.push({ onset: pos + onset, dur: n.chordWithPrevious ? prevDur : d, midi });
        }
        len = Math.max(len, t);
      }
      for (const h of m.chordSymbols || []) if (h.symbol) harmonies.push({ beat: pos + (Number(h.beat) || 0), symbol: h.symbol });
      // Taktlänge: Nennwert, außer bei offensichtlichem Auftakt im ersten Takt
      const mlen = measureCount === 0 && len > 0 && len < nominal ? nominal : nominal;
      if (Math.abs(len - nominal) > 1e-6 && len > 0) uncertain.push(`Takt ${measureCount + 1}: Dauern ergeben ${+len.toFixed(2)} statt ${nominal} Viertel`);
      pos += mlen;
      measureCount++;
    }
  });
  const xml = neutralToMusicXML({
    title: opts.title || '', timeSigs: timeSigs.length ? timeSigs : [{ beat: 0, num: 4, den: 4 }],
    keyFifths: keyFifths ?? 0, staves, harmonies, totalBeats: pos,
    software: 'Leggio KI-Transkription (experimentell)',
  });
  return { xml, measureCount, uncertain };
}
