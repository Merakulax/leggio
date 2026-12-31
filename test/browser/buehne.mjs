/**
 * Bühne für die Browser-Tests: je Test ein eigener Leggio-Server mit eigenem Noten-Ordner und nachgestelltem Audiveris.
 * Der Ordner heißt absichtlich mit Umlaut und Leerzeichen, wie es unter Windows oft ist.
 * Jeder Test scheitert auch dann, wenn die Seite unterwegs einen Fehler in die Konsole schreibt.
 */
import { spawn } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect } from '@playwright/test';

export { expect };
export const root = fileURLToPath(new URL('../..', import.meta.url));
export const sample = (name) => join(root, 'samples', name);

const freePort = () => new Promise((done, fail) => {
  const s = createServer().on('error', fail).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

/** Startprogramm für die Attrappe; unter Windows eine .cmd, damit auch der Weg über cmd.exe geprüft ist. */
async function fakeAudiveris(dir) {
  const script = fileURLToPath(new URL('audiveris-attrappe.mjs', import.meta.url));
  const win = process.platform === 'win32', file = join(dir, win ? 'audiveris.cmd' : 'audiveris');
  await writeFile(file, win ? `@echo off\r\nchcp 65001 >nul\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  await chmod(file, 0o755);
  return file;
}

/** „Noten einlesen“ fragt, ob neben der PDF schon Noten liegen; meist nicht. */
const MAY_MISS = /\/api\/library\/file\?path=[^&]*\.musicxml$/;

export const test = base.extend({
  /** Wo der Ordner des Tests entsteht */
  place: [tmpdir(), { option: true }],
  /** Für ein zweites Fenster als Tablet: Der Rechner tut, als wäre er in einem Heimnetz */
  homeNet: [false, { option: true }],
  /** { url, dir (Noten-Ordner), desk (Merkzettel für die Attrappe), put(sample, name) } */
  leggio: async ({ place, homeNet }, use, info) => {
    const home = await mkdtemp(join(place, 'Sören Müller ')), dir = join(home, 'Documents', 'Leggio'), desk = join(home, 'attrappe');
    await mkdir(dir, { recursive: true });
    await mkdir(desk);
    const port = await freePort();
    const server = spawn(process.execPath, [...(homeNet ? ['--import', new URL('heimnetz.mjs', import.meta.url).href] : []), join(root, 'tools', 'serve.mjs'), String(port)], {
      env: { ...process.env, HOME: home, USERPROFILE: home, LEGGIO_CONFIG_DIR: join(home, 'config'), AUDIVERIS: await fakeAudiveris(home), LEGGIO_ATTRAPPE: desk, HOMR: '', ANTHROPIC_API_KEY: '' },
    });
    let said = '';
    await new Promise((done, fail) => {
      const hear = (d) => { said += d; if (said.includes('Leggio läuft')) done(); };
      server.stdout.on('data', hear); server.stderr.on('data', hear);
      server.on('exit', (code) => fail(new Error(`Server endete mit ${code}: ${said}`)));
    });
    await use({ url: `http://localhost:${port}/`, dir, desk, put: (from, name = from) => mkdir(join(dir, name, '..'), { recursive: true }).then(() => cp(sample(from), join(dir, name))) });
    server.removeAllListeners('exit');
    const gone = new Promise((done) => { server.on('exit', done); });
    server.kill();
    await gone;
    if (info.status !== info.expectedStatus) console.log(`Server: ${said}`);
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  },
  /** Alles, was schiefging, ohne dass man es sieht. Erwartetes nimmt ein Test mit splice heraus */
  trouble: async ({ context }, use) => {
    const list = [], left = [], cut = [];
    // Wer weiterklickt, während noch etwas lädt, bricht es ab; Firefox meldet das als Fehler. Ohne Seitenwechsel ist es einer
    const ABORTED = /NetworkError when attempting to fetch|error loading dynamically imported module|Failed to fetch|PDF-Worker startet nicht|Takt-Suche im Hintergrund abgebrochen|downloadable font: download failed.*status=2152398850/; // Zahl: NS_BINDING_ABORTED, eine fehlende Schrift hat eine andere
    const watch = (page) => page.on('framenavigated', () => left.push(Date.now()));
    context.pages().forEach(watch);
    context.on('page', watch);
    const note = (text, shown) => { if (ABORTED.test(text)) cut.push({ at: Date.now(), text }); else list.push(shown); };
    context.on('console', (m) => {
      if (!['error', 'warning'].includes(m.type()) || /^Failed to load resource/.test(m.text())) return;
      note(m.text(), `${m.type()}: ${m.text()}`);
    });
    context.on('weberror', (e) => {
      const text = String(e.error().stack || e.error());
      if (/^downloadable font/.test(text)) note(text, `Absturz: ${text}`); else list.push(`Absturz: ${text}`);
    });
    context.on('response', (r) => { if (r.status() >= 400 && !MAY_MISS.test(r.url())) list.push(`${r.status()} ${r.url()}`); });
    list.aborted = () => cut.filter((c) => !left.some((t) => Math.abs(t - c.at) < 1500)).map((c) => c.text);
    await use(list);
  },
  page: async ({ page, trouble, leggio }, use) => {
    await page.goto(leggio.url);
    await use(page);
    expect([...trouble, ...trouble.aborted()], 'Fehler in der Konsole der Seite').toEqual([]); // jetzt, denn das Schließen bricht Laufendes ab
  },
});
