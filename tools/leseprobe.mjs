/**
 * Leggio – Leseprobe: Liest Leggio die bisherigen Stücke noch genauso, und woran hängt es bei neuen?
 * Aufruf: npm run leseprobe -- [--ordner <ordner>[,<ordner>…]] [--merken] [--stueck <teil des Namens>] [--gruende] [--jobs 4]
 *
 * Jede PDF wird allein gelesen, ohne Audiveris und homr (src/omr/printengine.js). Aufgehoben wird je Takt ein Abdruck seiner
 * Noten und ob Leggio ihn für verstanden hält, dazu die Spielreihenfolge und die Zahl der Zeichen (Bögen, Lautstärke, Pedal …).
 * Ein Takt, der verstanden war und jetzt offen ist oder anders klingt, fällt damit sofort auf. Liegt eine Notendatei gleichen
 * Namens neben der PDF (.mxl, .musicxml, .xml), sagt die Probe auch, welche Lesung zu ihr passt.
 *
 * Der Stand der mitgelieferten Stücke liegt in test/leseprobe.json und wird von `npm test` geprüft. Eigene Ordner bleiben auf dem
 * Rechner, ihr Stand liegt in .leggio/leseprobe.json. `--merken` macht das heutige Ergebnis zum neuen Stand, `--gruende` zählt,
 * warum Takte offen bleiben.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { extractNotes } from '../src/omr/notes.js';
import { pageTexts, readPageGlyphs } from '../src/omr/pdfglyphs.js';
import { barsFromPrint, dropPictures } from '../src/omr/printbars.js';
import { addSigns, readAlone } from '../src/omr/printengine.js';
import { pageFromPrint } from '../src/omr/printstaves.js';
import { printedEndings, printedJumps, signsOf, takePrinted, writeSigns } from '../src/omr/signs.js';
import { extractMxl, parseMusicXML } from '../src/score/musicxml.js';
import { ANALYSIS_WIDTH, loadRenderLibs } from './bench/render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const STAND = join(ROOT, 'test', 'leseprobe.json');
const EIGENER = join(ROOT, '.leggio', 'leseprobe.json');

/** PDF → Seiten wie beim Einlesen im Browser, nur ohne Seitenbild. */
export async function seiten(bytes) {
  const { pdfjs, fonts, wasm } = await loadRenderLibs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: fonts, wasmUrl: wasm, fontExtraProperties: true, isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const out = [];
    for (let num = 1; num <= doc.numPages; num++) {
      const page = await doc.getPage(num), vp = page.getViewport({ scale: ANALYSIS_WIDTH / page.getViewport({ scale: 1 }).width });
      const width = Math.round(vp.width), height = Math.round(vp.height), glyphs = await readPageGlyphs(page, vp, pdfjs.OPS);
      const analysis = pageFromPrint(glyphs, width, height) || { width, height, staves: [], systems: [] };
      barsFromPrint(analysis, glyphs);
      out.push({ num, width, height, glyphs, texts: await pageTexts(page, vp), analysis });
      page.cleanup();
    }
    dropPictures(out.map((p) => p.analysis), out.map((p) => p.glyphs));
    return out;
  } finally { await doc.loadingTask.destroy(); }
}

/** Eine PDF ganz lesen, Zeichen und Reihenfolge eingeschlossen. null: Notenzeilen oder Taktstriche stehen nicht sicher in der PDF. */
export async function lies(bytes) {
  const pages = await seiten(bytes), glyphs = pages.map((p) => p.glyphs);
  const read = pages.every((p) => p.analysis.systems.every((s) => s.exact)) ? readAlone(pages.map((p) => p.analysis), glyphs, { texts: pages.map((p) => p.texts) }) : null;
  if (!read) return null;
  let xml = addSigns(read.xml, read.extracted, pages, read.placed);
  const signs = signsOf(parseMusicXML(xml));
  if (takePrinted(signs, printedJumps(pages, read.placed), printedEndings(pages, read.placed))) xml = writeSigns(xml, signs);
  return { ...read, xml, pages };
}

const abdruck = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};
const rund = (x) => Math.round(x * 1000) / 1000;

/** Je Takt ein Abdruck: Länge, dann alle Töne mit Zeile, Einsatz, Dauer und Vorschlag. Stimmen und Pausen zählen nicht. */
export function takte(xml) {
  return extractNotes(xml).measures.map((m) => abdruck(JSON.stringify([rund(m.lenBeats), ...[...new Set(m.notes.filter((n) => !n.rest).map((n) => [n.staff, rund(n.onset), n.midi, n.step, n.grace ? 'v' : rund(n.dur)].join(' ')))].sort()])));
}

/** Folge von Takten kurz: [0,1,2,0,1,3] → „1-3 1-2 4“ (gezählt ab 1, nicht die gedruckten Nummern). */
export function kurz(folge) {
  const out = [];
  for (let i = 0; i < folge.length;) {
    let k = i;
    while (k + 1 < folge.length && folge[k + 1] === folge[k] + 1) k++;
    out.push(k > i ? `${folge[i] + 1}-${folge[k] + 1}` : `${folge[i] + 1}`);
    i = k + 1;
  }
  return out.join(' ');
}
const lang = (text) => new Set((text || '').split(' ').filter(Boolean).flatMap((t) => { const [a, b = a] = t.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i - 1); }));

const ZEICHEN = { tied: 'type="start"', slur: 'type="start"', tuplet: 'type="start"', staccato: '', accent: '', tenuto: '', 'strong-accent': '', staccatissimo: '', 'detached-legato': '', fermata: '', arpeggiate: '', tremolo: '', 'trill-mark': '', turn: '', 'inverted-turn': '', mordent: '', 'inverted-mordent': '', dynamics: '', wedge: 'type="stop"', pedal: 'type="start"', 'octave-shift': 'type="stop"', words: '', metronome: '', clef: '', key: '', time: '' };
/** Wie oft jedes Zeichen vorkommt; ein Bogen oder eine Gabel zählt einmal. */
export function zeichen(xml) {
  const out = {};
  for (const [name, wie] of Object.entries(ZEICHEN)) {
    const n = (xml.match(new RegExp(`<${name}(?=[\\s/>])[^>]*>`, 'g')) || []).filter((t) => t.includes(wie)).length;
    if (n) out[name] = n;
  }
  return out;
}

/** Was von einem Stück aufgehoben wird. */
export function gelesen({ xml, covered }) {
  return { takte: takte(xml), offen: kurz(covered.flatMap((c, i) => (c ? [] : [i]))), ablauf: kurz(parseMusicXML(xml).performanceMeasures.map((m) => m.measureIndex)), zeichen: zeichen(xml) };
}

/**
 * Zwei Stände eines Stücks vergleichen.
 * @param {string[]} [vorlage]  Abdrücke der Notendatei neben der PDF, wenn sie gleich viele Takte hat
 * @returns {{schlechter:string[], anders:string[], besser:string[]}} je Eintrag eine Zeile
 */
export function vergleiche(alt, neu, vorlage) {
  const schlechter = [], anders = [], besser = [];
  if (alt.fehler || neu.fehler) {
    if (alt.fehler !== neu.fehler) (neu.fehler ? schlechter : besser).push(neu.fehler ? `nicht mehr lesbar: ${neu.fehler}` : 'wieder lesbar');
    return { schlechter, anders, besser };
  }
  if (alt.takte.length !== neu.takte.length) anders.push(`${neu.takte.length} statt ${alt.takte.length} Takte`);
  else {
    const war = lang(alt.offen), ist = lang(neu.offen), wo = (f) => neu.takte.flatMap((t, i) => (f(i, t !== alt.takte[i]) ? [i] : []));
    const zu = wo((i) => ist.has(i) && !war.has(i)), auf = wo((i) => !ist.has(i) && war.has(i)), neuEr = wo((i, d) => d && ist.has(i) === war.has(i) && !ist.has(i));
    if (zu.length) schlechter.push(`jetzt offen: Takt ${kurz(zu)}`);
    if (auf.length) besser.push(`jetzt verstanden: Takt ${kurz(auf)}`);
    const passt = (i) => vorlage?.length === neu.takte.length && vorlage[i] === neu.takte[i];
    const gut = neuEr.filter(passt), rest = neuEr.filter((i) => !passt(i));
    if (gut.length) anders.push(`andere Noten in Takt ${kurz(gut)}, jetzt wie in der Notendatei`);
    if (rest.length) anders.push(`andere Noten in Takt ${kurz(rest)}`);
  }
  if (alt.ablauf !== neu.ablauf) anders.push(`Ablauf ${neu.ablauf}, vorher ${alt.ablauf}`);
  const z = [...new Set([...Object.keys(alt.zeichen), ...Object.keys(neu.zeichen)])].filter((k) => alt.zeichen[k] !== neu.zeichen[k]).map((k) => `${k} ${neu.zeichen[k] || 0} statt ${alt.zeichen[k] || 0}`);
  if (z.length) anders.push(`Zeichen: ${z.join(', ')}`);
  return { schlechter, anders, besser };
}

/** Warum ein Takt offen ist: was die Lesung meldet, sonst die Zeichen, die niemand erklärt. */
function gruende({ covered, reads, left }) {
  return covered.flatMap((c, i) => {
    if (c) return [];
    const p = [...(reads[i]?.problems || []), reads[i]?.doubt].filter(Boolean), g = [...new Set(left[i].map((x) => x.type))].sort();
    return [[i, p.length ? p.join('+') : g.length ? `übrig: ${g.join('+')}` : 'keine Lesung']];
  });
}

/** PDFs eines Ordners samt Unterordnern: Name → Pfad. */
export function pdfs(ordner) {
  return new Map(readdirSync(ordner, { recursive: true }).map((f) => f.replaceAll('\\', '/')).filter((f) => /\.pdf$/i.test(f) && !/(^|\/)\./.test(f)).sort().map((f) => [`${basename(resolve(ordner))}/${f}`, join(ordner, f)]));
}

async function daneben(pfad) {
  for (const e of ['.mxl', '.musicxml', '.xml']) {
    const f = pfad.replace(/\.pdf$/i, e);
    if (!existsSync(f)) continue;
    const bytes = new Uint8Array(readFileSync(f));
    try { return takte(e === '.mxl' ? await extractMxl(bytes) : new TextDecoder().decode(bytes)); } catch { return null; }
  }
  return null;
}

/** Ein Stück prüfen. */
export async function pruefe({ name, pfad }) {
  try {
    const r = await lies(readFileSync(pfad));
    if (!r) return { name, lesen: { fehler: 'braucht ein Leseprogramm (Scan oder ungewohnte Notenzeilen)' } };
    return { name, lesen: gelesen(r), gruende: gruende(r), vorlage: await daneben(pfad) };
  } catch (e) { return { name, lesen: { fehler: e.message } }; }
}

/** Viele Stücke zugleich, auf mehrere Kerne verteilt. */
export async function pruefeAlle(stuecke, jobs = 4) {
  const rest = [...stuecke], fertig = new Map();
  await Promise.all(Array.from({ length: Math.min(jobs, rest.length) }, () => new Promise((ja, nein) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { leseprobe: true } });
    const weiter = () => { const s = rest.shift(); if (s) w.postMessage(s); else w.terminate().then(ja, nein); };
    w.on('message', (r) => { fertig.set(r.name, r); weiter(); });
    w.once('error', nein);
    weiter();
  })));
  return new Map(stuecke.map(({ name }) => [name, fertig.get(name)]));
}

/** Die mitgelieferten Stücke. */
export const demos = () => [...pdfs(join(ROOT, 'samples'))].map(([name, pfad]) => ({ name, pfad }));

const lade = (pfad) => (existsSync(pfad) ? JSON.parse(readFileSync(pfad, 'utf8')) : { stuecke: {} });
/** Je Stück eine Zeile, damit git zeigt, welches sich geändert hat. Die Abdrücke stehen als ein Text, durch Leerzeichen getrennt. */
const text = (stand) => `{\n${stand.ordner ? `"ordner": ${JSON.stringify(stand.ordner)},\n` : ''}"stuecke": {\n${Object.entries(stand.stuecke).map(([n, s]) => `${JSON.stringify(n)}: ${JSON.stringify(s.takte ? { ...s, takte: s.takte.join(' ') } : s)}`).join(',\n')}\n}\n}\n`;
/** Aufgehobener Stand: Name → Lesung. */
export const stand = (pfad = STAND) => Object.fromEntries(Object.entries(lade(pfad).stuecke).map(([n, s]) => [n, s.takte === undefined ? s : { ...s, takte: s.takte.split(' ') }]));

if (!isMainThread && workerData?.leseprobe) parentPort.on('message', async (s) => parentPort.postMessage(await pruefe(s)));
else if (isMainThread && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; }, t0 = performance.now();
  const ordner = arg('ordner') ? arg('ordner').split(',').map((o) => resolve(o)) : lade(EIGENER).ordner || [];
  const halt = (warum) => { console.error(warum); process.exit(2); };
  if (new Set(['samples', ...ordner.map((o) => basename(o))]).size <= ordner.length) halt('Zwei Ordner heißen gleich, ihre Stücke wären nicht zu unterscheiden.');
  const nur = arg('stueck'), will = (s) => !nur || s.name.toLowerCase().includes(nur.toLowerCase());
  const eigene = ordner.flatMap((o) => (existsSync(o) ? [...pdfs(o)] : halt(`Ordner nicht gefunden: ${o}`))).map(([name, pfad]) => ({ name, pfad })).filter(will);
  const mit = demos().filter(will), fertig = await pruefeAlle([...mit, ...eigene], Math.max(1, +arg('jobs', 4)));

  const vorher = { ...stand(), ...stand(EIGENER) }, summe = { takte: 0, offen: 0, gleich: 0, verglichen: 0 }, warum = new Map();
  let schlecht = 0, neu = 0;
  for (const [name, s] of fertig) {
    const v = vorher[name], zeilen = [];
    if (s.lesen.takte) {
      const offen = lang(s.lesen.offen).size;
      summe.takte += s.lesen.takte.length; summe.offen += offen;
      if (s.vorlage?.length === s.lesen.takte.length) { summe.verglichen += s.vorlage.length; summe.gleich += s.lesen.takte.filter((t, i) => t === s.vorlage[i]).length; }
      if (!v || nur) zeilen.push(`${v ? '' : 'neu, '}${s.lesen.takte.length} Takte, ${offen ? `offen: Takt ${s.lesen.offen}` : 'alle verstanden'}`);
      for (const [mi, g] of s.gruende) warum.set(g, [...(warum.get(g) || []), `${name} ${mi + 1}`]);
    } else if (!v) zeilen.push(`neu, ${s.lesen.fehler}`);
    if (!v) neu++;
    else {
      const u = vergleiche(v, s.lesen, s.vorlage);
      if (u.schlechter.length + u.anders.length) schlecht++;
      zeilen.push(...u.schlechter.map((x) => `SCHLECHTER, ${x}`), ...u.anders, ...u.besser);
    }
    if (zeilen.length) console.log(`${name}: ${zeilen.join('; ')}`);
  }
  console.log(`\n${fertig.size} Stücke, ${summe.takte} Takte, davon ${summe.offen} offen; ${neu} Stücke neu, ${schlecht ? `${schlecht} anders als beim letzten Stand` : 'alle bekannten wie beim letzten Stand'}`);
  if (summe.verglichen) console.log(`Notendatei daneben: ${summe.gleich} von ${summe.verglichen} Takten gleich (auch die Notendatei kann vom Druck abweichen)`);
  if (process.argv.includes('--gruende')) for (const [g, wo] of [...warum].sort((a, b) => b[1].length - a[1].length)) console.log(`${String(wo.length).padStart(5)}  ${g}: ${wo.slice(0, 6).join(', ')}${wo.length > 6 ? ' …' : ''}`);
  if (process.argv.includes('--merken')) {
    const teil = (alt, neue) => ({ ...(nur ? alt : {}), ...Object.fromEntries(neue.map(({ name }) => [name, fertig.get(name).lesen])) });
    if (mit.length) writeFileSync(STAND, text({ stuecke: teil(stand(), mit) }));
    if (eigene.length) { mkdirSync(dirname(EIGENER), { recursive: true }); writeFileSync(EIGENER, text({ ordner, stuecke: teil(stand(EIGENER), eigene) })); }
    console.log('Gemerkt.');
  } else if (schlecht) { console.log('Ist das gewollt, wird es mit --merken zum neuen Stand.'); process.exitCode = 1; }
  console.log(`${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
