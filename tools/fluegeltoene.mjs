/**
 * Leggio – Einzeltöne für eval-klang.mjs und eval-schwer.mjs aus dem Flügel, der in Leggio klingt (vendor/salamander).
 * Aufruf: node tools/fluegeltoene.mjs <ordner>   → <ordner>/fluegel.wav und toene.json; braucht ffmpeg.
 * Aufgenommen ist jeder dritte Halbton in einer Lautstärke, die übrigen entstehen durch schnelleres oder langsameres Abspielen.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 44100, LANG = 3 * SR, RAND = 1000; // Rand: Stille vor und nach jedem Ton
const quelle = fileURLToPath(new URL('../vendor/salamander/', import.meta.url));
const ziel = process.argv[2] && resolve(process.argv[2]);
if (!ziel) throw new Error('Ordner fehlt: node tools/fluegeltoene.mjs <ordner>');
mkdirSync(ziel, { recursive: true });

const da = readdirSync(quelle).filter((f) => /^\d+\.ogg$/.test(f)).map((f) => parseInt(f, 10));
const roh = new Map(da.map((p) => {
  const b = execFileSync('ffmpeg', ['-v', 'error', '-i', join(quelle, `${p}.ogg`), '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], { maxBuffer: 1 << 28 });
  return [p, new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1)))];
}));

const teile = [], toene = [];
let n = 0;
for (let p = 21; p <= 108; p++) {
  const nah = da.reduce((a, b) => (Math.abs(b - p) < Math.abs(a - p) ? b : a));
  const x = roh.get(nah), k = 2 ** ((p - nah) / 12);
  const len = Math.min(Math.floor((x.length - 1) / k), LANG);
  const y = new Int16Array(len + 2 * RAND);
  for (let i = 0; i < len; i++) { const u = i * k, j = Math.floor(u); y[i + RAND] = x[j] + (x[j + 1] - x[j]) * (u - j); }
  const spitze = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const an = y.findIndex((v) => Math.abs(v) >= spitze * 0.05);
  teile.push(y);
  toene.push({ p, t: (n + an) / SR, e: (n + RAND + len) / SR });
  n += y.length;
}
const kopf = Buffer.alloc(44);
kopf.write('RIFF', 0); kopf.writeUInt32LE(36 + n * 2, 4); kopf.write('WAVEfmt ', 8); kopf.writeUInt32LE(16, 16);
kopf.writeUInt16LE(1, 20); kopf.writeUInt16LE(1, 22); kopf.writeUInt32LE(SR, 24); kopf.writeUInt32LE(SR * 2, 28);
kopf.writeUInt16LE(2, 32); kopf.writeUInt16LE(16, 34); kopf.write('data', 36); kopf.writeUInt32LE(n * 2, 40);
const wav = join(ziel, 'fluegel.wav');
writeFileSync(wav, Buffer.concat([kopf, ...teile.map((y) => Buffer.from(y.buffer))]));
writeFileSync(join(ziel, 'toene.json'), JSON.stringify([{ wav, toene }]));
console.log(`${toene.length} Töne, ${(n / SR).toFixed(0)} s → ${ziel}`);
