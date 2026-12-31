/**
 * Leggio – Notenzeichen direkt aus der PDF lesen, ohne Bilderkennung.
 *
 * Eine PDF aus einem Notensatzprogramm enthält Köpfe, Vorzeichen und Schlüssel als Zeichen einer Notenschrift
 * mit genauer Lage. pdf.js liefert sie als Zeichenbefehle; hier werden daraus Zeichen in Pixeln des
 * Analysebilds. Scans enthalten nur ein Bild und ergeben eine leere Liste.
 */

import { openFont, PATH_ARGS } from './fontoutline.js';
import { isLilyFont, isLilyName, lilyKind, lilyMarks, lilyRest, lilyText, plainText, textRuns, tupletText } from './lilypond.js';
import { resolveShapes, splitPath, subpaths } from './shapemarks.js';

const SMUFL = new Map([
  [0xe0a4, 'head'], [0xe0a3, 'half'], [0xe0a2, 'whole'],
  [0xe260, 'flat'], [0xe261, 'natural'], [0xe262, 'sharp'], [0xe263, 'dsharp'], [0xe264, 'dflat'],
  [0xe050, 'G'], [0xe052, 'G-8'], [0xe053, 'G+8'], [0xe07a, 'G'],
  [0xe4e3, 'rest:whole'], [0xe4f4, 'rest:whole'], [0xe4e4, 'rest:half'], [0xe4f5, 'rest:half'], [0xe4e5, 'rest:quarter'], [0xe4e6, 'rest:eighth'], [0xe4e7, 'rest:16th'], [0xe4e8, 'rest:32nd'], [0xe4e9, 'rest:64th'],
  [0xe240, 'flag:1'], [0xe241, 'flag:1'], [0xe242, 'flag:2'], [0xe243, 'flag:2'], [0xe244, 'flag:3'], [0xe245, 'flag:3'], [0xe1e7, 'dot'],
  ...Array.from({ length: 10 }, (_, d) => [0xe080 + d, `time:${d}`]), [0xe08a, 'time:common'], [0xe08b, 'time:cut'],
  [0xe510, 'ottava:1'], [0xe511, 'ottava:1'], [0xe512, 'ottava:1'], [0xe4c0, 'fermata:1'], [0xe4c1, 'fermata:-1'], [0xe4c4, 'fermata:1'], [0xe4c5, 'fermata:-1'], [0xe4c6, 'fermata:1'], [0xe4c7, 'fermata:-1'], [0xe51c, 'ottava:-1'], [0xe514, 'ottava:2'], [0xe515, 'ottava:2'],
  [0xeaa9, 'arpeggio:1'], [0xeaaa, 'arpeggio:-1'], [0xeaad, 'arpeggio:1'], [0xeaae, 'arpeggio:-1'],
  [0xe047, 'segno'], [0xe048, 'coda'],
  [0xe062, 'F'], [0xe064, 'F-8'], [0xe065, 'F+8'], [0xe07c, 'F'], [0xe05c, 'C'], [0xe07b, 'C'],
]);
for (const [code, text] of [[0xe520, 'p'], [0xe521, 'm'], [0xe522, 'f'], [0xe523, 'r'], [0xe524, 's'], [0xe525, 'z'], ...['pppppp', 'ppppp', 'pppp', 'ppp', 'pp', 'mp', 'mf', 'pf', 'ff', 'fff', 'ffff', 'fffff', 'ffffff', 'fp', 'fz', 'sf', 'sfp', 'sfpp', 'sfz', 'sfzp', 'sffz', 'rf', 'rfz'].map((t, i) => [0xe527 + i, t])]) SMUFL.set(code, `dynamic:${text}`);
for (const [code, kind] of [[0xe4a0, 'accent'], [0xe4a1, 'accent'], [0xe4a2, 'staccato'], [0xe4a3, 'staccato'], [0xe4ac, 'strong-accent'], [0xe4ad, 'strong-accent'], [0xe044, 'dot'],
  [0xe4a4, 'sign:tenuto'], [0xe4a5, 'sign:tenuto'], [0xe4b2, 'sign:portato'], [0xe4b3, 'sign:portato'], [0xe4a6, 'sign:staccatissimo'], [0xe4a7, 'sign:staccatissimo'], [0xe4a8, 'sign:staccatissimo'], [0xe4a9, 'sign:staccatissimo'], [0xe4aa, 'sign:staccatissimo'], [0xe4ab, 'sign:staccatissimo'],
  [0xe566, 'sign:trill'], [0xe567, 'sign:turn'], [0xe568, 'sign:scripts.reverseturn'], [0xe56c, 'sign:scripts.prall'], [0xe56d, 'sign:scripts.mordent'],
  [0xe650, 'sign:pedal'], [0xe655, 'sign:pedal-up']]) SMUFL.set(code, kind);
/**
 * Viele Zeichen von SMuFL haben eine zweite Nummer im Unicode-Block der Notenzeichen. Welche der beiden in der PDF steht,
 * hängt vom Programm und von der Schrift ab (Bravura aus MuseScore: Köpfe unter 1D158 statt E0A4). Paare aus glyphnames.json von SMuFL.
 */
const UNICODE_MUSIC = new Map([
  [0x1d10b, 0xe047], [0x1d10c, 0xe048], [0x1d10d, 0xe101], [0x1d10e, 0xe500], [0x1d10f, 0xe501], [0x1d110, 0xe4c0], [0x1d111, 0xe4c1], [0x1d11e, 0xe050], [0x1d11f, 0xe053], [0x1d120, 0xe052],
  [0x1d121, 0xe05c], [0x1d122, 0xe062], [0x1d123, 0xe065], [0x1d124, 0xe064], [0x1d125, 0xe069], [0x1d126, 0xe06a], [0x1d129, 0xe4ee], [0x1d12a, 0xe263], [0x1d12b, 0xe264], [0x1d12c, 0xe270],
  [0x1d12d, 0xe271], [0x1d12e, 0xe272], [0x1d12f, 0xe273], [0x1d130, 0xe274], [0x1d131, 0xe275], [0x1d132, 0xe47e], [0x1d133, 0xe47f], [0x1d134, 0xe08a], [0x1d135, 0xe08b], [0x1d136, 0xe511],
  [0x1d137, 0xe512], [0x1d13a, 0xe4e2], [0x1d13b, 0xe4e3], [0x1d13c, 0xe4e4], [0x1d13d, 0xe4e5], [0x1d13e, 0xe4e6], [0x1d13f, 0xe4e7], [0x1d140, 0xe4e8], [0x1d141, 0xe4e9], [0x1d142, 0xe4ea],
  [0x1d143, 0xe0a9], [0x1d144, 0xe0af], [0x1d145, 0xe0b3], [0x1d146, 0xe0b8], [0x1d147, 0xe0b9], [0x1d148, 0xe0bd], [0x1d149, 0xe0be], [0x1d14a, 0xe0bf], [0x1d14b, 0xe0c0], [0x1d14c, 0xe0c1],
  [0x1d14d, 0xe0c2], [0x1d14e, 0xe0c6], [0x1d14f, 0xe0c7], [0x1d150, 0xe0c8], [0x1d151, 0xe0c9], [0x1d152, 0xe0ca], [0x1d153, 0xe0cb], [0x1d154, 0xe0cc], [0x1d155, 0xe0cd], [0x1d156, 0xe0ce],
  [0x1d157, 0xe0a3], [0x1d158, 0xe0a4], [0x1d159, 0xe0a5], [0x1d15a, 0xe120], [0x1d15b, 0xe121], [0x1d15c, 0xe1d0], [0x1d15d, 0xe1d2], [0x1d15e, 0xe1d3], [0x1d15f, 0xe1d5], [0x1d160, 0xe1d7],
  [0x1d161, 0xe1d9], [0x1d162, 0xe1db], [0x1d163, 0xe1dd], [0x1d164, 0xe1df], [0x1d16d, 0xe1e7], [0x1d16e, 0xe240], [0x1d16f, 0xe242], [0x1d170, 0xe244], [0x1d171, 0xe246], [0x1d172, 0xe248],
  [0x1d17b, 0xe4a0], [0x1d17c, 0xe4a2], [0x1d17f, 0xe4ac], [0x1d18c, 0xe523], [0x1d18d, 0xe524], [0x1d18e, 0xe525], [0x1d18f, 0xe520], [0x1d190, 0xe521], [0x1d191, 0xe522],
]);
const isUnicodeMusic = (code) => code >= 0x1d100 && code <= 0x1d1ff;
/** Belegung von Sonata, die Opus (Sibelius), Maestro (Finale) und Petrucci übernommen haben: als Unicode und als Mac-Zeichencode. */
const SONATA = new Map([
  [0x153, 'head'], [0xcf, 'head'], [0x2d9, 'half'], [0xfa, 'half'], [0x77, 'whole'],
  [0x62, 'flat'], [0x6e, 'natural'], [0x23, 'sharp'], [0x2039, 'dsharp'], [0xdc, 'dsharp'], [0x222b, 'dflat'], [0xba, 'dflat'],
  [0x2211, 'rest:whole'], [0xb7, 'rest:whole'], [0xd3, 'rest:half'], [0xee, 'rest:half'], [0x152, 'rest:quarter'], [0xce, 'rest:quarter'], [0x2030, 'rest:eighth'], [0xe4, 'rest:eighth'],
  [0x2248, 'rest:16th'], [0xc5, 'rest:16th'], [0xae, 'rest:32nd'], [0xa8, 'rest:32nd'],
  [0x6a, 'flag:1'], [0x4a, 'flag:1'], [0x72, 'flag:2'], [0x52, 'flag:2'], [0x2e, 'dot'], [0x55, 'fermata:1'], [0x75, 'fermata:-1'],
  ...Array.from({ length: 10 }, (_, d) => [0x30 + d, `time:${d}`]), [0x63, 'time:common'], [0x43, 'time:cut'],
  [0x3e, 'accent'], [0x5e, 'strong-accent'], [0x76, 'strong-accent'],
  [0x70, 'dynamic:p'], [0x50, 'dynamic:mp'], [0x46, 'dynamic:mf'], [0x66, 'dynamic:f'], [0x53, 'dynamic:sf'], [0x5a, 'dynamic:fz'], [0x3c0, 'dynamic:pp'], [0xb9, 'dynamic:pp'], [0x220f, 'dynamic:ppp'], [0xb8, 'dynamic:ppp'], [0x192, 'dynamic:ff'], [0xc4, 'dynamic:ff'],
  [0x25, 'segno'], [0xde, 'coda'], [0xfb01, 'coda'],
  [0x26, 'G'], [0x56, 'G-8'], [0x3f, 'F'], [0x42, 'C'],
]);
/** Sibelius kann jede seiner Notenschriften gegen Opus tauschen, darum sind alle gleich belegt; geprüft an Opus und Reprise (Handschrift). */
const SIBELIUS = 'opus|reprise|inkpen2?|helsinki|norfolk|pori';
const SONATA_FONT = new RegExp(`^(${SIBELIUS}|maestro|petrucci|sonata|engraver)(std)?([-,].*)?$`, 'i');
const SPECIAL_FONT = new RegExp(`^(${SIBELIUS})special`, 'i'), TEXT_FONT = new RegExp(`^(${SIBELIUS})text`, 'i'), CHORD_FONT = new RegExp(`^(${SIBELIUS})chords`, 'i');
/** Zeichen, die bekannt sind, an Tonhöhe und Dauer aber nichts ändern; beim Aufrechnen (printcover.js) gelten sie als erklärt. */
for (const [code, name] of [[0x2d, 'tenuto'], [0x22, 'caesura'], [0x28, 'paren'], [0x29, 'paren'], [0x178, 'trill'], [0xd9, 'trill'], [0x2264, 'strong-accent'], [0x7e, 'wave'], [0xb0, 'pedal'], [0x20, 'space']]) SONATA.set(code, `sign:${name}`);
for (const code of [0xbf, 0xc0]) SONATA.set(code, 'cross'); // Kreuz statt Kopf: Schlagzeug
for (const code of [0x2018, 0xd4]) SONATA.set(code, 'barrepeat:1'); // „wie der Takt davor“
/**
 * Sibelius setzt Punkte, Oktavzeichen und die Wellen der Arpeggios aus Opus Special, die Ziffern der N-tolen aus Opus Text.
 * Auch die etwas kleineren Köpfe einer zweiten Stimme (Stichnoten) stehen in dieser Schrift, nicht bei den übrigen Köpfen.
 */
const OPUS_SPECIAL = new Map([[0x2122, 'dot'], [0xaa, 'dot'], [0x201c, 'ottava:1'], [0xd2, 'ottava:1'], [0x220f, 'arpeggio:1'], [0xb8, 'arpeggio:1'],
  [0x65, 'head'], [0x45, 'half'], [0x25, 'whole'], [0x56, 'slash'], [0x3f, 'slash'], [0x2b, 'slash'], [0x2022, 'barrepeat:2'], [0x2260, 'barrepeat:4'],
  ...[[0x7b, 'brace'], [0xc6, 'grace-slash'], [0xde, 'grace-slash'], [0x201d, 'va'], [0x3a, 'paren'], [0x3b, 'paren'], [0x3c, 'paren'], [0x3e, 'paren'], [0xf9, 'bend'], [0xfb, 'bend'], [0x20, 'space'],
    ...[0x2020, 0xa2, 0xb0, 0xfc].map((c) => [c, 'repeat-wing'])].map(([c, name]) => [c, `sign:${name}`])]);
/** Segno, Coda und die Buchstaben der Lautstärkezeichen stehen bei Sibelius in der Textschrift; geprüft an Reprise und Opus. */
const OPUS_TEXT = new Map([[0x24, 'segno'], [0xd8, 'coda'], ...[...'pmfrsz'].map((c) => [c.charCodeAt(0), `dynamic:${c}`])]);
const ALTER = { dflat: -2, flat: -1, natural: 0, sharp: 1, dsharp: 2 };
const LINE = { G: 2, F: 4, C: 3 };

/** Notenschrift mit Buchstaben-Belegung: Ihr Text besteht aus Köpfen und Pausen, nicht aus Wörtern. */
export const isMusicFont = (fontName) => SPECIAL_FONT.test(bare(fontName)) || SONATA_FONT.test(bare(fontName)) || isLilyFont(bare(fontName));
/** Schrift, in der Sibelius nur Akkordsymbole setzt, mit eigener Belegung („C©‹7“ ist C♯m7). */
export const isChordFont = (fontName) => CHORD_FONT.test(bare(fontName));
const bare = (fontName) => String(fontName || '').replace(/^[A-Z]{6}\+/, '');

/** SMuFL-Bereiche, in denen Schlüssel, Köpfe, Fähnchen, Vorzeichen, Pausen und Taktwiederholungen liegen; der Rest ist Beiwerk. */
const SMUFL_NOTES = [[0xe050, 0xe1ff], [0xe240, 0xe49f], [0xe4e0, 0xe50f]];
/**
 * Wie classifyGlyph, aber nichts geht still verloren: Ein Zeichen einer Notenschrift, das Leggio nicht kennt, kommt als
 * { type:'unknown' } zurück. Text gibt null.
 */
export function nameGlyph(fontName, code) {
  const known = classifyGlyph(fontName, code);
  if (known) return known;
  code = UNICODE_MUSIC.get(code) ?? code;
  if (isUnicodeMusic(code)) return { type: 'sign', name: 'unicode' };
  if (code >= 0xe000 && code <= 0xefff) return SMUFL_NOTES.some(([a, b]) => code >= a && code <= b) ? { type: 'unknown', font: bare(fontName), code } : { type: 'sign', name: 'smufl' };
  return isMusicFont(fontName) ? { type: 'unknown', font: bare(fontName), code } : null;
}

/** Zeichen einordnen: { type:'head'|'accidental'|'clef'|'rest'|'flag'|'dot'|'digit'|'finger' (Fingersatz)|'ottava'|'fermata'|'arpeggio'|'time'|'segno'|'coda'|'dynamic'|'accent'|'strong-accent'|'staccato'|'slash' (Rhythmusstrich)|'cross' (Kreuz statt Kopf)|'barrepeat' (Taktwiederholung, value = Takte)|'sign' (Beiwerk, name), … } oder null. */
export function classifyGlyph(fontName, code) {
  const name = bare(fontName);
  code = UNICODE_MUSIC.get(code) ?? code;
  let k = SMUFL.get(code);
  if (!k && code >= 0xf000 && code <= 0xf0ff && SONATA_FONT.test(name)) code -= 0xf000; // Symbolschrift unter Windows
  if (!k && SONATA_FONT.test(name)) k = SONATA.get(code);
  if (!k && SPECIAL_FONT.test(name)) k = OPUS_SPECIAL.get(code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code);
  if (!k && TEXT_FONT.test(name)) k = OPUS_TEXT.get(code);
  if (!k && code >= 0xed11 && code <= 0xed15) return { type: 'finger', value: code - 0xed10 };
  if (!k && code >= 0xe880 && code <= 0xe889) return { type: 'digit', value: code - 0xe880 };
  if (!k && TEXT_FONT.test(name) && code >= 0x30 && code <= 0x39) return { type: 'digit', value: code - 0x30 };
  return k ? markOf(k) : null;
}

/** Zeichen, die eine Schrift als Notenschrift ausweisen; Ziffern und Buchstaben der Lautstärke hat auch eine Textschrift. */
const PLAIN = new Set(['head', 'accidental', 'clef', 'rest', 'flag', 'time', 'cross', 'slash']);
/** Kennung wie 'rest:half' oder 'sharp' → Zeichen. */
function markOf(k) {
  if (['dot', 'segno', 'coda', 'accent', 'strong-accent', 'staccato', 'slash', 'cross'].includes(k)) return { type: k };
  const [group, value] = k.split(':');
  if (group === 'time') return /\d/.test(value) ? { type: 'time', value: Number(value) } : { type: 'time', symbol: value };
  if (group === 'sign') return { type: 'sign', name: value };
  if (group === 'dynamic') return { type: 'dynamic', text: value };
  if (value) return group === 'rest' ? { type: 'rest', duration: value } : { type: group, value: Number(value) };
  if (k === 'head' || k === 'half' || k === 'whole') return { type: 'head', shape: k };
  if (k in ALTER) return { type: 'accidental', alter: ALTER[k] };
  return { type: 'clef', sign: k[0], line: LINE[k[0]], octaveChange: k.endsWith('-8') ? -1 : k.endsWith('+8') ? 1 : 0 };
}

/** Pfad in Pixeln: gerade Linie, gefülltes Viereck (Balken) oder Bogen; alles andere ist für die Noten unwichtig. */
function classifyPath(data, m, dashed) {
  const pts = [], ops = [];
  for (let k = 0; k < data.length;) {
    const op = data[k++], n = PATH_ARGS[op];
    if (n === undefined) return null;
    ops.push(op);
    for (let j = 0; j < n; j += 2) { const x = data[k++], y = data[k++]; pts.push([m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]); }
  }
  const kinds = ops.filter((o) => o !== 4).join('');
  const ends = (a, b) => { const [p, q] = a[0] <= b[0] ? [a, b] : [b, a]; return { x: p[0], y: p[1], x1: q[0], y1: q[1] }; };
  if (kinds === '01') return { type: 'line', ...ends(pts[0], pts[1]), dashed };
  if (/^02(1?21?)?$/.test(kinds)) {
    // Haltebögen und Bindebögen: einfach gezogen oder als gefüllte Sichel; Finale zieht die Sichel mit einer Linie zu
    const e = ends(pts[0], pts[3]), over = (p) => e.y + ((e.y1 - e.y) * (p[0] - e.x)) / (e.x1 - e.x || 1) - p[1]; // so weit über der Geraden zwischen den Enden
    return { type: 'curve', ...e, up: over(pts[1]) + over(pts[2]) > 0, path: ops.map((op) => [op, ...pts.splice(0, PATH_ARGS[op] / 2).flat()]) };
  }
  if (kinds === '0111' || kinds === '01111') {
    const c = pts.slice(0, 4).sort((a, b) => a[0] - b[0]);
    if (Math.abs(c[0][0] - c[1][0]) > 0.5 || Math.abs(c[2][0] - c[3][0]) > 0.5) return null;
    return { type: 'beam', x: c[0][0], y: (c[0][1] + c[1][1]) / 2, x1: c[3][0], y1: (c[2][1] + c[3][1]) / 2, h: Math.abs(c[0][1] - c[1][1]) };
  }
  return null;
}

/** Mehrere einzelne gerade Linien in einem Pfad: PDFs von macOS ziehen so alle fünf Notenlinien auf einmal. Leer, wenn der Pfad etwas anderes ist. */
function separateLines(data) {
  if (data.length < 12 || data.length % 6) return [];
  const lines = Array.from({ length: data.length / 6 }, (_, i) => Array.from(data.slice(6 * i, 6 * i + 6)));
  return lines.every((l) => l[0] === 0 && l[3] === 1) ? lines : [];
}

/** Lauter Balken in einem gefüllten Pfad: So zeichnet MuseScore die Striche eines Tremolos. Leer, wenn der Pfad etwas anderes ist. */
function strokesOf(data, m) {
  const subs = subpaths(data), bars = subs.length > 1 && subs.length < 6 ? subs.map((d) => classifyPath(d, m, false)) : [];
  return bars.every((b) => b?.type === 'beam' && b.x1 - b.x > b.h) ? bars : [];
}

/** Ein gezogener Linienzug mit Ecken, etwa eine Klammer samt Haken: seine geraden Stücke. Leer, wenn der Pfad etwas anderes ist. */
function cornerLines(data) {
  if (data[0] !== 0 || data.length < 9 || data.length > 15 || data.length % 3) return [];
  const pts = Array.from({ length: data.length / 3 }, (_, i) => [data[3 * i], data[3 * i + 1], data[3 * i + 2]]);
  return pts.slice(1).every((p) => p[0] === 1) ? pts.slice(1).map((p, i) => [0, pts[i][1], pts[i][2], ...p]) : [];
}

/**
 * Ein gefüllter Pfad, in dem mehrere Dinge stecken: Beim Umwandeln in Kurven landen Notenlinien, Hälse und Zeichen manchmal in einem
 * einzigen Pfad. Schmale Rechtecke sind Linien, der Rest zerfällt in seine einzelnen Umrisse samt Löchern. null, wenn der Pfad ein Zeichen ist.
 */
function piecesOf(data, m) {
  const subs = subpaths(data);
  if (subs.length < 5) return null;
  const lines = [], rest = [];
  for (const d of subs) {
    const mark = classifyPath(d, m, false), w = mark && mark.x1 - mark.x;
    if (mark?.type === 'beam' && Math.max(w / mark.h, mark.h / w) > 10) lines.push(mark); else rest.push(...d);
  }
  if (!lines.length) return null;
  return [...lines.map((was) => ({ data: [], was })), ...splitPath(rest).map((d) => ({ data: d, was: classifyPath(d, m, false) }))];
}

const mul = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

/**
 * Zeichenbefehle einer Seite nachvollziehen: Notenzeichen, dazu Linien (Hälse, Klammern), Balken und Bögen.
 * @param {{fnArray:number[], argsArray:Array}} list  page.getOperatorList()
 * @param {object} OPS  pdfjs.OPS
 * @param {number[]} viewport  Umrechnung PDF → Pixel (viewport.transform)
 * @param {(id:string)=>string} fontName
 * @param {(id:string)=>object|null} [fontOf]  Namen und Umrisse der Zeichen einer Schrift (glyphSource)
 * @returns {Array<{type:string, x:number, y:number}>} Zeichen mit w und size: x = linker Rand, y = Bezugshöhe; Linien, Balken und Bögen von (x|y) nach (x1|y1), Wellenstücke eines Arpeggios von y nach y1; Bögen auch mit Pfad, Strichstärke (0 = gefüllt) und Nummer des Zeichenbefehls
 */
export function glyphsFromOperators(list, OPS, viewport, fontName, fontOf = () => null) {
  const out = [], coded = new Map(); // Schriftname → Zeichen mit bekanntem Code
  let ctm = viewport, tm = [1, 0, 0, 1, 0, 0], line = tm;
  let g = { font: '', size: 0, charSpace: 0, wordSpace: 0, scale: 1, rise: 0, leading: 0, visible: true, dashed: false, lineWidth: 1 };
  const stack = [];
  const fonts = new Map();
  const fontFor = (id) => { if (!fonts.has(id)) { const name = fontName(id); fonts.set(id, { name, bare: bare(name), source: fontOf(id) }); } return fonts.get(id); };
  const move = (x, y) => { line = mul(line, [1, 0, 0, 1, x, y]); tm = line; };
  let isLily = false; // die Seite enthält Notenzeichen von LilyPond
  const place = (mark, w, dx = 0) => {
    const m = mul(ctm, mul(tm, [g.scale, 0, 0, 1, dx, g.rise])), right = m[0] * w + m[4];
    if (mark.todo) mark.m = [m[0] * g.size, m[1] * g.size, m[2] * g.size, m[3] * g.size, m[4], m[5]];
    out.push({ ...mark, x: Math.min(m[4], right), y: m[5], w: Math.abs(right - m[4]), size: Math.abs(g.size) * Math.hypot(m[2], m[3]), ...(mark.type === 'arpeggio' ? { y1: m[1] * w + m[5] } : {}) });
  };
  const show = (items) => {
    const src = g.source, lily = isLilyFont(bare(g.font)) || src?.lily; // LilyPond verrät sich im Namen der Schrift oder in dem ihrer Zeichen
    // „8va“ von LilyPond und die Zahlen vieler N-tolen sind gewöhnlicher Text; ob die Seite von LilyPond ist, zeigt sich erst am Ende
    for (const run of g.visible && !lily && !isMusicFont(g.font) && !TEXT_FONT.test(bare(g.font)) ? textRuns(items || []) : []) {
      const word = lilyText(g.font, run.text) || plainText(run.text), per = g.size / 1000;
      if (word) place(word, (run.to - run.from) * per, run.from * per * g.scale);
    }
    for (const it of items || []) {
      if (typeof it === 'number') { tm = mul(tm, [1, 0, 0, 1, (-it / 1000) * g.size * g.scale, 0]); continue; }
      if (!it) continue;
      const w = ((it.width || 0) / (src?.per ?? 1000)) * g.size;
      if (g.visible && lily) {
        const name = src?.nameOf(it) || (it.unicode ?? ''), known = lilyKind(name), kind = known ? markOf(known) : lilyRest(name);
        if (kind) { place(kind, w); isLily = true; }
      } else if (g.visible) {
        // Der Name eines Zeichens in der Schrift sagt mehr als sein Code; was beide nicht verraten, klärt am Ende die Form
        const code = String(it.unicode || '').codePointAt(0) ?? 0, named = musicName(src?.nameOf(it)), kind = nameGlyph(g.font, named || code), sure = kind && kind.type !== 'unknown';
        // Bei Sonata und Verwandten steht ab 0x80 mal der alte Mac-Code, mal der daraus gemachte Unicode-Wert; da hat die Form ein Veto
        if (sure && src && it.fontChar && !named && code >= 0x80 && code <= 0xff && SONATA_FONT.test(g.bare)) place({ todo: 'glyph', font: src, name: g.bare, char: src.key(it), code, was: kind, claim: true }, w);
        else if (sure) { place(kind, w); if (PLAIN.has(kind.type)) coded.set(g.bare, (coded.get(g.bare) || 0) + 1); } else if (!it.isSpace && (src ? it.fontChar : code >= 0x30 && code <= 0x39)) place({ todo: 'glyph', font: src, name: g.bare, char: src?.key(it), code, was: kind }, w);
        else if (kind) place(kind, w);
      }
      tm = mul(tm, [1, 0, 0, 1, (w + g.charSpace + (it.isSpace ? g.wordSpace : 0)) * g.scale, 0]);
    }
  };
  list.fnArray.forEach((fn, i) => {
    const a = list.argsArray[i] || [];
    switch (fn) {
      case OPS.save: stack.push([ctm, { ...g }]); break;
      case OPS.restore: if (stack.length) [ctm, g] = stack.pop(); break;
      case OPS.transform: ctm = mul(ctm, a); break;
      case OPS.paintFormXObjectBegin: stack.push([ctm, { ...g }]); if (a[0]) ctm = mul(ctm, a[0]); break;
      case OPS.paintFormXObjectEnd: if (stack.length) [ctm, g] = stack.pop(); break;
      case OPS.beginText: tm = line = [1, 0, 0, 1, 0, 0]; break;
      case OPS.setFont: { const f = fontFor(a[0]); g.font = f.name; g.bare = f.bare; g.source = f.source; g.size = a[1]; break; }
      case OPS.setTextMatrix: { const m = a.length === 6 ? a : a[0]; tm = line = Array.from({ length: 6 }, (_, k) => m[k]); break; }
      case OPS.moveText: move(a[0], a[1]); break;
      case OPS.setLeadingMoveText: g.leading = a[1]; move(a[0], a[1]); break;
      case OPS.setLeading: g.leading = -a[0]; break;
      case OPS.nextLine: move(0, g.leading); break;
      case OPS.setCharSpacing: g.charSpace = a[0]; break;
      case OPS.setWordSpacing: g.wordSpace = a[0]; break;
      case OPS.setHScale: g.scale = a[0] / 100; break;
      case OPS.setTextRise: g.rise = a[0]; break;
      case OPS.setTextRenderingMode: g.visible = a[0] !== 3 && a[0] !== 7; break;
      case OPS.setLineWidth: g.lineWidth = a[0]; break;
      case OPS.setDash: g.dashed = (a[0]?.length || 0) > 0; break;
      case OPS.constructPath: {
        const d = a[1]?.[0], drawn = a[0] !== OPS.fill && a[0] !== OPS.eoFill, mark = d?.length && a[0] !== OPS.endPath ? classifyPath(d, ctm, g.dashed) : null;
        if (mark?.type === 'curve') Object.assign(mark, { op: i, stroke: a[0] === OPS.fill || a[0] === OPS.eoFill ? 0 : g.lineWidth * Math.hypot(ctm[0], ctm[1]) });
        if (mark?.type === 'line' || (mark?.type === 'beam' && a[0] !== OPS.fill && a[0] !== OPS.eoFill)) mark.stroke = g.lineWidth * Math.hypot(ctm[0], ctm[1]);
        const filled = a[0] !== OPS.stroke && a[0] !== OPS.closeStroke && a[0] !== OPS.endPath;
        const strokes = filled && d?.length && !mark ? strokesOf(d, ctm) : [];
        if (strokes.length) out.push(...strokes);
        else if (filled && d?.length && (!mark || mark.type === 'curve')) {
          const one = { todo: 'path', data: d, m: ctm, evenOdd: a[0] === OPS.eoFill || a[0] === OPS.eoFillStroke, was: mark }, pieces = !mark && piecesOf(d, ctm);
          out.push(...(pieces ? pieces.map((p) => ({ ...one, ...p, part: true })) : [one]));
        } else if (mark) out.push(mark);
        else if (d?.length && drawn && a[0] !== OPS.endPath) for (const l of [...separateLines(d), ...(filled ? [] : cornerLines(d))]) out.push({ ...classifyPath(l, ctm, g.dashed), stroke: g.lineWidth * Math.hypot(ctm[0], ctm[1]) });
        break;
      }
      case OPS.showText: show(a[0]); break;
      default: break;
    }
  });
  // Ein ungedeutetes Zeichen trägt seine Lage selbst; `was` bekommt sie, falls es dabei bleibt
  for (const m of out) if (m.todo === 'glyph' && m.was) m.was = { ...m.was, x: m.x, y: m.y, w: m.w, size: m.size };
  // Ein unbekannter Code aus dem Notenbereich in einer Schrift ohne ein einziges bekanntes Notenzeichen ist Beiwerk (etwa Stufenziffern einer Analyse)
  const all = resolveShapes(out, markOf, coded).map((m) => (m.type === 'unknown' && m.code >= 0xe000 && !coded.get(m.font) ? { ...m, type: 'sign', name: 'foreign' } : m));
  return isLily ? lilyMarks(all) : tupletText(all);
}

/** Zeichennamen nach SMuFL, wie sie in Schriften und in der Kodierung einer PDF stehen → Code; 0 für alles andere. */
const SMUFL_NAMES = new Map(Object.entries({ noteheadBlack: 0xe0a4, noteheadHalf: 0xe0a3, noteheadWhole: 0xe0a2, accidentalFlat: 0xe260, accidentalNatural: 0xe261, accidentalSharp: 0xe262, accidentalDoubleSharp: 0xe263, accidentalDoubleFlat: 0xe264, gClef: 0xe050, gClef8vb: 0xe052, gClef8va: 0xe053, fClef: 0xe062, fClef8vb: 0xe064, fClef8va: 0xe065, cClef: 0xe05c, restWhole: 0xe4e3, restHalf: 0xe4e4, restQuarter: 0xe4e5, rest8th: 0xe4e6, rest16th: 0xe4e7, rest32nd: 0xe4e8, rest64th: 0xe4e9, flag8thUp: 0xe240, flag8thDown: 0xe241, flag16thUp: 0xe242, flag16thDown: 0xe243, flag32ndUp: 0xe244, flag32ndDown: 0xe245, augmentationDot: 0xe1e7, timeSigCommon: 0xe08a, timeSigCutCommon: 0xe08b }));
export function musicName(name) {
  if (!name) return 0;
  const uni = /^uni(E[0-9A-F]{3}|F[4-8][0-9A-F]{2})\b/.exec(name), digit = /^timeSig(\d)$/.exec(name);
  return uni ? parseInt(uni[1], 16) : digit ? 0xe080 + Number(digit[1]) : SMUFL_NAMES.get(name) || 0;
}

/** Notenzeichen einer Seite, [] bei Scans oder unbekannter Notenschrift. */
export async function readPageGlyphs(page, viewport, OPS) {
  const list = await page.getOperatorList();
  return onSheet(glyphsFromOperators(list, OPS, viewport.transform, (id) => fontNameOf(page, id), (id) => glyphSource(fontObject(page, id), OPS)), viewport);
}

function fontObject(page, id) { try { return (id.startsWith('g_') ? page.commonObjs : page.objs).get(id) || null; } catch { return null; } }
/** Name einer Schrift; erst bekannt, wenn die Seite gezeichnet oder ihre Zeichenbefehle geladen sind. */
export const fontNameOf = (page, id) => fontObject(page, id)?.name || '';

let sourceCount = 0;
const sources = new WeakMap(); // Schrift von pdf.js → Namen und Umrisse, für alle Seiten
/**
 * Namen und Umrisse der Zeichen einer Schrift von pdf.js. Beides wird erst bei Bedarf gelesen.
 * @returns {null|{lily:boolean, per:number, key:Function, nameOf:Function, outline:Function}}
 *   per: Breiteneinheiten je Schrifthöhe; key(glyph): Schlüssel eines Zeichens; nameOf(glyph): sein Name oder ''; outline(key): Umriss in Schrifthöhen
 */
export function glyphSource(font, OPS) {
  if (!font || (!font.data && !font.charProcOperatorList)) return null;
  if (sources.has(font)) return sources.get(font);
  const src = font.isType3Font ? type3Source(font, OPS) : fileSource(font);
  sources.set(font, src);
  return src;
}

function fileSource(font) {
  let file = null;
  const safe = (fn, other) => { try { return fn((file ||= openFont(font.data))); } catch (e) { console.warn('Schrift der PDF:', font.name, e); return other; } };
  const gid = (f, char) => f.chars.get(char.codePointAt(0)), names = new Map();
  const src = {
    id: ++sourceCount, per: 1000, key: (it) => it.fontChar,
    nameOf: (it) => {
      if (!names.has(it.fontChar)) names.set(it.fontChar, safe((f) => { const g = gid(f, it.fontChar || ''); return (g !== undefined && f.nameOf(g)) || font.differences?.[it.originalCharCode] || ''; }, ''));
      return names.get(it.fontChar);
    },
    outline: (char) => safe((f) => { const g = gid(f, char); return g === undefined ? null : f.outline(g); }, null),
  };
  src.lily = safe((f) => [...f.chars.values()].some((g) => isLilyName(f.nameOf(g))), false);
  return src;
}

/** Type-3-Schriften beschreiben jedes Zeichen mit eigenen Zeichenbefehlen; hier zählen nur gefüllte Pfade. */
function type3Source(font, OPS) {
  const fm = font.fontMatrix || [0.001, 0, 0, 0.001, 0, 0];
  return {
    id: ++sourceCount, per: 1 / fm[0], lily: false, key: (it) => it.operatorListId, nameOf: (it) => font.differences?.[it.originalCharCode] || '',
    outline(id) {
      const list = font.charProcOperatorList.get(id), path = [], stack = [];
      let m = fm;
      list?.fnArray.forEach((fn, i) => {
        const a = list.argsArray[i] || [];
        if (fn === OPS.save) stack.push(m); else if (fn === OPS.restore) m = stack.pop() || m; else if (fn === OPS.transform) m = mul(m, a);
        else if (fn === OPS.constructPath && a[0] !== OPS.stroke && a[0] !== OPS.closeStroke && a[0] !== OPS.endPath && a[1]?.[0]) {
          const d = a[1][0];
          for (let k = 0; k < d.length;) { const op = d[k++]; path.push(op); for (let j = 0; j < PATH_ARGS[op]; j += 2, k += 2) path.push(m[0] * d[k] + m[2] * d[k + 1] + m[4], m[1] * d[k] + m[3] * d[k + 1] + m[5]); }
        }
      });
      return path.length ? path : null;
    },
  };
}

/** Nur was auf dem sichtbaren Teil der Seite steht: Beschnittene Seiten (cutpdf.js) enthalten die Nachbarstücke weiter, nur unsichtbar. */
const onSheet = (marks, vp) => marks.filter((m) => m.y >= 0 && m.y <= vp.height && m.x >= -vp.width && m.x <= 2 * vp.width);

/** Textstücke einer Seite, x und y sind die Mitte in Pixeln der Seitenanalyse, x0 und x1 die Ränder, size die Schrifthöhe. */
export async function pageTexts(page, vp) {
  try {
    const { items } = await page.getTextContent();
    return onSheet(items.filter((t) => t.str !== undefined).map((t) => {
      const [x, y] = vp.convertToViewportPoint(t.transform[4] + t.width / 2, t.transform[5] + t.height / 2);
      const half = (t.width * vp.scale) / 2;
      const font = fontNameOf(page, t.fontName);
      return { text: t.str, x, y, x0: x - half, x1: x + half, size: t.height * vp.scale, font: bare(font), music: isMusicFont(font), eol: t.hasEOL };
    }), vp);
  } catch (e) { console.warn('Text der PDF:', e); return []; }
}
