/**
 * Leggio – laut und leise beim Abspielen: p, f, Crescendo, Akzente, dazu Staccato und Pedal.
 *
 * parseMusicXML sammelt die Zeichen am notierten Ort (`score.dynamicMarks`) und die Artikulation je Ton (`events[].touch`).
 * `dynamicsOf(score)` macht daraus Anschlagstärken (MIDI, 1 bis 127) und sagt, wie lange das Pedal einen Ton hält.
 * Ein Zeichen gilt für beide Hände, außer an derselben Stelle steht für die andere Zeile ein eigenes.
 *
 * Wie laut ein f ist, steht in keinen Noten; LEVEL, STEP und ACCENT sind Richtwerte. Läuft ohne DOM.
 */

const LEVEL = { pppppp: 12, ppppp: 14, pppp: 18, ppp: 28, pp: 40, p: 52, mp: 66, mf: 80, f: 96, ff: 110, fff: 120, ffff: 125, fffff: 127, ffffff: 127 };
/** Lautstärke, solange nichts dasteht: so spielt der Simulator ohnehin. */
export const NEUTRAL = LEVEL.mf;
const STEP = 15;                         // so viel ändert eine Gabel, auf die kein Zeichen folgt …
const DRIFT = 30;                        // … und so weit entfernen sich mehrere zusammen vom letzten Zeichen
const ACCENT = { accent: 14, marcato: 22, sforzato: 24 };
const SHORT = { staccatissimo: 0.3, staccato: 0.5, portato: 0.75 }; // klingender Anteil der notierten Länge
const SOFT_PEDAL = 10;                   // so viel leiser klingt „una corda“
const TOUCH_BARS = 8;                    // so lange gilt „staccato“ als Wort, mit „sempre“ bis zu einem anderen Wort oder Abschnitt
const WORD_BARS = 4;                     // so lange läuft „cresc.“ höchstens ohne Ziel; bis zu einem Zeichen doppelt so lang
const EPS = 1e-6;
const clamp = (v, [a, b] = [12, 127]) => Math.min(b, Math.max(a, v));

const SUDDEN = /^(?:s?fp?z|sff+z?|sfz?p{0,2}|rfz?|fz)$/;

/**
 * <dynamics>: was das Zeichen bedeutet.
 * @param {string} name  Elementname oder Text aus <other-dynamics>
 * @param {number} [percent]  <sound dynamics>, 100 entspricht Anschlagstärke 90
 * @returns {null | {level?:number, accent?:number}}  level gilt ab hier, accent nur für den Anschlag an dieser Stelle
 */
export function readDynamic(name, percent) {
  const s = String(name || '').toLowerCase().replace(/[^a-z]/g, '');
  if (LEVEL[s]) return { level: LEVEL[s] };
  const fp = /^(?:s)?(f+)(p+)$/.exec(s);
  if (fp && LEVEL[fp[2]]) return { level: LEVEL[fp[2]], accent: LEVEL[fp[1]] - LEVEL[fp[2]] };
  if (SUDDEN.test(s)) return { accent: ACCENT.sforzato };
  return percent > 0 ? { level: clamp(Math.round(percent * 0.9)) } : null;
}

const LOUDER = /(?<!\p{L})(?:cresc\.?|crescendo|lauter werden|anschwellend)(?!\p{L})/u;
const SOFTER = /(?<!\p{L})(?:dim\.?|dimin\.?|diminuendo|decresc\.?|decrescendo|leiser werden|abschwellend|calando|morendo|smorz\.?|smorzando|perdendosi)(?!\p{L})/u;

/** „cresc.“, „poco a poco dim.“ → 1 oder -1, sonst 0. */
export function readDynamicWord(text) {
  const s = String(text ?? '').toLowerCase().replace(/\s+/g, ' ');
  if (/(?<!\p{L})(?:non|senza|nicht|ohne) (?:cresc|dim|decresc)/u.test(s)) return 0;
  return LOUDER.test(s) ? 1 : SOFTER.test(s) ? -1 : 0;
}

const TOUCH_WORDS = [ // das genauere Wort zuerst
  [/(?:molto|sehr) stacc|staccatissimo/, { share: SHORT.staccatissimo }], [/mezzo stacc|portato|non legato|détaché/, { share: SHORT.portato }],
  [/stacc(?:ato|\.|$)|pizz(?:icato|\.|$)/, { share: SHORT.staccato }], [/marcatissimo|martellato/, { accent: ACCENT.accent }], [/marc(?:ato|\.|$)/, { accent: 8 }],
  [/legatissimo|legato|(?:très|bien) lié|gebunden/, { joined: true }],
];
const LEVEL_WORDS = [[/sotto voce/, 46], [/mezza voce/, 60], [/tutta (?:la )?forza/, LEVEL.ff]];
/**
 * „sempre staccato“, „una corda“, „sotto voce“: Wörter, die ab hier den Anschlag ändern.
 * @returns {null | {kind:'touch', share?:number, accent?:number, joined?:boolean, long:boolean} | {kind:'corda', soft:number} | {level:number}}
 */
export function readTouchWord(text) {
  const s = String(text ?? '').toLowerCase().normalize('NFC').replace(/\s+/g, ' ').trim();
  if (/(?<!\p{L})(?:senza|nicht|ohne|sans) /u.test(s)) return null;
  if (/una corda|con sordin[aoi]|(?<!\p{L})u\. ?c\./u.test(s)) return { kind: 'corda', soft: SOFT_PEDAL };
  if (/tre corde|tutte le corde|(?<!\p{L})t\. ?c\./u.test(s)) return { kind: 'corda', soft: 0 };
  const level = LEVEL_WORDS.find(([re]) => re.test(s))?.[1];
  if (level) return { level, word: true };
  const touch = TOUCH_WORDS.find(([re]) => re.test(s))?.[1];
  return touch ? { kind: 'touch', ...touch, long: /sempre|immer|toujours/.test(s) } : null;
}

/** Artikulation eines Tons aus den Namen in <articulations>; null, wenn nichts den Anschlag ändert. */
export function touchOf(names) {
  const has = (n) => names.includes(n);
  const accent = has('strong-accent') ? ACCENT.marcato : has('accent') ? ACCENT.accent : 0;
  const share = has('staccatissimo') || has('spiccato') ? SHORT.staccatissimo : has('detached-legato') || (has('staccato') && has('tenuto')) ? SHORT.portato : has('staccato') ? SHORT.staccato : 1;
  return accent || share < 1 ? { accent, share } : null;
}

/** Lautstärke über den notierten Takten für eine Notenzeile. */
function curveOf(marks, barAt) {
  const out = []; // { w, end, a, b }: von w bis end von a nach b, danach b
  let now = NEUTRAL, written = NEUTRAL;
  const levels = marks.filter((m) => m.level);
  marks.forEach((m, i) => {
    if (m.level) { now = written = m.level; out.push({ w: m.w, end: m.w, a: now, b: now }); return; }
    if (!m.way) return;
    // Wo sind wir gerade? Eine Gabel kann mitten in einem „cresc.“ beginnen
    now = valueAt(out, m.w);
    const next = levels.find((x) => x.w > m.w + EPS), bar = barAt(m.w);
    const cut = marks.slice(i + 1).find((x) => (x.level || x.way) && x.w > m.w + EPS)?.w ?? Infinity;
    let end = m.until > m.w + EPS ? m.until : 0;
    if (!end) end = next && next.w <= m.w + 2 * WORD_BARS * bar + EPS ? next.w : m.w + WORD_BARS * bar;
    // Das Zeichen hinter der Gabel ist ihr Ziel, wenn es in ihre Richtung geht
    const goal = next && next.w >= Math.min(end, cut) - EPS && next.w <= end + bar + EPS && !marks.some((x) => x.way && x.w > m.w + EPS && x.w < next.w - EPS) && (next.level - now) * m.way > 0 ? next.level : clamp(now + m.way * STEP, [Math.min(now, Math.max(LEVEL.ppp, written - DRIFT)), Math.max(now, Math.min(LEVEL.fff, written + DRIFT))]);
    out.push({ w: m.w, end: Math.min(end, cut), a: now, b: goal });
    now = goal;
  });
  return out;
}

/** Was vom letzten Zeichen bis hier gilt: der Name, dazu die Richtung, solange eine Gabel oder ein „cresc.“ läuft. */
function signOf({ curve, named }, w) {
  const sign = named.findLast((m) => m.w <= w + EPS), run = curve.findLast((x) => x.w <= w + EPS);
  const way = run && run.end > w + EPS ? Math.sign(run.b - run.a) : 0;
  return sign || way ? { name: sign?.name || '', since: sign?.measureIndex ?? null, way } : null;
}

function valueAt(curve, w) {
  const s = curve.findLast((x) => x.w <= w + EPS);
  if (!s) return NEUTRAL;
  return s.end <= s.w + EPS || w >= s.end ? s.b : s.a + ((s.b - s.a) * (w - s.w)) / (s.end - s.w);
}

/**
 * @param {object} score
 * @returns {null | {velocity:(ev:object, i:number)=>number, joined:(ev:object, i:number)=>boolean, signs:(ev:object)=>Array<{name:string, since:number|null, way:-1|0|1}>, accents:(ev:object)=>string[], share:(ev:object, i:number)=>number, held:(ev:object, i:number, beats:number)=>number}}
 *   signs: Zeichen, die beim Anschlag gelten, von oben nach unten, gleiche nur einmal; accents: was nur ihn trifft („sf“, „>“, „^“).
 *   joined: „legato“ gilt, der Ton reicht bis an den nächsten;
 *   je Ton `ev.pitches[i]`: Anschlagstärke; klingender Anteil der notierten Länge; Länge in Vierteln samt Pedal.
 *   null, wenn in den Noten nichts davon steht
 */
export function dynamicsOf(score) {
  const ms = score?.measures || [], all = score?.dynamicMarks || [];
  if (!all.length && !score?.events?.some((e) => e.touch)) return null;
  const place = (p) => ms[p.measureIndex].startBeat + Math.min(p.beat, ms[p.measureIndex].beats);
  const marks = all.map((m) => ({ ...m, w: place(m), ...(m.until && { until: place(m.until) }) })).sort((a, b) => a.w - b.w);
  // „pp sotto voce“: Das Zeichen sagt es genauer
  const spoken = (m) => m.word && all.some((x) => x.level && !x.word && x.part === m.part && Math.abs(place(x) - m.w) < ms[m.measureIndex].beats);
  const barAt = (w) => (ms.findLast((m) => m.startBeat <= w + EPS) || ms[0]).beats;
  const loud = marks.filter((m) => !m.kind && !spoken(m)), curves = new Map();

  /** Zeichen, die für eine Zeile gelten: die eigenen und die der anderen, wenn dort nichts Eigenes steht */
  const forLine = (line) => {
    if (curves.has(line)) return curves.get(line);
    const [part, staff] = line.split('/').map(Number);
    const own = loud.filter((m) => m.part === part);
    const mine = own.filter((m) => !m.staff || m.staff === staff || !own.some((x) => x.staff === staff && Math.abs(x.w - m.w) < 0.5 && !x.way === !m.way));
    const c = { curve: curveOf(mine, barAt), hits: mine.filter((m) => m.accent), named: mine.filter((m) => m.level && m.name) };
    curves.set(line, c);
    return c;
  };
  const words = marks.filter((m) => m.kind === 'touch' || m.kind === 'corda');
  const sections = (score.tempoMarks || []).filter((x) => x.kind === 'section').map(place);
  /** Welches Wort hier für die Zeile gilt; steht es nur an einer von zweien, meint es trotzdem oft beide, außer dort steht ein eigenes */
  const wordFor = (kind, ev, i) => {
    if (!words.length) return null;
    const [part, staff] = (ev.lines?.[i] || '0/1').split('/').map(Number), w = ev.writtenBeat;
    const all = words.filter((m) => m.kind === kind && m.part === part && m.w <= w + EPS);
    const m = all.findLast((x) => !x.staff || x.staff === staff || !words.some((y) => y.kind === kind && y.part === part && y.staff === staff && Math.abs(y.w - x.w) < 0.5));
    if (!m || kind === 'corda') return m || null;
    return !sections.some((s) => s > m.w + EPS && s <= w + EPS) && (m.long || w < m.w + TOUCH_BARS * barAt(m.w) - EPS) ? m : null;
  };
  const pedals = marks.filter((m) => m.kind === 'pedal' && m.until > m.w + EPS);

  return {
    velocity(ev, i) {
      const { curve, hits } = forLine(ev.lines?.[i] || '0/1');
      const hit = Math.max(ev.touch?.[i]?.accent || 0, ...hits.filter((h) => Math.abs(h.w - ev.writtenBeat) < 0.02).map((h) => h.accent));
      return clamp(valueAt(curve, ev.writtenBeat) + Math.max(hit, wordFor('touch', ev, i)?.accent || 0) - (wordFor('corda', ev, i)?.soft || 0));
    },
    signs(ev) {
      const lines = [...new Set(ev.lines || ['0/1'])].sort(), out = lines.map((l) => signOf(forLine(l), ev.writtenBeat)).filter(Boolean);
      return out.filter((s, i) => out.findIndex((x) => x.name === s.name && x.way === s.way) === i);
    },
    accents(ev) {
      const hits = [...new Set(ev.lines || ['0/1'])].flatMap((l) => forLine(l).hits).filter((h) => Math.abs(h.w - ev.writtenBeat) < 0.02).map((h) => h.name);
      const own = (ev.touch || []).map((t) => (t?.accent >= ACCENT.marcato ? '^' : t?.accent ? '>' : ''));
      return [...new Set([...hits, ...own])].filter(Boolean);
    },
    // Ein Punkt am Ton gilt vor dem Wort
    share: (ev, i) => (ev.touch?.[i]?.share < 1 ? ev.touch[i].share : wordFor('touch', ev, i)?.share ?? 1),
    joined: (ev, i) => !(ev.touch?.[i]?.share < 1) && !!wordFor('touch', ev, i)?.joined,
    held(ev, i, beats) {
      const part = Number((ev.lines?.[i] || '0/1').split('/')[0]), end = ev.writtenBeat + beats;
      const p = pedals.find((x) => x.part === part && end > x.w + EPS && end < x.until - EPS);
      return p ? p.until - ev.writtenBeat : beats;
    },
  };
}

/**
 * Gedruckte Lautstärkezeichen in der Reihenfolge der Noten, für die Übersicht in den Einstellungen.
 * @returns {{signs:Array<{measureIndex:number, name:string}>, accents:number}}  name: „mf“, „cresc.“, „dim.“; accents = betonte Anschläge
 */
export function loudnessOf(score) {
  const marks = (score?.dynamicMarks || []).filter((m) => m.name || m.way).map((m) => ({ measureIndex: m.measureIndex, beat: m.beat, name: m.name || (m.way > 0 ? 'cresc.' : 'dim.') }));
  const signs = marks.sort((a, b) => a.measureIndex - b.measureIndex || a.beat - b.beat).filter((m, i, all) => all.findIndex((x) => x.measureIndex === m.measureIndex && x.name === m.name) === i);
  return { signs: signs.map(({ measureIndex, name }) => ({ measureIndex, name })), accents: (score?.events || []).filter((e) => e.touch?.some((t) => t?.accent)).length };
}
