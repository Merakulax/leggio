/**
 * Leggio – einfache MusicXML aus einer neutralen Notenliste schreiben.
 *
 * Quelle sind Notenereignisse mit Einsatz und Dauer in Vierteln (aus MIDI oder aus einer
 * KI-Transkription). Der Schreiber quantisiert auf ein Sechzehntelraster, verteilt auf Takte,
 * füllt Pausen, bindet über Taktstriche und wählt eine Schreibweise (♯/♭) passend zur Tonart.
 *
 * Bewusste Vereinfachungen (ehrlich): eine Stimme pro System (gleichzeitige Töne werden Akkorde,
 * die Dauer endet spätestens beim nächsten Einsatz), keine Triolen, keine Balken-/Halsrichtung,
 * keine Dynamik. Für Score-Following und eine lesbare Anzeige reicht das; als Notensatz zum
 * Ausdrucken taugt es nicht.
 *
 * Läuft ohne DOM in Node und im Browser.
 */

import { midiToNeutral, parseMidi } from './midifile.js';

const DIV = 4; // divisions pro Viertel → Sechzehntelraster
const TYPES = [ // Länge in Sechzehnteln → [type, dots]
  [16, 'whole', 0], [12, 'half', 1], [8, 'half', 0], [6, 'quarter', 1],
  [4, 'quarter', 0], [3, 'eighth', 1], [2, 'eighth', 0], [1, '16th', 0],
];
const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
const FLAT_NAMES = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];

// Krumhansl-Kessler-Profile für die Tonartschätzung
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Tonart (Quintenzirkel −7..7) aus Tonhöhen und Dauern schätzen. */
export function estimateKeyFifths(notes) {
  const hist = new Array(12).fill(0);
  for (const n of notes) hist[((n.midi % 12) + 12) % 12] += Math.max(0.25, Math.min(4, n.dur || 1));
  if (!hist.some((v) => v > 0)) return 0;
  let best = { score: -Infinity, fifths: 0 };
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [profile, minor] of [[MAJOR, false], [MINOR, true]]) {
      const r = correlate(hist, profile, tonic);
      if (r > best.score) {
        const majorTonic = minor ? (tonic + 3) % 12 : tonic; // Paralleltonart
        let f = (majorTonic * 7) % 12; // Halbtöne → Quinten
        if (f > 6) f -= 12;
        best = { score: r, fifths: f };
      }
    }
  }
  return best.fifths;
}

function correlate(hist, profile, tonic) {
  const n = 12;
  const xs = hist, ys = [];
  for (let i = 0; i < n; i++) ys.push(profile[(i - tonic + n) % n]);
  const mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

/** MIDI-Tonhöhe → {step, alter, octave} passend zur Tonart. */
export function spellPitch(midi, fifths = 0) {
  const pc = ((midi % 12) + 12) % 12;
  const table = fifths < 0 ? FLAT_NAMES : SHARP_NAMES;
  let [step, alter] = table[pc];
  // Sonderfälle in Kreuz-/B-Tonarten mit vielen Vorzeichen
  if (fifths >= 6 && pc === 5) { step = 'E'; alter = 1; }
  if (fifths >= 7 && pc === 0) { step = 'B'; alter = 1; }
  if (fifths <= -6 && pc === 11) { step = 'C'; alter = -1; }
  if (fifths <= -7 && pc === 4) { step = 'F'; alter = -1; }
  let octave = Math.floor(midi / 12) - 1;
  if (step === 'B' && alter === 1) octave -= 1;
  if (step === 'C' && alter === -1) octave += 1;
  return { step, alter, octave };
}

// Akkordsymbole (Lead Sheets) → <harmony>
const KINDS = [
  [/^(maj7|ma7|M7|Δ7?|j7)/, 'major-seventh'], [/^(maj9|ma9|Δ9)/, 'major-ninth'], [/^(m7b5|-7b5|ø7?|min7b5)/, 'half-diminished'],
  [/^(dim7|°7|o7)/, 'diminished-seventh'], [/^(dim|°|o)/, 'diminished'], [/^(m\(maj7\)|mM7|m\/maj7|-\(maj7\)|-Δ7?)/, 'major-minor'],
  [/^(m13|-13|min13)/, 'minor-13th'], [/^(m11|-11|min11)/, 'minor-11th'], [/^(m9|-9|min9)/, 'minor-ninth'], [/^(m7|-7|min7|mi7)/, 'minor-seventh'],
  [/^(m6|-6|min6)/, 'minor-sixth'], [/^(m|-|min|mi)(?![a])/, 'minor'], [/^(aug|\+)/, 'augmented'], [/^(13)/, 'dominant-13th'], [/^(11)/, 'dominant-11th'],
  [/^(9)/, 'dominant-ninth'], [/^(7sus4?|7sus)/, 'suspended-fourth'], [/^(7)/, 'dominant'], [/^(6\/9|69)/, 'major-sixth'], [/^(6)/, 'major-sixth'],
  [/^(sus2)/, 'suspended-second'], [/^(sus4?|sus)/, 'suspended-fourth'], [/^(5)/, 'power'], [/^(maj|ma|M)/, 'major'],
];

/** "F#m7b5/C" → { step:'F', alter:1, kind:'half-diminished', text:'m7b5', bass:{step:'C', alter:0} } oder null */
export function parseChordSymbol(sym) {
  const m = /^\s*([A-Ga-g])([#♯b♭]?)(.*?)(?:\/([A-Ga-g])([#♯b♭]?))?\s*$/.exec(String(sym || ''));
  if (!m) return null;
  const alt = (a) => (a === '#' || a === '♯' ? 1 : a === 'b' || a === '♭' ? -1 : 0);
  const rest = m[3] || '';
  let kind = 'major';
  for (const [re, k] of KINDS) if (re.test(rest)) { kind = k; break; }
  return { step: m[1].toUpperCase(), alter: alt(m[2]), kind, text: rest, bass: m[4] ? { step: m[4].toUpperCase(), alter: alt(m[5]) } : null };
}

/** offset: Abstand in Divisions vom Ereignis, vor dem das Symbol steht (für mehrere Akkorde über einer Note). */
export function harmonyXml({ symbol: sym, kind, degrees = [] }, offset = 0) {
  const off = offset ? `<offset>${offset}</offset>` : '';
  const c = parseChordSymbol(sym);
  // N.C. und Unlesbares: MusicXML verlangt einen Grundton; text="" blendet ihn aus
  if (!c) return `<harmony print-frame="no"><root><root-step text="">C</root-step></root><kind text="${esc(sym)}">none</kind>${off}</harmony>`;
  let x = `<harmony print-frame="no"><root><root-step>${c.step}</root-step>${c.alter ? `<root-alter>${c.alter}</root-alter>` : ''}</root>`;
  x += `<kind text="${esc(c.text)}">${kind || c.kind}</kind>`;
  if (c.bass) x += `<bass><bass-step>${c.bass.step}</bass-step>${c.bass.alter ? `<bass-alter>${c.bass.alter}</bass-alter>` : ''}</bass>`;
  for (const d of degrees) x += `<degree><degree-value>${d.value}</degree-value><degree-alter>${d.alter}</degree-alter><degree-type>${d.type}</degree-type></degree>`;
  return x + off + '</harmony>';
}

// XML 1.0 verbietet die meisten Steuerzeichen – sie würden DOMParser/OSMD zum Abbruch bringen.
export function esc(s) { return String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

/** Länge in Sechzehnteln in darstellbare Stücke zerlegen (größte zuerst). */
function splitLength(len) {
  const out = [];
  while (len > 0) {
    const t = TYPES.find(([l]) => l <= len);
    out.push(t);
    len -= t[0];
  }
  return out;
}

const MAX_VOICES = 4;
/** Um so viele Sechzehntel dürfen sich Töne beim Legato-Spiel überlappen, ohne dass eine eigene Stimme daraus wird. */
const LEGATO = 1;

/**
 * Töne einer Notenzeile auf Stimmen verteilen: Wer weiterklingt, während andere Töne einsetzen, bekommt eine eigene.
 * @param {Array<{onset:number, dur:number, midi:number}>} notes
 * @param {(beat:number)=>number} q  Viertel → Sechzehntel
 * @returns {Array<Array<{on:number, dur:number, pitches:number[]}>>} mindestens eine Stimme
 */
function voicesOf(notes, q) {
  const byOnset = new Map(), vels = new Map();
  for (const n of notes) {
    const on = Math.max(0, q(n.onset)), dur = Math.max(1, q(n.dur));
    if (!byOnset.has(on)) byOnset.set(on, new Map());
    const at = byOnset.get(on);
    at.set(n.midi, Math.max(at.get(n.midi) || 0, dur));
    if (n.vel) vels.set(on, n.vel);
  }
  const voices = [[]], end = (v) => (v.length ? v.at(-1).on + v.at(-1).dur : 0);
  for (const [on, at] of [...byOnset].sort((a, b) => a[0] - b[0])) {
    // Fast gleich lange Töne sind ein Akkord
    const chords = [];
    for (const [midi, dur] of [...at].sort((a, b) => b[1] - a[1])) {
      const c = chords.find((x) => x.dur - dur <= LEGATO);
      if (c) c.pitches.push(midi); else chords.push({ on, dur, vel: vels.get(on), pitches: [midi] });
    }
    for (const c of chords) c.pitches.sort((a, b) => a - b);
    // Angeschlagene Taste: Der Ton endet dort in jeder anderen Stimme
    for (const v of voices) { const last = v.at(-1); if (last && last.on < on && last.pitches.some((p) => at.has(p))) last.dur = Math.min(last.dur, on - last.on); }
    for (const c of chords.sort((a, b) => b.pitches.at(-1) - a.pitches.at(-1))) {
      let v = voices.find((x) => end(x) <= on + LEGATO && !(x.length && x.at(-1).on === on));
      if (!v && voices.length < MAX_VOICES) voices.push(v = []);
      if (!v) v = voices.filter((x) => x.at(-1).on < on).sort((a, b) => end(a) - end(b))[0];
      if (!v) { const same = voices[0].at(-1); same.pitches = [...same.pitches, ...c.pitches].sort((a, b) => a - b); continue; }
      const last = v.at(-1);
      if (last) last.dur = Math.min(last.dur, on - last.on);
      v.push(c);
    }
  }
  return voices;
}

/**
 * @param {{title?:string, timeSigs?:Array<{beat:number,num:number,den:number}>, keyFifths?:number|null,
 *          tempoBpm?:number|null, pickupBeats?:number, staves:Array<{clef:'G'|'F'|'C', notes:Array<{onset:number, dur:number, midi:number, vel?:number}>}>,
 *          harmonies?:Array<{beat:number, symbol:string, kind?:string, degrees?:Array<{value:number, alter:number, type:string}>}>, totalBeats?:number,
 *          software?:string, measureNumbers?:string[], composer?:string,
 *          spell?:(midi:number, beat:number) => {step:string, alter:number}|undefined,
 *          lyrics?:Array<{beat:number, text:string}>, marks?:Array<{beat:number, text:string}>, beams?:boolean}} input
 *   spell: Schreibweise eines Tons, der bei beat beginnt; ohne Angabe entscheidet die Tonart.
 *   vel: Anschlagstärke (1 bis 127), steht als dynamics an der Note.
 *   beams: Achtel je halbem Takt mit Balken verbinden, sonst stehen sie einzeln.
 *   lyrics: Text unter dem oberen System, an dem Ton oder der Pause, die bei beat beginnt. marks: Abschnittsnamen.
 * @returns {string} MusicXML 3.1 partwise
 */
export function neutralToMusicXML(input) {
  const staves = input.staves.length ? input.staves : [{ clef: 'G', notes: [] }];
  const allNotes = staves.flatMap((s) => s.notes);
  const fifths = Number.isFinite(input.keyFifths) ? input.keyFifths : estimateKeyFifths(allNotes);
  const q = (beat) => Math.round(beat * DIV);

  // Taktraster aufbauen
  const sigs = (input.timeSigs?.length ? input.timeSigs : [{ beat: 0, num: 4, den: 4 }]).slice().sort((a, b) => a.beat - b.beat);
  let lastEnd = allNotes.reduce((m, n) => Math.max(m, q(n.onset) + Math.max(1, q(n.dur))), 0);
  if (Number.isFinite(input.totalBeats)) lastEnd = Math.max(lastEnd, q(input.totalBeats));
  const measures = []; // { start, len, num, den }
  let pos = 0, si = 0;
  const pickup = Number.isFinite(input.pickupBeats) && input.pickupBeats > 0 ? q(input.pickupBeats) : 0;
  while (pos < Math.max(lastEnd, 1) || measures.length === 0) {
    while (si + 1 < sigs.length && q(sigs[si + 1].beat) <= pos) si++;
    const s = sigs[si];
    const full = Math.max(1, Math.round((s.num * 4 * DIV) / s.den));
    const len = measures.length === 0 && pickup > 0 && pickup < full ? pickup : full;
    measures.push({ start: pos, len, num: s.num, den: s.den, implicit: len < full });
    pos += len;
    if (measures.length > 5000) break;
  }

  // Pro System: Stimmen aus Akkorden mit quantisierten Einsätzen und Dauern
  const staffVoices = staves.map((st) => voicesOf(st.notes, q));

  const harmonies = (input.harmonies || []).map((h) => ({ pos: Math.max(0, q(h.beat)), symbol: h.symbol, kind: h.kind, degrees: h.degrees })).sort((a, b) => a.pos - b.pos);
  const lyrics = new Map((input.lyrics || []).map((l) => [q(l.beat), l.text]));
  const marks = (input.marks || []).map((m) => ({ pos: q(m.beat), text: m.text }));
  const pitchOf = (midi, on) => {
    const n = input.spell?.(midi, on / DIV);
    return n ? { ...n, octave: Math.round((midi - n.alter - STEP_PC[n.step]) / 12) - 1 } : spellPitch(midi, fifths);
  };
  /** Liedtext an der Stelle pos, nur einmal: höchste Stimme des oberen Systems */
  const sung = (pos, top) => { const text = top && lyrics.get(pos); return text ? `<lyric number="1"><syllabic>single</syllabic><text xml:space="preserve">${esc(text)}</text></lyric>` : ''; };
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="3.1">');
  if (input.title) out.push(`  <work><work-title>${esc(input.title)}</work-title></work>`);
  out.push(`  <identification>${input.composer ? `<creator type="composer">${esc(input.composer)}</creator>` : ''}<encoding><software>${esc(input.software || 'Leggio writer.js')}</software></encoding></identification>`);
  out.push('  <part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list>');
  out.push('  <part id="P1">');
  let prevSig = '';
  measures.forEach((m, mi) => {
    const number = input.measureNumbers?.[mi] ?? String(measures[0].implicit ? mi : mi + 1);
    out.push(`    <measure number="${esc(number)}"${m.implicit ? ' implicit="yes"' : ''}>`);
    const sig = `${m.num}/${m.den}`;
    if (mi === 0 || sig !== prevSig) {
      let attr = '      <attributes>';
      if (mi === 0) attr += `<divisions>${DIV}</divisions><key><fifths>${fifths}</fifths></key>`;
      attr += `<time><beats>${m.num}</beats><beat-type>${m.den}</beat-type></time>`;
      if (mi === 0) {
        attr += `<staves>${staves.length}</staves>`;
        staves.forEach((st, k) => { const [sign, line] = st.clef === 'F' ? ['F', 4] : st.clef === 'C' ? ['C', 3] : ['G', 2]; attr += `<clef number="${k + 1}"><sign>${sign}</sign><line>${line}</line></clef>`; });
      }
      attr += '</attributes>';
      out.push(attr);
      prevSig = sig;
    }
    if (mi === 0 && input.tempoBpm) {
      out.push(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(input.tempoBpm)}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${Math.round(input.tempoBpm)}"/></direction>`);
    }
    const mEnd = m.start + m.len;
    for (const k of marks) if (k.pos >= m.start && k.pos < mEnd) out.push(`      <direction placement="above"><direction-type><rehearsal enclosure="none">${esc(k.text)}</rehearsal></direction-type>${k.pos > m.start ? `<offset>${k.pos - m.start}</offset>` : ''}<staff>1</staff></direction>`);
    const inBar = (g) => g.on < mEnd && g.on + g.dur > m.start;
    const lines = staffVoices.flatMap((voices, k) => voices.flatMap((groups, v) => (v === 0 || groups.some(inBar) ? [{ groups, k, v }] : [])));
    lines.forEach(({ groups, k, v }, li) => {
      if (li > 0) out.push(`      <backup><duration>${m.len}</duration></backup>`);
      const staff = k + 1, voice = MAX_VOICES * k + v + 1, top = k === 0 && v === 0;
      // Ereignisse dieses Takts (inkl. hineinragender Noten aus dem Vortakt)
      const items = [];
      for (const g of groups) {
        if (!inBar(g)) continue;
        const gEnd = g.on + g.dur;
        const s = Math.max(g.on, m.start), e = Math.min(gEnd, mEnd);
        items.push({ s, e, vel: g.vel, pitches: g.pitches, on: g.on, tieIn: g.on < m.start, tieOut: gEnd > mEnd });
      }
      if (!items.length) {
        if (top) for (const h of harmonies) if (h.pos >= m.start && h.pos < mEnd) out.push(`      ${harmonyXml(h, h.pos - m.start)}`);
        if (top && lyrics.has(m.start) && m.len === 4 * DIV) { // eine ganze Pause stünde mitten im Takt und zöge den Text über den Taktstrich
          for (const at of [m.start, m.start + 2 * DIV]) out.push(`      <note><rest/><duration>${2 * DIV}</duration><voice>${voice}</voice><type>half</type><staff>${staff}</staff>${sung(at, top)}</note>`);
          return;
        }
        out.push(`      <note><rest measure="yes"/><duration>${m.len}</duration><voice>${voice}</voice><staff>${staff}</staff>${sung(m.start, top)}</note>`);
        return;
      }
      // Balken: aufeinanderfolgende Achtel innerhalb derselben zwei Schläge
      const joins = (a, b) => input.beams && a && b && a.e === b.s && a.e - a.s === DIV / 2 && b.e - b.s === DIV / 2 && Math.floor((a.s - m.start) / (2 * DIV)) === Math.floor((b.s - m.start) / (2 * DIV));
      const beamOf = (i) => { const from = joins(items[i - 1], items[i]), to = joins(items[i], items[i + 1]); return from || to ? `<beam number="1">${!from ? 'begin' : to ? 'continue' : 'end'}</beam>` : ''; };
      let cursor = m.start;
      // Akkordsymbole hängen am ersten Ereignis (Note/Pause) ab ihrem Schlag
      const pendingH = top ? harmonies.filter((h) => h.pos >= m.start && h.pos < mEnd) : [];
      // Alle Symbole bis upTo vor das Ereignis bei „at“ setzen; spätere bekommen einen <offset>
      const flushH = (upTo, at) => { while (pendingH.length && pendingH[0].pos <= upTo) { const h = pendingH.shift(); out.push(`      ${harmonyXml(h, Math.max(0, h.pos - at))}`); } };
      // Lücken der Nebenstimmen bleiben frei, sonst stünde das System voller Pausen
      const emitRest = (len) => {
        // Beginnt mitten in der Pause ein Stück Text, teilt es sie
        const cut = top ? [...lyrics.keys()].filter((at) => at > cursor && at < cursor + len).sort((a, b) => a - b)[0] - cursor : 0;
        if (cut > 0) { restOf(cut); emitRest(len - cut); } else restOf(len);
      };
      const restOf = (len) => { if (v > 0) { out.push(`      <forward><duration>${len}</duration><voice>${voice}</voice><staff>${staff}</staff></forward>`); cursor += len; return; } for (const [l, type, dots] of splitLength(len)) { flushH(cursor + l - 1, cursor); out.push(`      <note><rest/><duration>${l}</duration><voice>${voice}</voice><type>${type}</type>${'<dot/>'.repeat(dots)}<staff>${staff}</staff>${sung(cursor, top)}</note>`); cursor += l; } };
      for (const [i, it] of items.entries()) {
        if (it.s > cursor) emitRest(it.s - cursor);
        flushH(it.e - 1, it.s);
        const pieces = splitLength(it.e - it.s);
        pieces.forEach(([l, type, dots], pi) => {
          const tieStart = pi < pieces.length - 1 || it.tieOut;
          const tieStop = pi > 0 || it.tieIn;
          it.pitches.forEach((midi, ci) => {
            const p = pitchOf(midi, it.on);
            let x = it.vel ? `      <note dynamics="${+(it.vel / 0.9).toFixed(1)}">` : '      <note>';
            if (ci > 0) x += '<chord/>';
            x += `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;
            x += `<duration>${l}</duration>`;
            if (tieStop) x += '<tie type="stop"/>';
            if (tieStart) x += '<tie type="start"/>';
            x += `<voice>${voice}</voice><type>${type}</type>${'<dot/>'.repeat(dots)}<staff>${staff}</staff>`;
            if (!ci) x += beamOf(i);
            if (tieStop || tieStart) x += `<notations>${tieStop ? '<tied type="stop"/>' : ''}${tieStart ? '<tied type="start"/>' : ''}</notations>`;
            if (!ci && !pi && !it.tieIn) x += sung(it.s, top);
            x += '</note>';
            out.push(x);
          });
        });
        cursor = it.e;
      }
      if (cursor < mEnd && (v === 0 || li < lines.length - 1)) emitRest(mEnd - cursor);
    });
    out.push('    </measure>');
  });
  out.push('  </part>');
  out.push('</score-partwise>');
  return out.join('\n') + '\n';
}

/**
 * MIDI-Datei → MusicXML-Text (für Anzeige und Score-Following).
 * @param {Uint8Array|ArrayBuffer} bytes
 * @param {{title?:string, splitPitch?:number}} [opts]
 */
export function midiToMusicXML(bytes, opts = {}) {
  const midi = parseMidi(bytes);
  const neutral = midiToNeutral(midi, opts);
  if (!neutral.staves.some((s) => s.notes.length)) throw new Error('Die MIDI-Datei enthält keine (Nicht-Schlagzeug-)Noten');
  if (opts.title) neutral.title = opts.title;
  neutral.software = 'Leggio MIDI-Import (quantisiert, Sechzehntelraster)';
  return neutralToMusicXML(neutral);
}
