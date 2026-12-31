/**
 * Leggio – Klavierkurs für den Anfang: 16 Schritte von drei Tönen bis zu einem Lied mit beiden Händen. Ohne DOM.
 *
 * Die Melodien sind gemeinfrei (Volkslieder, Beethoven, Pierpont, Gruber), Sätze und Fingersätze eigens für Leggio
 * geschrieben und frei (CC0). Welche Töne in einem Schritt neu sind, wird aus den Noten berechnet; sie stehen auf der
 * Klaviatur in der Erklärung und tragen in den Noten ihren Namen. Kurzschrift: notation.js.
 */
import { marked, tr } from '../i18n.js';
import { noteName } from '../score/chords.js';
import { buildMusicXml, parseTokens } from './notation.js';

export const CHAPTERS = marked({ right: 'Rechte Hand', left: 'Linke Hand', both: 'Beide Hände', more: 'Mehr Klang' });

/** rh und lh: Takte mit | getrennt. say: was hier neu ist. */
export const LESSONS = [
  {
    id: 'drei-toene', chapter: 'right', ...marked({ title: 'Drei Töne', by: 'für Leggio geschrieben', say: 'Leg den Daumen der rechten Hand auf das mittlere C. Es liegt links neben den zwei schwarzen Tasten in der Mitte des Klaviers. Die Finger daneben spielen D und E. Die kleinen Zahlen sind deine Finger: 1 ist der Daumen, 5 der kleine.' }),
    tempo: 60, rh: 'c4:q/1 d4:q/2 e4:h/3 | e4:q d4:q c4:h | c4:q d4:q e4:q d4:q | c4:w | e4:q e4:q d4:h | d4:q d4:q c4:h | e4:q d4:q c4:q d4:q | c4:w',
  },
  {
    id: 'lamm', chapter: 'right', ...marked({ title: 'Mary hat ein kleines Lamm', by: 'aus Amerika', say: 'Dieselben drei Töne, jetzt als Lied. Eine ausgefüllte Note mit Hals dauert einen Schlag, eine hohle zwei, eine hohle ohne Hals vier.' }),
    tempo: 66, rh: 'e4:q/3 d4:q/2 c4:q/1 d4:q | e4:q e4:q e4:h | d4:q d4:q d4:h | e4:q e4:q e4:h | e4:q d4:q c4:q d4:q | e4:q e4:q e4:q e4:q | d4:q d4:q e4:q d4:q | c4:w',
  },
  {
    id: 'freude', chapter: 'right', ...marked({ title: 'Freude, schöner Götterfunken', by: 'Ludwig van Beethoven', say: 'Zwei Töne kommen dazu: F mit dem vierten Finger und G mit dem fünften. Die Hand bleibt dabei liegen, jeder Finger hat seine Taste.' }),
    tempo: 72, rh: 'e4:q/3 e4:q f4:q/4 g4:q/5 | g4:q f4:q e4:q d4:q | c4:q/1 c4:q d4:q e4:q | e4:q d4:q d4:h | e4:q e4:q f4:q g4:q | g4:q f4:q e4:q d4:q | c4:q c4:q d4:q e4:q | d4:q c4:q c4:h',
  },
  {
    id: 'haenschen', chapter: 'right', ...marked({ title: 'Hänschen klein', by: 'Volkslied', say: 'Hier springt die Melodie über Tasten hinweg. Von G zu E ist es derselbe Abstand wie von F zu D: Eine Taste dazwischen bleibt frei.' }),
    tempo: 76, rh: 'g4:q/5 e4:q/3 e4:h | f4:q/4 d4:q/2 d4:h | c4:q/1 d4:q e4:q f4:q | g4:q g4:q g4:h | g4:q e4:q e4:h | f4:q d4:q d4:h | c4:q/1 e4:q/3 g4:q/5 g4:q | c4:w/1 | d4:q/2 d4:q d4:q d4:q | d4:q e4:q f4:h | e4:q/3 e4:q e4:q e4:q | e4:q f4:q g4:h | g4:q e4:q e4:h | f4:q d4:q d4:h | c4:q e4:q g4:q g4:q | c4:w',
  },
  {
    id: 'mondschein', chapter: 'left', ...marked({ title: 'Au clair de la lune', by: 'Volkslied aus Frankreich', say: 'Jetzt die linke Hand. Das Zeichen vorn ist der Bassschlüssel, er gehört zu den tiefen Tönen. Der kleine Finger liegt auf dem C eine Oktave tiefer, vom mittleren C aus sieben weiße Tasten nach links.' }),
    tempo: 66, lh: 'c3:q/5 c3:q c3:q d3:q/4 | e3:h/3 d3:h | c3:q e3:q d3:q d3:q | c3:w | c3:q c3:q c3:q d3:q | e3:h d3:h | c3:q e3:q d3:q d3:q | c3:w',
  },
  {
    id: 'treppe', chapter: 'left', ...marked({ title: 'Treppauf, treppab', by: 'für Leggio geschrieben', say: 'Links kommen F und G dazu, gespielt mit Zeigefinger und Daumen. Damit hat auch die linke Hand fünf Töne.' }),
    tempo: 72, lh: 'c3:q/5 d3:q/4 e3:q/3 f3:q/2 | g3:h/1 g3:h | f3:q f3:q e3:q e3:q | d3:w | c3:q d3:q e3:q f3:q | g3:h e3:h/3 | d3:q/4 d3:q g3:q/1 g3:q | c3:w/5',
  },
  {
    id: 'frage', chapter: 'both', ...marked({ title: 'Frage und Antwort', by: 'für Leggio geschrieben', say: 'Zwei Zeilen, die zusammengehören: oben die rechte Hand, unten die linke. Hier wechseln sie sich ab, erst am Ende spielen beide zugleich.' }),
    tempo: 66,
    rh: 'c4:q/1 d4:q e4:h | r:w | e4:q/3 f4:q g4:h | r:w | g4:q/5 f4:q e4:q d4:q | r:w | e4:q/3 d4:q c4:h | c4:w/1',
    lh: 'r:w | c3:q/5 d3:q e3:h | r:w | e3:q/3 f3:q g3:h | r:w | g3:q/1 f3:q e3:q d3:q | r:w | c3:w/5',
  },
  {
    id: 'freude-2', chapter: 'both', ...marked({ title: 'Freude, mit beiden Händen', by: 'Ludwig van Beethoven', say: 'Die rechte Hand kennst du schon. Links liegt je Takt ein langer Ton. Übe erst jede Hand allein und dann langsam zusammen.' }),
    tempo: 66,
    rh: 'e4:q/3 e4:q f4:q g4:q | g4:q f4:q e4:q d4:q | c4:q/1 c4:q d4:q e4:q | e4:q d4:q d4:h | e4:q e4:q f4:q g4:q | g4:q f4:q e4:q d4:q | c4:q c4:q d4:q e4:q | d4:q c4:q c4:h',
    lh: 'c3:w/5 | g3:w/1 | c3:w | g3:w | c3:w | g3:w | c3:w | g3:h c3:h',
  },
  {
    id: 'entchen', chapter: 'both', ...marked({ title: 'Alle meine Entchen', by: 'Volkslied', say: 'Neu ist das A. Streck dafür den kleinen Finger eine Taste weiter, der vierte rückt auf das G.' }),
    tempo: 76,
    rh: 'c4:q/1 d4:q/2 e4:q/3 f4:q/4 | g4:h/5 g4:h/4 | a4:q/5 a4:q a4:q a4:q | g4:w/4 | a4:q/5 a4:q a4:q a4:q | g4:w/4 | f4:q/4 f4:q f4:q f4:q | e4:h/3 e4:h | d4:q/2 d4:q d4:q d4:q | c4:w/1',
    lh: 'c3:w/5 | c3:w | f3:w/2 | c3:w | f3:w | c3:w | g3:w/1 | c3:w | g3:w | c3:w',
  },
  {
    id: 'summ', chapter: 'both', ...marked({ title: 'Summ, summ, summ', by: 'Volkslied', say: 'Noten mit einem Balken sind Achtel. Zwei davon passen in einen Schlag. Zähl beim Spielen „eins und zwei und“.' }),
    tempo: 60,
    rh: 'g4:q/5 f4:q e4:h | d4:e/2 e4:e f4:e d4:e c4:h | e4:e/3 f4:e g4:e e4:e d4:e e4:e f4:e d4:e | e4:e f4:e g4:e e4:e d4:e e4:e f4:e d4:e | g4:q f4:q e4:h | d4:e e4:e f4:e d4:e c4:h',
    lh: 'c3:w/5 | g3:h/1 c3:h | c3:h g3:h | c3:h g3:h | c3:w | g3:h c3:h',
  },
  {
    id: 'jakob', chapter: 'both', ...marked({ title: 'Bruder Jakob', by: 'Volkslied aus Frankreich', say: 'Links läuft ein Glockenschlag mit, immer C und G. Am Ende läutet die linke Hand erst allein, dann mit der rechten zusammen.' }),
    tempo: 66,
    rh: 'c4:q/1 d4:q e4:q c4:q | c4:q d4:q e4:q c4:q | e4:q/3 f4:q g4:h | e4:q f4:q g4:h | g4:e/4 a4:e/5 g4:e/4 f4:e/3 e4:q/2 c4:q/1 | g4:e/4 a4:e g4:e f4:e e4:q c4:q | r:w | c4:w/1',
    lh: 'c3:h/5 g3:h/1 | c3:h g3:h | c3:h g3:h | c3:h g3:h | c3:h g3:h | c3:h g3:h | c3:q g3:q c3:h | c3:q g3:q c3:h',
  },
  {
    id: 'kuckuck', chapter: 'both', ...marked({ title: 'Kuckuck, Kuckuck', by: 'Volkslied', say: 'Dieses Lied zählt bis drei statt bis vier. Das steht vorn als 3/4. Die Eins jedes Takts darf etwas schwerer klingen. Das gezackte Zeichen ist eine Pause, einen Schlag lang.' }),
    tempo: 88, time: [3, 4],
    rh: 'g4:q/5 e4:q/3 r:q | g4:q e4:q r:q | d4:q/2 c4:q d4:q | c4:h/1 r:q | d4:q/2 d4:q e4:q | f4:q/4 d4:q r:q | e4:q/3 e4:q f4:q | g4:q/5 e4:q r:q | g4:q e4:q r:q | g4:q e4:q r:q | d4:q c4:q d4:q | c4:h r:q',
    lh: 'c3:h./5 | c3:h. | g3:h./1 | c3:h. | g3:h. | g3:h. | c3:h. | c3:h. | c3:h. | c3:h. | g3:h. | c3:h.',
  },
  {
    id: 'mondschein-in-g', chapter: 'more', ...marked({ title: 'Au clair de la lune, ganz', by: 'Volkslied aus Frankreich', say: 'Die erste schwarze Taste. Das Kreuz vorn in der Zeile macht jedes F zum Fis, der schwarzen Taste gleich rechts daneben. Der Daumen beginnt auf dem G und wandert für den Mittelteil auf das D.' }),
    tempo: 72, fifths: 1,
    rh: 'g4:q/1 g4:q g4:q a4:q/2 | b4:h/3 a4:h | g4:q b4:q a4:q a4:q | g4:w | g4:q g4:q g4:q a4:q | b4:h a4:h | g4:q b4:q a4:q a4:q | g4:w | a4:q/5 a4:q a4:q a4:q | e4:h/2 e4:h | a4:q/5 g4:q/4 f#4:q/3 e4:q/2 | d4:w/1 | g4:q/1 g4:q g4:q a4:q | b4:h a4:h | g4:q b4:q a4:q a4:q | g4:w',
    lh: 'g3:w/1 | g3:h d3:h/4 | g3:h d3:h | g3:w | g3:w | g3:h d3:h | g3:h d3:h | g3:w | d3:w/4 | c3:w/5 | d3:w | d3:w | g3:w | g3:h d3:h | g3:h d3:h | g3:w',
  },
  {
    id: 'jingle', chapter: 'more', ...marked({ title: 'Jingle Bells', by: 'James Pierpont', say: 'Links klingen jetzt zwei Töne zugleich. In der rechten Hand steht ein Punkt hinter einer Note: Er macht sie um die Hälfte länger, die Achtel danach kommt spät und kurz.' }),
    tempo: 84,
    rh: 'e4:q/3 e4:q e4:h | e4:q e4:q e4:h | e4:q g4:q/5 c4:q./1 d4:e/2 | e4:w | f4:q/4 f4:q f4:q. f4:e | f4:q e4:q e4:q e4:e e4:e | e4:q d4:q d4:q e4:q | d4:h g4:h/5 | e4:q/3 e4:q e4:h | e4:q e4:q e4:h | e4:q g4:q c4:q. d4:e | e4:w | f4:q f4:q f4:q. f4:e | f4:q e4:q e4:q e4:e e4:e | g4:q/5 g4:q f4:q d4:q | c4:w/1',
    lh: 'c3+g3:w/5-1 | c3+g3:w | c3+g3:w | c3+g3:w | c3+f3:w/5-2 | c3+g3:w/5-1 | d3+g3:w/4-1 | d3+g3:w | c3+g3:w/5-1 | c3+g3:w | c3+g3:w | c3+g3:w | c3+f3:w/5-2 | c3+g3:w/5-1 | d3+g3:w/4-1 | c3+g3:w/5-1',
  },
  {
    id: 'saints', chapter: 'more', ...marked({ title: 'Oh, When the Saints', by: 'Spiritual aus Amerika', say: 'Drei Töne zusammen sind ein Akkord. Drei verschiedene reichen für das ganze Lied. Greif sie erst stumm und achte darauf, welche Finger liegen bleiben.' }),
    tempo: 92,
    rh: 'r:q c4:q/1 e4:q/3 f4:q/4 | g4:w/5 | r:q c4:q/1 e4:q f4:q | g4:w | r:q c4:q e4:q f4:q | g4:h e4:h/3 | c4:h/1 e4:h | d4:w/2 | r:q e4:q/3 e4:q d4:q | c4:h. c4:q | e4:h g4:h | f4:w | f4:h e4:q f4:q | g4:h/5 e4:h | c4:h d4:h | c4:w',
    lh: 'r:w | c3+e3+g3:w/5-3-1 | c3+e3+g3:w | c3+e3+g3:w | c3+e3+g3:w | c3+e3+g3:w | c3+e3+g3:w | b2+f3+g3:w/5-2-1 | b2+f3+g3:w | c3+e3+g3:w/5-3-1 | c3+e3+g3:w | c3+f3+a3:w/5-2-1 | c3+f3+a3:w | c3+e3+g3:w/5-3-1 | c3+e3+g3:h b2+f3+g3:h/5-2-1 | c3+e3+g3:w/5-3-1',
  },
  {
    id: 'stille-nacht', chapter: 'more', ...marked({ title: 'Stille Nacht', by: 'Franz Xaver Gruber', say: 'Zum Schluss alles zusammen: Dreiertakt, punktierte Noten und links Akkorde, deren Töne nacheinander kommen. Die rechte Hand wandert höher hinauf, die Fingersätze zeigen, wo sie neu ansetzt.' }),
    tempo: 80, time: [3, 4],
    rh: 'g4:q./3 a4:e/4 g4:q | e4:h./1 | g4:q./3 a4:e g4:q | e4:h. | d5:h/5 d5:q | b4:h./3 | c5:h/4 c5:q | g4:h./1 | a4:h/2 a4:q | c5:q./4 b4:e/3 a4:q/2 | g4:q./3 a4:e/4 g4:q | e4:h./1 | a4:h/2 a4:q | c5:q./4 b4:e/3 a4:q/2 | g4:q./3 a4:e g4:q | e4:h./1 | d5:h/3 d5:q | f5:q./5 d5:e/3 b4:q/1 | c5:h./2 | e5:h./4 | c5:q/5 g4:q/3 e4:q/1 | g4:q./5 f4:e/4 d4:q/2 | c4:h./1',
    lh: 'c3:q/5 e3:q/3 g3:q/1 | c3:q e3:q g3:q | c3:q e3:q g3:q | c3:q e3:q g3:q | b2:q/5 d3:q/4 g3:q/1 | b2:q d3:q g3:q | c3:q/5 e3:q/3 g3:q/1 | c3:q e3:q g3:q | c3:q/5 f3:q/2 a3:q/1 | c3:q f3:q a3:q | c3:q/5 e3:q/3 g3:q/1 | c3:q e3:q g3:q | c3:q/5 f3:q/2 a3:q/1 | c3:q f3:q a3:q | c3:q/5 e3:q/3 g3:q/1 | c3:q e3:q g3:q | b2:q/5 d3:q/4 g3:q/1 | b2:q d3:q g3:q | c3:q/5 e3:q/3 g3:q/1 | c3:q e3:q g3:q | c3:q e3:q g3:q | b2:q/5 d3:q/4 g3:q/1 | c3:h./5',
  },
];

const bars = (text) => text?.split('|').map((t) => t.trim());
const keyOf = (p) => `${p.step}${p.alter}/${p.octave}`;
const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const midiOf = (p) => 12 * (p.octave + 1) + STEPS[p.step] + p.alter;

/** Neue Töne je Schritt und Hand, jeder mit dem Finger, der ihn zuerst spielt. @returns {{hand:'rh'|'lh', pitch:object, midi:number, finger:string}[]} */
export function freshNotes(lesson) {
  const seen = new Set(), at = LESSONS.indexOf(lesson);
  let out = [];
  for (const l of LESSONS.slice(0, at + 1)) {
    out = [];
    for (const hand of ['rh', 'lh']) for (const t of parseTokens((l[hand] || '').replaceAll('|', ' '))) t.pitches.forEach((pitch, k) => {
      const id = hand + keyOf(pitch);
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ hand, pitch, midi: midiOf(pitch), finger: t.fingers[k] || '' });
    });
  }
  return out.sort((a, b) => a.midi - b.midi);
}

/** Die Noten eines Schritts in der Sprache der Oberfläche. @param {boolean} german  H statt B */
export function lessonXml(lesson, german) {
  const fresh = new Set(freshNotes(lesson).map((n) => n.hand + keyOf(n.pitch))), right = bars(lesson.rh), left = bars(lesson.lh);
  return buildMusicXml({
    title: tr(lesson.title), composer: tr(lesson.by), fifths: lesson.fifths || 0, time: lesson.time || [4, 4], tempo: lesson.tempo, beams: true, software: 'src/learn/course.js',
    measures: (right || left).map((_, i) => ({ rh: right?.[i], lh: left?.[i] })),
    label: (pitches, hand) => (pitches.length === 1 && fresh.has(hand + keyOf(pitches[0])) ? noteName(pitches[0], german) : ''),
  });
}

/**
 * Hat jemand das Stück ganz gespielt? Rechnet mit den Takten, die PracticeLog meldet (src/follow/practice.js). Neu ansetzen
 * und Zögern sind erlaubt, nur auslassen gilt nicht; ohne beides war es „ohne Stocken“.
 */
export class Through {
  /** @param {number[]} bars  die Takte, in denen etwas zu spielen ist, der Reihe nach */
  constructor(bars) { this.bars = bars; this.again(); }
  again() { this.open = new Set(this.bars); this.smooth = true; this.over = false; }
  /** @param {number} what  0: ohne Stocken  @returns {null|'smooth'|'done'} */
  bar(measureIndex, what) {
    if (this.over) this.again();
    if (what) this.smooth = false;
    // Von vorn begonnen: Was davor gehakt hat, zählt nicht mehr
    if (measureIndex === this.bars[0]) { this.again(); this.smooth = !what; }
    this.open.delete(measureIndex);
    this.over = !this.open.size && measureIndex === this.bars.at(-1);
    return !this.over ? null : this.smooth ? 'smooth' : 'done';
  }
}
