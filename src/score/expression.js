/**
 * Leggio – lebendig abspielen: kleine Zugaben zur Anschlagstärke, wo in den Noten nichts steht.
 *
 * Gedruckte Zeichen (dynamics.js) bestimmen die Lautstärke; hier kommen höchstens ein paar Stufen dazu. Geraten wird
 * keine Interpretation: Notenzeile, Tonhöhe und Länge stehen in der Partitur. Die Oberstimme tritt hervor, Bass und
 * Füllstimmen treten zurück, und eine Melodie wird nach oben hin etwas lauter.
 *
 * Die Zahlen sind an Aufnahmen gemessen, siehe docs/ARCHITECTURE.md. Betonte Taktanfänge fehlen mit Absicht: Dort ließ
 * sich keiner nachweisen. Läuft ohne DOM.
 */

const ROLE = { melody: 6, held: 0, inner: -2, bass: -4, fill: -2 };
const CONTOUR = { perOctave: 5, max: 4, reach: 4 }; // gegen das Mittel der Melodie von vier Vierteln davor bis danach
const EPS = 1e-6;

/** Wie oft wechselt der oberste Ton von Anschlag zu Anschlag? 0 … 1 */
function movement(chords) {
  const tops = chords.map((c) => c.at(-1));
  return tops.length > 1 ? tops.filter((t, i) => i && t !== tops[i - 1]).length / (tops.length - 1) : 0;
}

/**
 * @param {object} score
 * @returns {(ev:object, i:number)=>number}  Zugabe zur Anschlagstärke von `ev.pitches[i]`
 */
export function expressionOf(score) {
  const order = (line) => { const [part, staff] = line.split('/').map(Number); return part * 100 + staff; };
  const all = [...new Set(score.events.flatMap((e) => e.lines || []))].sort((a, b) => order(a) - order(b));
  const first = all[0], bars = score.measures.map(() => new Map()); // je Takt: Zeile → angeschlagene Töne
  for (const e of score.events) {
    const mine = new Map();
    e.pitches.forEach((p, i) => { const l = e.lines?.[i] || first; mine.set(l, [...(mine.get(l) || []), p]); });
    for (const [l, chord] of mine) bars[e.measureIndex].set(l, [...(bars[e.measureIndex].get(l) || []), chord]);
  }

  /** Die Zeile mit der Melodie: die oberste, die im Takt spielt. null = allein oder zweifelhaft, dann bleibt alles gleich. */
  const leading = bars.map((bar, mi) => {
    const lead = all.find((l) => bar.has(l));
    if (!lead) return null;
    const near = bars.slice(Math.max(0, mi - 1), mi + 2), chords = (l) => near.flatMap((b) => b.get(l) || []);
    const others = all.filter((l) => l !== lead && near.some((b) => b.has(l)));
    if (!others.length) return null;
    // Oben immer derselbe Ton, unten Bewegung: Die Melodie liegt wohl in der linken Hand
    const above = movement(chords(lead)), below = Math.max(...others.map((l) => movement(chords(l))));
    return above < 0.3 || (above < 0.45 && below > 0.8) ? null : lead;
  });

  const gain = new Map(), tune = [];
  let ringing = [];
  for (const e of score.events) {
    const lead = leading[e.measureIndex], w = e.writtenBeat;
    ringing = ringing.filter((r) => r.end > w + EPS);
    if (!lead) { gain.set(e, e.pitches.map(() => 0)); ringing = []; continue; }
    const at = e.pitches.map((_, i) => (e.lines?.[i] || first) === lead);
    const top = e.pitches.findLastIndex((_, i) => at[i]), bass = at.indexOf(false);
    const covered = top >= 0 && ringing.some((r) => r.pitch > e.pitches[top]);
    gain.set(e, e.pitches.map((_, i) => {
      if (!at[i]) return i === bass ? ROLE.bass : ROLE.fill;
      return i !== top ? ROLE.inner : covered ? ROLE.held : ROLE.melody;
    }));
    if (top >= 0 && !covered) tune.push({ e, i: top, w, pitch: e.pitches[top] });
    e.pitches.forEach((pitch, i) => { if (at[i]) ringing.push({ pitch, end: w + (e.lens?.[i] || 0) }); });
  }
  // Melodiebogen: über dem Mittel der Umgebung etwas lauter, darunter etwas leiser
  let a = 0, b = 0, sum = 0;
  for (const n of tune) {
    while (b < tune.length && tune[b].w <= n.w + CONTOUR.reach + EPS) sum += tune[b++].pitch;
    while (tune[a].w < n.w - CONTOUR.reach - EPS) sum -= tune[a++].pitch;
    if (b - a < 4) continue;
    const up = ((n.pitch - sum / (b - a)) / 12) * CONTOUR.perOctave;
    gain.get(n.e)[n.i] += Math.max(-CONTOUR.max, Math.min(CONTOUR.max, up));
  }
  return (ev, i) => gain.get(ev)?.[i] ?? 0;
}
