/**
 * Leggio – zwei Stimmen in einer Notenzeile (Hälse nach oben und nach unten): wann sie getrennt zählen und wem ein Ton gehört.
 *
 * Getrennt wird eine Zeile, wenn in mindestens einem Drittel ihrer Takte zwei Stimmen Töne haben. Sonst ist die zweite nur
 * Beiwerk weniger Takte. Die Hälften heißen „Zeile.1“ (oben) und „Zeile.2“ (unten), z. B. „0/2.1“ für den Tenor.
 */

const OFTEN = 1 / 3;
const FEW_CHORDS = 0.1; // im Chorsatz singt jede Stimme einen Ton zur Zeit; Takte mit nur einem Hals zählen dabei nicht

/** „0/2.1“ → „0/2“ */
export const staffOf = (line) => line.split('.')[0];

/**
 * @param {Map<string, Map<string, {onsets:number, chords:number, sum:number}>[]>} census  Zeile → je Takt: Stimme → Anschläge, weitere Akkordtöne, Summe der Tonhöhen
 */
export function splitLines(census) {
  const split = new Map(); // Zeile → [obere, untere] Stimme
  let choir = census.size === 2;
  for (const [line, bars] of census) {
    const total = new Map();
    let any = 0, two = 0;
    for (const bar of bars) {
      const on = [...(bar || [])].filter(([, v]) => v.onsets);
      if (on.length) any++;
      if (on.length > 1) two++;
      for (const [id, v] of on) {
        const t = total.get(id) || { bars: 0, onsets: 0, chords: 0, sum: 0 };
        total.set(id, { bars: t.bars + 1, onsets: t.onsets + v.onsets, chords: t.chords + (on.length > 1 ? v.chords : 0), sum: t.sum + v.sum });
      }
    }
    if (!two || two < any * OFTEN) { choir = false; continue; }
    const main = [...total].sort((a, b) => b[1].bars - a[1].bars).slice(0, 2).sort(([, a], [, b]) => b.sum / b.onsets - a.sum / a.onsets);
    split.set(line, main.map(([id]) => id));
    if (main.some(([, t]) => t.chords > FEW_CHORDS * t.onsets)) choir = false;
  }
  /** Stimme einer Zeile im Takt → „Zeile.1“, „Zeile.2“ oder die ganze Zeile */
  const lineOf = (singer, mi) => {
    const [line, id] = singer.split('|'), main = split.get(line);
    if (!main) return line;
    const own = main.indexOf(id);
    return `${line}.${own >= 0 ? own + 1 : Math.min(2, [...census.get(line)[mi].keys()].indexOf(id) + 1)}`;
  };
  return {
    split, choir, lineOf,
    /** Wem ein Ton gehört. @param {Map<string, number>} singers  „Zeile|Stimme“ → Länge  @returns {{line:string, len:number}[]} */
    owners(singers, ev, pitch) {
      const out = new Map(), add = (line, len) => out.set(line, Math.max(out.get(line) || 0, len));
      for (const [singer, len] of singers) {
        const line = singer.split('|')[0];
        if (choir && census.get(line)[ev.measureIndex].size === 1) { // im Chorsatz nur ein Hals für beide: Der obere Ton gehört der oberen Stimme, ein einzelner beiden
          const mine = ev.pitches.filter((_, i) => ev.lines[i] === line);
          if (pitch === mine.at(-1)) add(`${line}.1`, len);
          if (pitch !== mine.at(-1) || mine.length === 1) add(`${line}.2`, len);
        } else add(lineOf(singer, ev.measureIndex), len);
      }
      return [...out].map(([line, len]) => ({ line, len }));
    },
  };
}
