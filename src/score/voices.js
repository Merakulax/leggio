/**
 * Leggio – Stimmen eines Stücks: wie sie heißen, welche beim Vorspielen schweigen, hervortreten oder im Blatt fehlen.
 *
 * Eine Stimme ist hier eine Notenzeile („Stimme/Zeile“ wie in `events[].lines`): am Klavier jede Hand, im Quartett jedes
 * Instrument. Stehen in einer Zeile durchgehend zwei Stimmen, zählt jede für sich („0/1.1“, siehe sublines.js). Die Wahl steht im
 * Dokument des Stücks: `voices: { mute: [Stimme …], front: [Stimme …], hide: [Zeile …], level: { Stimme: Prozent } }`. Läuft ohne DOM.
 */
import { marked, tr } from '../i18n.js';
import { staffOf } from './sublines.js';

/** Mehr Stimmen passen nicht in den Reiter; Orchesterpartituren lassen zudem leere Zeilen weg (docs/ARCHITECTURE.md, „Stimmen“). */
export const MOST_VOICES = 6;
/** Lautstärke in Prozent: wie gedruckt, höchstens, kleinste vor stumm; hervorgehoben und daneben, solange niemand am Regler war */
export const PLAIN = 100, LOUDEST = 150, SOFTEST = 5;
const FRONT = 125, BEHIND = 60;
const CURVE = 2.4; // so steigt der Flügel mit der Anschlagstärke (input/synth.js): 50 % sind damit 6 dB leiser
/** Was Leseprogramme schreiben, wenn sie den Namen nicht kennen */
const NAMELESS = /^(voice|piano|part|music|instrument|stimme|staff|musicxml part)?[\s\d.:]*$/i;
const QUARTET = [marked('Violine 1'), marked('Violine 2'), marked('Viola'), marked('Violoncello')];
const CHOIR = [marked('Sopran'), marked('Alt'), marked('Tenor'), marked('Bass')];

/**
 * Alle Stimmen von oben nach unten, auch solche ohne eigene Töne. Würden es mit den Stimmen innerhalb der Zeilen zu viele, bleiben
 * die Zeilen ganz.
 * @returns {{line:string, staff:string, name:string}[]}
 */
export function voicesOf(score) {
  const staves = stavesOf(score), isSplit = ({ line }) => { const [part, k] = line.split('/').map(Number); return score.parts[part].split?.includes(k); };
  const all = staves.flatMap((s) => (isSplit(s) ? [1, 2].map((n) => ({ line: `${s.line}.${n}`, staff: s.line, name: `${s.name} ${n}` })) : [{ ...s, staff: s.line }]));
  if (all.length > MOST_VOICES) return staves.map((s) => ({ ...s, staff: s.line }));
  return score?.choir && all.length === 4 ? all.map((v, i) => ({ ...v, name: tr(CHOIR[i]).replace(/^./, (c) => c.toUpperCase()) })) : all;
}

function stavesOf(score) {
  const parts = score?.parts || [], alone = parts.length === 1;
  const strings = parts.length === 4 && parts.map((p) => p.clef).join('') === 'GGCF' && parts.every((p) => p.staves === 1 && NAMELESS.test(p.name));
  const seen = new Map(), count = (n) => parts.filter((p) => p.name === n).length;
  return parts.flatMap((p, pi) => {
    let name = strings ? tr(QUARTET[pi]) : p.name;
    if (!strings && p.staves === 1 && NAMELESS.test(name)) name = tr`Stimme ${pi + 1}`;
    else if (!strings && count(p.name) > 1) { seen.set(p.name, (seen.get(p.name) || 0) + 1); name = `${p.name} ${seen.get(p.name)}`; }
    if (p.staves === 1) return [{ line: `${pi}/1`, name }];
    return Array.from({ length: p.staves }, (_, k) => {
      const staff = p.staves === 2 ? tr(k ? 'Linke Hand' : 'Rechte Hand') : tr`Zeile ${k + 1}`;
      return { line: `${pi}/${k + 1}`, name: alone || !name.trim() ? staff : `${name}: ${staff}` };
    });
  });
}

const LINE = /^\d{1,2}\/\d{1,2}(\.[12])?$/;
/** Geprüfte Wahl aus Datei oder Netz; null = nichts gewählt. */
export function normalizeVoices(v) {
  const list = (x) => [...new Set(Array.isArray(x) ? x.filter((l) => typeof l === 'string' && LINE.test(l)) : [])].sort();
  const mute = list(v?.mute), front = list(v?.front), hide = list(v?.hide), level = {};
  for (const [line, n] of Object.entries(v?.level && typeof v.level === 'object' ? v.level : {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const pct = Math.max(SOFTEST, Math.min(LOUDEST, Math.round(n)));
    if (LINE.test(line) && typeof n === 'number' && pct && (pct !== PLAIN || front.length)) level[line] = pct; // neben Hervorgehobenem sind 100 % eine Wahl
  }
  return mute.length || front.length || hide.length || Object.keys(level).length ? { mute, front, hide, level } : null;
}

/** Eine Wahl für ganze Zeilen gilt für beide Stimmen darin; was es im Stück nicht gibt, fällt weg. */
export function fitVoices(voices, choice) {
  const own = normalizeVoices(choice);
  if (!own) return null;
  const pick = (list) => voices.filter((v) => list.includes(v.line) || list.includes(v.staff)).map((v) => v.line);
  const level = Object.fromEntries(voices.map((v) => [v.line, own.level[v.line] ?? own.level[v.staff]]).filter(([, n]) => n));
  return normalizeVoices({ mute: pick(own.mute), front: pick(own.front), hide: own.hide.filter((l) => voices.some((v) => v.staff === l)), level });
}

/** Lautstärke einer Stimme in Prozent, 0 = stumm. Hervorgehobenes wird nur lauter, wenn es nicht selbst schweigt: Wer die Viola spielt, hört die anderen, wie sie sind. */
export function levelOf(choice, line) {
  if (!choice) return PLAIN;
  const has = (list, l) => list.includes(l) || list.includes(staffOf(l)), front = choice.front.some((l) => !has(choice.mute, l));
  return has(choice.mute, line) ? 0 : choice.level[line] ?? choice.level[staffOf(line)] ?? (!front ? PLAIN : has(choice.front, line) ? FRONT : BEHIND);
}

/**
 * Welche Zeilen im eigenen Notensatz fehlen. Eine bleibt immer stehen, sonst wäre das Blatt leer.
 * @param {{staff:string}[]} voices  aus voicesOf  @param {ReturnType<typeof normalizeVoices>} choice
 */
export function hiddenLines(voices, choice) {
  const all = [...new Set(voices.map((v) => v.staff))], lines = all.filter((l) => choice?.hide.includes(l));
  return lines.length < all.length ? lines : [];
}

/**
 * Wie die Wahl beim Vorspielen klingt. `gain` ist der Faktor für die Anschlagstärke.
 * @returns {null | {tone:(ev:object, i:number)=>{mute:boolean, gain:number, len:number|undefined}, grace:(ev:object, g:number)=>{mute:boolean, gain:number}}}
 */
export function voicing(choice) {
  const own = normalizeVoices(choice);
  if (!own?.mute.length && !own?.front.length && !Object.keys(own?.level || {}).length) return null;
  const say = (lines) => {
    const level = Math.max(...lines.map((l) => levelOf(own, l)));
    return { mute: !level, gain: level ? (level / PLAIN) ** (1 / CURVE) : 1 };
  };
  return {
    tone(ev, i) {
      const all = ev.shared?.[i] || [{ line: ev.lines?.[i] || '0/1', len: ev.lens?.[i] }], heard = all.filter((o) => levelOf(own, o.line));
      return { ...say(all.map((o) => o.line)), len: heard.length ? Math.max(...heard.map((o) => o.len || 0)) || undefined : ev.lens?.[i] };
    },
    grace: (ev, g) => say([ev.graceVoices?.[g] || ev.graceLines?.[g] || '0/1']),
  };
}
