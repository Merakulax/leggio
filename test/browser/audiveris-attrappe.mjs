/**
 * Steht in den Browser-Tests für Audiveris: gleicher Aufruf, gleiche Ausgabe, aber die Noten kommen aus samples/.
 * Zwei Fehler sind eingebaut: In Takt 1 liegt der erste Basston eine Oktave zu tief, in Takt 2 ist die erste Achtel ein Viertel.
 * Liegt in $LEGGIO_ATTRAPPE eine Datei „langsam“, rechnet es, bis es abgebrochen wird. Seine Prozessnummer steht dann in „pid“.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2), samples = new URL('../../samples/', import.meta.url);
const outDir = args[args.indexOf('-output') + 1], input = args.at(-1);
const desk = process.env.LEGGIO_ATTRAPPE;
const pdf = readFileSync(input);
const name = readdirSync(samples).find((f) => f.endsWith('.pdf') && readFileSync(new URL(f, samples)).equals(pdf));
if (!name) { console.error('Attrappe: kennt nur die PDFs aus samples/'); process.exit(1); }

console.log('INFO  [input#1] Sheet 1');
if (existsSync(join(desk, 'langsam'))) {
  writeFileSync(join(desk, 'pid'), String(process.pid));
  setInterval(() => {}, 1000);
} else {
  setTimeout(() => {
    const xml = readFileSync(new URL(name.replace('.pdf', '.musicxml'), samples), 'utf8');
    const wrong = xml.replace(/(<measure number="1"[\s\S]*?<staff>2<\/staff>)/, (m) => { const at = m.lastIndexOf('<octave>') + 8; return `${m.slice(0, at)}${m[at] - 1}${m.slice(at + 1)}`; })
      .replace(/(<measure number="2"[^>]*>)([\s\S]*?<duration>)2(<[\s\S]*?<type>)eighth([\s\S]*?<backup><duration>)(\d+)/, (_, a, b, c, d, n) => `${a}${b}4${c}quarter${d}${+n + 2}`);
    writeFileSync(join(outDir, 'input.musicxml'), wrong);
  }, 1500);
}
