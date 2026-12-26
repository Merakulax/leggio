/**
 * Leggio – Noten aus einer Kurzschrift: für die Demo-Stücke (tools/make-samples.mjs) und den Klavierkurs (course.js). Ohne DOM.
 *
 * Je Takt und Hand: "g4:q b3+d4:h r:q", Dauern w h q e s (mit Punkt: "h."), "~" nach der Dauer = Haltebogen zur nächsten
 * Note gleicher Tonhöhe, "/2" am Ende = Fingersatz (bei Akkorden von unten nach oben "/5-3-1").
 */

const DIV = 4; // divisions per quarter
const DUR = { w: 16, h: 8, q: 4, e: 2, s: 1 };
const TYPE = { w: 'whole', h: 'half', q: 'quarter', e: 'eighth', s: '16th' };

export function parseTokens(str) {
  return str.trim().split(/\s+/).filter(Boolean).map((tok) => {
    const m = /^([^:]+):([whqes])(\.?)(~?)(?:\/([1-5](?:-[1-5])*))?$/.exec(tok);
    if (!m) throw new Error(`bad token "${tok}"`);
    const dur = DUR[m[2]] * (m[3] ? 1.5 : 1);
    const pitches = m[1] === 'r' ? [] : m[1].split('+').map((p) => {
      const pm = /^([a-g])(#|b)?(\d)$/.exec(p);
      if (!pm) throw new Error(`bad pitch "${p}" in "${tok}"`);
      return { step: pm[1].toUpperCase(), alter: pm[2] === '#' ? 1 : pm[2] === 'b' ? -1 : 0, octave: +pm[3] };
    });
    return { pitches, dur, type: TYPE[m[2]], dot: !!m[3], tieStart: !!m[4], fingers: m[5]?.split('-') || [] };
  });
}

/** Achtel und kürzere Noten zu Balken verbinden, je Viertel; an der Zählzeit wird getrennt. @returns {string[]} je Note begin | continue | end | '' */
function beamsOf(tokens) {
  const out = tokens.map(() => '');
  for (let i = 0, at = 0, group = []; i <= tokens.length; i++) {
    const t = tokens[i], short = t?.pitches.length && t.dur < DIV;
    if (group.length && (!short || at % DIV === 0)) {
      if (group.length > 1) group.forEach((k, n) => { out[k] = n === 0 ? 'begin' : n === group.length - 1 ? 'end' : 'continue'; });
      group = [];
    }
    if (short) group.push(i);
    at += t?.dur || 0;
  }
  return out;
}

function notesXml(tokens, voice, staff, tieState, label, beamed) {
  let out = '';
  const beams = beamed ? beamsOf(tokens) : [];
  for (const [i, t] of tokens.entries()) {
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
      const finger = t.fingers[k] ? `<technical><fingering>${t.fingers[k]}</fingering></technical>` : '', name = k ? '' : label?.(t.pitches) || '';
      out += `      <note>${k ? '<chord/>' : ''}<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`
        + `<duration>${t.dur}</duration>${ties}<voice>${voice}</voice><type>${t.type}</type>${t.dot ? '<dot/>' : ''}`
        + `<staff>${staff}</staff>${beams[i] && !k ? `<beam number="1">${beams[i]}</beam>` : ''}${tied || finger ? `<notations>${tied}${finger}</notations>` : ''}`
        + `${name ? `<lyric number="1"><syllabic>single</syllabic><text>${name}</text></lyric>` : ''}</note>\n`;
    });
  }
  return out;
}

/**
 * @param {object} piece { title, composer, fifths, time:[n,d], tempo, measures:[{ rh, lh, ...flags }] }
 * measure flags: implicit, repeatStart, repeatEnd, endingStart:'1', endingStop:'1', endingDiscontinue:'2',
 *                words (text direction), sound ({dacapo:'yes'} …, placed at the end), soundStart ({segno:..})
 * Fehlt rh oder lh in allen Takten, gibt es nur die eine Notenzeile. `beams`: Achtel verbinden,
 * `label(pitches, hand)`: Text unter einer Note, `software`: wer die Noten geschrieben hat
 */
export function buildMusicXml(piece) {
  const [tn, td] = piece.time;
  const hands = ['rh', 'lh'].filter((h) => piece.measures.some((m) => m[h])), clef = { rh: '<sign>G</sign><line>2</line>', lh: '<sign>F</sign><line>4</line>' };
  const xml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n`
    + `<score-partwise version="3.1">\n`
    + `  <work><work-title>${xml(piece.title)}</work-title></work>\n`
    + `  <identification><creator type="composer">${xml(piece.composer)}</creator>`
    + `<rights>Für Leggio geschrieben, gemeinfrei (CC0)</rights>`
    + `<encoding><software>Leggio ${piece.software || 'tools/make-samples.mjs'}</software></encoding></identification>\n`
    + `  <part-list><score-part id="P1"><part-name>Klavier</part-name></score-part></part-list>\n`
    + `  <part id="P1">\n`;
  const ties = { rh: new Set(), lh: new Set() };
  let number = 0;
  piece.measures.forEach((m, i) => {
    const notes = hands.map((h) => parseTokens(m[h]));
    const [lenR, lenL = lenR] = notes.map((list) => list.reduce((a, t) => a + t.dur, 0));
    const full = tn * DIV * 4 / td;
    if (lenR !== lenL) throw new Error(`${piece.title}: measure ${i + 1}: hands differ (${lenR} vs ${lenL})`);
    if (!m.implicit && lenR !== full) throw new Error(`${piece.title}: measure ${i + 1}: length ${lenR}, expected ${full}`);
    if (!m.implicit) number++;
    x += `    <measure number="${m.implicit ? 0 : number}"${m.implicit ? ' implicit="yes"' : ''}>\n`;
    if (i === 0) {
      x += `      <attributes><divisions>${DIV}</divisions><key><fifths>${piece.fifths}</fifths></key>`
        + `<time><beats>${tn}</beats><beat-type>${td}</beat-type></time><staves>${hands.length}</staves>`
        + `${hands.map((h, n) => `<clef number="${n + 1}">${clef[h]}</clef>`).join('')}</attributes>\n`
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
    hands.forEach((h, n) => {
      if (n) x += `      <backup><duration>${lenR}</duration></backup>\n`;
      x += notesXml(notes[n], n + 1, n + 1, ties[h], piece.label && ((pitches) => piece.label(pitches, h)), piece.beams);
    });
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
  if (ties.rh.size || ties.lh.size) throw new Error(`${piece.title}: dangling tie`);
  x += `  </part>\n</score-partwise>\n`;
  return x;
}
