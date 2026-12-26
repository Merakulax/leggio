/**
 * Leggio – Stimmen eines Stücks: wie sie heißen, welche beim Vorspielen schweigen, hervortreten oder im Blatt fehlen.
 *
 * Eine Stimme ist hier eine Notenzeile („Stimme/Zeile“ wie in `events[].lines`): am Klavier jede Hand, im Quartett jedes
 * Instrument. Die Wahl steht im Dokument des Stücks: `voices: { mute: [Zeile …], front: [Zeile …], hide: [Zeile …] }`. Läuft ohne DOM.
 */
import { marked, tr } from '../i18n.js';

/** Mehr Stimmen passen nicht in den Reiter; Orchesterpartituren lassen zudem leere Zeilen weg (docs/ARCHITECTURE.md, „Stimmen“). */
export const MOST_VOICES = 6;
const LOUDER = 8, SOFTER = -16; // Anschlagstärke; beim Flügel zusammen knapp 7 dB
/** Was Leseprogramme schreiben, wenn sie den Namen nicht kennen */
const NAMELESS = /^(voice|piano|part|music|instrument|stimme|staff|musicxml part)?[\s\d.:]*$/i;
const QUARTET = [marked('Violine 1'), marked('Violine 2'), marked('Viola'), marked('Violoncello')];

/**
 * Alle Zeilen von oben nach unten, auch solche ohne eigene Töne.
 * @returns {{line:string, name:string}[]}
 */
export function voicesOf(score) {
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

/** Geprüfte Wahl aus Datei oder Netz; null = nichts gewählt. */
export function normalizeVoices(v) {
  const list = (x) => [...new Set(Array.isArray(x) ? x.filter((l) => typeof l === 'string' && /^\d{1,2}\/\d{1,2}$/.test(l)) : [])].sort();
  const mute = list(v?.mute), front = list(v?.front), hide = list(v?.hide);
  return mute.length || front.length || hide.length ? { mute, front, hide } : null;
}

/**
 * Welche Zeilen im eigenen Notensatz fehlen. Eine bleibt immer stehen, sonst wäre das Blatt leer.
 * @param {{line:string}[]} voices  aus voicesOf  @param {ReturnType<typeof normalizeVoices>} choice
 */
export function hiddenLines(voices, choice) {
  const lines = voices.map((v) => v.line).filter((l) => choice?.hide.includes(l));
  return lines.length < voices.length ? lines : [];
}

/**
 * Wie die Wahl beim Vorspielen klingt. Hervorgehobenes wird nur lauter, wenn es nicht selbst schweigt: Wer die Viola spielt,
 * hört die anderen, wie sie sind.
 * @returns {null | {tone:(ev:object, i:number)=>{mute:boolean, add:number, len:number|undefined}, grace:(ev:object, g:number)=>{mute:boolean, add:number}}}
 */
export function voicing(choice) {
  const own = normalizeVoices(choice);
  if (!own?.mute.length && !own?.front.length) return null;
  const quiet = new Set(own.mute), front = new Set(own.front.filter((l) => !quiet.has(l)));
  const say = (lines) => {
    const heard = lines.filter((l) => !quiet.has(l));
    return { mute: !heard.length, add: !front.size ? 0 : heard.some((l) => front.has(l)) ? LOUDER : SOFTER };
  };
  return {
    tone(ev, i) {
      const all = ev.shared?.[i] || [{ line: ev.lines?.[i] || '0/1', len: ev.lens?.[i] }];
      const heard = all.filter((o) => !quiet.has(o.line));
      return { ...say(all.map((o) => o.line)), len: heard.length ? Math.max(...heard.map((o) => o.len || 0)) || undefined : ev.lens?.[i] };
    },
    grace: (ev, g) => say([ev.graceLines?.[g] || '0/1']),
  };
}
