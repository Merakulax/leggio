/**
 * Leggio – capella-Dateien (.capx) in MusicXML umwandeln.
 *
 * Eine .capx ist ein ZIP mit `score.xml` (CapXML, Beschreibung: capella-software.com/CapXML). capella denkt anders als
 * MusicXML: Es gibt Systeme statt Takte, und gewöhnliche Taktstriche stehen nicht in der Datei. Sie ergeben sich aus der
 * Taktart, gezählt ab dem Anfang des Systems; ein ausdrücklich gesetzter Taktstrich (Auftakt, Wiederholung) beginnt die
 * Zählung neu. Darum bekommt hier zuerst jede Note ihre Zeit im ganzen Stück, dann entstehen die Takte.
 *
 * Nicht übernommen: Seitenlayout, Notenkopf-Formen, Farben, eingebettete Bilder. Läuft ohne DOM in Node und im Browser.
 */

import { decodeText, parseXML, unzip } from './musicxml.js';
import { esc, harmonyXml } from './writer.js';

/** true, wenn der Text eine capella-Partitur ist. */
export const isCapXML = (text) => /<score\b[^>]*CapXML/.test(text.slice(0, 2000));
/** Das alte Binärformat .cap beginnt mit „cap3-v:“. */
export const isOldCapella = (bytes) => String.fromCharCode(...bytes.subarray(0, 4)) === 'cap3';

/**
 * @param {Uint8Array|ArrayBuffer} input  Inhalt der .capx
 * @param {{title?:string}} [opts]  Titel, falls in den Noten keiner steht
 * @returns {Promise<string>} MusicXML 3.1 partwise
 */
export async function capxToMusicXML(input, opts = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (isOldCapella(bytes)) throw new Error('Das alte capella-Format (.cap) kann Leggio nicht lesen');
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return capellaToMusicXML(decodeText(bytes), opts);
  const files = await unzip(bytes);
  if (!files.has('score.xml')) throw new Error('In der .capx-Datei fehlen die Noten (score.xml)');
  return capellaToMusicXML(decodeText(files.get('score.xml')), { ...opts, rtf: (name) => (files.has(name) ? rtfText(files.get(name)) : null) });
}

// ---- Kleine Helfer ----

const kid = (el, name) => el?.children.find((c) => c.name === name);
const kids = (el, name) => el?.children.filter((c) => c.name === name) || [];
/** Kinder eines Sammelelements: list(chord, 'heads', 'head') */
const list = (el, box, name) => kids(kid(el, box), name);
const yes = (el, attr) => el?.attrs[attr] === 'true';
const num = (el, attr, dflt = 0) => { const v = Number(el?.attrs[attr] ?? dflt); return Number.isFinite(v) ? v : dflt; };
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const EPS = 1e-6;

/** Formatierung aus RTF entfernen. @returns {{text:string, height:number}} height: größte Schrift in Punkt */
function rtfText(bytes) {
  const src = new TextDecoder('windows-1252').decode(bytes);
  let text = '', height = 0, skip = 0, depth = 0;
  for (const m of src.matchAll(/\\'([0-9a-f]{2})|\\u(-?\d+) ?\??|\\([a-z]+)(-?\d+)? ?|\\(.)|([{}])|([^\\{}\r\n]+)/gi)) {
    const [, hex, uni, word, arg, sign, brace, plain] = m;
    if (brace === '{') depth++;
    else if (brace === '}') { if (skip === depth) skip = 0; depth--; }
    else if (skip) continue;
    else if (sign === '*' || /^(fonttbl|colortbl|stylesheet|info|pict|header|footer)$/.test(word)) skip = depth;
    else if (word === 'fs') height = Math.max(height, arg / 2);
    else if (word === 'par' || word === 'line') text += '\n';
    else if (word === 'tab') text += ' ';
    else if (hex) text += new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(hex, 16)]));
    else if (uni) text += String.fromCharCode((Number(uni) + 65536) % 65536);
    else text += plain ?? (sign && '\\{}'.includes(sign) ? sign : '');
  }
  return { text: text.trim(), height };
}

// ---- Dauern ----

const TYPES = { 2: 'breve', 1: 'whole', 0.5: 'half', 0.25: 'quarter', 0.125: 'eighth', 0.0625: '16th', 0.03125: '32nd', 0.015625: '64th', 0.0078125: '128th' };

/** „3 gegen 2“: So viele normale Noten dauern so lange wie `count` in der Gruppe. */
function tupletNormal(count, tripartite, prolong) {
  const unit = tripartite ? 3 : 1;
  let p = unit;
  while (p * 2 < count) p *= 2;
  return prolong ? p * 2 : p;
}

/** <duration> → base als Teil einer Ganzen (0 = ganze Takte, dann bars), dazu die Länge in Vierteln als Bruch n/d. */
function readDuration(el) {
  const text = el?.attrs.base || '1/4', cut = /^(\d+)\/(\d+)$/.exec(text), dots = num(el, 'dots');
  if (!cut) return { base: 0, bars: Math.max(1, parseInt(text, 10) || 1), dots: 0, n: 0, d: 1 };
  const t = kid(el, 'tuplet'), count = num(t, 'count');
  const tuplet = count > 1 ? { count, normal: tupletNormal(count, yes(t, 'tripartite'), yes(t, 'prolong')) } : null;
  let n = 4 * cut[1] * (2 ** (dots + 1) - 1) * (tuplet?.normal || 1), d = cut[2] * 2 ** dots * (tuplet?.count || 1);
  const g = gcd(n, d);
  if (yes(el, 'noDuration')) n = 0;
  return { base: cut[1] / cut[2], bars: 0, dots, tuplet, n: n / g, d: n ? d / g : 1 };
}

/** „3/4“, „C“, „allaBreve“ … → Länge des Takts in Vierteln; free: ohne Taktart */
function readTime(text) {
  const named = { C: [4, 4, 'common'], allaBreve: [2, 2, 'cut'], longAllaBreve: [4, 2, 'cut'] }[text];
  const [beats, type, symbol] = named || (text || '').split('/').map(Number);
  return beats > 0 && type > 0 ? { beats, type, symbol, quarters: (4 * beats) / type } : { free: true, quarters: Infinity };
}

// ---- Zeichen und Texte an den Noten ----

// Belegung der Notenschrift „capella3“
const DYNAMICS = { p: 'p', q: 'pp', r: 'ppp', s: 'sf', f: 'f', g: 'ff', h: 'fff', i: 'mp', j: 'mf', z: 'sfz', '{': 'fz', '|': 'fp' };
const ORNAMENTS = { t: 'trill-mark', l: 'inverted-mordent', x: 'mordent', w: 'turn', Ñ: 'inverted-turn', Ó: 'inverted-turn' };
const SIGNS = {
  d: '<words>D.C.</words>', e: '<words>D.S.</words>', n: '<coda/>', o: '<coda/>', y: '<segno/>', $: '<segno/>',
  a: '<pedal type="start" line="no"/>', b: '<pedal type="stop" line="no"/>',
};
const ROLLS = { '¬': '', '­': '', '»': ' direction="up"', '¼': ' direction="down"' };
const ARTICULATIONS = { staccato: 'staccato', tenuto: 'tenuto', staccatissimo: 'staccatissimo', normalAccent: 'accent', strongAccent: 'strong-accent' };
const LOUD = /^(p{1,5}|f{1,5}|mp|mf|sfz?|fz|fp|rfz?|sfp)$/;
/** Sprungwörter zählen auch, wenn sie weit unter dem System stehen. */
const JUMP = /^\W*(fine\W*$|da capo|dal segno|d\. ?c\.|d\. ?s\.|to coda|al coda)/i;
const CHORD = /^[A-H](#|b|♯|♭)?(m|maj|min|dim|aug|sus|add|\+|°|ø|[245679]|11|13|j|b5|#5|b9|#9|[()/-])*(\/[A-H](#|b)?)?$/;

/** Alle Zeichenobjekte, auch in Gruppen. transposable: Akkordsymbole, die capella mittransponiert. */
function drawings(el) {
  const out = [];
  const walk = (box, basic, chord) => {
    for (const d of kids(box, 'drawObj')) {
      const own = kid(d, 'basic') || basic;
      for (const x of d.children) {
        if (x.name === 'basic') continue;
        if (x.name === 'group' || x.name === 'transposable') {
          if (x.name === 'transposable') {
            const texts = descendants(x, 'text');
            const text = texts.sort((a, b) => num(a, 'x') - num(b, 'x')).map((t) => kid(t, 'content')?.text.trim() || '').join('');
            if (CHORD.test(text)) { out.push({ el: texts[0], basic: own, chord: text }); continue; }
          }
          walk(x, own, chord);
        } else out.push({ el: x, basic: own, chord });
      }
    }
  };
  walk(kid(el, 'drawObjects'), null);
  return out;
}
function descendants(el, name) { return el.children.flatMap((c) => [...(c.name === name ? [c] : []), ...descendants(c, name)]); }

const textOf = (el) => {
  const font = kid(el, 'font');
  const symbol = /^capella/i.test(font?.attrs.face || '');
  // Symbolschriften liegen mitunter im Bereich U+F000
  const text = (kid(el, 'content')?.text || '').trim().replace(/[\uf020-\uf0ff]/g, (c) => (symbol ? String.fromCharCode(c.charCodeAt(0) - 0xf000) : c));
  return { text, symbol, height: Math.abs(num(font, 'height', 10)), y: num(el, 'y'), x: num(el, 'x'), right: el.attrs.align === 'right' };
};

// ---- Umwandlung ----

/**
 * @param {string} text  Inhalt von score.xml
 * @param {{title?:string, rtf?:(name:string) => {text:string, height:number}|null}} [opts]
 * @returns {string} MusicXML
 */
export function capellaToMusicXML(text, opts = {}) {
  const root = parseXML(text);
  if (root.name !== 'score') throw new Error('Keine capella-Partitur');
  const systems = list(root, 'systems', 'system');
  if (!systems.length) throw new Error('Die capella-Datei enthält keine Noten');
  const piece = readPiece(root, systems);
  if (![...piece.voices.values()].some((v) => v.items.some((i) => i.heads.length))) throw new Error('Die capella-Datei enthält keine Noten');
  const bars = barsOf(piece);
  linkTies(piece);
  return write(piece, bars, { ...readHeading(root, systems[0], opts), parts: partsOf(piece) });
}

/** Alle Systeme hintereinander auf eine Zeitachse legen (Einheit: 1/div Viertel, ganzzahlig). */
function readPiece(root, systems) {
  const layouts = list(kid(root, 'layout'), 'staves', 'staffLayout');
  const staves = layouts.map((l) => ({ id: l.attrs.description ?? '', layout: l }));
  const staffIndex = (id = '') => { const i = staves.findIndex((s) => s.id === id); return i >= 0 ? i : staves.push({ id, layout: null }) - 1; };

  // div: kleinste Einheit, in der jede Dauer und jeder Takt aufgeht
  let div = 1;
  const fit = (d) => { div = (div / gcd(div, d)) * d; };
  for (const d of descendants(root, 'duration')) fit(readDuration(d).d);
  for (const t of [...descendants(root, 'timeSign').map((x) => x.attrs.time), ...descendants(root, 'staff').map((x) => x.attrs.defaultTime)]) { const m = readTime(t); if (!m.free) fit(m.type / gcd(4 * m.beats, m.type)); }

  const barlinesCount = !/CapXML\/1\./.test(root.attrs.xmlns || ''); // ab CapXML 2 zählen Taktstriche bei noteRange mit
  const piece = { div, staves, voices: new Map(), clefs: [], keys: [], meters: [], lines: [], systems: [], tempos: [], voltas: [], curly: list(kid(root, 'layout'), 'brackets', 'bracket').filter((b) => yes(b, 'curly')).map((b) => [num(b, 'from'), num(b, 'to')]) };
  const tempoSaid = systems.some((s) => s.attrs.tempo);
  let start = 0;
  for (const sys of systems) {
    const parts = list(sys, 'staves', 'staff');
    const lanes = parts.flatMap((st) => list(st, 'voices', 'voice').map((v, vi) => ({ staff: staffIndex(st.attrs.layout), vi, v, objects: kid(v, 'noteObjects')?.children || [] })));
    // Ganztaktpausen brauchen die Taktart, und die kann in einer anderen Stimme wechseln: so lange laufen, bis alles steht
    let meters = [{ t: start, time: parts[0]?.attrs.defaultTime }], end = start;
    const meterAt = (t) => readTime(meters.findLast((m) => m.t <= t)?.time);
    for (let round = 0, before = ''; round < 4 && before !== JSON.stringify(meters); round++) {
      before = JSON.stringify(meters);
      const found = [];
      end = start;
      for (const lane of lanes) {
        let t = start;
        lane.at = lane.objects.map((o) => {
          const at = t;
          if (o.name === 'timeSign' && !found.some((m) => m.t === t)) found.push({ t, time: o.attrs.time, hidden: yes(o, 'invisible') });
          if (o.name === 'chord' || o.name === 'rest') {
            const d = readDuration(kid(o, 'duration')), full = meterAt(t).quarters;
            t += d.bars ? Math.round(d.bars * (Number.isFinite(full) ? full : 4) * div) : Math.round((d.n * div) / d.d);
          }
          return at;
        });
        lane.end = t;
        end = Math.max(end, t);
      }
      meters = [...(found.some((m) => m.t === start) ? [] : [meters[0]]), ...found.sort((a, b) => a.t - b.t)];
    }
    // Am Zeilenanfang nennt capella die Taktart nur als Zahl: Aus „C“ wird „4/4“, ohne dass sich etwas ändert
    const before = piece.meters.at(-1), [was, is] = [readTime(before?.time), readTime(meters[0].time)];
    if (before && meters[0].time === parts[0]?.attrs.defaultTime && was.beats === is.beats && was.type === is.type) meters[0] = { ...before, t: start };
    piece.meters.push(...meters);
    piece.systems.push(start);
    if (tempoSaid) piece.tempos.push({ t: start, bpm: parseFloat(sys.attrs.tempo || '120') });
    for (const lane of lanes) readVoice(piece, lane, barlinesCount);
    start = end;
  }
  piece.end = start;
  if (!start) throw new Error('Die capella-Datei enthält keine Noten');
  return piece;
}

function readVoice(piece, { staff, vi, v, objects, at, end }, barlinesCount) {
  const key = `${staff}/${vi}`;
  if (!piece.voices.has(key)) piece.voices.set(key, { staff, vi, items: [], directions: [] });
  const voice = piece.voices.get(key), stemDir = v.attrs.stemDir;
  const made = new Map(); // Notenobjekt → Eintrag
  const anchors = objects.filter((o) => o.name === 'chord' || o.name === 'rest' || (barlinesCount && o.name === 'barline'));
  objects.forEach((o, i) => {
    const t = at[i], next = at[i + 1] ?? end;
    if (o.name === 'clefSign') { if (!piece.clefs.some((c) => c.t === t && c.staff === staff)) piece.clefs.push({ t, staff, vi, clef: o.attrs.clef }); } else if (o.name === 'keySign') { if (!piece.keys.some((k) => k.t === t && k.staff === staff)) piece.keys.push({ t, staff, fifths: num(o, 'fifths') }); } else if (o.name === 'barline') piece.lines.push({ t, type: o.attrs.type || 'single' });
    else if (o.name === 'chord' || o.name === 'rest') {
      const d = readDuration(kid(o, 'duration')), display = kid(o, 'display'), stem = kid(o, 'stem'), heads = o.name === 'chord' ? list(o, 'heads', 'head').map(readHead).filter(Boolean) : [];
      const hidden = yes(display, 'invisible') || yes(o, 'filler');
      const item = {
        t, end: next, ...d, grace: !d.bars && !d.n, post: yes(display, 'postGrace'), heads: hidden ? [] : heads, hidden, small: yes(display, 'small'),
        move: display?.attrs.notationStaff, stem: stem?.attrs.dir && stem.attrs.dir !== 'none' ? stem.attrs.dir : stemDir, tremolo: num(stem, 'tremoloBars'),
        beam: kid(o, 'beam')?.attrs.group || 'auto', signs: [], ornaments: [], fingers: [], slurs: [], lyrics: list(o, 'lyric', 'verse'),
      };
      for (const a of (kid(o, 'articulation')?.attrs.type || '').split(/\s+/)) if (ARTICULATIONS[a]) item.signs.push(ARTICULATIONS[a]);
      const bpm = parseFloat(o.attrs.tempo || '0');
      if (bpm > 0) piece.tempos.push({ t, bpm });
      made.set(o, item);
      if (!(item.grace && (hidden || !heads.length))) voice.items.push(item);
    }
  });
  objects.forEach((o, i) => {
    if (o.name !== 'chord' && o.name !== 'rest' && o.name !== 'barline') return;
    for (const d of drawings(o)) readDrawing(piece, voice, { ...d, t: at[i], item: made.get(o), to: anchors[anchors.indexOf(o) + num(d.basic, 'noteRange')], made, timeOf: (x) => at[objects.indexOf(x)] });
  });
}

function readHead(el) {
  const m = /^([A-G])(\d+)$/.exec(el.attrs.pitch || ''), tie = kid(el, 'tie');
  if (!m) return null;
  return { step: m[1], octave: m[2] - 1, alter: num(kid(el, 'alter'), 'step'), begin: yes(tie, 'begin'), end: yes(tie, 'end') }; // c' ist in capella C5
}

/** Ein Zeichenobjekt an einer Note deuten: Bögen, Gabeln, Klammern, Dynamik, Verzierungen, Texte. */
function readDrawing(piece, voice, { el, basic, chord, t, item, to, made, timeOf }) {
  const until = made.get(to), last = until?.end ?? (to ? timeOf(to) : item?.end ?? t);
  const put = (xml, at = t, extra = {}) => voice.directions.push({ t: at, xml, ...extra });
  const side = num(el, 'y') > 0 ? 'below' : 'above';
  const direction = (inner, at, extra) => put(`<direction placement="${side}"><direction-type>${inner}</direction-type><staff/></direction>`, at, extra);
  switch (el.name) {
    case 'slur':
      if (item?.heads.length && until?.heads.length && until !== item) { const slur = {}; item.slurs.push({ slur, start: true }); until.slurs.push({ slur }); }
      break;
    case 'wedge': {
      const stop = until && until !== item && num(el, 'x2') <= 1 ? until.t : last;
      if (stop <= t) break;
      direction(`<wedge type="${yes(el, 'decrescendo') ? 'diminuendo' : 'crescendo'}"/>`);
      direction('<wedge type="stop"/>', stop, { stop: true });
      break;
    }
    case 'volta':
      piece.voltas.push({ from: t, to: Math.max(t, until ? until.t : last - 1), first: num(el, 'firstNumber'), last: num(el, 'lastNumber'), closed: el.attrs.rightBent !== 'false' });
      break;
    case 'octaveClef':
      piece.ottavas = (piece.ottavas || 0) + 1;
      direction(`<octave-shift type="${num(el, 'octave', 1) > 0 ? 'down' : 'up'}" size="${Math.abs(num(el, 'octave', 1)) > 1 ? 15 : 8}"/>`);
      direction(`<octave-shift type="stop" size="${Math.abs(num(el, 'octave', 1)) > 1 ? 15 : 8}"/>`, last, { stop: true });
      break;
    case 'trill': if (el.attrs.tr !== 'false') item?.ornaments.push('trill-mark'); break;
    case 'text': {
      const x = textOf(el);
      if (chord) { put(null, t, { chord }); break; }
      if (!x.text) break;
      if (x.symbol) {
        const c = x.text;
        if (DYNAMICS[c]) direction(`<dynamics><${DYNAMICS[c]}/></dynamics>`);
        else if (SIGNS[c]) direction(SIGNS[c]);
        else if (ORNAMENTS[c]) item?.ornaments.push(ORNAMENTS[c]);
        else if (c === 'u' || c === 'k') { if (item) item.fermata = c === 'k' ? 'inverted' : 'upright'; } else if (c in ROLLS) { if (item) item.roll = ROLLS[c]; }
        break;
      }
      if (/^[1-5]$/.test(x.text) && x.height <= 12 && item?.heads.length) { item.fingers.push({ finger: x.text, y: x.y, side }); break; }
      if (LOUD.test(x.text)) { direction(LOUD_TAGS.has(x.text) ? `<dynamics><${x.text}/></dynamics>` : `<dynamics><other-dynamics>${x.text}</other-dynamics></dynamics>`); break; }
      // Überschriften und Fußzeilen hängen in capella an irgendeiner Note, oft an der ersten
      if (!JUMP.test(x.text) && (x.height >= 14 || x.text.length > 40 || x.text.includes('\n') || Math.abs(x.y) > 14 || (x.right && t === 0) || !/[\p{L}\d]/u.test(x.text))) break;
      direction(`<words>${esc(x.text)}</words>`, t, CHORD.test(x.text) ? { maybe: x.text } : {});
      break;
    }
    default: break;
  }
}
const LOUD_TAGS = new Set(['p', 'pp', 'ppp', 'pppp', 'ppppp', 'f', 'ff', 'fff', 'ffff', 'fffff', 'mp', 'mf', 'sf', 'sfz', 'fz', 'fp', 'rf', 'rfz', 'sfp']);

/** Titel = größter Text am Anfang, Komponist = kleinerer Text am rechten Rand darüber. */
function readHeading(root, system, { title = '', rtf } = {}) {
  const first = kids(kid(root, 'pageObjects'), 'drawObj').length ? [kid(root, 'pageObjects')] : [];
  const texts = [...first, system].flatMap((el) => [
    ...descendants(el, 'text').map(textOf).filter((x) => !x.symbol),
    ...descendants(el, 'richText').map((r) => ({ ...(rtf?.(r.attrs.file) || { text: '', height: 0 }), y: num(r, 'y'), right: false })),
  ]).filter((x) => /\p{L}{2}/u.test(x.text));
  const big = texts.filter((x) => x.height >= 14).sort((a, b) => b.height - a.height)[0];
  const by = texts.find((x) => x !== big && x.right && x.height < (big?.height || 99) && x.y < -5);
  const line = (x) => x.text.split('\n').map((l) => l.trim()).filter(Boolean)[0] || '';
  return { title: big ? line(big) : title, composer: by ? line(by) : '' };
}

/** Takte: ab jedem Systemanfang und jedem ausdrücklichen Taktstrich in Schritten der Taktart. */
function barsOf(piece) {
  const { div, lines, systems, end } = piece, bars = [];
  const explicit = new Map();
  // Eine Zeile kann mit „Ende der Wiederholung“ schließen und die nächste mit „Anfang“ beginnen: beides gilt
  for (const { t, type } of lines) {
    const line = explicit.get(t) || {};
    if (type === 'repBegin' || type === 'repEndBegin') line.begins = true;
    if (type === 'repEnd' || type === 'repEndBegin') line.ends = true;
    line.style ||= { double: 'light-light', end: 'light-heavy', dashed: 'dashed' }[type];
    explicit.set(t, line);
  }
  const meters = piece.meters.map((m) => ({ ...m, ...readTime(m.time) }));
  const stops = [...new Set([...explicit.keys(), ...meters.map((m) => m.t), ...systems, end])].sort((a, b) => a - b);
  for (let a = 0; a < end;) {
    const meter = meters.findLast((m) => m.t <= a), full = Math.round(meter.quarters * div);
    const b = Math.min(a + full, stops.find((s) => s > a));
    const prev = bars.at(-1), len = b - a;
    // Zeilenende mitten im Takt (Choräle): Die beiden Hälften gehören zusammen, wenn kein Taktstrich dazwischen steht
    if (prev && systems.includes(a) && !explicit.has(a) && prev.b - prev.a < prev.full && prev.b - prev.a + len === prev.full && meter.quarters === prev.meter.quarters) prev.b = b;
    else bars.push({ a, b, full, meter });
    a = b;
  }
  let n = 0;
  bars.forEach((bar, i) => {
    const prev = bars[i - 1], short = Number.isFinite(bar.full) && bar.b - bar.a < bar.full;
    const rest = short && prev?.short && !prev.rest && prev.b - prev.a + bar.b - bar.a === bar.full; // zweite Hälfte nach einem Wiederholungszeichen
    Object.assign(bar, { short, rest, left: explicit.get(bar.a), right: explicit.get(bar.b) });
    bar.number = i === 0 && short && bars.length > 1 ? '0' : rest ? `X${n}` : String(++n);
    bar.implicit = bar.number === '0' || rest;
  });
  const barAt = (t) => bars.findIndex((x) => t >= x.a && t < x.b);
  for (const v of piece.voltas.sort((x, y) => x.from - y.from)) {
    const from = barAt(v.from), to = Math.max(from, barAt(v.to));
    if (from < 0 || bars[from].endingStart) continue;
    const before = from > 0 && bars[from - 1].endingStop;
    const first = v.first || (before ? before.last + 1 : 1), last = Math.max(first, v.last);
    const numbers = Array.from({ length: last - first + 1 }, (_, k) => first + k).join(', ');
    bars[from].endingStart = { numbers };
    bars[to].endingStop = { numbers, last, closed: v.closed };
  }
  return bars;
}

/** Haltebögen gelten nur, wenn an der Stelle, wo der Ton endet, derselbe Ton mit „end“ steht. */
function linkTies(piece) {
  const arrivals = new Map(), key = (staff, t, h) => `${staff}|${t}|${h.step}${h.octave}${h.alter}`;
  const each = (use) => { for (const v of piece.voices.values()) for (const i of v.items) for (const h of i.heads) use(h, i, v); };
  each((h, i, v) => { const k = key(v.staff, i.t, h); arrivals.set(k, [...arrivals.get(k) || [], { h, v }]); });
  const link = (fits) => each((h, i, v) => {
    if (!h.begin || h.tieOut) return;
    const target = arrivals.get(key(v.staff, i.end, h))?.find((a) => a.h !== h && !a.h.tieIn && fits(a, v));
    if (target) { h.tieOut = true; target.h.tieIn = true; }
  });
  // Halten zwei Stimmen denselben Ton, bekommt jede ihren eigenen Bogen: erst die eigene Stimme, dann eine freie andere.
  link((a, v) => a.h.end && a.v === v);
  link((a) => a.h.end);
  // Oft fehlt nur das Ende. capella hält den Ton dann trotzdem; ein Ende ohne Anfang schlägt es dagegen neu an.
  link((a, v) => a.v === v);
}

/** Notenzeilen in einer geschweiften Klammer spielt einer, alles andere wird eine eigene Stimme. */
function partsOf({ staves, curly }) {
  const pairs = curly.length || staves.length !== 2 || !staves.every((s) => num(kid(s.layout, 'sound'), 'instr') < 8 && !kid(s.layout, 'instrument')?.attrs.name) ? curly : [[0, 1]];
  const parts = [];
  staves.forEach((s, i) => { if (parts.length && pairs.some(([from, to]) => from < i && i <= to)) parts.at(-1).push(i); else parts.push([i]); });
  return parts;
}

// ---- Schreiben ----

const CLEFS = { treble: ['G', 2, 0], bass: ['F', 4, 0], alto: ['C', 3, 0], tenor: ['C', 4, 0] };
function clefXml(name = 'treble', number) {
  const m = /^([GCFPNU])([1-5])([-+0]?)$/.exec(name);
  const [sign, line, shift] = CLEFS[name] || (m ? [{ P: 'percussion', N: 'none', U: 'none' }[m[1]] || m[1], m[2], { '-': -1, '+': 1 }[m[3]] || 0] : CLEFS.treble);
  return `<clef number="${number}"><sign>${sign}</sign>${sign.length === 1 ? `<line>${line}</line>` : ''}${shift ? `<clef-octave-change>${shift}</clef-octave-change>` : ''}</clef>`;
}

function write(piece, bars, { title, composer, parts }) {
  const { div, staves } = piece;
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">', '<score-partwise version="3.1">'];
  if (title) out.push(`<work><work-title>${esc(title)}</work-title></work>`);
  out.push(`<identification>${composer ? `<creator type="composer">${esc(composer)}</creator>` : ''}<encoding><software>Leggio capella-Import</software></encoding></identification>`, '<part-list>');
  parts.forEach((p, i) => { const l = staves[p[0]].layout, name = kid(l, 'instrument')?.attrs.name || (p.length > 1 ? 'Klavier' : ''); out.push(`<score-part id="P${i + 1}"><part-name>${esc(name)}</part-name></score-part>`); });
  out.push('</part-list>');
  chordWords(piece);
  parts.forEach((p, i) => {
    out.push(`<part id="P${i + 1}">`);
    writePart(piece, bars, p, i === 0, out);
    out.push('</part>');
  });
  out.push('</score-partwise>');
  return `${out.join('\n')}\n`;
}

/** Einfache Texte wie „Am“ sind Akkordsymbole, wenn es viele davon gibt; ein einzelnes „A“ ist eher ein Abschnitt. */
function chordWords({ voices }) {
  const maybe = [...voices.values()].flatMap((v) => v.directions.filter((d) => d.maybe));
  if (maybe.length >= 6 && new Set(maybe.map((d) => d.maybe)).size >= 3) for (const d of maybe) d.chord = d.maybe;
}

function writePart(piece, bars, part, first, out) {
  const { div } = piece, voices = [...piece.voices.values()].filter((v) => part.includes(v.staff)).sort((a, b) => a.staff - b.staff || a.vi - b.vi);
  const layout = piece.staves[part[0]].layout, sound = kid(layout, 'sound'), shift = num(sound, 'transpose');
  const now = { clef: [], key: [], meter: '' }, syllables = new Map(), slurs = [];
  const state = { slurs, syllables, tuplets: new Map(), percussion: yes(sound, 'percussion') };
  let bpm = null;
  bars.forEach((bar, bi) => {
    const { a, b, meter } = bar, len = b - a;
    out.push(`<measure number="${bar.number}"${bar.implicit ? ' implicit="yes"' : ''}>`);
    const repeat = bar.left?.begins;
    if (repeat || bar.endingStart) {
      out.push(`<barline location="left">${repeat ? '<bar-style>heavy-light</bar-style>' : ''}${bar.endingStart ? `<ending number="${bar.endingStart.numbers}" type="start"/>` : ''}${repeat ? '<repeat direction="forward"/>' : ''}</barline>`);
    }
    // Vorzeichen, Taktart, Schlüssel am Taktanfang
    let attrs = bi === 0 ? `<divisions>${div}</divisions>` : '';
    const keys = part.map((s) => piece.keys.findLast((k) => k.staff === s && k.t <= a)?.fifths ?? 0);
    if (keys.some((k, i) => k !== now.key[i])) { attrs += keys.every((k) => k === keys[0]) ? `<key><fifths>${keys[0]}</fifths></key>` : keys.map((k, i) => `<key number="${i + 1}"><fifths>${k}</fifths></key>`).join(''); now.key = keys; }
    const free = meter.free && freeTime(len / div), sig = meter.free ? `frei ${free.beats}/${free.type}` : `${meter.beats}/${meter.type}${meter.symbol || ''}`;
    if (sig !== now.meter) { const m = meter.free ? free : meter; attrs += `<time${m.symbol ? ` symbol="${m.symbol}"` : ''}${meter.free || meter.hidden ? ' print-object="no"' : ''}><beats>${m.beats}</beats><beat-type>${m.type}</beat-type></time>`; now.meter = sig; }
    if (bi === 0) attrs += `<staves>${part.length}</staves>`;
    part.forEach((s, i) => { const clef = piece.clefs.findLast((c) => c.staff === s && c.t <= a)?.clef || kid(piece.staves[s].layout, 'notation')?.attrs.defaultClef || 'treble'; if (clef !== now.clef[i]) { attrs += clefXml(clef, i + 1); now.clef[i] = clef; } });
    if (bi === 0 && shift) attrs += `<transpose><chromatic>${shift}</chromatic></transpose>`;
    if (attrs) out.push(`<attributes>${attrs}</attributes>`);
    if (first) for (const x of piece.tempos.filter((x) => x.t >= a && x.t < b).sort((x, y) => x.t - y.t)) if (x.bpm !== bpm && x.bpm > 0) { bpm = x.bpm; out.push(`<direction><direction-type><words/></direction-type>${x.t > a ? `<offset>${x.t - a}</offset>` : ''}<sound tempo="${bpm}"/></direction>`); }

    let wrote = false;
    for (const [si, s] of part.entries()) {
      const own = voices.filter((v) => v.staff === s);
      const lanes = own.map((v) => ({ v, items: v.items.filter((i) => (i.end > i.t ? i.t < b && i.end > a : i.post ? i.t > a && i.t <= b : i.t >= a && i.t < b)), dirs: v.directions.filter((d) => (d.stop ? d.t > a && d.t <= b : d.t >= a && d.t < b)) })).filter((l) => l.items.some((i) => !i.hidden) || l.dirs.length);
      // Eine leere Zeile bekommt eine Ganztaktpause
      if (!lanes.some((l) => l.items.some((i) => !i.hidden))) {
        if (wrote) out.push(`<backup><duration>${len}</duration></backup>`);
        for (const l of lanes) for (const d of l.dirs) out.push(directionXml(d, si, d.t - a));
        out.push(`<note><rest measure="yes"/><duration>${len}</duration><voice>${si * 6 + 1}</voice><staff>${si + 1}</staff></note>`);
        wrote = true;
        continue;
      }
      for (const l of lanes) {
        if (wrote) out.push(`<backup><duration>${len}</duration></backup>`);
        const clefs = piece.clefs.filter((c) => c.staff === s && c.vi === l.v.vi && c.t > a && c.t < b);
        writeVoice({ bar, div, si, l, clefs, now, part, state }, out);
        wrote = true;
      }
    }

    const back = bar.right?.ends, style = back ? 'light-heavy' : bar.right?.style;
    if (style || bar.endingStop) out.push(`<barline location="right">${style ? `<bar-style>${style}</bar-style>` : ''}${bar.endingStop ? `<ending number="${bar.endingStop.numbers}" type="${bar.endingStop.closed ? 'stop' : 'discontinue'}"/>` : ''}${back ? '<repeat direction="backward"/>' : ''}</barline>`);
    out.push('</measure>');
  });
}

/** Ohne Taktart gezählte Takte bekommen eine unsichtbare, die ihre Länge trifft. */
function freeTime(quarters) {
  for (const type of [4, 8, 16, 32, 64]) { const beats = (quarters * type) / 4; if (Math.abs(beats - Math.round(beats)) < EPS) return { beats: Math.round(beats), type }; }
  return { beats: Math.max(1, Math.round(quarters)), type: 4 };
}

const directionXml = (d, si, offset = 0) => (d.chord ? harmonyXml({ symbol: d.chord.replace(/^H/, 'B').replace(/\/H/, '/B') }, offset)
  : d.xml.replace('<staff/>', `${offset ? `<offset>${offset}</offset>` : ''}<staff>${si + 1}</staff>`));

function writeVoice({ bar, div, si, l, clefs, now, part, state }, out) {
  const { a, b } = bar, voice = si * 6 + l.v.vi + 1, dirs = [...l.dirs].sort((x, y) => x.t - y.t || (y.stop ? 1 : 0) - (x.stop ? 1 : 0));
  let cursor = a;
  const forward = (to) => { if (to > cursor) { out.push(`<forward><duration>${to - cursor}</duration><voice>${voice}</voice><staff>${si + 1}</staff></forward>`); cursor = to; } };
  const flush = (t) => {
    while (clefs.length && clefs[0].t <= t) { const c = clefs.shift(); if (c.clef !== now.clef[si]) { out.push(`<attributes>${clefXml(c.clef, si + 1)}</attributes>`); now.clef[si] = c.clef; } }
    while (dirs.length && dirs[0].t <= t) out.push(directionXml(dirs.shift(), si));
  };
  const pieces = l.items.map((i) => ({ i, s: Math.max(i.t, a), e: Math.min(i.end, b) }));
  const beams = beamsOf(pieces, bar, div);
  for (const p of pieces) {
    if (p.s > cursor) forward(p.s);
    flush(p.s);
    if (p.i.hidden) { forward(p.e); continue; }
    writeItem(p, { bar, div, si, voice, part, state, beam: beams.get(p.i), lane: `${l.v.staff}/${l.v.vi}` }, out);
    cursor = p.e;
  }
  while (dirs.length) { const t = Math.min(dirs[0].t, b); forward(t); flush(Math.max(t, dirs[0].t)); }
  forward(b);
}

/** Länge in darstellbare Notenwerte zerlegen, null, wenn es nicht aufgeht. */
function split(len, div) {
  const out = [];
  while (len > 0) {
    let best = null;
    for (const [base, type] of Object.entries(TYPES)) for (const dots of [0, 1]) { const l = 4 * base * div * (dots ? 1.5 : 1); if (Number.isInteger(l) && l <= len && l > (best?.len || 0)) best = { len: l, type, dots }; }
    if (!best) return null;
    out.push(best);
    len -= best.len;
  }
  return out;
}

function writeItem({ i, s, e }, { bar, div, si, voice, part, state, beam, lane }, out) {
  const { slurs, syllables, tuplets } = state;
  const whole = s === i.t && e === i.end, staff = Math.min(part.length, Math.max(1, si + 1 + ({ up: -1, down: 1 }[i.move] || 0)));
  const tail = (type, dots) => `<voice>${voice}</voice>${type ? `<type${i.small && !i.grace ? ' size="cue"' : ''}>${type}</type>${'<dot/>'.repeat(dots)}` : ''}${i.tuplet ? `<time-modification><actual-notes>${i.tuplet.count}</actual-notes><normal-notes>${i.tuplet.normal}</normal-notes></time-modification>` : ''}`;
  if (i.bars) { out.push(`<note><rest${s === bar.a && e === bar.b ? ' measure="yes"' : ''}/><duration>${e - s}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`); return; }
  // Über den Taktstrich gehaltene Noten zerfallen in gebundene Stücke
  const chunks = whole ? [{ len: e - s, type: TYPES[i.base], dots: i.dots }] : (!i.tuplet && split(e - s, div)) || [{ len: e - s, type: '', dots: 0 }];
  const bracket = whole && i.tuplet && !i.grace ? tupletEdges(tuplets, lane, i) : '';
  chunks.forEach((c, ci) => {
    const isFirst = s === i.t && ci === 0, isLast = e === i.end && ci === chunks.length - 1;
    const fermata = i.fermata && isLast ? `<fermata type="${i.fermata}"/>` : '';
    if (!i.heads.length) { out.push(`<note><rest/><duration>${c.len}</duration>${tail(c.type, c.dots)}<staff>${staff}</staff>${bracket || fermata ? `<notations>${bracket}${fermata}</notations>` : ''}</note>`); return; }
    const heads = [...i.heads].sort((x, y) => x.octave - y.octave || 'CDEFGAB'.indexOf(x.step) - 'CDEFGAB'.indexOf(y.step));
    const fingers = [...i.fingers].sort((x, y) => y.y - x.y); // y wächst nach unten: der unterste Fingersatz gehört zum tiefsten Ton
    heads.forEach((h, hi) => {
      const stop = isFirst ? h.tieIn : true, start = isLast ? h.tieOut : true;
      let x = `<note>${i.grace ? `<grace${i.tremolo ? ' slash="yes"' : ''}/>` : ''}${hi ? '<chord/>' : ''}`;
      x += state.percussion ? `<unpitched><display-step>${h.step}</display-step><display-octave>${h.octave}</display-octave></unpitched>` : `<pitch><step>${h.step}</step>${h.alter ? `<alter>${h.alter}</alter>` : ''}<octave>${h.octave}</octave></pitch>`;
      if (!i.grace) x += `<duration>${c.len}</duration>`;
      x += `${stop ? '<tie type="stop"/>' : ''}${start ? '<tie type="start"/>' : ''}${tail(c.type, c.dots)}${i.stem === 'up' || i.stem === 'down' ? `<stem>${i.stem}</stem>` : ''}<staff>${staff}</staff>`;
      if (!hi && beam && ci === 0) x += beam;
      let n = `${stop ? '<tied type="stop"/>' : ''}${start ? '<tied type="start"/>' : ''}`;
      if (!hi && isFirst) {
        for (const { slur, start: begins } of [...i.slurs].sort((p, q) => (p.start ? 1 : 0) - (q.start ? 1 : 0))) {
          if (begins) { let k = slurs.indexOf(null); if (k < 0) k = slurs.length; slurs[k] = slur; n += `<slur number="${k + 1}" type="start"/>`; } else { const k = slurs.indexOf(slur); if (k >= 0) { n += `<slur number="${k + 1}" type="stop"/>`; slurs[k] = null; } }
        }
        n += bracket;
        const orn = i.ornaments.map((o) => `<${o}/>`).join('') + (i.tremolo && !i.grace ? `<tremolo type="single">${i.tremolo}</tremolo>` : '');
        if (orn) n += `<ornaments>${orn}</ornaments>`;
      }
      const mine = isFirst ? (fingers.length === heads.length ? [fingers[hi]] : hi ? [] : fingers) : [];
      if (mine.length) n += `<technical>${mine.map((f) => `<fingering placement="${f.side}">${f.finger}</fingering>`).join('')}</technical>`;
      if (!hi && isFirst && i.signs.length) n += `<articulations>${i.signs.map((g) => `<${g}/>`).join('')}</articulations>`;
      if (!hi) n += fermata;
      if (isFirst && i.roll !== undefined) n += `<arpeggiate${i.roll}/>`;
      if (n) x += `<notations>${n}</notations>`;
      if (!hi && isFirst) x += lyricsXml(i, syllables, lane);
      out.push(`${x}</note>`);
    });
  });
}

/** Wo eine N-tole anfängt und aufhört, steht nicht in der Datei: voll ist sie, wenn ihre Notenwerte `count` gleiche ergeben. */
function tupletEdges(open, lane, i) {
  const id = `${i.tuplet.count}/${i.tuplet.normal}`, value = i.base * (2 - 2 ** -i.dots);
  let g = open.get(lane), xml = '';
  if (!g || g.id !== id || g.end !== i.t) { g = { id, sum: 0, min: Infinity }; open.set(lane, g); xml = '<tuplet type="start"/>'; }
  g.sum += value; g.min = Math.min(g.min, i.base); g.end = i.end;
  const parts = g.sum / (i.tuplet.count * g.min);
  if (Math.abs(parts - Math.round(parts)) < EPS && parts > 0.5) { open.delete(lane); xml = xml ? '' : '<tuplet type="stop"/>'; }
  return xml;
}

function lyricsXml(i, syllables, lane) {
  let xml = '';
  for (const v of i.lyrics) {
    const text = v.text.trim(), n = num(v, 'i') + 1, key = `${lane}/${n}`, hyphen = yes(v, 'hyphen');
    if (!text) continue;
    const inside = syllables.get(key);
    syllables.set(key, hyphen);
    xml += `<lyric number="${n}"><syllabic>${hyphen ? (inside ? 'middle' : 'begin') : inside ? 'end' : 'single'}</syllabic><text>${esc(`${v.attrs.verseNumber ? `${v.attrs.verseNumber} ` : ''}${text}`)}</text>${yes(v, 'extender') ? '<extend/>' : ''}</lyric>`;
  }
  return xml;
}

/**
 * Balken nach Zählzeiten; „force“ und „divide“ an der Note gehen vor. @returns {Map<object, string>} Eintrag → <beam>-Elemente
 */
function beamsOf(pieces, { a, meter }, div) {
  const xml = new Map(), level = (i) => (!i.heads.length || !i.base ? 0 : Math.max(0, Math.round(Math.log2(0.25 / i.base))));
  const beat = meter.free ? div : meter.type >= 8 && meter.beats % 3 === 0 ? (12 * div) / meter.type : div;
  const half = !meter.free && meter.type === 4 && meter.beats % 2 === 0 ? 2 * div : 0;
  const window = (t, size) => Math.floor((t - a) / size + EPS);
  for (const grace of [false, true]) {
    const notes = pieces.filter((p) => p.i.grace === grace).map((p) => ({ ...p, level: level(p.i) }));
    const plain = (w) => notes.filter((p) => window(p.s, half) === w).every((p) => p.level < 2 && !p.i.tuplet);
    const joined = (p, q) => {
      if (!p?.level || !q?.level || p.i.beam === 'divide') return false;
      if (grace) return p.i.t === q.i.t;
      if (p.e !== q.s) return false;
      return p.i.beam === 'force' || window(p.s, beat) === window(q.s, beat) || (half > 0 && window(p.s, half) === window(q.s, half) && plain(window(p.s, half)));
    };
    notes.forEach((p, k) => {
      const prev = joined(notes[k - 1], p) && notes[k - 1], next = joined(p, notes[k + 1]) && notes[k + 1];
      if (!prev && !next) return;
      let x = '';
      for (let n = 1; n <= p.level; n++) {
        const from = prev && prev.level >= n && (n === 1 || prev.i.beam !== 'split'), to = next && next.level >= n && (n === 1 || p.i.beam !== 'split');
        x += `<beam number="${n}">${from && to ? 'continue' : from ? 'end' : to ? 'begin' : prev ? 'backward hook' : 'forward hook'}</beam>`;
      }
      xml.set(p.i, x);
    });
  }
  return xml;
}
