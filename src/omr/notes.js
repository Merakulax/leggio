/**
 * Leggio – MusicXML in eine *Notenliste mit Lage* zerlegen (für Overlay, Pixelprüfung und
 * Validator). Anders als das Score-Modell (src/score/musicxml.js), das nur Anschläge für das
 * Score-Following kennt, behält diese Sicht Notenzeile, Schlüssel, Schreibweise (Stufe/Vorzeichen),
 * Pausen, Notenwert und – falls vorhanden – die horizontale Lage aus der Quelle (`default-x`,
 * Taktbreite), wie Audiveris oder Notensatzprogramme sie schreiben.
 *
 * Takt-Indizes stimmen mit `parseMusicXML(...).measures` überein (Reihenfolge der ersten Stimme).
 */

import { lang, tr } from '../i18n.js';
import { parseXML } from '../score/musicxml.js';

const child = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n, name) => { const c = child(n, name); return c ? c.text.trim() : ''; };
const num = (n, name, d = NaN) => { const v = parseFloat(txt(n, name)); return Number.isFinite(v) ? v : d; };
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * 8va-Klammern ohne Ende: Audiveris verliert oft das „stop“ (vor allem bei Klammern über den Zeilenumbruch).
 * Ohne Gegenmittel läge die Zeile bis zum Schluss des Stücks eine Oktave daneben und jede Note darin gälte
 * als Fehler. Eine Klammer, der vor dem nächsten Beginn kein Ende folgt, gilt deshalb nur in ihrem Takt.
 * @returns {Set<object>} die betroffenen <octave-shift>-Elemente
 */
function openShifts(partMeasures) {
  const open = new Map(), bad = new Set();
  for (const m of partMeasures) for (const d of kids(m, 'direction')) for (const t of kids(d, 'direction-type')) for (const o of kids(t, 'octave-shift')) {
    const staff = txt(d, 'staff') || '1', type = o.attrs.type;
    if (type === 'stop') open.delete(staff);
    else if (type === 'down' || type === 'up') { if (open.has(staff)) bad.add(open.get(staff)); open.set(staff, o); }
  }
  for (const o of open.values()) bad.add(o);
  return bad;
}

/** Unter 8va/8vb liest sich die Zeile wie mit einem oktavierten Schlüssel. */
const withShift = (clef, shift) => ({ ...clef, octaveChange: (clef.octaveChange || 0) + shift });

/**
 * @param {string} text MusicXML (partwise)
 * @returns {{
 *   staffCount:number, parts:Array<{id:string, name:string, staves:number, firstStaff:number}>,
 *   measures:Array<{index:number, number:string, widthTenths:number|null, lenBeats:number,
 *     newSystem:boolean, newPage:boolean, movement?:boolean, timeSig:[number,number], free?:boolean, keyFifths:number, staffFifths:number[],
 *     clefs:Array<{sign:string,line:number,octaveChange:number}>,
 *     notes:Array<{id:string, staff:number, voice:string, rest:boolean, step?:string, alter?:number, octave?:number,
 *       midi?:number, onset:number, dur:number, type:string, dots:number, chord:boolean, grace:boolean,
 *       tieStop:boolean, defaultX:number|null, fifths:number, finger?:number, lyric?:string}>}>
 * }}
 */
export function extractNotes(text) {
  const root = parseXML(text);
  if (root.name !== 'score-partwise') throw new Error('Nur partwise-MusicXML wird für das Overlay unterstützt');
  const partList = child(root, 'part-list');
  const names = new Map(kids(partList, 'score-part').map((sp) => [sp.attrs.id, txt(sp, 'part-name')]));
  const parts = kids(root, 'part');
  // Zahl der Notenzeilen je Stimme (aus dem ersten <staves>, sonst 1)
  const partInfo = [];
  let staffCount = 0;
  for (const p of parts) {
    let staves = 1;
    for (const m of kids(p, 'measure')) {
      const a = child(m, 'attributes');
      const s = num(a, 'staves', NaN);
      if (Number.isFinite(s)) { staves = s; break; }
    }
    partInfo.push({ id: p.attrs.id, name: names.get(p.attrs.id) || '', staves, firstStaff: staffCount });
    staffCount += staves;
  }

  const partMeasures = parts.map((p) => kids(p, 'measure'));
  const endless = partMeasures.map(openShifts);
  const count = Math.max(0, ...partMeasures.map((m) => m.length));
  const state = partInfo.map((pi) => ({ divisions: 1, shift: Array(pi.staves).fill(0), fifths: Array(pi.staves).fill(0), time: [4, 4], clefs: Array.from({ length: pi.staves }, (_, k) => (k === 1 ? { sign: 'F', line: 4, octaveChange: 0 } : { sign: 'G', line: 2, octaveChange: 0 })) }));

  const measures = [];
  for (let mi = 0; mi < count; mi++) {
    const notes = [];
    let number = String(mi + 1), widthTenths = null, newSystem = mi === 0, newPage = mi === 0, lenBeats = 0;
    const clefsAtStart = [];
    const harmonies = [];
    const prevKey = state[0]?.fifths.join(), prevTime = state[0]?.time.join('/');
    const prevClefs = JSON.stringify(state.map((st) => st.clefs));
    for (let pi = 0; pi < parts.length; pi++) {
      const m = partMeasures[pi][mi];
      const st = state[pi];
      const info = partInfo[pi];
      if (!m) { for (let k = 0; k < info.staves; k++) clefsAtStart[info.firstStaff + k] = { ...st.clefs[k] }; continue; }
      if (pi === 0) {
        if (m.attrs.number !== undefined) number = m.attrs.number;
        const w = parseFloat(m.attrs.width);
        if (Number.isFinite(w)) widthTenths = w;
        const pr = child(m, 'print');
        if (pr) {
          if (pr.attrs['new-system'] === 'yes') newSystem = true;
          if (pr.attrs['new-page'] === 'yes') { newPage = true; newSystem = true; }
        }
      }
      let cursor = 0, lastOnset = 0, max = 0, clefsTaken = false;
      // Schlüsselwechsel mitten im Takt gelten ab ihrer Zeit für alle Stimmen der Zeile, nicht erst ab ihrer Stelle in der Datei
      const from = notes.length, clefMoves = [];
      const untilBar = new Set(); // Zeilen mit einer 8va-Klammer, die am Taktende aufhört
      const takeClefs = () => { if (clefsTaken) return; clefsTaken = true; for (let k = 0; k < info.staves; k++) clefsAtStart[info.firstStaff + k] = { ...st.clefs[k] }; };
      let seq = 0;
      for (const el of m.children) {
        if (el.name === 'attributes') {
          const d = num(el, 'divisions');
          if (d > 0) st.divisions = d;
          for (const key of kids(el, 'key')) { // ohne number für alle Zeilen; Bartók gibt den Händen auch verschiedene Vorzeichen
            const fifths = num(key, 'fifths', NaN), k = parseInt(key.attrs.number, 10) - 1;
            if (Number.isFinite(fifths)) st.fifths = st.fifths.map((v, i) => (k >= 0 && k !== i ? v : fifths));
          }
          const time = child(el, 'time');
          if (time) {
            const b = txt(time, 'beats').split('+').reduce((a, x) => a + Number(x), 0);
            const bt = Number(txt(time, 'beat-type'));
            if (b > 0 && bt > 0) st.time = [b, bt];
            st.free = !!child(time, 'senza-misura'); // so lang wie sein Inhalt; die Taktart davor gilt danach weiter
          }
          for (const c of kids(el, 'clef')) {
            const k = Math.max(1, parseInt(c.attrs.number || '1', 10)) - 1;
            if (k >= info.staves) continue;
            const was = st.clefs[k];
            st.clefs[k] = { sign: txt(c, 'sign') || 'G', line: num(c, 'line', NaN) || (txt(c, 'sign') === 'F' ? 4 : txt(c, 'sign') === 'C' ? 3 : 2), octaveChange: num(c, 'clef-octave-change', 0) };
            clefMoves.push({ staff: info.firstStaff + k, onset: cursor, seq, was, now: st.clefs[k] });
          }
          // Schlüssel am Taktanfang gelten für diesen Takt
          if (cursor === 0) continue;
          takeClefs();
        } else if (el.name === 'note') {
          takeClefs();
          const grace = !!child(el, 'grace');
          const dur = grace ? 0 : Math.max(0, num(el, 'duration', 0)) / st.divisions;
          const chord = !!child(el, 'chord');
          const onset = chord && !grace ? lastOnset : cursor;
          if (!chord && !grace) { lastOnset = cursor; cursor += dur; }
          max = Math.max(max, cursor, onset + dur);
          const staffNo = Math.min(info.staves, Math.max(1, parseInt(txt(el, 'staff') || '1', 10)));
          const p = child(el, 'pitch');
          const rest = !!child(el, 'rest');
          let tieStop = false, tieStart = false;
          const slurs = [];
          for (const t of el.children) for (const td of t.name === 'tie' ? [t] : t.name === 'notations' ? t.children : []) {
            if ((td.name === 'tie' || td.name === 'tied') && td.attrs.type === 'stop') tieStop = true;
            if ((td.name === 'tie' || td.name === 'tied') && td.attrs.type === 'start') tieStart = true;
            if (td.name === 'slur' && (td.attrs.type === 'start' || td.attrs.type === 'stop')) slurs.push({ type: td.attrs.type, number: td.attrs.number || '1', other: null });
          }
          const dx = parseFloat(el.attrs['default-x']);
          const n = {
            id: `${mi}:${pi}:${seq++}`, staff: info.firstStaff + staffNo - 1, voice: txt(el, 'voice') || '1', rest,
            onset, dur, type: txt(el, 'type'), dots: kids(el, 'dot').length, tuplet: tupletOf(el), chord, grace, tieStop,
            defaultX: Number.isFinite(dx) ? dx : null,
            clef: withShift(st.clefs[staffNo - 1], st.shift[staffNo - 1]), shift: st.shift[staffNo - 1], fifths: st.fifths[staffNo - 1],
          };
          if (n.defaultX !== null && el.attrs['relative-x'] === '0') n.placed = true; // von Hand gesetzt (places.js)
          if (tieStart) n.tieStart = true;
          if (slurs.length) n.slurs = slurs;
          const fingers = kids(el, 'notations').flatMap((x) => kids(x, 'technical')).flatMap((x) => kids(x, 'fingering')).map((x) => /[1-5]/.exec(x.text)?.[0]).filter(Boolean);
          if (fingers.length) n.finger = +fingers[0]; // Fingerwechsel „4-1“: Angeschlagen wird mit dem ersten
          if (p) {
            n.step = txt(p, 'step').toUpperCase();
            n.alter = num(p, 'alter', 0);
            n.octave = num(p, 'octave', 4);
            n.midi = 12 * (n.octave + 1) + (SEMI[n.step] ?? 0) + n.alter;
            const acc = txt(el, 'accidental');
            if (acc) n.accidental = acc;
          } else if (!rest) {
            continue; // unpitched
          }
          if (rest) {
            const r = child(el, 'rest'), ds = txt(r, 'display-step').toUpperCase(), dOct = num(r, 'display-octave', NaN);
            if (r.attrs.measure === 'yes') n.measureRest = true;
            if (el.attrs['print-object'] === 'no') n.hidden = true; // Füllpause, steht nicht im Druck
            if (/^[A-G]$/.test(ds) && Number.isFinite(dOct)) n.display = { step: ds, octave: dOct };
          }
          const lyric = child(el, 'lyric');
          if (lyric) n.lyric = txt(lyric, 'text');
          notes.push(n);
        } else if (el.name === 'harmony') {
          const off = num(el, 'offset', 0) / st.divisions;
          harmonies.push({ onset: cursor + (Number.isFinite(off) ? off : 0), text: chordText(el) });
        } else if (el.name === 'direction') {
          for (const t of kids(el, 'direction-type')) for (const o of kids(t, 'octave-shift')) {
            const k = Math.min(info.staves, Math.max(1, parseInt(txt(el, 'staff') || '1', 10))) - 1;
            const oct = Math.round((parseInt(o.attrs.size || '8', 10) - 1) / 7);
            untilBar.delete(k);
            if (endless[pi].has(o)) untilBar.add(k);
            if (o.attrs.type === 'stop') st.shift[k] = 0;
            else if (o.attrs.type === 'down') st.shift[k] = oct; // 8va: tiefer gedruckt, als es klingt
            else if (o.attrs.type === 'up') st.shift[k] = -oct;
          }
        } else if (el.name === 'backup') {
          cursor = Math.max(0, cursor - num(el, 'duration', 0) / st.divisions);
        } else if (el.name === 'forward') {
          cursor += num(el, 'duration', 0) / st.divisions;
          max = Math.max(max, cursor);
        }
      }
      takeClefs();
      // Ein Wechsel mitten im Takt gilt ab seiner Zählzeit für alle Stimmen der Zeile, gleich, in welcher Reihenfolge sie in der Datei stehen
      for (const staff of new Set(clefMoves.filter((c) => c.onset > 0).map((c) => c.staff))) {
        const moves = clefMoves.filter((c) => c.staff === staff), inTime = [...moves].sort((a, b) => a.onset - b.onset);
        for (const n of notes.slice(from)) {
          if (n.staff !== staff) continue;
          const seq = +n.id.split(':')[2], c = inTime.findLast((o) => (n.grace && Math.abs(o.onset - n.onset) < 1e-9 ? seq >= o.seq : o.onset < n.onset + 1e-9));
          n.clef = withShift(c ? c.now : moves[0].was, n.shift);
        }
      }
      for (const k of untilBar) st.shift[k] = 0;
      lenBeats = Math.max(lenBeats, max);
    }
    const st0 = state[0] || { time: [4, 4], fifths: [0] };
    const nominal = (st0.time[0] * 4) / st0.time[1];
    measures.push({
      index: mi, number, widthTenths, lenBeats: lenBeats > 1e-9 ? lenBeats : nominal, nominalBeats: nominal,
      newSystem, newPage, ...(partMeasures[0][mi]?.attrs.id?.startsWith('satz-') ? { movement: true } : {}), timeSig: st0.time.slice(), ...(st0.free ? { free: true } : {}), keyFifths: st0.fifths[0], staffFifths: state.flatMap((st) => st.fifths), clefs: clefsAtStart, notes, harmonies,
      changes: {
        key: mi === 0 || st0.fifths.join() !== prevKey,
        time: mi === 0 || st0.time.join('/') !== prevTime,
        clef: mi === 0 || JSON.stringify(state.map((st) => st.clefs)) !== prevClefs,
      },
    });
  }
  linkBows(measures, parts.length);
  return { staffCount, parts: partInfo, measures };
}

/**
 * Bogenenden verbinden: tieTo/tieFrom und slurs[].other nennen die Note am anderen Ende. Fehlt die Angabe,
 * hängt der Bogen in der Luft.
 */
function linkBows(measures, partCount) {
  measures.forEach((m, mi) => {
    for (const n of m.notes) {
      if (!n.tieStart) continue;
      const fits = (o, at) => o !== n && o.tieStop && !o.tieFrom && o.staff === n.staff && o.midi === n.midi && Math.abs(o.onset - at) < 1e-3;
      const part = n.id.split(':')[1], end = n.onset + n.dur;
      const o = m.notes.find((x) => fits(x, end)) || (end > m.lenBeats - 1e-3 && measures[mi + 1]?.notes.find((x) => x.id.split(':')[1] === part && fits(x, 0)));
      if (o) { n.tieTo = o.id; o.tieFrom = n.id; }
    }
  });
  for (let pi = 0; pi < partCount; pi++) {
    // Dieselbe Nummer darf in beiden Händen zugleich offen sein: Ein Ende gehört zuerst zum Anfang in seiner Stimme, dann in seiner Zeile
    let open = [];
    for (const m of measures) {
      const mine = m.notes.filter((n) => n.slurs && +n.id.split(':')[1] === pi).sort((a, b) => a.onset - b.onset || !!b.grace - !!a.grace || a.id.split(':')[2] - b.id.split(':')[2]);
      for (const n of mine) for (const type of ['stop', 'start']) for (const s of n.slurs.filter((x) => x.type === type)) {
        const near = (o) => (o.n.staff === n.staff ? 1 + (o.n.voice === n.voice) : 0), all = open.filter((o) => o.s.number === s.number);
        if (type === 'start') open = [...open.filter((o) => o.s.number !== s.number || near(o) < 2), { n, s }];
        else if (all.length) {
          const a = all.reduce((x, y) => (near(y) >= near(x) ? y : x));
          s.other = a.n.id; a.s.other = n.id; open = open.filter((o) => o !== a);
        }
      }
    }
  }
}

/** Zahl der N-tole (3, 5 …), 0 ohne. */
function tupletOf(el) {
  const tm = child(el, 'time-modification'), a = num(tm, 'actual-notes', 0);
  return tm && a > 0 && a !== num(tm, 'normal-notes', 0) ? a : 0;
}

const NAMES_DE = { C: 'c', D: 'd', E: 'e', F: 'f', G: 'g', A: 'a', B: 'h' };

/** Kurzname einer Note für Beschriftungen, z. B. "fis''", "b'", "C"; auf Englisch "F♯5", "B♭4", "C2". */
export function noteLabel(n) {
  if (n.rest) return tr('Pause');
  if (lang() !== 'de') return noteSign(n);
  let base = NAMES_DE[n.step];
  if (n.alter === 1) base = n.step === 'E' ? 'eis' : n.step === 'B' ? 'his' : base + 'is';
  else if (n.alter === 2) base += 'isis';
  else if (n.alter === -1) base = n.step === 'B' ? 'b' : n.step === 'E' ? 'es' : n.step === 'A' ? 'as' : base + 'es';
  else if (n.alter === -2) base = n.step === 'E' ? 'eses' : n.step === 'A' ? 'ases' : base + 'eses';
  const o = n.octave;
  if (o >= 4) return base + "'".repeat(o - 3);
  if (o === 3) return base;
  const up = base[0].toUpperCase() + base.slice(1);
  return o === 2 ? up : up + ','.repeat(2 - o);
}

/** Wissenschaftliche Schreibweise für die Anzeige: "F♯5", "B♭3". */
export const noteSign = (n) => `${n.step}${n.alter > 0 ? '♯'.repeat(n.alter) : '♭'.repeat(-n.alter || 0)}${n.octave}`;

const KIND_TEXT = { major: '', minor: 'm', augmented: '+', diminished: 'dim', dominant: '7', 'major-seventh': 'maj7', 'minor-seventh': 'm7', 'diminished-seventh': 'dim7', 'augmented-seventh': '+7', 'half-diminished': 'm7b5', 'major-minor': 'm(maj7)', 'major-sixth': '6', 'minor-sixth': 'm6', 'dominant-ninth': '9', 'major-ninth': 'maj9', 'minor-ninth': 'm9', 'dominant-11th': '11', 'dominant-13th': '13', 'suspended-second': 'sus2', 'suspended-fourth': 'sus4', power: '5', none: 'N.C.' };

/** <harmony> → „F#m7b5/C“ */
function chordText(el) {
  const kindEl = child(el, 'kind');
  const kind = kindEl?.text?.trim() || 'major';
  const kt = kindEl?.attrs?.text;
  if (kind === 'none') return kt || 'N.C.';
  const root = child(el, 'root');
  const acc = (a) => (a > 0 ? '#'.repeat(a) : 'b'.repeat(-a));
  let s = root ? txt(root, 'root-step') + acc(num(root, 'root-alter', 0)) : '';
  s += kt !== undefined ? kt : (KIND_TEXT[kind] ?? kind);
  const bass = child(el, 'bass');
  if (bass) s += '/' + txt(bass, 'bass-step') + acc(num(bass, 'bass-alter', 0));
  return s;
}

const CLEF_TEXT = (c, say) => (c.sign === 'G' ? say('Violinschlüssel') : c.sign === 'F' ? say('Bassschlüssel') : c.sign === 'C' ? say('C-Schlüssel (Linie {0})', c.line) : c.sign) + (c.octaveChange ? ` ${c.octaveChange > 0 ? '+' : ''}${c.octaveChange * 8}` : '');

/** Wissenschaftliche Schreibweise für Prompts: "F#5", "Bb3". */
export function noteSci(n) {
  if (n.rest) return 'rest';
  const acc = n.alter === 1 ? '#' : n.alter === 2 ? '##' : n.alter === -1 ? 'b' : n.alter === -2 ? 'bb' : '';
  return `${n.step}${acc}${n.octave}`;
}

const TYPE_SHORT = { whole: '1', half: '2', quarter: '4', eighth: '8', '16th': '16', '32nd': '32', breve: '0' };

/**
 * Kompakte Textfassung eines Takts für das Sprachmodell, je Notenzeile:
 * "T. 12 | Zeile 1: D5/4 [G4 B4 D5]/2 rest/4 | Zeile 2: G2/2. "
 * Vorschlagsnoten stehen vor ihrer Hauptnote als „Vorschlag(E5/16 F#5/16)“.
 * Die Prompts erklären genau diese deutschen Wörter; für die Anzeige übersetzt say = tr sie.
 */
export function measureToText(m, staffNames, say = (text, ...v) => text.replace(/\{(\d)\}/g, (_, i) => v[i])) {
  const parts = [];
  const nameOf = (k) => staffNames?.[k] || say('Zeile {0}', k + 1);
  const byStaff = new Map();
  for (const n of m.notes) {
    if (!byStaff.has(n.staff)) byStaff.set(n.staff, []);
    byStaff.get(n.staff).push(n);
  }
  for (const [staff, notes] of [...byStaff.entries()].sort((a, b) => a[0] - b[0])) {
    const groups = [];
    // stabile Sortierung: Vorschläge vor der Hauptnote mit gleichem Einsatz, in Notenreihenfolge
    for (const n of notes.slice().sort((a, b) => a.onset - b.onset || (a.grace === b.grace ? 0 : a.grace ? -1 : 1) || (a.voice === b.voice ? 0 : a.voice > b.voice ? 1 : -1))) {
      if (n.grace) {
        const last = groups[groups.length - 1];
        if (last?.grace && Math.abs(last.onset - n.onset) < 1e-6 && last.voice === n.voice) last.notes.push(n);
        else groups.push({ onset: n.onset, voice: n.voice, grace: true, notes: [n] });
        continue;
      }
      const g = groups.find((x) => !x.grace && Math.abs(x.onset - n.onset) < 1e-6 && x.voice === n.voice && x.rest === n.rest);
      if (g && !n.rest) g.notes.push(n); else groups.push({ onset: n.onset, voice: n.voice, rest: n.rest, notes: [n] });
    }
    const tokens = groups.map((g) => {
      if (g.grace) return `${say('Vorschlag')}(${g.notes.map((n) => `${noteSci(n)}/${TYPE_SHORT[n.type] || '?'}`).join(' ')})`;
      const n = g.notes[0];
      const dur = (TYPE_SHORT[n.type] || (n.measureRest ? say('Takt') : '?')) + '.'.repeat(n.dots || 0) + (n.tuplet ? `(${n.tuplet})` : '');
      const head = g.notes.length > 1 ? `[${g.notes.map(noteSci).join(' ')}]` : noteSci(n);
      return `${head}/${dur}${n.tieStop ? `(${say('gebunden')})` : ''}`;
    });
    const label = nameOf(staff);
    parts.push(`${label}: ${tokens.join(' ')}`);
  }
  // Wechsel von Schlüssel/Tonart/Taktart und Akkordsymbole mitgeben, damit Claude sie prüfen kann
  const head = [];
  if (m.changes?.clef && m.clefs?.length) head.push(`${say('Schlüssel')}: ${m.clefs.map((c, k) => `${nameOf(k)} ${CLEF_TEXT(c, say)}`).join(', ')}`);
  if (m.changes?.key) head.push(`${say('Tonart')}: ${m.keyFifths > 0 ? `${m.keyFifths}#` : m.keyFifths < 0 ? `${-m.keyFifths}b` : say('keine Vorzeichen')}`);
  if (m.changes?.time) head.push(say('Takt: {0}', m.timeSig.join('/')));
  if (m.harmonies?.length) head.push(`${say('Akkorde')}: ${m.harmonies.map((h) => `${h.text}@${+h.onset.toFixed(2)}`).join(' ')}`);
  return `${say('T. {0}', m.number)}${head.length ? ` [${head.join('; ')}]` : ''} | ${parts.join(' | ') || say('leer')}`;
}
