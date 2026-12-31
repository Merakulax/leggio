// Vorlagen für die Formerkennung erzeugen: Umrisse freier Notenschriften → src/omr/glyphshapes.data.js
//
//   node tools/zeichenformen.mjs <Ordner mit .otf-Dateien…>
//
// Nur Schriften unter der SIL Open Font License dürfen hier hinein (siehe FREE). Sie stehen in den Repositorien
//   musescore/MuseScore, Ordner fonts/ (Bravura, Leland, Petaluma, Gootville, MuseJazz, Finale Maestro, Finale Broadway)
//   in LilyPond, Ordner share/lilypond/*/fonts/otf (Emmentaler, wahlweise GPL oder OFL, siehe LICENSE dort), in OpenLilyPondFonts
//   (Improviso, Paganini, Profondo, Beethoven, Haydn, Ross, Scorlatti, Sebastiano, LV GoldenAge) und in fkretlow/sebastian.
//   Nicht: MScore, Cadence und LilyJAZZ, sie stehen nur unter der GPL.
// Gespeichert werden keine Umrisse, sondern Raster von 12 × 12 Feldern mit vier Stufen Deckung.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openFont } from '../src/omr/fontoutline.js';
import { boundsOf, flatten, GRID, likeness, prepared, rasterize } from '../src/omr/glyphshape.js';
import { lilyKind } from '../src/omr/lilypond.js';

const FREE = ['Bravura', 'Leland', 'Petaluma', 'Gootville', 'MuseJazz', 'FinaleMaestro', 'FinaleBroadway', 'emmentaler-11', 'emmentaler-20', 'emmentaler-26',
  'improviso-20', 'Sebastian', 'paganini-20', 'profondo-20', 'beethoven-20', 'haydn-20', 'ross-20', 'scorlatti-20', 'sebastiano-20', 'lv-goldenage-20'];

/** Kennung → Nummern in SMuFL. 'other:…' sind Zeichen, die Leggio nicht deutet, die aber einem bekannten ähnlich sehen. */
const KINDS = {
  head: [0xe0a4, 0xf4be], half: [0xe0a3, 0xf4bd], whole: [0xe0a2, 0xf4bc], cross: [0xe0a9], slash: [0xe100, 0xe101],
  flat: [0xe260], natural: [0xe261], sharp: [0xe262], dsharp: [0xe263], dflat: [0xe264],
  G: [0xe050, 0xe07a], 'G-8': [0xe052], 'G+8': [0xe053], F: [0xe062, 0xe07c], 'F-8': [0xe064], 'F+8': [0xe065], C: [0xe05c, 0xe07b],
  'rest:whole': [0xe4e3], 'rest:half': [0xe4e4], 'rest:quarter': [0xe4e5], 'rest:eighth': [0xe4e6], 'rest:16th': [0xe4e7], 'rest:32nd': [0xe4e8], 'rest:64th': [0xe4e9],
  'flag:1': [0xe240, 0xe241], 'flag:2': [0xe242, 0xe243], 'flag:3': [0xe244, 0xe245], dot: [0xe1e7],
  ...Object.fromEntries(Array.from({ length: 10 }, (_, d) => [`time:${d}`, [0xe080 + d]])), 'time:common': [0xe08a], 'time:cut': [0xe08b],
  ...Object.fromEntries(Array.from({ length: 10 }, (_, d) => [`digit:${d}`, [0xe880 + d]])),
  'fermata:1': [0xe4c0], 'fermata:-1': [0xe4c1], accent: [0xe4a0], 'strong-accent': [0xe4ac, 0xe4ad], segno: [0xe047], coda: [0xe048], 'arpeggio:1': [0xeaa9], 'barrepeat:1': [0xe500],
  'dynamic:p': [0xe520], 'dynamic:m': [0xe521], 'dynamic:f': [0xe522], 'dynamic:r': [0xe523], 'dynamic:s': [0xe524], 'dynamic:z': [0xe525],
  'dynamic:mp': [0xe52c], 'dynamic:mf': [0xe52d], 'dynamic:pp': [0xe52b], 'dynamic:ff': [0xe52f], 'dynamic:sf': [0xe536],
  'ottava:1': [0xe511, 0xe512], 'ottava:-1': [0xe51c], 'ottava:2': [0xe514, 0xe515],
  'sign:trill': [0xe566], 'sign:turn': [0xe567], 'sign:mordent': [0xe56c, 0xe56d], 'sign:pedal': [0xe650], 'sign:pedal-up': [0xe655], 'sign:tenuto': [0xe4a4], 'sign:staccatissimo': [0xe4a6, 0xe4a7],
  'sign:brace': [0xe000], 'sign:caesura': [0xe4d1], 'sign:breath': [0xe4ce], 'sign:paren': [0xe26a, 0xe26b], 'sign:bow': [0xe610, 0xe612], 'sign:harmonic': [0xe614], 'sign:tremolo': [0xe220, 0xe221, 0xe222],
  'sign:note': [0xe1d3, 0xe1d5, 0xe1d7, 0xe1d8], 'other:quartertone': [0xe280, 0xe282, 0xe283], 'other:percussion-clef': [0xe069], 'other:breve': [0xe0a0], 'other:notehead': [0xe0db, 0xe0dd, 0xe0be, 0xe0b3], 'other:breve-rest': [0xe4e2], 'other:rest-128th': [0xe4ea], 'other:flag-64th': [0xe246, 0xe247],
};
const SAME = 0.86; // so ähnliche Vorlagen derselben Art stehen nur einmal da

const files = [];
for (const dir of process.argv.slice(2)) for (const f of await readdir(dir, { recursive: true })) if (FREE.includes(f.split('/').pop().replace(/\.otf$/, '')) && f.endsWith('.otf')) if (!files.some((o) => o.split('/').pop() === f.split('/').pop())) files.push(join(dir, f));
if (!files.length) { console.error('Aufruf: node tools/zeichenformen.mjs <Ordner mit .otf-Dateien…>'); process.exit(1); }
const order = (f) => FREE.indexOf(f.split('/').pop().replace(/\.otf$/, ''));
files.sort((a, b) => order(a) - order(b));

const shapes = new Map(Object.keys(KINDS).map((k) => [k, []]));
for (const file of files) {
  const data = new Uint8Array(await readFile(file)), font = openFont(data), v = new DataView(data.buffer, data.byteOffset);
  const table = (tag) => { for (let i = 0; i < v.getUint16(4); i++) { const o = 12 + 16 * i; if (String.fromCharCode(...data.slice(o, o + 4)) === tag) return v.getUint32(o + 8); } return 0; };
  const em = v.getUint16(table('head') + 18), metrics = v.getUint16(table('hhea') + 34);
  const advance = (g) => v.getUint16(table('hmtx') + 4 * Math.min(g, metrics - 1)) / em;
  const named = Array.from({ length: v.getUint16(table('maxp') + 4) }, (_, g) => [font.nameOf(g), g]);
  const list = named.some(([n]) => n === 'noteheads.s2') // Bei LilyPond gelten die Namen: Die Codes ab U+E000 sind dort nur durchgezählt, nicht nach SMuFL
    ? named.filter(([n]) => !/^flags.*(straight|flat)/.test(n)).map(([n, g]) => [lilyKind(n)?.replace(/^finger.*/, ''), g, n]).filter(([k]) => shapes.has(k))
    : Object.entries(KINDS).flatMap(([k, codes]) => codes.map((c) => [k, font.chars.get(c)])).filter(([, g]) => g);
  let kept = 0;
  for (const [kind, gid] of list) {
    const rings = flatten(font.outline(gid) || [], [4, 0, 0, 4, 0, 0]); // die Schrifthöhe ist vier Zwischenräume
    if (!rings.length) continue;
    const box = boundsOf(rings), w = box[2] - box[0], h = box[3] - box[1];
    if (!(w > 0.05 && h > 0.05)) continue;
    const cells = rasterize(rings, box).map((c) => Math.round(c * 3) / 3);
    if (kind === 'sign:brace' && cells.every((c) => c > 0.6)) continue; // manche Schriften haben dort nur ein Rechteck als Platzhalter
    const dy = /^time:\d/.test(kind) ? h / 2 : -box[1]; // LilyPond stellt Ziffern auf die Linie, SMuFL setzt ihre Mitte darauf
    const shape = { w, h, dx: -box[0], dy, adv: 4 * advance(gid), ...prepared(cells) };
    // Der Bezugspunkt zählt mit: Wo er die Tonhöhe trägt, muss er sich aus der vorhandenen Vorlage genau ergeben, sonst ungefähr
    const tight = /^(head|half|whole|cross|flat|natural|sharp|d(sharp|flat)|[GFC]([-+]8)?|rest:(whole|half))$/.test(kind), near = tight ? 0.06 : 0.3;
    const alike = (o) => Math.abs(Math.log(o.w / w)) < 0.2 && Math.abs(Math.log(o.h / h)) < 0.2 && Math.abs((o.dy * h) / o.h - shape.dy) < near && Math.abs((o.dx * w) / o.w - shape.dx) < Math.max(near, 0.15);
    if (shapes.get(kind).some((o) => alike(o) && likeness(o, shape) > SAME)) continue;
    shapes.get(kind).push(shape); kept++;
  }
  console.log(file.split('/').pop().padEnd(24), `${list.length} Zeichen, ${kept} neue Formen`);
}

const pack = ({ w, h, dx, dy, adv, cells }) => {
  const b = Buffer.alloc(10 + (GRID * GRID) / 4);
  [w, h, dx, dy, adv].forEach((n, i) => b.writeInt16BE(Math.round(n * 100), 2 * i));
  cells.forEach((c, i) => { b[10 + (i >> 2)] |= Math.round(c * 3) << (2 * (i & 3)); });
  return b.toString('base64').replace(/=+$/, '');
};
const text = `/**
 * Leggio – Formen von Notenzeichen für glyphshape.js. Erzeugt von tools/zeichenformen.mjs, nicht von Hand ändern.
 *
 * Abgeleitet aus freien Notenschriften unter der SIL Open Font License 1.1 (https://openfontlicense.org):
 *   Bravura und Petaluma © Steinberg Media Technologies; Leland © MuseScore; MuseJazz © Torsten Hämmerle, Abraham Lee; Gootville © Grzegorz Pruchniakowski,
 *   nach Gonville © Simon Tatham; Finale Maestro und Finale Broadway © MakeMusic; Emmentaler © Han-Wen Nienhuys, Jan Nieuwenhuizen u. a. (LilyPond);
 *   Improviso, Paganini, Profondo, Beethoven, Haydn, Ross, Scorlatti, Sebastiano und LV GoldenAge © 2014–2015 Abraham Lee; Sebastian © 2021 Florian Kretlow, Ben Byram-Wigfield.
 * Als Ableitung steht diese Datei selbst unter der OFL 1.1 (Wortlaut: vendor/fonts/LICENSE-noto-music.txt). Die Namen der Schriften sind
 * teils vorbehalten; hier steht keine Schrift, nur Raster von ${GRID} × ${GRID} Feldern.
 *
 * Je Eintrag: Kennung, dann durch Leerzeichen getrennt je Form in Base64 Breite, Höhe, Bezugspunkt (x, y ab linker unterer
 * Ecke) und Vorschub in Hundertsteln eines Zwischenraums (je 16 Bit), danach die Deckung der Felder von unten (je 2 Bit).
 */
export const SHAPES = [
${[...shapes].filter(([, l]) => l.length).map(([k, l]) => `  ['${k}', '${l.map(pack).join(' ')}'],`).join('\n')}
];
`;
await writeFile(new URL('../src/omr/glyphshapes.data.js', import.meta.url), text);
if (process.env.ARTEN) console.log([...shapes].map(([k, l]) => `${k} ${l.length}`).join(', '));
console.log(`${[...shapes.values()].flat().length} Formen, ${(text.length / 1024).toFixed(1)} kB`);
