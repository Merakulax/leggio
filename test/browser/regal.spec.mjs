// Regal: Stücke hineinlegen, umbenennen, in Mappen legen, löschen, zurückholen. Geprüft wird auch, was auf der Platte liegt.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { storedZip } from '../helfer/zip.mjs';
import { expect, sample, test } from './buehne.mjs';

const row = (page, name) => page.locator('#library .row:not(.in-bin)', { hasText: name });
const more = async (page, name, what) => { await row(page, name).getByRole('button', { name: /^Mehr zu/ }).click(); await page.getByRole('button', { name: what }).click(); };
/** Dateien so fallen lassen, wie der Browser es beim Ziehen aus dem Explorer meldet. */
const drop = (page, files) => page.evaluate((list) => {
  const data = new DataTransfer();
  for (const { name, type, bytes } of list) data.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, { type }));
  for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
}, files.map(({ from, name, type, data }) => ({ name, type, bytes: Buffer.from(data || readFileSync(sample(from))).toString('base64') })));

test('PDF hineinziehen: erst die Erklärung, dann liegt sie im Ordner und ist offen', async ({ page, leggio }) => {
  await expect(page.getByText('Noch leer.')).toBeVisible();
  await drop(page, [{ from: 'demo-rondo.pdf', name: 'Für Übermut.pdf', type: 'application/pdf' }]);
  await page.locator('dialog button.lit').click();
  await expect(page.locator('#pieceTitle')).toHaveText('Für Übermut');
  expect(readFileSync(join(leggio.dir, 'Für Übermut.pdf')).equals(readFileSync(sample('demo-rondo.pdf')))).toBe(true);
  await page.locator('#btnClose').click();
  await expect(row(page, 'Für Übermut')).toContainText('nur Bild');
});

test('capella-Datei hineinziehen: Sie bleibt, wie sie ist, und öffnet sich als Notensatz', async ({ page, leggio }) => {
  const notes = [['1/8', 'E5'], ['1/8', 'F5'], ['1/4', 'G5'], ['1/2', 'C6'], ['1/1', 'C5']].map(([base, pitch]) => `<chord><duration base="${base}"/><heads><head pitch="${pitch}"/></heads></chord>`).join('');
  const file = storedZip({ 'score.xml': Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><score xmlns="http://www.capella.de/CapXML/2.0"><layout><staves><staffLayout description="a"/></staves></layout><systems><system><staves><staff layout="a" defaultTime="4/4"><voices><voice><noteObjects>${notes}</noteObjects></voice></voices></staff></staves></system></systems></score>`) });
  await expect(page.getByText('Noch leer.')).toBeVisible();
  await drop(page, [{ name: 'Morgenlied.capx', type: '', data: file }]);
  await page.locator('dialog button.lit').click();
  await expect(page.locator('#pieceTitle')).toHaveText('Morgenlied');
  await expect.poll(() => page.evaluate(() => window.leggio.score?.events.map((e) => e.pitches[0]))).toEqual([64, 65, 67, 72, 60]);
  expect(readFileSync(join(leggio.dir, 'Morgenlied.capx')).equals(Buffer.from(file))).toBe(true);
  await page.locator('#btnClose').click();
  await expect(row(page, 'Morgenlied')).toContainText('Notensatz');
  await expect(row(page, 'Morgenlied').locator('.cover canvas')).toBeVisible(); // Vorschaubild
});

test('PDF öffnet sich auch, wenn der erste Worker stehen bleibt', async ({ page, leggio }) => {
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await page.addInitScript(() => {
    const Real = window.Worker;
    let stuck = false;
    window.Worker = class extends Real {
      constructor(url, opts) { super(url, opts); this.host = String(url).includes('pdfhost.worker'); }
      // Nicht das Vorschaubild, sondern die geöffnete PDF: Ihr erster Auftrag geht verloren
      postMessage(msg, ...rest) { if (this.host && msg.open && !stuck && document.body.classList.contains('loading')) { stuck = window.stuck = true; return; } super.postMessage(msg, ...rest); }
    };
  });
  await page.reload();
  await row(page, 'Rondo').locator('button').first().click();
  await expect(page.locator('#pieceTitle')).toHaveText('Rondo');
  expect(await page.evaluate(() => window.stuck)).toBe(true);
});

test('Umbenennen, in eine Mappe legen, löschen und zurückholen', async ({ page, leggio }) => {
  await leggio.put('demo-minuet.pdf', 'Menuett.pdf');
  await leggio.put('demo-minuet.musicxml', 'Menuett.musicxml');
  await page.reload();
  await expect(row(page, /^Menuett/)).toContainText('mit Noten');
  // Vorschaubild ist wirklich gezeichnet
  await expect.poll(() => page.evaluate(() => {
    const c = document.querySelector('#library .row .cover canvas');
    return c ? new Set(c.getContext('2d').getImageData(0, 0, c.width, c.height).data).size : 0;
  })).toBeGreaterThan(10);

  await more(page, /^Menuett/, 'Umbenennen …');
  await page.getByRole('textbox', { name: 'Neuer Name' }).fill('Menuett für Söhne');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Menuett für Söhne')).toBeVisible();
  expect(readdirSync(leggio.dir).filter((f) => f[0] !== '.').sort()).toEqual(['Menuett für Söhne.musicxml', 'Menuett für Söhne.pdf']);

  await more(page, 'Menuett für Söhne', 'In Mappe legen …');
  await page.getByRole('textbox', { name: 'Neue Mappe' }).fill('Übungen');
  await page.getByRole('button', { name: 'Hineinlegen' }).click();
  await expect(page.locator('#shelfMaps')).toContainText('Übungen');
  const pdf = join(leggio.dir, 'Übungen', 'Menuett für Söhne.pdf');
  expect(existsSync(pdf)).toBe(true);

  await more(page, 'Menuett für Söhne', 'Löschen …');
  await page.getByRole('button', { name: 'Löschen', exact: true }).click();
  await expect(row(page, 'Menuett für Söhne')).toHaveCount(0);
  expect(existsSync(pdf)).toBe(false);
  await page.locator('#btnBin').click();
  await page.getByRole('button', { name: 'Zurück ins Regal' }).click();
  await expect(row(page, 'Menuett für Söhne')).toBeVisible();
  expect(existsSync(pdf)).toBe(true);
});

test('Noten ohne PDF haben ein Vorschaubild: MusicXML, MXL und MIDI', async ({ page, leggio }) => {
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await leggio.put('frei/petzold-menuett-g-dur.mxl', 'Petzold.mxl');
  // Vier Viertel, eine Spur
  const notes = [60, 62, 64, 65].flatMap((n) => [0, 0x90, n, 80, 96, 0x80, n, 0]), end = [0, 0xff, 0x2f, 0];
  writeFileSync(join(leggio.dir, 'Skizze.mid'), Uint8Array.from([...Buffer.from('MThd'), 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, ...Buffer.from('MTrk'), 0, 0, 0, notes.length + end.length, ...notes, ...end]));
  await page.reload();
  for (const name of ['Rondo', 'Petzold', 'Skizze']) {
    await row(page, name).scrollIntoViewIfNeeded();
    // Anteil dunkler Bildpunkte: Es stehen Noten da, und sie laufen nicht zu
    await expect.poll(() => row(page, name).locator('.cover').evaluate((cover) => {
      const c = cover.querySelector('canvas');
      if (!c) return 0;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) dark += d[i] < 200;
      return dark / (d.length / 4);
    }), name).toBeGreaterThan(0.002);
  }
});

test('Suche findet Titel und Mappe', async ({ page, leggio }) => {
  await leggio.put('demo-minuet.pdf', 'Übungen/Menuett.pdf');
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await page.reload();
  await page.locator('#shelfSearch').fill('übung');
  await expect(page.locator('#library .row')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.locator('#pieceTitle')).toHaveText('Menuett');
});

test.describe('nur unter Windows', () => {
  test.skip(process.platform !== 'win32', 'braucht den Explorer und gesperrte Dateien');
  /** PowerShell-Befehl; der Pfad kommt als $env:DATEI hinein. */
  const shell = (command, file) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}`], { env: { ...process.env, DATEI: file } });
    child.said = '';
    child.stdout.on('data', (d) => { child.said += d; });
    child.stderr.on('data', (d) => { child.said += d; });
    return child;
  };

  test('In einem anderen Programm offen: Meldung, und nichts geht verloren', async ({ page, trouble, leggio }) => {
    await leggio.put('demo-minuet.pdf', 'Offen.pdf');
    await leggio.put('demo-minuet.musicxml', 'Offen.musicxml');
    await page.reload();
    const reader = shell("$f = [IO.File]::Open($env:DATEI, 'Open', 'Read', 'Read'); 'offen'; Start-Sleep 60", join(leggio.dir, 'Offen.pdf'));
    await expect.poll(() => reader.said, { timeout: 40_000 }).toContain('offen');
    await more(page, 'Offen', 'Umbenennen …');
    await page.getByRole('textbox', { name: 'Neuer Name' }).fill('Zu');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Die Datei ist gerade gesperrt.')).toBeVisible();
    await expect(row(page, 'Offen')).toContainText('mit Noten');
    expect(readdirSync(leggio.dir).filter((f) => f[0] !== '.').sort()).toEqual(['Offen.musicxml', 'Offen.pdf']);
    reader.kill();
    expect(trouble.splice(0)).toEqual([expect.stringMatching(/^409 .*library\/move$/)]);
  });

  test.describe('im Dokumente-Ordner', () => {
    // Im Temp-Ordner markiert der Explorer nie etwas, unter Dokumente jedes Mal (je sechsmal gemessen)
    test.use({ place: join(homedir(), 'Documents') });

    test('„Im Ordner zeigen“ markiert die Datei im Explorer', async ({ page, leggio }) => {
      await leggio.put('demo-minuet.pdf', 'Übungen/Für Elise, leicht & schön.pdf');
      await page.reload();
      await more(page, 'Für Elise', 'Im Ordner zeigen');
      const file = join(leggio.dir, 'Übungen', 'Für Elise, leicht & schön.pdf');
      const windows = async (then) => {
        const look = shell(`(New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.Document.SelectedItems() | Where-Object { $_.Path -eq $env:DATEI } } | ForEach-Object { ${then} }`, file);
        await new Promise((done) => { look.on('close', done); });
        return look.said;
      };
      await expect.poll(() => windows("'markiert'"), { timeout: 30_000 }).toContain('markiert');
      await windows('$_.Quit()');
    });
  });
});

test('Baut sich das Regal mitten im Klick neu auf, zählt der Klick trotzdem', async ({ page, leggio }) => {
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).getByRole('button', { name: 'Einlesen', exact: true }).hover();
  await page.mouse.down();
  await leggio.put('demo-minuet.pdf', 'Menüett.pdf');
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); }); // liest den Ordner neu
  await page.waitForTimeout(1500);
  await page.mouse.up();
  await expect(page).toHaveURL(/einlesen\.html/);
});
