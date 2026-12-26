/**
 * Leggio – MusicXML-Parser.
 *
 * Wandelt MusicXML-Text (partwise oder timewise, auch komprimiertes .mxl) in das Score-Modell aus
 * docs/ARCHITECTURE.md um: Takte, Anschlagsgruppen (alle Stimmen/Systeme zusammengeführt) und die
 * aufgefaltete Spielreihenfolge (`performance`) mit Wiederholungen, Volten, D.C./D.S./Fine/Coda.
 * Läuft ohne DOM in Node und im Browser (eigener kleiner XML-Parser, eigener ZIP-Leser).
 */

import { quartersPerMinute } from './tempo.js';
import { readDynamic, readDynamicWord, readTouchWord, touchOf } from './dynamics.js';
import { readSwingWord, swingOf } from './swing.js';
import { readTempoWord } from './tempomap.js';

// ---------------------------------------------------------------------------------------------
// Minimal XML parser
// ---------------------------------------------------------------------------------------------

const NAMED_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : m;
  });
}

function isSpace(c) { return c === 32 || c === 9 || c === 10 || c === 13; }

/**
 * Parse an XML document into a light tree: { name, attrs, children, text }.
 * Tolerant: unknown entities are kept verbatim, unclosed elements are closed at EOF,
 * stray closing tags are ignored. Namespace prefixes are kept as part of the name.
 * @param {string} text
 * @returns {{name:string, attrs:Object<string,string>, children:Array, text:string}}
 */
export function parseXML(text) {
  if (typeof text !== 'string') throw new TypeError('parseXML: string expected');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const doc = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [doc];
  let cur = doc;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) { if (cur !== doc) cur.text += decodeEntities(text.slice(i)); break; }
    if (lt > i && cur !== doc) cur.text += decodeEntities(text.slice(i, lt));
    const c1 = text.charCodeAt(lt + 1);
    if (c1 === 33 /* ! */) {
      if (text.startsWith('<!--', lt)) {
        const e = text.indexOf('-->', lt + 4);
        i = e < 0 ? n : e + 3;
      } else if (text.startsWith('<![CDATA[', lt)) {
        const e = text.indexOf(']]>', lt + 9);
        cur.text += text.slice(lt + 9, e < 0 ? n : e);
        i = e < 0 ? n : e + 3;
      } else {
        // <!DOCTYPE ...> possibly with an internal subset in [ ... ]
        let j = lt + 2, depth = 0, quote = 0;
        for (; j < n; j++) {
          const c = text.charCodeAt(j);
          if (quote) { if (c === quote) quote = 0; continue; }
          if (c === 34 || c === 39) quote = c;
          else if (c === 91) depth++;
          else if (c === 93) depth--;
          else if (c === 62 && depth <= 0) break;
        }
        i = j + 1;
      }
      continue;
    }
    if (c1 === 63 /* ? */) {
      const e = text.indexOf('?>', lt + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (c1 === 47 /* / */) {
      const e = text.indexOf('>', lt + 2);
      const name = text.slice(lt + 2, e < 0 ? n : e).trim();
      // pop up to the matching open element (ignore stray closing tags)
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) { stack.length = k; cur = stack[k - 1]; break; }
      }
      i = e < 0 ? n : e + 1;
      continue;
    }
    // start tag
    let j = lt + 1;
    while (j < n) {
      const c = text.charCodeAt(j);
      if (isSpace(c) || c === 62 || c === 47) break;
      j++;
    }
    const name = text.slice(lt + 1, j);
    if (!name) { // a lone '<' in text; keep it literally
      if (cur !== doc) cur.text += '<';
      i = lt + 1;
      continue;
    }
    const node = { name, attrs: {}, children: [], text: '' };
    let selfClose = false;
    while (j < n) {
      while (j < n && isSpace(text.charCodeAt(j))) j++;
      const c = text.charCodeAt(j);
      if (c === 62) { j++; break; }
      if (c === 47) { selfClose = true; j++; continue; }
      let k = j;
      while (k < n) {
        const d = text.charCodeAt(k);
        if (d === 61 || isSpace(d) || d === 62 || d === 47) break;
        k++;
      }
      const an = text.slice(j, k);
      while (k < n && isSpace(text.charCodeAt(k))) k++;
      let av = '';
      if (text.charCodeAt(k) === 61) {
        k++;
        while (k < n && isSpace(text.charCodeAt(k))) k++;
        const q = text.charCodeAt(k);
        if (q === 34 || q === 39) {
          const e = text.indexOf(q === 34 ? '"' : "'", k + 1);
          av = text.slice(k + 1, e < 0 ? n : e);
          k = e < 0 ? n : e + 1;
        } else { // unquoted value (not well-formed, but harmless)
          let e = k;
          while (e < n && !isSpace(text.charCodeAt(e)) && text.charCodeAt(e) !== 62) e++;
          av = text.slice(k, e);
          k = e;
        }
      }
      if (an) node.attrs[an] = decodeEntities(av);
      if (k === j) k++; // safety: always make progress
      j = k;
    }
    cur.children.push(node);
    if (!selfClose) { stack.push(node); cur = node; }
    i = j;
  }
  const root = doc.children.find((c) => c.name && c.name[0] !== '#');
  if (!root) throw new Error('XML: kein Wurzelelement gefunden');
  return root;
}

function child(node, name) {
  if (!node) return null;
  const ch = node.children;
  for (let i = 0; i < ch.length; i++) if (ch[i].name === name) return ch[i];
  return null;
}
function childrenOf(node, name) { return node ? node.children.filter((c) => c.name === name) : []; }
function textOf(node, name) { const c = child(node, name); return c ? c.text.trim() : ''; }
function numOf(node, name, dflt = NaN) {
  const t = textOf(node, name);
  if (t === '') return dflt;
  const v = Number(t);
  return Number.isFinite(v) ? v : dflt;
}
function descend(node, name, out = []) {
  for (const c of node.children) { if (c.name === name) out.push(c); descend(c, name, out); }
  return out;
}

// ---------------------------------------------------------------------------------------------
// MusicXML → Score
// ---------------------------------------------------------------------------------------------

const STEP_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** MIDI-Nummer einer <note>, null ohne brauchbare Tonhöhe. */
function midiOf(el, transpose) {
  const p = child(el, 'pitch');
  const step = p && STEP_SEMITONE[textOf(p, 'step').toUpperCase()], octave = p ? numOf(p, 'octave') : NaN;
  if (!p || step === undefined || !Number.isFinite(octave)) return null;
  const midi = Math.round(12 * (octave + 1) + step + numOf(p, 'alter', 0) + transpose);
  return midi < 0 || midi > 127 ? null : midi;
}
const ORNAMENTS = { 'trill-mark': 'trill', turn: 'turn', 'delayed-turn': 'turn', mordent: 'mordent', 'inverted-mordent': 'short' };
const ALTER = { sharp: 1, flat: -1, natural: 0, 'double-sharp': 2, 'flat-flat': -2 };
/**
 * Verzierung einer <note> mit den Nachbartönen aus der Tonart; ein Vorzeichen am Zeichen geht vor. Vorzeichen im Takt zählen nicht mit.
 * @returns {null | {kind:'trill'|'turn'|'mordent'|'short', up:number, down:number}}  short: Pralltriller
 */
function ornamentOf(el, midi, fifths) {
  const signs = childrenOf(el, 'notations').flatMap((n) => childrenOf(n, 'ornaments')).flatMap((o) => o.children), kind = signs.map((s) => ORNAMENTS[s.name]).find(Boolean), p = child(el, 'pitch');
  if (!kind || !p) return null;
  const letters = 'CDEFGAB', i = letters.indexOf(textOf(p, 'step').toUpperCase()), home = midi - numOf(p, 'alter', 0), marks = signs.filter((s) => s.name === 'accidental-mark');
  const next = (dir) => {
    const k = (i + dir + 7) % 7, order = 'FCGDAEB'.indexOf(letters[k]), wrap = k === 0 && dir > 0 ? 12 : k === 6 && dir < 0 ? -12 : 0;
    const given = marks.find((m) => (m.attrs.placement === 'below') === (dir < 0)), alter = ALTER[given?.text.trim()] ?? (order < fifths ? 1 : 6 - order < -fifths ? -1 : 0);
    return home - STEP_SEMITONE[letters[i]] + STEP_SEMITONE[letters[k]] + wrap + alter;
  };
  return { kind, up: next(1), down: next(-1) };
}
const BEAT_KEY = 5040; // beat quantisation for merging parts (divisible by 2..10, 12, 16, ...)
const isYes = (v) => v !== undefined && v !== null && v !== '' && v !== 'no';

function parseEndingNumbers(str) {
  const out = [];
  for (const tok of String(str || '').split(/[,\s]+/)) {
    if (!tok) continue;
    const r = /^(\d+)\s*-\s*(\d+)$/.exec(tok);
    if (r) { for (let k = +r[1]; k <= +r[2] && k < +r[1] + 32; k++) out.push(k); continue; }
    const v = parseInt(tok, 10);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

/** Convert score-timewise (measure > part) into partwise structure (part > measure). */
function timewiseToPartwise(root) {
  const parts = new Map();
  for (const m of childrenOf(root, 'measure')) {
    for (const p of childrenOf(m, 'part')) {
      const id = p.attrs.id || '';
      if (!parts.has(id)) parts.set(id, { name: 'part', attrs: { id }, children: [], text: '' });
      parts.get(id).children.push({ name: 'measure', attrs: m.attrs, children: p.children, text: '' });
    }
  }
  return [...parts.values()];
}

/** <sound><swing>: straight, or how long the first note of a pair is compared to the second. */
function readSwing(sound) {
  const s = child(sound, 'swing');
  if (!s) return null;
  return child(s, 'straight') ? { style: 'straight' } : swingOf(numOf(s, 'first', 0), numOf(s, 'second', 0), textOf(s, 'swing-type'));
}

/** <metronome> written with notes: two eighths = quarter and eighth under a triplet, or dotted eighth and 16th. */
function swingFromNotes(metronome) {
  const notes = metronome ? childrenOf(metronome, 'metronome-note') : [];
  if (notes.length !== 4) return null;
  const [a, b, c, d] = notes.map((n) => ({ type: textOf(n, 'metronome-type'), dots: childrenOf(n, 'metronome-dot').length, triplet: !!child(n, 'metronome-tuplet') }));
  const longer = { eighth: 'quarter', '16th': 'eighth' }[a.type], shorter = { eighth: '16th', '16th': '32nd' }[a.type];
  if (!longer || b.type !== a.type || a.triplet || a.dots || b.dots) return null;
  if (c.triplet && c.type === longer && d.type === a.type) return swingOf(2, 1, a.type);
  return !c.triplet && c.type === a.type && c.dots === 1 && d.type === shorter ? swingOf(3, 1, a.type) : null;
}

/**
 * Gebrochene Akkorde eines Anschlags. Steht die Wellenlinie nur an einem Ton, gilt sie dem ganzen Akkord. Gleiche Nummer = eine
 * Linie durch beide Notenzeilen; ohne Nummer bricht jede Zeile für sich.
 * @returns {Array<{pitches:number[], down:boolean}>} Töne in Spielfolge
 */
function rollsOf(chords) {
  const rolls = new Map();
  for (const { tones, waves } of chords) for (const w of waves) {
    if (!rolls.has(w.id)) rolls.set(w.id, { pitches: new Set(), down: false });
    const roll = rolls.get(w.id);
    for (const p of waves.length > 1 ? tones.filter((t) => t === w.midi) : tones) roll.pitches.add(p);
    roll.down ||= w.down;
  }
  return [...rolls.values()].filter((r) => r.pitches.size > 1).map((r) => ({ pitches: [...r.pitches].sort((a, b) => (r.down ? b - a : a - b)), down: r.down }));
}

/**
 * Parse MusicXML text into the Score model (see docs/ARCHITECTURE.md).
 * Extra fields beyond the contract: `performanceMeasures` ([{ measureIndex, perfBeat }] for every
 * performed measure, also empty ones), `totalPerfBeats`, and per measure `repeat`/`ending` info.
 * @param {string} text
 * @param {{defaultTempo?: number, maxPerformedMeasures?: number}} [opts]
 * @returns {object} Score
 */
export function parseMusicXML(text, opts = {}) {
  const root = parseXML(text);
  let parts;
  if (root.name === 'score-partwise') parts = childrenOf(root, 'part');
  else if (root.name === 'score-timewise') parts = timewiseToPartwise(root);
  else throw new Error(`Kein MusicXML: Wurzelelement <${root.name}>`);
  if (!parts.length) throw new Error('MusicXML enthält keine Stimmen (<part>)');

  let title = textOf(child(root, 'work'), 'work-title') || textOf(root, 'movement-title');
  if (!title) {
    const cw = descend(root, 'credit-words')[0];
    if (cw) title = cw.text.trim();
  }

  const partMeasures = parts.map((p) => childrenOf(p, 'measure'));
  const measureCount = Math.max(...partMeasures.map((m) => m.length));
  const partState = parts.map(() => ({ divisions: 1, transpose: 0, held: new Map() })); // held: „Ton|Schlag“, an dem ein Haltebogen ankommt → angeschlagene Note

  const measures = [];
  const events = [], sounding = [];
  let timeSig = [4, 4];
  let startBeat = 0;
  let tempoBpm = null;
  const tempoMarks = [];       // tempo changes and fermatas where they are written, see tempomap.js
  const dynamicMarks = [];     // p, f, hairpins, pedal where they are written, see dynamics.js
  const open = new Map();      // hairpins and pedals still running: „kind/part/number“ → mark
  const swingMarks = [];       // „Swing“, „Straight“, <swing>, see swing.js
  const dashes = new Map();    // open dashed lines after a tempo word: number → its mark
  let openEnding = null;       // ending numbers currently open (spans measures)
  let endingGroup = -1;
  let prevHadEnding = false;

  for (let mi = 0; mi < measureCount; mi++) {
    const info = {
      repeatForward: false, repeatBackward: false, times: 0,
      endingStart: null, endingStop: false,
      segno: false, coda: false, fine: false, tocoda: false, dacapo: false, dalsegno: false,
    };
    const onsets = new Map(); // beatKey → { beat, pitches:Set, lens:Map, graces }
    let maxLen = 0;
    let number = String(mi + 1);
    let implicit = false;
    let endHold = false, sectionEnd = false;
    const movement = partMeasures[0]?.[mi]?.attrs.id?.startsWith('satz-');

    for (let pi = 0; pi < parts.length; pi++) {
      const mNode = partMeasures[pi][mi];
      if (!mNode) continue;
      const st = partState[pi];
      if (pi === 0 || !partMeasures[0][mi]) {
        if (mNode.attrs.number !== undefined) number = mNode.attrs.number;
        implicit = mNode.attrs.implicit === 'yes';
      }
      let cursor = 0;      // in beats (quarter notes)
      let lastOnset = 0;
      let chord = null;    // Töne des laufenden Akkords und die Wellenlinien an ihnen
      let touch = null;    // Artikulation der Note, zu der auch die folgenden Akkordtöne gehören
      let graces = [], before = []; // Vorschläge: noch ohne Hauptnote, vor der aktuellen Note
      let partMax = 0;

      const handleSound = (s) => {
        const a = s.attrs;
        if (a.tempo !== undefined && tempoBpm === null) {
          const t = Number(a.tempo);
          if (Number.isFinite(t) && t > 0) tempoBpm = t;
        }
        if (isYes(a.segno)) info.segno = true;
        if (isYes(a.coda)) info.coda = true;
        if (isYes(a.fine)) info.fine = true;
        if (isYes(a.tocoda)) info.tocoda = true;
        if (isYes(a.dacapo)) info.dacapo = true;
        if (isYes(a.dalsegno)) info.dalsegno = true;
      };

      const mark = (beat, x) => { const m = { measureIndex: mi, beat: Math.max(0, beat), ...x }; tempoMarks.push(m); return m; };
      const readDynamics = (el, beat, staff) => {
        const at = { measureIndex: mi, beat: Math.max(0, beat) }, percent = Number(child(el, 'sound')?.attrs.dynamics);
        const add = (x) => { const m = { ...at, part: pi, staff, ...x }; dynamicMarks.push(m); return m; };
        const close = (key) => { const m = open.get(key); if (m) m.until = at; open.delete(key); return m; };
        for (const type of el.name === 'direction' ? childrenOf(el, 'direction-type') : [el]) {
          for (const d of childrenOf(type, 'dynamics')) for (const x of d.children) {
            const name = (x.name === 'other-dynamics' ? x.text : x.name).trim(), read = readDynamic(name, percent);
            if (read) add({ ...read, name });
          }
          for (const w of childrenOf(type, 'wedge')) {
            const key = `wedge/${pi}/${w.attrs.number || 1}`;
            if (w.attrs.type === 'stop') close(key);
            else if (w.attrs.type === 'crescendo' || w.attrs.type === 'diminuendo') open.set(key, add({ way: w.attrs.type === 'crescendo' ? 1 : -1 }));
          }
          for (const p of childrenOf(type, 'pedal')) {
            const key = `pedal/${pi}/`, kind = p.attrs.type;
            if (['start', 'resume', 'change'].includes(kind)) { close(key); open.set(key, add({ kind: 'pedal' })); }
            if (['stop', 'discontinue'].includes(kind)) close(key);
          }
        }
        const text = childrenOf(el, 'direction-type').flatMap((t) => childrenOf(t, 'words')).map((w) => w.text).join(' '), way = readDynamicWord(text), word = readTouchWord(text);
        if (way) add({ way });
        if (word) add(word);
      };
      const readTempo = (el) => {
        const beat = cursor + numOf(el, 'offset', 0) / st.divisions;
        const types = childrenOf(el, 'direction-type');
        const metronome = types.map((t) => child(t, 'metronome')).find(Boolean);
        const said = [el, ...childrenOf(el, 'sound')].map((s) => Number(s.attrs.tempo)).find((t) => t > 0);
        const bpm = said || (metronome && quartersPerMinute(textOf(metronome, 'beat-unit'), childrenOf(metronome, 'beat-unit-dot').length, textOf(metronome, 'per-minute')));
        if (bpm) mark(beat, { kind: 'bpm', bpm });
        const text = types.flatMap((t) => childrenOf(t, 'words')).map((w) => w.text).join(' ');
        const swing = [el, ...childrenOf(el, 'sound')].map(readSwing).find(Boolean) || types.map((t) => swingFromNotes(child(t, 'metronome'))).find(Boolean) || readSwingWord(text);
        if (swing) swingMarks.push({ measureIndex: mi, beat: Math.max(0, beat), ...swing });
        const read = readTempoWord(text);
        const wordMark = read && mark(beat, read);
        for (const d of types.flatMap((t) => childrenOf(t, 'dashes'))) {
          const key = `${pi}/${d.attrs.number || 1}`;
          if (d.attrs.type === 'start') {
            // the line may be a direction of its own right after the word
            const word = wordMark || tempoMarks.findLast((x) => x.kind === 'ramp' && x.measureIndex === mi && Math.abs(x.beat - beat) < 1e-6);
            if (word?.kind === 'ramp') dashes.set(key, word); else dashes.delete(key);
          } else if (d.attrs.type === 'stop' && dashes.has(key)) {
            dashes.get(key).until = { measureIndex: mi, beat: Math.max(0, beat) };
            dashes.delete(key);
          }
        }
      };

      for (const el of mNode.children) {
        switch (el.name) {
          case 'attributes': {
            const d = numOf(el, 'divisions');
            if (d > 0) st.divisions = d;
            const time = child(el, 'time');
            if (time) {
              const b = textOf(time, 'beats');
              const bt = Number(textOf(time, 'beat-type'));
              // additive signatures like "3+2"
              const bn = b.split('+').reduce((a, x) => a + Number(x), 0);
              if (bn > 0 && bt > 0) timeSig = [bn, bt];
            }
            const key = child(el, 'key');
            if (key) st.fifths = numOf(key, 'fifths', 0);
            const tr = child(el, 'transpose');
            if (tr) st.transpose = numOf(tr, 'chromatic', 0) + 12 * numOf(tr, 'octave-change', 0);
            break;
          }
          case 'note': {
            if (child(el, 'grace')) { // ohne Zählzeit: zählt beim Mitlesen nicht, klingt aber beim Abspielen vor der nächsten Note
              const midi = midiOf(el, st.transpose);
              if (midi === null || child(el, 'rest') || child(el, 'cue')) break;
              if (child(el, 'chord') && graces.length) graces.at(-1).push(midi); else graces.push([midi]);
              break;
            }
            const dur = Math.max(0, numOf(el, 'duration', 0)) / st.divisions;
            const isChord = !!child(el, 'chord');
            const onset = isChord ? lastOnset : cursor;
            if (!isChord) { lastOnset = cursor; cursor += dur; before = graces; graces = []; }
            const line = `${pi}/${numOf(el, 'staff', 1)}`;
            // die Artikulation eines Akkords steht an seinem ersten Ton
            if (!isChord || !chord) chord = { tones: [], waves: [] };
            for (const a of childrenOf(el, 'notations').flatMap((n) => childrenOf(n, 'arpeggiate'))) chord.waves.push({ midi: midiOf(el, st.transpose), id: a.attrs.number || line, down: a.attrs.direction === 'down' });
            const signs = childrenOf(el, 'notations').flatMap((n) => childrenOf(n, 'articulations')).flatMap((a) => a.children.map((x) => x.name));
            if (!isChord || signs.length) touch = touchOf(signs);
            for (const n of childrenOf(el, 'notations')) readDynamics(n, onset, numOf(el, 'staff', 0));
            if (childrenOf(el, 'notations').some((n) => child(n, 'fermata'))) mark(onset, { kind: 'hold', len: dur });
            if (cursor > partMax) partMax = cursor;
            if (isChord && onset + dur > partMax) partMax = onset + dur;
            if (child(el, 'rest') || child(el, 'cue')) break;
            let tieStop = false;
            for (const t of el.children) {
              if (t.name === 'tie' && t.attrs.type === 'stop') tieStop = true;
              else if (t.name === 'notations') {
                for (const td of t.children) {
                  if (td.name === 'tied' && (td.attrs.type === 'stop' || td.attrs.type === 'continue')) tieStop = true;
                }
              }
            }
            const midi = midiOf(el, st.transpose);
            if (midi === null) break; // unpitched percussion etc.
            const at = startBeat + onset, tied = `${midi}|${Math.round(at * BEAT_KEY)}`, tieStart = childrenOf(el, 'tie').some((t) => t.attrs.type === 'start') || childrenOf(el, 'notations').some((n) => childrenOf(n, 'tied').some((t) => ['start', 'continue'].includes(t.attrs.type)));
            const hold = (note) => { if (tieStart) st.held.set(`${midi}|${Math.round((at + dur) * BEAT_KEY)}`, note); };
            const own = tieStop && !st.held.has(tied) ? before.findIndex((g) => g.includes(midi)) : -1;
            if (own >= 0) before.splice(own, 1); // vom Vorschlag aus gehalten: ein Anschlag
            else if (tieStop) { // tied continuation: no new onset, der erste Anschlag klingt länger
              const note = st.held.get(tied);
              if (note) { note.g.lens.set(midi, Math.max(note.g.lens.get(midi), at + dur - note.at)); hold(note); }
              break;
            }
            const key = Math.round(onset * BEAT_KEY);
            let g = onsets.get(key);
            if (!g) { g = { beat: key / BEAT_KEY, pitches: new Set(), lens: new Map(), graces: [], lines: new Map(), touch: new Map(), ornaments: new Map(), vels: new Map(), chords: new Set() }; onsets.set(key, g); }
            g.pitches.add(midi);
            chord.tones.push(midi); g.chords.add(chord);
            if (!g.lines.has(midi)) g.lines.set(midi, line);
            if (touch) g.touch.set(midi, touch);
            const turned = ornamentOf(el, midi, st.fifths || 0);
            if (turned) g.ornaments.set(midi, turned);
            if (el.attrs.dynamics > 0) g.vels.set(midi, Math.round(el.attrs.dynamics * 0.9)); // Prozent von f = 90
            g.lens.set(midi, Math.max(g.lens.get(midi) || 0, dur));
            if (before.length) { g.graces.push(...before); before = []; }
            hold({ g, at });
            break;
          }
          case 'backup':
            graces = []; before = [];
            cursor = Math.max(0, cursor - numOf(el, 'duration', 0) / st.divisions);
            break;
          case 'forward':
            cursor += numOf(el, 'duration', 0) / st.divisions;
            if (cursor > partMax) partMax = cursor;
            break;
          case 'barline': {
            if (el.attrs.location !== 'left' && el.attrs.location !== 'middle') {
              if (child(el, 'fermata')) endHold = true;
              if (['light-light', 'light-heavy'].includes(textOf(el, 'bar-style'))) sectionEnd = true;
            }
            const rep = child(el, 'repeat');
            if (rep) {
              if (rep.attrs.direction === 'forward') info.repeatForward = true;
              else if (rep.attrs.direction === 'backward') {
                info.repeatBackward = true;
                const t = parseInt(rep.attrs.times, 10);
                if (t > 0) info.times = Math.max(info.times, t);
              }
            }
            const end = child(el, 'ending');
            if (end) {
              if (end.attrs.type === 'start') info.endingStart = parseEndingNumbers(end.attrs.number);
              else if (end.attrs.type === 'stop' || end.attrs.type === 'discontinue') info.endingStop = true;
            }
            break;
          }
          case 'direction':
            for (const s of childrenOf(el, 'sound')) handleSound(s);
            readTempo(el);
            readDynamics(el, cursor + numOf(el, 'offset', 0) / st.divisions, numOf(el, 'staff', 0));
            break;
          case 'sound':
            handleSound(el);
            readTempo(el);
            break;
          default:
            break;
        }
      }
      if (partMax > maxLen) maxLen = partMax;
    }

    const nominal = timeSig[0] * 4 / timeSig[1];
    const beats = maxLen > 1e-9 ? Math.round(maxLen * BEAT_KEY) / BEAT_KEY : nominal;

    if (sectionEnd) tempoMarks.push({ measureIndex: mi, beat: beats, kind: 'section' });
    if (endHold) tempoMarks.push({ measureIndex: mi, beat: beats, kind: 'hold', len: 0 });

    // endings (voltas) may span several measures
    if (info.endingStart && info.endingStart.length) {
      openEnding = info.endingStart;
      if (!prevHadEnding) endingGroup++;
    }
    const ending = openEnding ? openEnding.slice() : null;
    const m = {
      index: mi, number, startBeat, beats, timeSig: timeSig.slice(),
      implicit, ...(movement ? { movement } : {}),
      repeat: { forward: info.repeatForward, backward: info.repeatBackward, times: info.times },
      ending, endingGroup: ending ? endingGroup : -1, endingEnd: !!(ending && info.endingStop),
      jump: {
        segno: info.segno, coda: info.coda, fine: info.fine,
        tocoda: info.tocoda, dacapo: info.dacapo, dalsegno: info.dalsegno,
      },
    };
    measures.push(m);
    prevHadEnding = !!ending;
    if (info.endingStop) openEnding = null;

    const keys = [...onsets.keys()].sort((a, b) => a - b);
    for (const k of keys) {
      const g = onsets.get(k);
      const pitches = [...g.pitches].sort((a, b) => a - b), ev = {
        id: events.length, measureIndex: mi, beatInMeasure: g.beat, writtenBeat: startBeat + g.beat, pitches,
      };
      if (g.graces.length) ev.graces = g.graces;
      ev.lines = pitches.map((p) => g.lines.get(p));
      const rolls = rollsOf(g.chords);
      if (rolls.length) ev.rolls = rolls;
      if (g.touch.size) ev.touch = pitches.map((p) => g.touch.get(p) || null);
      if (g.ornaments.size) ev.ornaments = pitches.map((p) => g.ornaments.get(p) || null);
      if (g.vels.size) ev.vels = pitches.map((p) => g.vels.get(p) || null);
      events.push(ev);
      sounding.push([ev, g]);
    }
    startBeat += beats;
  }

  for (const [ev, g] of sounding) ev.lens = ev.pitches.map((p) => g.lens.get(p)); // erst jetzt: Haltebögen reichen über Taktstriche

  // mark the last ending of each volta group (used after D.C./D.S.)
  const groupMax = new Map();
  for (const m of measures) {
    if (!m.ending) continue;
    const mx = Math.max(...m.ending);
    if (!groupMax.has(m.endingGroup) || groupMax.get(m.endingGroup) < mx) groupMax.set(m.endingGroup, mx);
  }
  for (const m of measures) m.endingIsLast = !!m.ending && Math.max(...m.ending) === groupMax.get(m.endingGroup);

  return {
    title: title || '',
    divisionsNote: 'beats are quarter notes',
    measures,
    events,
    ...performanceFrom(measures, events, unfoldSteps(measures, opts)),
    tempoMarks,
    swingMarks,
    dynamicMarks,
    tempoBpm: tempoBpm || opts.defaultTempo || 100,
  };
}

/**
 * Performed order as onsets and measures.
 * `performanceMeasures[k].perfIndex` is the first onset at or after the start of that performed measure.
 * @param {Array<{measureIndex:number, after?:string}>} steps  from unfoldSteps
 */
export function performanceFrom(measures, events, steps) {
  const firstEventOfMeasure = new Array(measures.length + 1).fill(0);
  {
    let e = 0;
    for (let mi = 0; mi < measures.length; mi++) {
      while (e < events.length && events[e].measureIndex < mi) e++;
      firstEventOfMeasure[mi] = e;
    }
    firstEventOfMeasure[measures.length] = events.length;
  }
  const performance = [];
  const performanceMeasures = [];
  let perfBeat = 0;
  for (const step of steps) {
    const mi = step.measureIndex;
    performanceMeasures.push({ ...step, perfBeat, perfIndex: performance.length });
    for (let e = firstEventOfMeasure[mi]; e < firstEventOfMeasure[mi + 1]; e++) {
      performance.push({ eventId: events[e].id, perfBeat: perfBeat + events[e].beatInMeasure, measureIndex: mi });
    }
    perfBeat += measures[mi].beats;
  }

  return { performance, performanceMeasures, totalPerfBeats: perfBeat };
}

/**
 * Unfold repeats, voltas and D.C./D.S./Fine/Coda into the performed order of measure indices.
 * Conventions: jump marks act at the end of their measure (segno/coda mark its beginning);
 * after a D.C./D.S. repeats are not taken again and only the last volta is played.
 * @param {Array} measures
 * @param {{maxPerformedMeasures?:number, skipRepeats?:boolean}} [opts]  skipRepeats: ignore repeat signs and
 *   play only the last volta; D.C./D.S. are still followed, they belong to the form of the piece
 * @returns {number[]}
 */
export function unfoldMeasureOrder(measures, opts = {}) {
  return unfoldSteps(measures, opts).map((s) => s.measureIndex);
}

/**
 * Like unfoldMeasureOrder, but marks measures played after a jump: `after: 'dacapo' | 'dalsegno'`.
 * Every movement (`movement` at its first measure) is played on its own: repeats and jumps never leave it.
 */
export function unfoldSteps(measures, opts = {}) {
  const starts = measures.flatMap((m, i) => (!i || m.movement ? [i] : []));
  if (starts.length < 2) return unfoldMovement(measures, opts);
  return starts.flatMap((from, k) => unfoldMovement(measures.slice(from, starts[k + 1]), opts).map((s) => ({ ...s, measureIndex: s.measureIndex + from })));
}

function unfoldMovement(measures, opts) {
  const M = measures.length;
  const order = [];
  const maxLen = opts.maxPerformedMeasures || Math.max(2000, M * 20);
  const segnoIndex = measures.findIndex((m) => m.jump && m.jump.segno);
  const codaIndex = measures.findIndex((m) => m.jump && m.jump.coda);
  let i = 0;
  let repStart = 0;
  let pass = 1;
  let afterJump = null; // 'dacapo' | 'dalsegno'
  const once = !!opts.skipRepeats;
  let codaTaken = false;
  const timesAt = (m) => {
    const times = m.repeat.times > 0 ? m.repeat.times : 2;
    return m.ending ? Math.max(times, Math.max(...m.ending) + (m.endingIsLast ? 0 : 1)) : times;
  };
  // "To Coda" without any D.C./D.S. belongs to the repeat around it: the jump is taken the last time through
  const returns = measures.some((m) => m.jump && (m.jump.dacapo || m.jump.dalsegno));
  const isLastPass = (from) => {
    for (let k = from; k < M && (k === from || !measures[k].repeat?.forward); k++) if (measures[k].repeat?.backward) return pass > 1 && pass >= timesAt(measures[k]);
    return false;
  };
  while (i < M && order.length < maxLen) {
    const m = measures[i];
    const rep = m.repeat || {};
    const jump = m.jump || {};
    if (rep.forward && repStart !== i) { repStart = i; pass = 1; }
    if (m.ending) {
      const play = afterJump || once ? m.endingIsLast : (m.ending.includes(pass) || (m.endingIsLast && pass > Math.max(...m.ending)));
      if (!play) { i++; continue; }
    }
    order.push(afterJump ? { measureIndex: i, after: afterJump } : { measureIndex: i });
    if (afterJump && jump.fine) break;
    if (afterJump && jump.tocoda && codaIndex >= 0 && !codaTaken) { codaTaken = true; i = codaIndex; continue; }
    if (!returns && jump.tocoda && codaIndex > i && !codaTaken && isLastPass(i)) { codaTaken = true; i = repStart = codaIndex; pass = 1; continue; }
    if (rep.backward && !afterJump && !once) {
      if (pass < timesAt(m)) { pass++; i = repStart; continue; }
      pass = 1;
      repStart = i + 1;
    } else if (m.ending && m.endingEnd && m.endingIsLast) {
      pass = 1;
      repStart = i + 1;
    }
    if (!afterJump && jump.dacapo) { afterJump = 'dacapo'; i = 0; repStart = 0; pass = 1; continue; }
    if (!afterJump && jump.dalsegno) { afterJump = 'dalsegno'; i = segnoIndex >= 0 ? segnoIndex : 0; repStart = i; pass = 1; continue; }
    i++;
  }
  return order;
}

// ---------------------------------------------------------------------------------------------
// Files: plain XML and compressed .mxl (ZIP)
// ---------------------------------------------------------------------------------------------

function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Komprimierte .mxl-Dateien brauchen DecompressionStream (Chrome/Edge 80+, Node 18+)');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Read all entries of a ZIP archive (stored or deflated; no ZIP64, no encryption).
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {Promise<Map<string, Uint8Array>>} entry name → content
 */
export async function unzip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // locate the end-of-central-directory record (scan backwards, comment may follow)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65535; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP: Zentralverzeichnis nicht gefunden');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map();
  const utf8 = new TextDecoder('utf-8');
  for (let k = 0; k < count; k++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP: beschädigtes Zentralverzeichnis');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error('ZIP: verschlüsselte Einträge werden nicht unterstützt');
    if (dv.getUint32(localOff, true) !== 0x04034b50) throw new Error('ZIP: beschädigter Dateikopf');
    const dataOff = localOff + 30 + dv.getUint16(localOff + 26, true) + dv.getUint16(localOff + 28, true);
    const data = bytes.subarray(dataOff, dataOff + compSize);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, await inflateRaw(data));
    else throw new Error(`ZIP: Kompressionsmethode ${method} wird nicht unterstützt`);
  }
  return out;
}

/** Extract the MusicXML text from a compressed .mxl container. */
export async function extractMxl(buffer) {
  const files = await unzip(buffer);
  let rootPath = null;
  const container = files.get('META-INF/container.xml');
  if (container) {
    try {
      const c = parseXML(decodeText(container));
      const rf = descend(c, 'rootfile').find((r) => r.attrs['full-path']);
      if (rf) rootPath = rf.attrs['full-path'];
    } catch { /* fall through to the heuristic */ }
  }
  if (!rootPath || !files.has(rootPath)) {
    rootPath = [...files.keys()].find((n) => !n.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(n)) || null;
  }
  if (!rootPath) throw new Error('MXL: keine MusicXML-Datei im Archiv gefunden');
  return decodeText(files.get(rootPath));
}

/**
 * Load a score from a File/Blob, ArrayBuffer, typed array or string. Detects compressed .mxl by
 * its ZIP signature (the name is only a hint).
 * @param {File|Blob|ArrayBuffer|Uint8Array|string} file
 * @param {string} [name]
 * @returns {Promise<object>} Score (with `fileName`)
 */
export async function loadScoreFile(file, name) {
  const fileName = name || (file && typeof file === 'object' && typeof file.name === 'string' ? file.name : '') || '';
  let text;
  if (typeof file === 'string') {
    text = file;
  } else {
    let bytes;
    if (file instanceof Uint8Array) bytes = file;
    else if (file instanceof ArrayBuffer) bytes = new Uint8Array(file);
    else if (ArrayBuffer.isView(file)) bytes = new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
    else if (file && typeof file.arrayBuffer === 'function') bytes = new Uint8Array(await file.arrayBuffer());
    else throw new TypeError('loadScoreFile: File, Blob, ArrayBuffer oder String erwartet');
    const isZip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5);
    text = isZip ? await extractMxl(bytes) : decodeText(bytes);
  }
  const score = parseMusicXML(text);
  if (!score.title && fileName) score.title = fileName.replace(/\.[^.]+$/, '');
  score.fileName = fileName;
  return score;
}
