/**
 * PSheetHero – Erzeugt die Beispielnoten in samples/ (eigene kleine Kompositionen) als MusicXML.
 * Aufruf: node tools/make-samples.mjs
 *
 * Kurznotation je Takt und Hand: "g4:q b3+d4:h r:q", Dauern w h q e s (mit Punkt: "h."),
 * "~" nach der Dauer = Haltebogen zur nächsten Note gleicher Tonhöhe.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIV = 4; // divisions per quarter
const DUR = { w: 16, h: 8, q: 4, e: 2, s: 1 };
const TYPE = { w: 'whole', h: 'half', q: 'quarter', e: 'eighth', s: '16th' };

function parseTokens(str) {
  return str.trim().split(/\s+/).filter(Boolean).map((tok) => {
    const m = /^([^:]+):([whqes])(\.?)(~?)$/.exec(tok);
    if (!m) throw new Error(`bad token "${tok}"`);
    const dur = DUR[m[2]] * (m[3] ? 1.5 : 1);
    const pitches = m[1] === 'r' ? [] : m[1].split('+').map((p) => {
      const pm = /^([a-g])(#|b)?(\d)$/.exec(p);
      if (!pm) throw new Error(`bad pitch "${p}" in "${tok}"`);
      return { step: pm[1].toUpperCase(), alter: pm[2] === '#' ? 1 : pm[2] === 'b' ? -1 : 0, octave: +pm[3] };
    });
    return { pitches, dur, type: TYPE[m[2]], dot: !!m[3], tieStart: !!m[4] };
  });
}

function notesXml(tokens, voice, staff, tieState) {
  let out = '';
  for (const t of tokens) {
    if (!t.pitches.length) {
      out += `      <note><rest/><duration>${t.dur}</duration><voice>${voice}</voice><type>${t.type}</type>${t.dot ? '<dot/>' : ''}<staff>${staff}</staff></note>\n`;
      continue;
    }
    t.pitches.forEach((p, k) => {
      const key = `${p.step}${p.alter}${p.octave}`;
      const stop = tieState.has(key);
      if (stop) tieState.delete(key);
      if (t.tieStart) tieState.add(key);
      const ties = (stop ? '<tie type="stop"/>' : '') + (t.tieStart ? '<tie type="start"/>' : '');
      const tied = (stop ? '<tied type="stop"/>' : '') + (t.tieStart ? '<tied type="start"/>' : '');
      out += `      <note>${k ? '<chord/>' : ''}<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`
        + `<duration>${t.dur}</duration>${ties}<voice>${voice}</voice><type>${t.type}</type>${t.dot ? '<dot/>' : ''}`
        + `<staff>${staff}</staff>${tied ? `<notations>${tied}</notations>` : ''}</note>\n`;
    });
  }
  return out;
}

/**
 * @param {object} piece { title, composer, fifths, time:[n,d], tempo, measures:[{ rh, lh, ...flags }] }
 * measure flags: implicit, repeatStart, repeatEnd, endingStart:'1', endingStop:'1', endingDiscontinue:'2',
 *                words (text direction), sound ({dacapo:'yes'} …, placed at the end), soundStart ({segno:..})
 */
function buildMusicXml(piece) {
  const [tn, td] = piece.time;
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n`
    + `<score-partwise version="3.1">\n`
    + `  <work><work-title>${piece.title}</work-title></work>\n`
    + `  <identification><creator type="composer">${piece.composer}</creator>`
    + `<rights>Für PSheetHero geschrieben, gemeinfrei (CC0)</rights>`
    + `<encoding><software>PSheetHero tools/make-samples.mjs</software></encoding></identification>\n`
    + `  <part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list>\n`
    + `  <part id="P1">\n`;
  const tieRh = new Set();
  const tieLh = new Set();
  let number = 0;
  piece.measures.forEach((m, i) => {
    const rh = parseTokens(m.rh);
    const lh = parseTokens(m.lh);
    const lenR = rh.reduce((a, t) => a + t.dur, 0);
    const lenL = lh.reduce((a, t) => a + t.dur, 0);
    const full = tn * DIV * 4 / td;
    if (lenR !== lenL) throw new Error(`${piece.title}: measure ${i + 1}: hands differ (${lenR} vs ${lenL})`);
    if (!m.implicit && lenR !== full) throw new Error(`${piece.title}: measure ${i + 1}: length ${lenR}, expected ${full}`);
    if (!m.implicit) number++;
    x += `    <measure number="${m.implicit ? 0 : number}"${m.implicit ? ' implicit="yes"' : ''}>\n`;
    if (i === 0) {
      x += `      <attributes><divisions>${DIV}</divisions><key><fifths>${piece.fifths}</fifths></key>`
        + `<time><beats>${tn}</beats><beat-type>${td}</beat-type></time><staves>2</staves>`
        + `<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>\n`
        + `      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${piece.tempo}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${piece.tempo}"/></direction>\n`;
    }
    if (m.repeatStart || m.endingStart) {
      x += `      <barline location="left">${m.repeatStart ? '<bar-style>heavy-light</bar-style>' : ''}`
        + (m.endingStart ? `<ending number="${m.endingStart}" type="start">${m.endingStart}.</ending>` : '')
        + (m.repeatStart ? '<repeat direction="forward"/>' : '') + `</barline>\n`;
    }
    if (m.soundStart) {
      const attrs = Object.entries(m.soundStart).map(([k, v]) => `${k}="${v}"`).join(' ');
      const sym = m.soundStart.segno ? '<segno/>' : m.soundStart.coda ? '<coda/>' : '<words/>';
      x += `      <direction placement="above"><direction-type>${sym}</direction-type><staff>1</staff><sound ${attrs}/></direction>\n`;
    }
    x += notesXml(rh, 1, 1, tieRh);
    x += `      <backup><duration>${lenR}</duration></backup>\n`;
    x += notesXml(lh, 2, 2, tieLh);
    if (m.sound) {
      const attrs = Object.entries(m.sound).map(([k, v]) => `${k}="${v}"`).join(' ');
      x += `      <direction placement="above"><direction-type><words>${m.words || ''}</words></direction-type><staff>1</staff><sound ${attrs}/></direction>\n`;
    }
    const last = i === piece.measures.length - 1;
    if (m.repeatEnd || m.endingStop || m.endingDiscontinue || last) {
      x += `      <barline location="right">${m.repeatEnd || last ? '<bar-style>light-heavy</bar-style>' : ''}`
        + (m.endingStop ? `<ending number="${m.endingStop}" type="stop"/>` : '')
        + (m.endingDiscontinue ? `<ending number="${m.endingDiscontinue}" type="discontinue"/>` : '')
        + (m.repeatEnd ? '<repeat direction="backward"/>' : '') + `</barline>\n`;
    }
    x += `    </measure>\n`;
  });
  if (tieRh.size || tieLh.size) throw new Error(`${piece.title}: dangling tie`);
  x += `  </part>\n</score-partwise>\n`;
  return x;
}

const M = (rh, lh, flags = {}) => ({ rh, lh, ...flags });

// --- 1. Minuet in G: 34 written measures, repeat with 1st/2nd ending, second part repeated ---
const minuet = {
  title: 'Kleines Menuett in G', composer: 'PSheetHero (Demo)', fifths: 1, time: [3, 4], tempo: 108,
  measures: [
    M('b4:q d5:q g5:q', 'g3:q b3+d4:q b3+d4:q', { repeatStart: true }),
    M('f#5:e e5:e d5:h', 'd3:q a3+c4:q a3+c4:q'),
    M('e5:q c5:q a4:q', 'c3:q g3+c4:h'),
    M('b4:e a4:e g4:h', 'g3:q b3+d4:h'),
    M('a4:q b4:q c5:q', 'a3:q c4+e4:q c4+e4:q'),
    M('d5:q b4:q g4:q', 'b3:q d4+g4:q d4+g4:q'),
    M('e4:e f#4:e g4:q a4:q', 'c3:q g3+c4:h'),
    M('f#4:h.', 'd3:q a3+c4:h'),
    M('b4:q d5:q g5:q', 'g3:q b3+d4:q b3+d4:q'),
    M('a5:e g5:e f#5:h', 'd3:q a3+d4:q a3+d4:q'),
    M('g5:q e5:q c5:q', 'c4:q e4+g4:h'),
    M('d5:e c5:e b4:h', 'g3:q b3+d4:h'),
    M('c5:q a4:q f#4:q', 'd3:q a3+c4:h'),
    M('g4:q b4:q d5:q', 'e3:q g3+b3:h'),
    M('c5:e b4:e a4:q f#4:q', 'd3:q f#3+c4:h', { endingStart: '1' }),
    M('g4:h d5:q', 'g2:q d3:q g3:q', { endingStop: '1', repeatEnd: true }),
    M('c5:e a4:e g4:q f#4:q', 'd3:q a3+c4:h', { endingStart: '2' }),
    M('g4:h.', 'g2+g3:h.', { endingDiscontinue: '2' }),
    M('d5:q f#5:q a5:q', 'd4:q f#4+a4:q f#4+a4:q', { repeatStart: true }),
    M('g5:e f#5:e e5:h', 'a3:q c#4+g4:q c#4+g4:q'),
    M('f#5:q d5:q a4:q', 'd3:q a3+d4:h'),
    M('b4:e c#5:e d5:h', 'd3:q f#3+a3:h'),
    M('e5:q g5:q e5:q', 'e3:q g3+b3:q g3+b3:q'),
    M('c5:q e5:q c5:q', 'a3:q c4+e4:q c4+e4:q'),
    M('b4:e a4:e g4:q e4:q', 'd3:q g3+b3:h'),
    M('f#4:h a4:q', 'd3:q a3+c4:h'),
    M('b4:q d5:q g5:q', 'g3:q b3+d4:q b3+d4:q'),
    M('f#5:e e5:e d5:h', 'd3:q a3+c4:q a3+c4:q'),
    M('e5:q c5:q a4:q', 'c3:q g3+c4:h'),
    M('b4:e a4:e g4:h', 'g3:q b3+d4:h'),
    M('c5:q e5:q g5:q', 'a3:q c4+e4:h'),
    M('f#5:e g5:e a5:q d5:q', 'd3:q a3+c4:q f#3+c4:q'),
    M('g5:q b4:q g4:q~', 'g3:q d4:q b3:q'),
    M('g4:h.', 'g2+d3+g3:h.', { repeatEnd: true }),
  ],
};

// --- 2. Rondo in C: 68 measures, A-B-A-C-A-B-A-coda; A and B return note for note ---
const alb = (a, b, c) => `${a}:e ${c}:e ${b}:e ${c}:e`;
const A = [
  M('e5:q g5:q c6:h', `${alb('c4', 'e4', 'g4')} ${alb('c4', 'e4', 'g4')}`),
  M('b5:e a5:e g5:e f5:e e5:q d5:q', `${alb('g3', 'b3', 'd4')} ${alb('g3', 'b3', 'd4')}`),
  M('c5:q e5:q a5:h', `${alb('a3', 'c4', 'e4')} ${alb('a3', 'c4', 'e4')}`),
  M('g5:e f5:e e5:e d5:e c5:q r:q', `${alb('f3', 'a3', 'c4')} ${alb('g3', 'b3', 'd4')}`),
  M('e5:q g5:q c6:h', `${alb('c4', 'e4', 'g4')} ${alb('c4', 'e4', 'g4')}`),
  M('d6:e c6:e b5:e a5:e g5:q f5:q', `${alb('g3', 'b3', 'd4')} ${alb('g3', 'b3', 'd4')}`),
  M('e5:e f5:e g5:e a5:e g5:q d5:q', `${alb('c4', 'e4', 'g4')} ${alb('g3', 'b3', 'd4')}`),
  M('c5:h. r:q', 'c4:q g3:q c3:h'),
];
const B = [
  M('d5:q b5:q a5:e g5:e f#5:e g5:e', 'g3:q b3+d4:q g3:q b3+d4:q'),
  M('a5:q d5:q d5:h', 'd3:q a3+c4:q d3:q a3+c4:q'),
  M('e5:q c6:q b5:e a5:e g5:e a5:e', 'c3:q g3+e4:q c3:q g3+e4:q'),
  M('b5:q g5:h.', 'g3:q b3+d4:q b3+d4:h'),
  M('d5:e e5:e f#5:e g5:e a5:q f#5:q', 'd3:q f#3+c4:q d3:q f#3+c4:q'),
  M('g5:e a5:e b5:e c6:e d6:q b5:q', 'g3:q b3+d4:q g3:q b3+d4:q'),
  M('c6:q a5:q f#5:q a5:q', 'd3:q a3+c4:q d3:q f#3+c4:q'),
  M('g5:h f5:q d5:q', 'g3:q d4:q g3+b3+f4:h'),
];
const C = [
  M('a4:q c5:q e5:q a5:q', 'a3:h c4+e4:h'),
  M('g#5:q b5:q e5:h', 'e3:h g#3+d4:h'),
  M('a5:e g5:e f5:e e5:e d5:q f5:q', 'd3:h f3+a3:h'),
  M('e5:h. r:q', 'e3:q g#3+b3:q e3:h'),
  M('a4:q c5:q e5:q a5:q', 'a3:h c4+e4:h'),
  M('b5:q g#5:q e5:h', 'e3:h g#3+d4:h'),
  M('c6:e b5:e a5:e g#5:e a5:q e5:q', 'a3:h e3+d4:h'),
  M('a5:w~', 'a2+a3:h e3:q c3:q'),
  M('a5:q g5:q f5:q e5:q', 'f3:q a3+c4:q f3:q a3+c4:q'),
  M('d5:q f5:q a5:h', 'd3:q a3+d4:q d3:q a3+d4:q'),
  M('g5:q f5:q e5:q d5:q', 'g3:q b3+d4:q g3:q b3+f4:q'),
  M('c5:q e5:q g5:h', 'c3:q g3+e4:q c3:q g3+e4:q'),
  M('f5:e e5:e d5:e c5:e b4:q d5:q', 'd3:q f3+a3:q g3:q b3+d4:q'),
  M('c5:q e5:q a5:q e5:q', 'a3:q c4+e4:q a3:q c4+e4:q'),
  M('d5:q f5:q b5:q f5:q', 'g3:q b3+d4:q g3:q b3+d4:q'),
  M('g5:h. r:q', 'g3:q f3:q d3:q b2:q'),
];
const CODA = [
  M('c6:q g5:q e5:q g5:q', `${alb('c4', 'e4', 'g4')} ${alb('c4', 'e4', 'g4')}`),
  M('c6:q a5:q f5:q a5:q', `${alb('f3', 'a3', 'c4')} ${alb('f3', 'a3', 'c4')}`),
  M('g5:e a5:e g5:e f5:e e5:q d5:q', 'g3:q c4+e4:q g3:q b3+f4:q'),
  M('c5:q g4+c5+e5:q e4+g4+c5:h', 'c3:q g3:q c2+c3:h'),
];
const clone = (arr) => arr.map((m) => ({ ...m }));
const rondo = {
  title: 'Rondo in C', composer: 'PSheetHero (Demo)', fifths: 0, time: [4, 4], tempo: 120,
  measures: [...clone(A), ...clone(B), ...clone(A), ...clone(C), ...clone(A), ...clone(B), ...clone(A), ...clone(CODA)],
};

// --- 3. Lullaby in F: pickup, tie, D.C. al Fine ---
const lullaby = {
  title: 'Wiegenlied in F', composer: 'PSheetHero (Demo)', fifths: -1, time: [3, 4], tempo: 84,
  measures: [
    M('c5:q', 'r:q', { implicit: true }),
    M('f5:h a5:q', 'f3:q a3+c4:h'),
    M('g5:h e5:q', 'c3:q g3+bb3:h'),
    M('f5:q~ f5:e g5:e a5:q', 'f3:q a3+c4:h'),
    M('c5:h c5:q', 'c3:q e3+bb3:h'),
    M('d5:h f5:q', 'bb2:q f3+bb3:h'),
    M('e5:h g5:q', 'c3:q g3+bb3:h'),
    M('a5:q g5:q e5:q', 'c3:q e3+bb3:h'),
    M('f5:h.', 'f2+f3:h.', { sound: { fine: 'yes' }, words: 'Fine' }),
    M('a5:q bb5:q c6:q', 'f3:q c4+f4:h'),
    M('d6:h bb5:q', 'bb3:q d4+f4:h'),
    M('c6:q a5:q f5:q', 'f3:q a3+c4:h'),
    M('g5:h c5:q', 'c3:q e3+bb3:h', { sound: { dacapo: 'yes' }, words: 'D.C. al Fine' }),
  ],
};

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples');
mkdirSync(outDir, { recursive: true });
for (const [file, piece] of [['demo-minuet.musicxml', minuet], ['demo-rondo.musicxml', rondo], ['demo-wiegenlied.musicxml', lullaby]]) {
  writeFileSync(join(outDir, file), buildMusicXml(piece));
  console.log(`samples/${file}: ${piece.measures.length} Takte`);
}
