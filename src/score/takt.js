/**
 * Leggio – den Inhalt einzelner Takte einer MusicXML ersetzen (Korrekturschritt nach der OMR).
 *
 * Zwei Anwendungen, ein Schreiber:
 *  (a) replaceMeasure: einen Takt aus der MusicXML einer zweiten Erkennung (homr) an die Stelle
 *      eines fehlerhaften Takts der Audiveris-MusicXML setzen;
 *  (b) applyReading: ein Sprachmodell liest einen Takt im Bild und antwortet als JSON nach
 *      READING_SCHEMA; diese „Lesung“ wird in die Partitur geschrieben.
 * Beide laufen über dieselbe Zwischenform, die Lesung:
 *   { staves: [ { staff, voices: [ [ { pitch, duration, dots, chord, grace, tuplet, tie }, … ], … ] } ] }
 * Notenwerte statt divisions: So passen Dateien mit verschiedenen divisions zusammen, und das Modell
 * muss nichts rechnen. readingFromMeasure liest einen Takt in diese Form, readingToText macht daraus
 * eine kompakte Zeile je Stimme für einen Prompt (Legende: READING_TEXT_LEGEND).
 *
 * Festlegungen (in test/takt.test.mjs geprüft):
 *  - Takt-Index = Reihenfolge der <measure> im Part (für Part 0 wie extractNotes und parseMusicXML).
 *    Nur partwise-MusicXML (Audiveris und homr schreiben partwise).
 *  - Ersetzt werden nur <note>, <backup> und <forward> dieses Takts in diesem Part. Alles andere
 *    (<attributes>, <barline>, <print>, <direction>, <harmony>, <sound> …) bleibt stehen, und zwar an
 *    seiner Zeitposition: Was vor der ersten Note stand, bleibt vorn; was nach der letzten stand,
 *    bleibt hinten; was dazwischen stand (Schlüsselwechsel, Dynamik …), kommt an die Notengrenze mit
 *    derselben Zeit, bevorzugt in derselben Notenzeile. Gibt es diese Zeit in der neuen Fassung nicht
 *    mehr als Grenze, rückt es an die letzte Grenze davor; <direction> und <harmony> bekommen dann ein
 *    <offset> für den Rest. Schlüssel, Tonart und Taktart werden nicht verändert.
 *    Ausnahme Schlüsselwechsel und 8va-Linien: Sie gehören zu Noten, nicht zu einer Zählzeit. Ändern
 *    sich die Notenwerte davor, bleiben sie zwischen denselben Noten wie bisher (anchorTime).
 *  - divisions: Es gilt die divisions des Takts. Braucht die neue Fassung feinere Werte (Triolen bei
 *    divisions 4), bekommt nur dieser Takt das kgV als <divisions>, und am Anfang des nächsten Takts
 *    wird der alte Wert wieder gesetzt. Alle anderen Takte bleiben, wie sie sind (kein Umrechnen des
 *    ganzen Parts – das wäre eine Änderung an jeder Note und an jedem <offset> der Datei).
 *  - Stimmen: Zeile 1 bekommt die Stimmen 1–4, Zeile 2 die Stimmen 5–8 usw. (wie Finale/MuseScore).
 *    Jede Stimme beginnt am Taktanfang (<backup> dazwischen). Kurze Stimmen werden NICHT aufgefüllt,
 *    damit checkRhythm einen zu kurzen Takt weiter meldet.
 *  - Ganztaktpause: Eine Stimme, deren einzige Note (Vorschläge nicht gezählt) eine ganze Pause ohne
 *    Punkt und Triole ist, wird zur Taktpause <rest measure="yes"/> mit der Länge der geltenden
 *    Taktart (ohne Taktart: 4 Viertel) – so wird sie gedruckt, in 3/4 wie in 4/4.
 *  - Vorzeichen: <accidental> nur, wo die Alteration von dem abweicht, was an der Stelle gilt (Tonart
 *    der Zeile, sonst ein früheres Vorzeichen im Takt auf derselben Zeile, Stufe und Oktave – wie
 *    alterInEffect in src/omr/edit.js, aber nach Zeit statt Dateireihenfolge). Die zweite Note eines
 *    Haltebogens bekommt keins und setzt auch keins.
 *  - Lesen (readingFromMeasure): Stimme = (Zeile, <voice>). Unsichtbare Pausen (print-object="no"),
 *    <forward> und Lücken zwischen Noten einer Stimme werden als normale Pausen gelesen, überlappende
 *    Teile einer Stimme als eigene Stimme – so stimmen alle Einsätze und Stimmlängen, aber nach dem
 *    Zurückschreiben sind solche Pausen sichtbar. Ein <forward> am Stimmende bleibt als Pause stehen
 *    (die Stimme wird dadurch nicht kürzer, als checkRhythm sie vorher sah). Stichnoten (<cue/>) und
 *    Noten ohne Tonhöhe (Schlagzeug) werden zu Pausen gleicher Dauer, Vorschlag-Pausen fallen weg.
 *    Notenwert: <type>/<dot>/<time-modification>, wenn sie zu <duration> passen (bis auf eine halbe
 *    division), sonst aus <duration> abgeleitet – die Dauer bestimmt die Einsätze.
 *  - replaceMeasure: Zeilen nach Nummer. Fehlt der Quelle eine Zeile oder ist sie dort leer, bleibt
 *    der bisherige Inhalt dieser Zeile im Ziel stehen (missingStaves 'keep'; 'rest' = Taktpause,
 *    'empty' = leer). Hat die Quelle Noten in einer Zeile, die das Ziel nicht hat: Fehler.
 *  - Bei unveränderten Noten (gleiche Zeile, gleicher Einsatz, gleiche Tonhöhe, Vorschlag ja/nein)
 *    bleiben Lage (default-x …), Fingersatz, Artikulation, Verzierungen, Fermaten, Notenkopf und
 *    Liedtext erhalten (keepNotations, Standard an).
 *
 *  - Bindebögen (<slur>) gehen auf dieselben Noten über, auch wenn sich ihr Einsatz verschiebt; fehlt eine,
 *    nimmt die nächste Note der Zeile den Bogen. Balken bleiben, wo Noten und Werte gleich bleiben, sonst
 *    reichen sie über eine Zählzeit oder eine N-tolen-Gruppe. Hat das Stück keine Balken, kommen keine dazu.
 *
 * Grenzen: Hälse werden nicht geschrieben; eine Stimme, die die Zeile wechselt (Kreuznotation, Balken über beide
 * Zeilen), wird je Zeile als eigene Stimme gelesen (jede Note bleibt in ihrer Zeile, die Lücken werden
 * Pausen); Akkordtöne landen in der Zeile ihrer Hauptnote; Vorschläge mit Schrägstrich
 * (<grace slash="yes"/>) werden als normale Vorschläge geschrieben; Schlüsselwechsel mitten im Takt, deren Zeit es in
 * der neuen Fassung nicht mehr gibt, rücken an die Grenze davor (<attributes> hat kein <offset>);
 * mehrere Parts nur einzeln über partIndex; keine Werte länger als eine doppelt punktierte Ganze oder
 * kürzer als eine 64stel, keine Brevis; Duolen/Quartolen (2:3, 4:3) werden als punktierte Werte gelesen;
 * <pitch> ist die geschriebene Tonhöhe (transponierende Instrumente nicht berücksichtigt).
 *
 * Läuft ohne DOM (Node und Browser).
 */

import { marked } from '../i18n.js';
import { parseXML } from './musicxml.js';
import { serializeXML } from '../omr/edit.js';

// ---------------------------------------------------------------------------------------------
// Kleine Helfer
// ---------------------------------------------------------------------------------------------

const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const txt = (n, name) => { const c = kid(n, name); return c ? c.text.trim() : ''; };
const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });

/** Elemente, die die Zeit im Takt bewegen – genau diese werden ersetzt. */
const MOVERS = new Set(['note', 'backup', 'forward']);

// Brüche in Vierteln, damit Triolen exakt bleiben
const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };
const lcm = (a, b) => (a / gcd(a, b)) * b;
function F(n, d = 1) {
  if (d < 0) { n = -n; d = -d; }
  const g = gcd(n, d) || 1;
  return { n: n / g, d: d / g };
}
const ZERO = F(0);
const fAdd = (a, b) => F(a.n * b.d + b.n * a.d, a.d * b.d);
const fSub = (a, b) => F(a.n * b.d - b.n * a.d, a.d * b.d);
const fMul = (a, b) => F(a.n * b.n, a.d * b.d);
const fCmp = (a, b) => a.n * b.d - b.n * a.d;
const fNum = (a) => a.n / a.d;
/** Wert in divisions → Viertel als Bruch (auch für die erlaubten Dezimalwerte). */
function divFrac(value, div) {
  if (Number.isInteger(value) && Number.isInteger(div)) return F(value, div);
  return F(Math.round(value * 1000), Math.round(div * 1000));
}
const durVal = (n) => { const v = parseFloat(txt(n, 'duration')); return Number.isFinite(v) && v > 0 ? v : 0; };

// ---------------------------------------------------------------------------------------------
// Notenwerte, Tonhöhen
// ---------------------------------------------------------------------------------------------

const DURATIONS = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th'];
const SHORT = { whole: '1', half: '2', quarter: '4', eighth: '8', '16th': '16', '32nd': '32', '64th': '64' };
const BASE = { whole: F(4), half: F(2), quarter: F(1), eighth: F(1, 2), '16th': F(1, 4), '32nd': F(1, 8), '64th': F(1, 16) };
/** MusicXML-<type>, die das Schema nicht kennt → nächster Wert (Dauer entscheidet dann). */
const TYPE_MAP = { breve: 'whole', long: 'whole', maxima: 'whole', '128th': '64th', '256th': '64th', '512th': '64th', '1024th': '64th' };
const TIES = ['none', 'start', 'stop', 'both'];
const MAX_DOTS = 3;
const MAX_TUPLET = 31;
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACC_NAME = { 2: 'double-sharp', 1: 'sharp', 0: 'natural', '-1': 'flat', '-2': 'flat-flat' };
const ACC_IN = { '': 0, '#': 1, '♯': 1, '##': 2, '♯♯': 2, x: 2, '𝄪': 2, b: -1, '♭': -1, bb: -2, '♭♭': -2, '𝄫': -2, n: 0, '♮': 0 };
const PITCH_RE = /^([A-Ga-g])(##|#|♯♯|♯|x|𝄪|bb|b|♭♭|♭|𝄫|n|♮)?(-1|\d)$/u;

/** Normalnoten einer N-tole: größte Zweierpotenz unter N (3→2, 5/6/7→4, 9→8). */
function normalOf(n) { let m = 1; while (m * 2 < n) m *= 2; return m; }
const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;

/** Länge eines Notenwerts in Vierteln (Punkte, N-tole). */
function quartersOf(duration, dots = 0, tuplet = 0) {
  let q = fMul(BASE[duration], F(2 ** (dots + 1) - 1, 2 ** dots));
  if (tuplet) q = fMul(q, F(normalOf(tuplet), tuplet));
  return q;
}

/** Notenwert zu einer Länge suchen: erst ohne N-tole, dann die bevorzugte, dann 3, 5, 6, 7; wenig Punkte zuerst. */
function valueFromQuarters(q, prefer = 0) {
  if (!(q.n > 0)) return null;
  const tuplets = [0, prefer, 3, 5, 6, 7].filter((t, i, a) => a.indexOf(t) === i);
  for (const tuplet of tuplets) {
    for (let dots = 0; dots <= MAX_DOTS; dots++) {
      for (const duration of DURATIONS) if (fCmp(quartersOf(duration, dots, tuplet), q) === 0) return { duration, dots, tuplet };
    }
  }
  return null;
}

/** Nächstliegender einfacher Wert (letzter Ausweg, wenn sich eine Dauer nicht als ein Wert schreiben lässt). */
function nearestValue(q) {
  let best = null;
  for (let dots = 0; dots <= 1; dots++) {
    for (const duration of DURATIONS) {
      const diff = Math.abs(fNum(quartersOf(duration, dots)) - fNum(q));
      if (!best || diff < best.diff - 1e-12) best = { duration, dots, tuplet: 0, diff };
    }
  }
  return { duration: best.duration, dots: best.dots, tuplet: 0 };
}

const oddPart = (d) => { while (d % 2 === 0) d /= 2; return d; };

/** Eine Lücke als Pausenfolge (exakt, soweit es 64stel und Triolen/Quintolen/… erlauben). */
function restsFor(gap) {
  const out = [];
  let left = gap;
  const plain = () => DURATIONS.find((d) => fCmp(BASE[d], left) <= 0);
  for (let guard = 0; left.n > 0 && guard < 16; guard++) {
    const one = valueFromQuarters(left);
    if (one) { out.push(one); break; }
    let pick = null;
    if (oddPart(left.d) > 1) {
      // Anteil mit Triolen o. Ä.: den N-tolenwert nehmen, der den ungeraden Nenner verkleinert
      for (const t of [3, 5, 6, 7]) {
        const d = DURATIONS.find((x) => { const v = quartersOf(x, 0, t); return fCmp(v, left) <= 0 && oddPart(fSub(left, v).d) < oddPart(left.d); });
        if (d) { pick = { duration: d, dots: 0, tuplet: t }; break; }
      }
    }
    if (!pick) { const d = plain(); if (d) pick = { duration: d, dots: 0, tuplet: 0 }; }
    if (!pick) break; // kürzer als eine 64stel: weglassen
    out.push(pick);
    left = fSub(left, quartersOf(pick.duration, pick.dots, pick.tuplet));
  }
  return out.map((v) => ({ pitch: 'rest', duration: v.duration, dots: v.dots, chord: false, grace: false, tuplet: v.tuplet, tie: 'none' }));
}

const pitchText = (step, alter, octave) => `${step}${alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter)}${octave}`;
const midiOf = (step, alter, octave) => 12 * (octave + 1) + SEMI[step] + alter;

function keyAlter(fifths, step) {
  const sharps = 'FCGDAEB', flats = 'BEADGCF';
  if (fifths > 0 && sharps.slice(0, fifths).includes(step)) return 1;
  if (fifths < 0 && flats.slice(0, -fifths).includes(step)) return -1;
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Schema und Prüfung der Lesung
// ---------------------------------------------------------------------------------------------

const NOTE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pitch', 'duration', 'dots', 'chord', 'grace', 'tuplet', 'tie'],
  properties: {
    pitch: { type: 'string', description: 'Sounding pitch in scientific notation (C4 = middle C) including the accidental in effect: key signature and earlier accidentals in this measure already applied, an 8va line already applied. Examples: "F#4", "Bb3", "C5", "F##4". "rest" for a rest.' },
    duration: { type: 'string', enum: DURATIONS, description: 'Written note value without dots and tuplet. A whole rest that fills the measure is "whole" in any time signature.' },
    dots: { type: 'integer', description: 'Number of augmentation dots (usually 0 or 1).' },
    chord: { type: 'boolean', description: 'true if this note sounds together with the previous note of this voice (same stem, chord tone). Never on the first note of a voice or after a rest.' },
    grace: { type: 'boolean', description: 'true for a grace note (small note without time value); it is listed right before the note it ornaments.' },
    tuplet: { type: 'integer', description: 'Tuplet number printed above the group: 0 = none, 3 = triplet (3 in the time of 2), 5, 6, 7 (in the time of 4), 9 (in the time of 8).' },
    tie: { type: 'string', enum: TIES, description: '"start" = tied to the next note of the same pitch, "stop" = tied from the previous one (also across the barline), "both" = both, else "none".' },
  },
};

/**
 * JSON-Schema einer Lesung für strukturierte Ausgaben (Claude output_config.format, OpenAI strict):
 * jedes Objekt mit additionalProperties:false und allen Eigenschaften in required.
 */
export const READING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['staves'],
  properties: {
    staves: {
      type: 'array',
      description: 'One entry per staff of this measure, top to bottom.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['staff', 'voices'],
        properties: {
          staff: { type: 'integer', description: '1-based staff number within the part (piano: 1 = upper staff, 2 = lower staff).' },
          voices: {
            type: 'array',
            description: 'Voices of this staff, usually one; two when stems go up and down independently. Every voice starts at the beginning of the measure: use rests for silent stretches.',
            items: { type: 'array', description: 'Notes and rests of one voice in time order; chord tones directly after their main note.', items: NOTE_SCHEMA },
          },
        },
      },
    },
  },
};

/** Legende zu readingToText für einen Prompt (Englisch wie die übrigen Prompts). */
export const READING_TEXT_LEGEND = 'Measure text: one line per staff ("Zeile") and voice ("Stimme"); every voice starts at the beginning of the measure. '
  + 'Pitch in scientific notation (C4 = middle C, # sharp, b flat; the alteration in effect is spelled out, key signature already applied) or "rest". '
  + '"/4" = quarter, "/8" = eighth, "/2." = dotted half, "/8(3)" = eighth in a triplet; [A4 C5]/4 = chord; "~" after a note = tied to the next note, "~" before = tied from the previous note; '
  + '"Vorschlag(E5/16)" = grace notes right before the following note; "rest/1" alone in a voice = whole-measure rest; "leer" = nothing in this staff.';

function normalizeNote(raw, where) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}: Note als Objekt erwartet.`);
  const p = typeof raw.pitch === 'string' ? raw.pitch.trim() : raw.pitch;
  if (typeof p !== 'string' || !p) throw new Error(`${where}: Tonhöhe („pitch“) fehlt.`);
  let pitch;
  if (/^rest$/i.test(p)) pitch = { rest: true, pitch: 'rest' };
  else {
    const m = PITCH_RE.exec(p);
    if (!m) {
      const hint = /^[Hh]/.test(p) ? marked(' (deutsches H heißt hier B, deutsches B heißt Bb)') : '';
      throw new Error(`${where}: unbekannte Tonhöhe „${p}“ – erwartet z. B. „F#4“, „Bb3“, „C5“ oder „rest“${hint}.`);
    }
    const step = m[1].toUpperCase(), alter = ACC_IN[m[2] || ''], octave = Number(m[3]);
    pitch = { rest: false, step, alter, octave, pitch: pitchText(step, alter, octave) };
  }
  if (!DURATIONS.includes(raw.duration)) throw new Error(`${where}: unbekannter Notenwert „${raw.duration}“ – erlaubt: ${DURATIONS.join(', ')}.`);
  const dots = raw.dots ?? 0;
  if (!Number.isInteger(dots) || dots < 0 || dots > MAX_DOTS) throw new Error(`${where}: „dots“ muss eine ganze Zahl von 0 bis ${MAX_DOTS} sein (ist ${JSON.stringify(raw.dots)}).`);
  const chord = raw.chord ?? false, grace = raw.grace ?? false;
  if (typeof chord !== 'boolean') throw new Error(`${where}: „chord“ muss true oder false sein.`);
  if (typeof grace !== 'boolean') throw new Error(`${where}: „grace“ muss true oder false sein.`);
  let tuplet = raw.tuplet ?? 0;
  if (!Number.isInteger(tuplet) || tuplet < 0 || tuplet > MAX_TUPLET || (tuplet > 1 && isPow2(tuplet))) {
    throw new Error(`${where}: „tuplet“ ${JSON.stringify(raw.tuplet)} geht nicht – 0 = keine, 3 = Triole, 5, 6, 7 … (Zweierpotenzen wie 2 oder 4 sind hier keine N-tole).`);
  }
  if (tuplet === 1) tuplet = 0;
  let tie = raw.tie ?? 'none';
  if (!TIES.includes(tie)) throw new Error(`${where}: unbekannter Haltebogen „${tie}“ – erlaubt: ${TIES.join(', ')}.`);
  if (grace && pitch.rest) throw new Error(`${where}: Eine Vorschlagsnote kann keine Pause sein.`);
  if (chord && pitch.rest) throw new Error(`${where}: Eine Pause kann kein Akkordton sein.`);
  if (pitch.rest) tie = 'none'; // Pausen werden nicht gebunden
  return { ...pitch, duration: raw.duration, dots, chord, grace, tuplet, tie, ...(pitch.rest && raw.hidden ? { hidden: true } : {}) };
}

/** Lesung prüfen und vereinheitlichen (eigene Kopie; Zeilen sortiert, doppelte Zeilen zusammengelegt). */
function normalizeReading(reading) {
  if (!reading || typeof reading !== 'object' || !Array.isArray(reading.staves)) throw new Error('Lesung: Objekt mit „staves“ (Liste der Notenzeilen) erwartet.');
  const byStaff = new Map();
  reading.staves.forEach((s, i) => {
    if (!s || typeof s !== 'object') throw new Error(`Lesung: Eintrag ${i + 1} in „staves“ ist kein Objekt.`);
    if (!Number.isInteger(s.staff) || s.staff < 1) throw new Error(`Lesung: Eintrag ${i + 1} in „staves“: „staff“ muss eine ganze Zahl ab 1 sein (ist ${JSON.stringify(s.staff)}).`);
    if (!Array.isArray(s.voices)) throw new Error(`Zeile ${s.staff}: „voices“ muss eine Liste von Stimmen sein.`);
    if (!byStaff.has(s.staff)) byStaff.set(s.staff, []);
    const voices = byStaff.get(s.staff);
    for (const v of s.voices) {
      const label = `Zeile ${s.staff}, Stimme ${voices.length + 1}`;
      if (!Array.isArray(v)) throw new Error(`${label}: Liste von Noten erwartet.`);
      const notes = v.map((raw, j) => normalizeNote(raw, marked(`${label}, Note ${j + 1}`)));
      notes.forEach((n, j) => {
        if (!n.chord) return;
        const where = marked(`${label}, Note ${j + 1}`);
        const prev = notes[j - 1];
        if (!prev) throw new Error(`${where}: Akkordton („chord“: true) ohne vorangehende Note.`);
        if (prev.rest) throw new Error(`${where}: Akkordton nach einer Pause.`);
        if (prev.grace !== n.grace) throw new Error(`${where}: Akkordton und Hauptnote müssen beide Vorschlag sein oder beide nicht.`);
      });
      voices.push(notes);
    }
  });
  return { staves: [...byStaff.entries()].sort((a, b) => a[0] - b[0]).map(([staff, voices]) => ({ staff, voices })) };
}

const publicNote = (n) => ({ pitch: n.pitch, duration: n.duration, dots: n.dots, chord: n.chord, grace: n.grace, tuplet: n.tuplet, tie: n.tie, ...(n.hidden ? { hidden: true } : {}) });
const hasNotes = (s) => !!s && s.voices.some((v) => v.length);

/**
 * Lesung prüfen, ohne etwas zu schreiben (z. B. um eine Modellantwort vor dem Einsetzen zurückzuweisen).
 * @returns {object} vereinheitlichte Lesung (Tonhöhen wie „F#4“, fehlende Felder ergänzt)
 * @throws {Error} deutsche Meldung mit Zeile/Stimme/Note
 */
export function validateReading(reading) {
  const r = normalizeReading(reading);
  return { staves: r.staves.map((s) => ({ staff: s.staff, voices: s.voices.map((v) => v.map(publicNote)) })) };
}

// ---------------------------------------------------------------------------------------------
// Text für Prompts
// ---------------------------------------------------------------------------------------------

const valueText = (n) => `/${SHORT[n.duration]}${'.'.repeat(n.dots)}${n.tuplet ? `(${n.tuplet})` : ''}`;
const tieIn = (n) => (n.tie === 'stop' || n.tie === 'both' ? '~' : '');
const tieOut = (n) => (n.tie === 'start' || n.tie === 'both' ? '~' : '');

function groupText(notes) {
  const [a] = notes;
  if (notes.length === 1) return `${tieIn(a)}${a.pitch}${valueText(a)}${tieOut(a)}`;
  const same = notes.every((n) => valueText(n) === valueText(a));
  return same
    ? `[${notes.map((n) => tieIn(n) + n.pitch + tieOut(n)).join(' ')}]${valueText(a)}`
    : `[${notes.map((n) => tieIn(n) + n.pitch + valueText(n) + tieOut(n)).join(' ')}]`;
}

function voiceText(notes) {
  const groups = [];
  for (const n of notes) {
    if (n.chord && groups.length) groups[groups.length - 1].notes.push(n);
    else groups.push({ grace: n.grace, notes: [n] });
  }
  const tokens = [];
  for (let i = 0; i < groups.length; i++) {
    if (!groups[i].grace) { tokens.push(groupText(groups[i].notes)); continue; }
    const run = [];
    while (i < groups.length && groups[i].grace) run.push(groupText(groups[i++].notes));
    i--;
    tokens.push(`Vorschlag(${run.join(' ')})`);
  }
  return tokens.join(' ');
}

/**
 * Kompakter Text eines Takts für einen Prompt, eine Zeile je Notenzeile und Stimme:
 *   Zeile 1, Stimme 1: F#4/8 [A4 C5]/4 rest/8 Vorschlag(E5/16) G4/4.
 *   Zeile 2: leer
 * Punkt hinter dem Notenwert, N-tole als „/8(3)“, Haltebogen „~“ hinter (zur nächsten) bzw. vor
 * (von der vorigen) der Note, im Akkord je Ton. Akkorde mit verschiedenen Werten: [A4/4 C5/2].
 * @param {object} reading Lesung nach READING_SCHEMA
 * @returns {string}
 */
export function readingToText(reading) {
  const r = normalizeReading(reading);
  const lines = [];
  for (const { staff, voices } of r.staves) {
    const vs = voices.filter((v) => v.length);
    if (!vs.length) { lines.push(`Zeile ${staff}: leer`); continue; }
    vs.forEach((v, k) => lines.push(`Zeile ${staff}, Stimme ${k + 1}: ${voiceText(v)}`));
  }
  return lines.length ? lines.join('\n') : 'leer';
}

// ---------------------------------------------------------------------------------------------
// MusicXML lesen
// ---------------------------------------------------------------------------------------------

function scoreRoot(xmlText) {
  if (typeof xmlText !== 'string') throw new TypeError('MusicXML als Text erwartet.');
  const doc = parseXML(xmlText);
  const root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (!root || root.name !== 'score-partwise') throw new Error(`Nur partwise-MusicXML wird unterstützt (Wurzel ist <${root?.name ?? '?'}>).`);
  return root;
}

/** Wie scoreRoot, nur zum Lesen: Wer Takt für Takt aus derselben Datei liest, zerlegt sie so nur einmal. Den Baum nie ändern. */
let lastRead = null;
function readRoot(xmlText) {
  if (lastRead?.text !== xmlText) lastRead = { text: xmlText, root: scoreRoot(xmlText) };
  return lastRead.root;
}

function partOf(root, partIndex) {
  const parts = kids(root, 'part');
  const part = parts[partIndex];
  if (!part) throw new Error(marked(parts.length === 1 ? `Part-Index ${partIndex} gibt es nicht (die Datei hat ${parts.length} Part).` : `Part-Index ${partIndex} gibt es nicht (die Datei hat ${parts.length} Parts).`));
  return part;
}

function locate(root, measureIndex, partIndex) {
  const measures = kids(partOf(root, partIndex), 'measure');
  if (!Number.isInteger(measureIndex) || measureIndex < 0 || measureIndex >= measures.length) {
    throw new Error(`Takt-Index ${measureIndex} gibt es nicht (Part-Index ${partIndex} hat ${measures.length} Takte, Index 0 bis ${measures.length - 1}).`);
  }
  return { measures, measure: measures[measureIndex] };
}

/** Kapazität einer Taktart in Vierteln (Bruch); mehrere Paare und „3+2“ werden addiert, ohne Maß: null. */
function timeCapacity(time) {
  if (kid(time, 'senza-misura')) return null;
  const beats = kids(time, 'beats'), types = kids(time, 'beat-type');
  if (!beats.length || !types.length) return null;
  let q = ZERO;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i].text.trim().split('+').reduce((a, x) => a + Number(x), 0);
    const t = Number((types[i] || types[types.length - 1]).text.trim());
    if (!(b > 0) || !Number.isInteger(b) || !(t > 0) || !Number.isInteger(t)) return null;
    q = fAdd(q, F(b * 4, t));
  }
  return q;
}

/** Zählzeit in Vierteln, über die ein Balken höchstens reicht: Dreiergruppen bei 3/8, 6/8, 9/8 …, sonst ein Viertel. */
const beatOf = (t) => (Number(txt(t, 'beat-type')) >= 8 && Number(txt(t, 'beats')) % 3 === 0 ? F(12, Number(txt(t, 'beat-type'))) : F(1));

/**
 * Was zu Beginn eines Takts gilt: divisions davor und nach dem Taktkopf, Tonart je Zeile, Taktart,
 * Zahl der Zeilen. Taktkopf = alles vor der ersten Note/backup/forward.
 */
function stateAt(measures, mi) {
  const st = { divisions: 1, keyAll: 0, keyStaff: new Map(), capacity: F(4), beat: F(1), staves: 1 };
  const apply = (a) => {
    const d = Number(txt(a, 'divisions'));
    if (d > 0) st.divisions = d;
    for (const k of kids(a, 'key')) {
      const f = parseInt(txt(k, 'fifths'), 10);
      if (!Number.isFinite(f)) continue;
      if (k.attrs.number) st.keyStaff.set(parseInt(k.attrs.number, 10), f);
      else { st.keyAll = f; st.keyStaff.clear(); }
    }
    const t = kid(a, 'time');
    if (t) { st.capacity = timeCapacity(t); st.beat = beatOf(t); }
    const s = parseInt(txt(a, 'staves'), 10);
    if (s > 0) st.staves = s;
  };
  for (let i = 0; i < mi; i++) for (const a of kids(measures[i], 'attributes')) apply(a);
  const divisionsBefore = st.divisions;
  for (const c of measures[mi].children) {
    if (MOVERS.has(c.name)) break;
    if (c.name === 'attributes') apply(c);
  }
  return { ...st, divisionsBefore, keyFor: (s) => (st.keyStaff.has(s) ? st.keyStaff.get(s) : st.keyAll) };
}

/** Eine <note> als flache Beschreibung (Zeit in Vierteln als Bruch). */
function noteInfo(c, div) {
  const grace = !!kid(c, 'grace');
  const p = kid(c, 'pitch');
  let tieStart = false, tieStop = false;
  for (const t of kids(c, 'tie')) {
    if (t.attrs.type === 'start') tieStart = true;
    if (t.attrs.type === 'stop') tieStop = true;
  }
  for (const nt of kids(c, 'notations')) {
    for (const t of kids(nt, 'tied')) {
      const ty = t.attrs.type;
      if (ty === 'start' || ty === 'continue') tieStart = true;
      if (ty === 'stop' || ty === 'continue') tieStop = true;
    }
  }
  const tm = kid(c, 'time-modification');
  const info = {
    node: c, grace, chord: !!kid(c, 'chord'),
    rest: !p || !!kid(c, 'cue'), // Pause, Schlagzeug ohne Tonhöhe, Stichnote
    measureRest: kid(c, 'rest')?.attrs.measure === 'yes',
    q: grace ? ZERO : divFrac(durVal(c), div), div,
    staff: Math.max(1, parseInt(txt(c, 'staff'), 10) || 1), voice: txt(c, 'voice') || '1',
    type: txt(c, 'type'), dots: kids(c, 'dot').length,
    actual: tm ? parseInt(txt(tm, 'actual-notes'), 10) || 0 : 0,
    normal: tm ? parseInt(txt(tm, 'normal-notes'), 10) || 0 : 0,
    tie: tieStart && tieStop ? 'both' : tieStart ? 'start' : tieStop ? 'stop' : 'none',
  };
  if (!info.rest) {
    info.step = txt(p, 'step').toUpperCase();
    info.alter = Math.max(-2, Math.min(2, Math.round(parseFloat(txt(p, 'alter')) || 0)));
    info.octave = parseInt(txt(p, 'octave'), 10);
    if (!Object.hasOwn(SEMI, info.step) || !Number.isFinite(info.octave) || info.octave < -1 || info.octave > 9) info.rest = true;
    else info.midi = midiOf(info.step, info.alter, info.octave);
  }
  if (info.rest) info.tie = 'none';
  return info;
}

/**
 * Alle Noten eines Takts in Dateireihenfolge mit Einsatz (Akkordton: Einsatz der Hauptnote), dazu
 * die <forward> als { forward: true, onset, q, voice, staff }.
 */
function noteInfos(measure, divisions) {
  let div = divisions, cursor = ZERO, lastOnset = ZERO;
  const out = [];
  for (const c of measure.children) {
    if (c.name === 'attributes') { const d = Number(txt(c, 'divisions')); if (d > 0) div = d; }
    else if (c.name === 'backup') { cursor = fSub(cursor, divFrac(durVal(c), div)); if (cursor.n < 0) cursor = ZERO; }
    else if (c.name === 'forward') {
      const q = divFrac(durVal(c), div);
      out.push({ forward: true, onset: cursor, q, voice: txt(c, 'voice') || null, staff: Math.max(1, parseInt(txt(c, 'staff'), 10) || 1) });
      cursor = fAdd(cursor, q);
    } else if (c.name === 'note') {
      const info = noteInfo(c, div);
      info.onset = info.chord ? lastOnset : cursor;
      if (!info.chord) lastOnset = cursor;
      if (!info.chord && !info.grace) cursor = fAdd(cursor, info.q);
      out.push(info);
    }
  }
  return out;
}

/**
 * Noten auf Stimmen verteilen: je (Zeile, <voice>) eine oder mehr „Bahnen“. Eine Note kommt in die
 * Bahn, die genau an ihrem Einsatz endet; sonst in eine, die früher endet (Lücke → Pause); sonst
 * (Überlappung) in eine neue Bahn. Vorschläge stehen vor ihrer Hauptnote, Akkordtöne nach ihr.
 * @returns {Map<number, Array<{end, items}>>} Zeile → Bahnen in Reihenfolge des Auftretens
 */
function buildLanes(infos) {
  const byStaff = new Map();
  const groups = new Map();
  let last = null; // letzte Nicht-Akkord-Note: { info, lane | run, onset }
  const laneFor = (g, onset) => {
    let lane = g.lanes.find((l) => fCmp(l.end, onset) === 0) || g.lanes.find((l) => fCmp(l.end, onset) < 0);
    if (!lane) {
      lane = { end: ZERO, items: [] };
      g.lanes.push(lane);
      if (!byStaff.has(g.staff)) byStaff.set(g.staff, []);
      byStaff.get(g.staff).push(lane);
    }
    if (fCmp(lane.end, onset) < 0) { lane.items.push({ gap: fSub(onset, lane.end) }); lane.end = onset; }
    return lane;
  };
  const groupOf = (staff, voice) => {
    const key = `${staff}|${voice}`;
    if (!groups.has(key)) groups.set(key, { staff, lanes: [], pending: [] });
    return groups.get(key);
  };
  for (const info of infos) {
    if (info.forward) {
      // unsichtbare Pause: mit <voice> in diese Stimme, sonst an die Bahn, die genau hier endet
      // (sonst übernimmt die Lücken-Pause vor der nächsten Note diese Rolle)
      if (!(info.q.n > 0)) continue;
      let lane = null;
      if (info.voice) lane = laneFor(groupOf(info.staff, info.voice), info.onset);
      else if (last?.lane && fCmp(last.lane.end, info.onset) === 0) lane = last.lane;
      if (lane) { lane.items.push({ gap: info.q }); lane.end = fAdd(lane.end, info.q); }
      continue;
    }
    if (info.grace && info.rest) continue; // Vorschlag-Pause gibt es nicht
    if (info.chord && info.rest) continue; // Pause als Akkordton (Stichnote/OMR-Fehler) ergibt keine gültige Lesart
    const g = groupOf(info.staff, info.voice);
    if (info.chord && last && !last.info.rest && last.info.grace === info.grace) {
      (last.run || last.lane.items).push({ info, chord: true });
      continue;
    }
    const onset = info.chord && last ? last.onset : info.onset; // ungültiger Akkordton: eigene Note
    if (info.grace) {
      const run = [{ info }];
      g.pending.push({ run, onset });
      last = { info, run, onset };
      continue;
    }
    const lane = laneFor(g, onset);
    for (const p of g.pending) lane.items.push(...p.run);
    g.pending = [];
    lane.items.push({ info });
    lane.end = fAdd(onset, info.q);
    last = { info, lane, onset };
  }
  // Vorschläge ohne folgende Hauptnote (Nachschlag am Taktende)
  for (const g of groups.values()) for (const p of g.pending) laneFor(g, p.onset).items.push(...p.run);
  return byStaff;
}

/** Notenwert aus <type>/<dot>/<time-modification>; null, wenn kein bekannter <type> da ist. */
function notatedValue(info) {
  const type = TYPE_MAP[info.type] || info.type;
  if (!DURATIONS.includes(type)) return null;
  let tuplet = 0;
  if (info.actual > 0 && info.normal > 0 && info.actual !== info.normal
    && info.actual <= MAX_TUPLET && !isPow2(info.actual) && normalOf(info.actual) === info.normal) tuplet = info.actual;
  return { duration: type, dots: Math.min(info.dots, MAX_DOTS), tuplet };
}

const WHOLE = { duration: 'whole', dots: 0, tuplet: 0 };

/** Notenwert für die Lesung: notiert, wenn er zur Dauer passt; sonst aus der Dauer. */
function readValue(info, alone, capacity) {
  const nv = notatedValue(info);
  if (info.grace) return nv || { duration: 'eighth', dots: 0, tuplet: 0 };
  const tol = 0.5 / info.div + 1e-9;
  const close = (q) => Math.abs(fNum(q) - fNum(info.q)) < tol;
  // Taktpause: allein in ihrer Stimme und so lang wie die Taktart
  if (info.rest && alone && close(capacity) && (info.measureRest || !nv || (nv.duration === 'whole' && !nv.dots && !nv.tuplet))) return WHOLE;
  if (nv && close(quartersOf(nv.duration, nv.dots, nv.tuplet))) return nv;
  return valueFromQuarters(info.q, nv?.tuplet || 0) || nv || nearestValue(info.q);
}

function laneNotes(lane, capacity) {
  const mains = lane.items.filter((it) => it.info && !it.chord && !it.info.grace);
  const alone = mains.length === 1 && !lane.items.some((it) => it.gap);
  const out = [];
  for (const it of lane.items) {
    if (it.gap) { out.push(...restsFor(it.gap)); continue; }
    const { info } = it;
    const v = readValue(info, alone && !it.chord && !info.grace, capacity);
    out.push({
      pitch: info.rest ? 'rest' : pitchText(info.step, info.alter, info.octave),
      duration: v.duration, dots: v.dots, chord: !!it.chord, grace: info.grace, tuplet: v.tuplet, tie: info.tie,
      ...(info.rest && info.node.attrs['print-object'] === 'no' ? { hidden: true } : {}),
    });
  }
  return out;
}

/** Lesung eines Takts aus dem geparsten Part (öffentliche Form). */
function readMeasure(measures, mi) {
  const st = stateAt(measures, mi);
  const lanes = buildLanes(noteInfos(measures[mi], st.divisionsBefore));
  const capacity = st.capacity || F(4);
  const maxStaff = Math.max(st.staves, ...lanes.keys());
  const staves = [];
  for (let s = 1; s <= maxStaff; s++) {
    staves.push({ staff: s, voices: (lanes.get(s) || []).map((lane) => laneNotes(lane, capacity)).filter((v) => v.length) });
  }
  return { staves };
}

/**
 * Inhalt eines Takts als Lesung (wie READING_SCHEMA): Stimmen je Zeile in Reihenfolge des Auftretens,
 * Vorschläge vor, Akkordtöne nach ihrer Hauptnote, Pausen eingeschlossen; leere Zeilen mit voices: [].
 * Unsichtbare Pausen und <forward>-Lücken werden zu Pausen (siehe Kopfkommentar).
 * @param {string} xmlText MusicXML (partwise)
 * @param {number} measureIndex Index des Takts (0-basiert, Reihenfolge der <measure> im Part)
 * @param {{partIndex?: number}} [opts]
 * @returns {{staves: Array<{staff:number, voices:Array<Array<object>>}>}}
 */
export function readingFromMeasure(xmlText, measureIndex, { partIndex = 0 } = {}) {
  const root = readRoot(xmlText);
  const { measures } = locate(root, measureIndex, partIndex);
  return readMeasure(measures, measureIndex);
}

/**
 * Pausen (Form der Lesung) in der angegebenen N-tole für eine Lücke in Vierteln, z. B. 0,6 in der Quintole →
 * punktierte Achtel. So bleibt die Klammer ganz. Leer, wenn die Lücke in dieser N-tole nicht genau aufgeht.
 */
export function tupletRests(q, tuplet) {
  const den = 64 * 9 * 5 * 7 * 11 * 13; // fasst 64stel und N-tolen bis 13
  let left = F(Math.round(q * den), den);
  const out = [];
  while (left.n > 0) {
    let pick = null;
    for (const duration of DURATIONS) for (const dots of [0, 1]) {
      const v = quartersOf(duration, dots, tuplet);
      if (fCmp(v, left) <= 0 && (!pick || fCmp(v, pick.v) > 0) && (!dots || fCmp(v, left) === 0)) pick = { duration, dots, v };
    }
    if (!pick) return [];
    out.push({ pitch: 'rest', duration: pick.duration, dots: pick.dots, chord: false, grace: false, tuplet, tie: 'none' });
    left = fSub(left, pick.v);
  }
  return out;
}

/**
 * Zahl der Takte eines Parts (Index-Bereich für die übrigen Funktionen).
 * @param {string} xmlText
 * @param {{partIndex?: number}} [opts]
 */
export function measureCount(xmlText, { partIndex = 0 } = {}) {
  return kids(partOf(readRoot(xmlText), partIndex), 'measure').length;
}

// ---------------------------------------------------------------------------------------------
// MusicXML schreiben
// ---------------------------------------------------------------------------------------------

/** Notations, die bei unveränderten Noten übernommen werden (Bögen, Haltebögen, N-tolen nicht). */
const KEEP_NOTATIONS = new Set(['technical', 'articulations', 'ornaments', 'fermata', 'dynamics', 'arpeggiate', 'non-arpeggiate', 'accidental-mark', 'other-notation']);
const KEEP_ATTRS = new Set(['default-x', 'default-y', 'relative-x', 'relative-y', 'color', 'id', 'dynamics', 'end-dynamics', 'attack', 'release']);
/** Kinder von <direction>/<harmony>, vor denen ein <offset> stehen muss. */
const AFTER_OFFSET = new Set(['footnote', 'level', 'voice', 'staff', 'sound', 'listening']);

/** Zeile, zu der ein Nicht-Noten-Element gehört (für die Platzierung), sonst null. */
function elementStaff(c) {
  if (c.name === 'attributes') {
    const nums = new Set([...kids(c, 'clef'), ...kids(c, 'key')].filter((x) => x.attrs.number).map((x) => parseInt(x.attrs.number, 10)));
    return nums.size === 1 ? [...nums][0] : null;
  }
  const s = parseInt(txt(c, 'staff'), 10);
  return Number.isFinite(s) ? s : null;
}

/** Ursprünglichen Takt zerlegen: Kopf / Mitte (mit Zeit) / Schluss, divisions am Ende, Noten. */
function scanMeasure(measure, divBefore) {
  const ch = measure.children;
  const first = ch.findIndex((c) => MOVERS.has(c.name));
  let last = -1;
  for (let i = ch.length - 1; i >= 0; i--) if (MOVERS.has(ch[i].name)) { last = i; break; }
  const head = [], middle = [], tail = [];
  let div = divBefore, cursor = ZERO, headDiv = false;
  // Takt ohne Noten: ein Taktstrich rechts bleibt hinten
  const isRightBar = (c) => c.name === 'barline' && c.attrs.location !== 'left' && c.attrs.location !== 'middle';
  ch.forEach((c, i) => {
    if (c.name === 'backup') { cursor = fSub(cursor, divFrac(durVal(c), div)); if (cursor.n < 0) cursor = ZERO; return; }
    if (c.name === 'forward') { cursor = fAdd(cursor, divFrac(durVal(c), div)); return; }
    if (c.name === 'note') { if (!kid(c, 'chord') && !kid(c, 'grace')) cursor = fAdd(cursor, divFrac(durVal(c), div)); return; }
    if (c.name === 'attributes') {
      const d = Number(txt(c, 'divisions'));
      if (d > 0) { div = d; if (first < 0 || i < first) headDiv = true; }
    }
    const item = { node: c, t: cursor, div, staff: elementStaff(c), index: i };
    if (first < 0) (isRightBar(c) ? tail : head).push(item);
    else if (i < first) head.push(item);
    else if (i > last) tail.push(item);
    else middle.push(item);
  });
  const notes = noteInfos(measure, divBefore).filter((n) => !n.forward);
  for (const n of notes) n.index = ch.indexOf(n.node);
  return { head, middle, tail, divEnd: div, headDiv, notes, maxStaff: Math.max(0, ...notes.map((n) => n.staff)) };
}

/** Schlüsselwechsel und 8va-Linien ändern, wie die folgenden Noten gedruckt sind. */
const bindsToNotes = (c) => (c.name === 'attributes' && kids(c, 'clef').length > 0)
  || (c.name === 'direction' && kids(c, 'direction-type').some((t) => kid(t, 'octave-shift')));

/** Längste gemeinsame Tonfolge zweier Notenlisten (Tonname ohne Oktave) als Map alt → neu. */
function matchNotes(a, b) {
  const same = (x, y) => x.step === y.step && x.alter === y.alter;
  const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = same(a[i], b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const map = new Map();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (same(a[i], b[j]) && L[i][j] === L[i + 1][j + 1] + 1) map.set(a[i++], b[j++]);
    else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  return map;
}

/**
 * Zeit in der neuen Fassung für ein Element, das zwischen zwei Noten seiner Zeile stand. Passt seine alte
 * Zeit noch zwischen dieselben Noten, bleibt sie (null); sonst der Einsatz der Note, vor der es stand,
 * oder das Ende der Zeile, wenn danach keine Note mehr kommt.
 * @param {{t, staff, index}} item  @param {Array} notes alte Noten  @param {Array} entries neue Noten
 * @param {object|null} landing Zeit, an der das Element ohne Eingriff in seiner Zeile landen würde
 * @param {object} end Ende der Zeile in der neuen Fassung
 */
function anchorTime(item, notes, entries, landing, end) {
  const staff = item.staff || 1;
  const old = notes.filter((n) => n.staff === staff && !n.rest && !n.grace && !n.chord).sort((x, y) => fCmp(x.onset, y.onset) || x.index - y.index);
  const now = entries.filter((e) => e.staff === staff && !e.n.rest && !e.n.grace && !e.n.chord).sort((x, y) => fCmp(x.onset, y.onset))
    .map((e) => ({ step: e.n.step, alter: e.n.alter, onset: e.onset }));
  const map = matchNotes(old, now);
  const before = old.filter((n) => n.index < item.index && fCmp(n.onset, item.t) < 0).pop();
  const after = old.find((n) => n.index > item.index && fCmp(n.onset, item.t) >= 0);
  const lo = map.get(before)?.onset, hi = map.get(after)?.onset;
  if (landing && (!lo || fCmp(landing, lo) > 0) && (!hi || fCmp(landing, hi) <= 0)) return null;
  if (hi) return hi;
  return lo ? (after && now.find((n) => fCmp(n.onset, lo) > 0)?.onset) || end : null;
}

/** <offset>/<duration> in kopierten Elementen (direction, harmony, figured-bass) auf neue divisions umrechnen. */
function scaleDivisionValues(n, f) {
  for (const c of n.children) {
    if ((c.name === 'offset' || c.name === 'duration') && !c.children.length) {
      const v = Number(c.text);
      if (Number.isFinite(v)) c.text = String(Math.round(v * f * 1e6) / 1e6);
    } else if (c.children.length) scaleDivisionValues(c, f);
  }
}

function addOffset(node, value) {
  if (node.name !== 'direction' && node.name !== 'harmony') return; // andere Elemente haben kein <offset>
  const have = kid(node, 'offset');
  if (have) { have.text = String((Number(have.text) || 0) + value); return; }
  const at = node.children.findIndex((c) => AFTER_OFFSET.has(c.name));
  node.children.splice(at < 0 ? node.children.length : at, 0, el('offset', {}, [], value));
}

/**
 * N-tolen-Klammern einer Stimme: aufeinanderfolgende Noten mit gleicher N-tole bilden eine Gruppe, bis
 * ihre Länge „Normalnoten × kleinster Grundwert“ erreicht (3 Triolenachtel = 1 Viertel, Viertel +
 * Achtel in der Triole ebenso). Einzelne Noten bekommen keine Klammer.
 */
function tupletMarks(voice) {
  const marks = new Map();
  let group = null;
  const close = () => {
    if (group && group.first !== group.last) {
      marks.set(group.first, { ...marks.get(group.first), start: true });
      marks.set(group.last, { ...marks.get(group.last), stop: true });
    }
    group = null;
  };
  for (const n of voice) {
    if (n.grace || n.chord) continue;
    if (!n.tuplet) { close(); continue; }
    if (group && group.tuplet !== n.tuplet) close();
    if (!group) group = { tuplet: n.tuplet, first: n, last: n, acc: ZERO, unit: BASE[n.duration] };
    group.last = n;
    if (fCmp(BASE[n.duration], group.unit) < 0) group.unit = BASE[n.duration];
    group.acc = fAdd(group.acc, n.q);
    if (fCmp(group.acc, fMul(group.unit, F(normalOf(n.tuplet)))) >= 0) close();
  }
  close();
  return marks;
}

const BEAMS = { eighth: 1, '16th': 2, '32nd': 3, '64th': 4, '128th': 5, '256th': 6 };
const plainOrder = (a, b) => fCmp(a.onset, b.onset) || (b.grace ? 1 : 0) - (a.grace ? 1 : 0) || a.midi - b.midi;

/** Zu jeder neuen Note die alte: dieselbe Stelle und Tonhöhe, sonst dieselbe Tonfolge der Zeile (Rhythmus geändert). */
function matchOld(orig, entries) {
  const from = new Map(entries.filter((e) => e.carry).map((e) => [e, orig.notes.find((o) => o.node === e.carry)])), taken = new Set(from.values());
  for (const staff of new Set(entries.map((e) => e.staff))) for (const grace of [false, true]) {
    const old = orig.notes.filter((o) => o.staff === staff && !o.rest && o.grace === grace && !taken.has(o)).map((o, i) => ({ step: o.step, alter: o.alter, onset: o.onset, midi: o.midi, o, i })).sort(plainOrder);
    const now = entries.filter((e) => e.staff === staff && !e.n.rest && !!e.n.grace === grace && !from.has(e)).map((e) => ({ step: e.n.step, alter: e.n.alter, onset: e.onset, midi: midiOf(e.n.step, e.n.alter, e.n.octave), e })).sort(plainOrder);
    for (const [a, b] of matchNotes(old, now)) from.set(b.e, a.o);
  }
  return from;
}

/** Bindebögen auf die neuen Noten setzen. Gibt es die Note nicht mehr, nimmt die zeitlich nächste der Zeile den Bogen. */
function keepSlurs(orig, entries, from) {
  const to = new Map([...from].map(([e, o]) => [o, e])), open = new Map();
  const put = (e, node) => (e.slurs ||= []).push(node);
  const items = orig.notes.flatMap((o) => (o.rest ? [] : kids(o.node, 'notations').flatMap((nt) => kids(nt, 'slur')).map((node) => ({ o, node }))));
  // Anfang vor Ende, auch wenn beides in verschiedenen Stimmen steht
  items.sort((a, b) => fCmp(a.o.onset, b.o.onset) || a.o.index - b.o.index);
  for (const { o, node } of items) {
    const near = () => entries.filter((e) => e.staff === o.staff && !e.n.rest && !e.n.chord && !e.n.grace).sort((a, b) => Math.abs(fNum(a.onset) - fNum(o.onset)) - Math.abs(fNum(b.onset) - fNum(o.onset)))[0];
    const e = to.get(o) || near(), key = node.attrs.number || '1';
    if (node.attrs.type === 'start') open.set(key, { e, node });
    else {
      const a = open.get(key);
      if (a && node.attrs.type === 'stop') {
        open.delete(key);
        // Anfang und Ende auf demselben Anschlag oder vertauscht: Der Bogen hat keinen Sinn mehr
        if (!a.e || !e || (a.e.voiceIdx === e.voiceIdx ? a.e.main === e.main || a.e.seq > e.seq : fCmp(a.e.onset, e.onset) >= 0)) continue;
        put(a.e, a.node);
      }
      if (e) put(e, node);
    }
  }
  for (const { e, node } of open.values()) if (e) put(e, node); // Ende in einem späteren Takt
}

/**
 * Balken einer Stimme. Wo eine alte Balkengruppe mit denselben Noten und Werten noch dasteht, bleibt sie wie
 * gedruckt; sonst reicht ein Balken über eine Zählzeit oder eine N-tolen-Gruppe.
 */
function setBeams(voice, from, marks, beat, oldGroups) {
  const level = (e) => (e.n.rest ? 0 : BEAMS[e.n.duration] || 0), mains = voice.filter((e) => !e.n.chord), done = new Set();
  const at = new Map(mains.map((e, i) => [from.get(e), i]));
  for (const g of oldGroups) {
    const i0 = at.get(g[0]);
    if (i0 === undefined || !g.every((o, i) => at.get(o) === i0 + i && o.type === mains[i0 + i].n.duration && !done.has(mains[i0 + i]))) continue;
    g.forEach((o, i) => { mains[i0 + i].beams = kids(o.node, 'beam'); done.add(mains[i0 + i]); });
  }
  let run = [], key = null, tuplet = 0;
  const flush = () => {
    if (run.length > 1) run.forEach((e, i) => {
      e.beams = [];
      for (let l = 1; l <= level(e); l++) {
        const a = i > 0 && level(run[i - 1]) >= l, b = i < run.length - 1 && level(run[i + 1]) >= l;
        e.beams.push(el('beam', { number: l }, [], a && b ? 'continue' : b ? 'begin' : a ? 'end' : i ? 'backward hook' : 'forward hook'));
      }
    });
    run = [];
  };
  for (const e of mains) {
    if (marks.get(e.n)?.start) tuplet++;
    const k = e.n.grace ? 'grace' : e.n.tuplet ? `t${tuplet}` : `b${Math.floor(fNum(e.onset) / fNum(beat) + 1e-9)}`;
    if (k !== key || !level(e) || done.has(e)) flush();
    key = k;
    if (level(e) && !done.has(e)) run.push(e);
  }
  flush();
}

/** Balkengruppen eines Takts als Listen von Hauptnoten. */
function beamGroups(notes) {
  const out = [], open = new Map();
  for (const o of notes) {
    if (o.chord || o.rest) continue;
    const key = `${o.voice}|${o.grace}`, first = kids(o.node, 'beam').find((b) => (b.attrs.number || '1') === '1')?.text.trim();
    if (first === 'begin') open.set(key, [o]);
    else if (first && open.has(key)) { open.get(key).push(o); if (first === 'end') { out.push(open.get(key)); open.delete(key); } }
  }
  return out;
}

function noteNode(e, D) {
  const { n, carry } = e;
  const ch = [];
  if (n.grace) ch.push(el('grace'));
  if (n.chord) ch.push(el('chord'));
  if (n.rest) ch.push(n.measureRest ? el('rest', { measure: 'yes' }) : el('rest'));
  else ch.push(el('pitch', {}, [el('step', {}, [], n.step), ...(n.alter ? [el('alter', {}, [], n.alter)] : []), el('octave', {}, [], n.octave)]));
  if (!n.grace) ch.push(el('duration', {}, [], (n.q.n * D) / n.q.d));
  const stop = n.tie === 'stop' || n.tie === 'both', start = n.tie === 'start' || n.tie === 'both';
  if (stop) ch.push(el('tie', { type: 'stop' }));
  if (start) ch.push(el('tie', { type: 'start' }));
  ch.push(el('voice', {}, [], e.voiceNo));
  if (!n.measureRest) ch.push(el('type', {}, [], n.duration)); // Taktpause ohne <type> (wie MuseScore)
  for (let i = 0; i < n.dots; i++) ch.push(el('dot'));
  if (e.accidental) ch.push(el('accidental', {}, [], e.accidental));
  if (n.tuplet) ch.push(el('time-modification', {}, [el('actual-notes', {}, [], n.tuplet), el('normal-notes', {}, [], normalOf(n.tuplet))]));
  const notehead = carry && kid(carry, 'notehead');
  if (notehead) ch.push(notehead);
  ch.push(el('staff', {}, [], e.staff));
  if (e.beams) ch.push(...e.beams);
  const nots = [];
  if (stop) nots.push(el('tied', { type: 'stop' }));
  if (start) nots.push(el('tied', { type: 'start' }));
  if (e.mark?.start) nots.push(el('tuplet', { type: 'start' }));
  if (e.mark?.stop) nots.push(el('tuplet', { type: 'stop' }));
  if (e.slurs) nots.push(...e.slurs);
  if (carry) for (const nt of kids(carry, 'notations')) for (const c of nt.children) if (KEEP_NOTATIONS.has(c.name)) nots.push(c);
  if (nots.length) ch.push(el('notations', {}, nots));
  if (carry) ch.push(...kids(carry, 'lyric'));
  const attrs = {};
  if (carry) for (const [k, v] of Object.entries(carry.attrs)) if (KEEP_ATTRS.has(k) && !(e.moved && /-[xy]$/.test(k))) attrs[k] = v;
  if (n.hidden) attrs['print-object'] = 'no'; // Füllpause, steht nicht im Druck
  return el('note', attrs, ch);
}

/** <divisions> als erstes Kind (nach footnote/level) in ein <attributes> setzen. */
function putDivisions(attr, value) {
  const at = attr.children.findIndex((c) => c.name !== 'footnote' && c.name !== 'level');
  attr.children.splice(at < 0 ? attr.children.length : at, 0, el('divisions', {}, [], value));
}

/** Stelle für ein neues <attributes> am Taktanfang: nach führenden <print>. */
const startIndex = (list) => { const i = list.findIndex((c) => c.name !== 'print'); return i < 0 ? list.length : i; };

/**
 * Noten eines Takts durch eine Lesung ersetzen.
 * @param {string} xmlText MusicXML (partwise)
 * @param {number} measureIndex Takt-Index (0-basiert)
 * @param {object} reading Lesung nach READING_SCHEMA
 * @param {{partIndex?: number, missingStaves?: 'empty'|'keep'|'rest', keepNotations?: boolean}} [opts]
 *   missingStaves: was mit Zeilen geschieht, die in der Lesung fehlen oder leer sind – 'empty' (Standard:
 *   bleiben leer, checkRhythm meldet das), 'keep' (bisheriger Inhalt bleibt), 'rest' (Taktpause).
 * @returns {string} neue MusicXML (serializeXML)
 * @throws {Error} deutsche Meldung bei fehlerhafter Lesung, unbekanntem Takt/Part oder fehlender Zeile
 */
export function applyReading(xmlText, measureIndex, reading, opts = {}) {
  return applyReadings(xmlText, measureIndex, [{ ...opts, reading }]);
}

/**
 * Dasselbe für mehrere Stimmen eines Takts auf einmal; die Datei wird nur einmal zerlegt und geschrieben.
 * @param {Array<{reading:object, partIndex?:number, missingStaves?:string, keepNotations?:boolean}>} list
 */
export function applyReadings(xmlText, measureIndex, list) {
  const root = scoreRoot(xmlText), beamed = xmlText.includes('<beam');
  for (const { reading, ...opts } of list) writeReading(root, beamed, measureIndex, reading, opts);
  return serializeXML(root);
}

/**
 * Viele Takte auf einmal, etwa eine ganze gelesene Partitur. Ein Takt, der sich nicht schreiben lässt, bleibt, wie er war.
 * @param {Array<{measureIndex:number, list:Array}>} jobs  list wie bei applyReadings
 * @returns {{xml:string, failed:number[]}}
 */
export function applyManyReadings(xmlText, jobs) {
  const root = scoreRoot(xmlText), beamed = xmlText.includes('<beam'), failed = [];
  for (const { measureIndex, list } of jobs) {
    const own = kids(root, 'part').map((p) => kids(p, 'measure')[measureIndex]).filter(Boolean), was = own.map((m) => structuredClone(m.children));
    try { for (const { reading, ...opts } of list) writeReading(root, beamed, measureIndex, reading, opts); } catch { failed.push(measureIndex); own.forEach((m, i) => { m.children = was[i]; }); }
  }
  return { xml: serializeXML(root), failed };
}

function writeReading(root, beamed, measureIndex, reading, { partIndex = 0, missingStaves = 'empty', keepNotations = true }) {
  if (!['empty', 'keep', 'rest'].includes(missingStaves)) throw new Error(`missingStaves „${missingStaves}“ unbekannt (erlaubt: empty, keep, rest).`);
  const norm = normalizeReading(reading);
  const { measures, measure } = locate(root, measureIndex, partIndex);
  const st = stateAt(measures, measureIndex);
  const orig = scanMeasure(measure, st.divisionsBefore);
  const staffCount = Math.max(st.staves, orig.maxStaff);
  for (const s of norm.staves) {
    if (s.staff > staffCount && hasNotes(s)) throw new Error(marked(staffCount === 1 ? `Zeile ${s.staff} gibt es hier nicht: Part-Index ${partIndex} hat ${staffCount} Notenzeile.` : `Zeile ${s.staff} gibt es hier nicht: Part-Index ${partIndex} hat ${staffCount} Notenzeilen.`));
  }
  let staves = norm.staves.filter((s) => s.staff <= staffCount);
  if (missingStaves !== 'empty') {
    const current = missingStaves === 'keep' ? normalizeReading(readMeasure(measures, measureIndex)) : null;
    for (let s = 1; s <= staffCount; s++) {
      if (hasNotes(staves.find((x) => x.staff === s))) continue;
      const voices = current ? current.staves.find((x) => x.staff === s)?.voices || [] : [[normalizeNote({ pitch: 'rest', duration: 'whole' }, `Zeile ${s}`)]];
      staves = [...staves.filter((x) => x.staff !== s), { staff: s, voices }];
    }
    staves.sort((a, b) => a.staff - b.staff);
  }

  // Längen; eine allein stehende ganze Pause ist eine Taktpause
  const capacity = st.capacity || F(4);
  for (const s of staves) {
    for (const v of s.voices) {
      const mains = v.filter((n) => !n.grace);
      const lone = mains.length === 1 && mains[0].rest && mains[0].duration === 'whole' && !mains[0].dots && !mains[0].tuplet;
      for (const n of v) n.q = n.grace ? null : quartersOf(n.duration, n.dots, n.tuplet);
      if (lone) { mains[0].measureRest = true; mains[0].q = capacity; }
    }
  }

  // divisions: die des Takts, wenn nötig das kgV mit allen Nennern
  const D0 = Number.isInteger(st.divisions) && st.divisions > 0 ? st.divisions : 1;
  let D = D0;
  for (const s of staves) for (const v of s.voices) for (const n of v) if (n.q) D = lcm(D, n.q.d);
  for (const m of orig.middle) D = lcm(D, m.t.d);

  // Stimmen hintereinander, jede ab Taktanfang; Grenzen merken (für die übrigen Elemente)
  const stream = [], bounds = [], entries = [], voices = [];
  let cursor = ZERO, extraVoice = 4 * staffCount + 1, voiceIdx = 0;
  for (const s of staves) {
    let k = 0;
    for (const v of s.voices) {
      if (!v.length) continue;
      const voiceNo = k < 4 ? 4 * (s.staff - 1) + k + 1 : extraVoice++;
      k++; voiceIdx++;
      if (cursor.n > 0) stream.push({ node: el('backup', {}, [el('duration', {}, [], (cursor.n * D) / cursor.d)]) });
      cursor = ZERO;
      const marks = tupletMarks(v), own = [];
      voices.push({ own, marks });
      let prevGrace = false, mainOnset = ZERO, main = null;
      v.forEach((n, seq) => {
        if (!n.chord && !prevGrace) bounds.push({ at: stream.length, t: cursor, staff: s.staff });
        const onset = n.chord && !n.grace ? mainOnset : cursor;
        const e = { n, staff: s.staff, voiceNo, voiceIdx, seq, onset, mark: marks.get(n) };
        entries.push(e); own.push(e);
        if (!n.chord) main = e;
        e.main = main;
        stream.push({ entry: e });
        if (!n.grace && !n.chord) { mainOnset = cursor; cursor = fAdd(cursor, n.q); }
        if (!n.chord) prevGrace = n.grace;
      });
      bounds.push({ at: stream.length, t: cursor, staff: s.staff });
    }
  }

  // Vorzeichen je Zeile in zeitlicher Reihenfolge
  const perStaff = new Map();
  for (const e of entries) if (!e.n.rest) { if (!perStaff.has(e.staff)) perStaff.set(e.staff, []); perStaff.get(e.staff).push(e); }
  for (const [staff, list] of perStaff) {
    list.sort((a, b) => fCmp(a.onset, b.onset) || a.voiceIdx - b.voiceIdx || a.seq - b.seq);
    const fifths = st.keyFor(staff);
    const state = new Map();
    for (const e of list) {
      const { n } = e;
      if (n.tie === 'stop' || n.tie === 'both') continue;
      const k = `${n.step}${n.octave}`;
      const inEffect = state.has(k) ? state.get(k) : keyAlter(fifths, n.step);
      if (n.alter !== inEffect) e.accidental = ACC_NAME[n.alter];
      state.set(k, n.alter);
    }
  }

  // Fingersatz, Lage … unveränderter Noten übernehmen
  if (keepNotations) {
    for (const e of entries) {
      const { n } = e;
      const o = orig.notes.find((x) => !x.used && x.staff === e.staff && x.grace === n.grace && x.rest === n.rest
        && (n.rest || x.midi === midiOf(n.step, n.alter, n.octave)) && fCmp(x.onset, e.onset) === 0);
      if (o) { o.used = true; e.carry = o.node; }
    }
    const from = matchOld(orig, entries);
    keepSlurs(orig, entries, from);
    // Artikulation und Fingersatz wandern mit, wenn sich nur der Einsatz geändert hat (die Lage im Druck nicht, sie gehört zum alten Einsatz)
    for (const [e, o] of from) if (!e.carry) { e.carry = o.node; e.moved = true; }
    // Ohne Balken im Stück setzt die Anzeige überall Fähnchen; dann bleibt es einheitlich dabei
    if (beamed) { const groups = beamGroups(orig.notes); for (const { own, marks } of voices) setBeams(own, from, marks, st.beat, groups); }
  }
  const nodes = stream.map((x) => x.node || noteNode(x.entry, D));

  // übrige Elemente: alte <offset>-Werte auf D umrechnen, mittlere an ihre Zeit setzen
  for (const it of [...orig.head, ...orig.middle, ...orig.tail]) if (it.div !== D) scaleDivisionValues(it.node, D / it.div);
  const inserts = new Map();
  for (const m of orig.middle) {
    const exact = bounds.filter((b) => fCmp(b.t, m.t) === 0);
    let b = exact.find((x) => x.staff === m.staff) || exact[0] || null;
    let off = ZERO;
    if (!b) {
      const earlier = bounds.filter((x) => fCmp(x.t, m.t) < 0);
      const latest = (list) => list.reduce((a, x) => (!a || fCmp(x.t, a.t) > 0 ? x : a), null);
      b = latest(earlier.filter((x) => x.staff === m.staff)) || latest(earlier);
      off = b ? fSub(m.t, b.t) : m.t;
    }
    if (bindsToNotes(m.node)) {
      // Sie wirken in Dokumentreihenfolge und müssen deshalb im Strom ihrer eigenen Zeile stehen
      const staff = m.staff || 1, own = bounds.filter((x) => x.staff === staff);
      if (own.length) {
        const latest = (list) => list.reduce((a, x) => (!a || fCmp(x.t, a.t) > 0 ? x : a), null);
        const here = b?.staff === staff ? b : null;
        const t = anchorTime(m, orig.notes, entries, here?.t, latest(own).t);
        const at = t ? own.find((x) => fCmp(x.t, t) === 0) : here ? null : latest(own.filter((x) => fCmp(x.t, m.t) <= 0)) || own[0];
        if (at) { b = at; off = ZERO; }
      }
    }
    if (off.n > 0) addOffset(m.node, (off.n * D) / off.d);
    const at = b ? b.at : 0;
    if (!inserts.has(at)) inserts.set(at, []);
    inserts.get(at).push(m.node);
  }
  const body = [];
  for (let i = 0; i <= nodes.length; i++) {
    if (inserts.has(i)) body.push(...inserts.get(i));
    if (i < nodes.length) body.push(nodes[i]);
  }

  // <divisions>: aus allen behaltenen <attributes> nehmen, bei Bedarf vorn neu setzen
  const head = orig.head.map((it) => it.node);
  for (const it of [...orig.head, ...orig.middle, ...orig.tail]) {
    if (it.node.name === 'attributes') it.node.children = it.node.children.filter((c) => c.name !== 'divisions');
  }
  if (D !== st.divisionsBefore || orig.headDiv) {
    const ai = head.findIndex((c) => c.name === 'attributes');
    const blocked = ai >= 0 && head.slice(0, ai).some((c) => c.name === 'direction' || c.name === 'harmony' || c.name === 'figured-bass');
    if (ai >= 0 && !blocked) putDivisions(head[ai], D);
    else head.splice(startIndex(head), 0, el('attributes', {}, [el('divisions', {}, [], D)]));
  }
  const tail = orig.tail.map((it) => it.node);
  measure.children = [...head, ...body, ...tail].filter((c) => c.name !== 'attributes' || c.children.length);

  // nächster Takt: dort wieder die alten divisions
  const next = measures[measureIndex + 1];
  if (next && D !== orig.divEnd) {
    const first = next.children.findIndex((c) => MOVERS.has(c.name));
    const headAttrs = next.children.slice(0, first < 0 ? next.children.length : first).filter((c) => c.name === 'attributes');
    if (!headAttrs.some((a) => kid(a, 'divisions'))) {
      if (headAttrs.length) putDivisions(headAttrs[0], orig.divEnd);
      else next.children.splice(startIndex(next.children), 0, el('attributes', {}, [el('divisions', {}, [], orig.divEnd)]));
    }
  }
}

/**
 * Takt targetIndex des Ziels durch den musikalischen Inhalt von Takt sourceIndex der Quelle ersetzen
 * (z. B. homr-Takt in Audiveris-MusicXML). Weg: readingFromMeasure(Quelle) → applyReading(Ziel);
 * Tonhöhen, Einsätze, Dauern, Vorschläge und Haltebögen bleiben dabei exakt, die divisions dürfen
 * sich unterscheiden. Zeilen nach Nummer; fehlende/leere Zeilen der Quelle: missingStaves (Standard
 * 'keep' = Zielinhalt dieser Zeile bleibt).
 * @param {string} targetXml
 * @param {number} targetIndex
 * @param {string} sourceXml
 * @param {number} sourceIndex
 * @param {{partIndex?: number, sourcePartIndex?: number, missingStaves?: 'keep'|'rest'|'empty', keepNotations?: boolean}} [opts]
 * @returns {string} neue Ziel-MusicXML
 */
export function replaceMeasure(targetXml, targetIndex, sourceXml, sourceIndex, { partIndex = 0, sourcePartIndex = 0, missingStaves = 'keep', keepNotations = true } = {}) {
  const reading = readingFromMeasure(sourceXml, sourceIndex, { partIndex: sourcePartIndex });
  return applyReading(targetXml, targetIndex, reading, { partIndex, missingStaves, keepNotations });
}
