/**
 * Leggio – KI-Transkription (Claude liest ein System als JSON) → neutrale Notenliste → MusicXML.
 * Gedacht für handschriftliche Lead Sheets (Real-Book-Stil), bei denen klassische OMR scheitert.
 * Experimentell: Rhythmen mit Triolen werden auf das Sechzehntelraster gerundet.
 */

import { tr } from '../i18n.js';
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
  const dots = Math.max(0, Math.min(3, Math.floor(Number(n.dots) || 0))); // Schutz vor Unsinn
  for (let k = 0; k < dots; k++) { d += add; add /= 2; }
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
  const staves = Array.from({ length: staffCount }, (_, k) => ({ clef: ['F', 'C'].includes(systems[0]?.clefs?.[k]) ? systems[0].clefs[k] : 'G', notes: [] }));
  // offene Haltebögen je Zeile: Tonhöhe → Note, die verlängert wird
  const ties = Array.from({ length: staffCount }, () => new Map());
  const timeSigs = [];
  const harmonies = [];
  const uncertain = [];
  let pos = 0, measureCount = 0, lastSig = '', pickupBeats = 0;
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
        let t = 0;
        for (const n of st.notes || []) if (!n.chordWithPrevious) t += durOf(n);
        len = Math.max(len, t);
      }
      // Taktlänge: Nennwert; ein kürzerer erster Takt ist ein Auftakt
      const isPickup = measureCount === 0 && len > 1e-6 && len < nominal - 1e-6;
      const mlen = isPickup ? len : nominal;
      if (isPickup) pickupBeats = len;
      else if (Math.abs(len - nominal) > 1e-6 && len > 0) {
        const text = tr`Takt ${measureCount + 1}: Dauern ergeben ${+len.toFixed(2)} statt ${nominal} Viertel`;
        uncertain.push(len > nominal ? `${text} (${tr('Überhang abgeschnitten')})` : text);
      }
      for (const st of m.staves || []) {
        const k = Math.min(staffCount - 1, Math.max(0, (st.staff || 1) - 1));
        let t = 0, prevOnset = 0, prevDur = 0;
        const tieNext = new Map();
        for (const n of st.notes || []) {
          const d = durOf(n);
          const onset = n.chordWithPrevious ? prevOnset : t;
          if (!n.chordWithPrevious) { prevOnset = t; prevDur = d; t += d; }
          const dur = Math.min(n.chordWithPrevious ? prevDur : d, mlen - onset);
          if (dur <= 1e-6) continue; // übervoller Takt: nicht in den nächsten hineinlaufen lassen
          const midi = sciToMidi(n.pitch);
          if (midi === null) continue;
          const held = ties[k].get(midi);
          let note;
          if (held && Math.abs(held.onset + held.dur - (pos + onset)) < 1e-6) { held.dur += dur; note = held; } // Haltebogen: verlängern
          else { note = { onset: pos + onset, dur, midi }; staves[k].notes.push(note); }
          if (n.tieToNext) tieNext.set(midi, note);
        }
        ties[k] = tieNext;
      }
      for (const h of m.chordSymbols || []) if (h.symbol) harmonies.push({ beat: pos + Math.max(0, Math.min(mlen - 1e-6, Number(h.beat) || 0)), symbol: h.symbol });
      pos += mlen;
      measureCount++;
    }
  });
  const xml = neutralToMusicXML({
    title: opts.title || '', timeSigs: timeSigs.length ? timeSigs : [{ beat: 0, num: 4, den: 4 }],
    keyFifths: keyFifths ?? 0, staves, harmonies, totalBeats: pos, pickupBeats,
    software: 'Leggio KI-Transkription (experimentell)',
  });
  return { xml, measureCount, uncertain };
}
