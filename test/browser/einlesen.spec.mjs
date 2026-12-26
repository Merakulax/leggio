// Noten einlesen: von der PDF im Regal bis zum gespielten Stück, Takt-Editor, Einlesen nebenbei. Audiveris ist nachgestellt.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, sample, test } from './buehne.mjs';

const main = (page) => page.locator('#btnMain');
const studio = (page, fn, arg) => page.evaluate(fn, arg);
/** Das Menüett steht vollständig in der PDF; Audiveris liest nur mit, wenn man es verlangt. */
async function useAudiveris(page) {
  await page.locator('#swSum').click();
  await page.getByLabel('Wer liest die Noten?').selectOption('audiveris');
  await page.locator('section[data-side="switches"] [data-shut]').click();
}
/** „Noten einlesen“ aus dem Regal öffnen und erkennen lassen, bis Schritt 3. Das Menüett liest Leggio direkt aus der PDF, das Rondo ist ein Scan. */
async function recognize(page, leggio, { from = 'demo-minuet.pdf', name = 'Menüett' } = {}) {
  await leggio.put(from, `${name}.pdf`);
  await page.reload();
  await page.locator('#library .row', { hasText: name }).getByRole('button', { name: 'Einlesen', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-step', '2', { timeout: 20_000 });
  await expect(main(page)).toBeEnabled();
  await main(page).click();
  await expect.poll(() => studio(page, () => leggioWerkstatt.placed?.length || 0), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.locator('#run')).toBeHidden();
  if (await page.locator('body').getAttribute('data-step') === '2') await main(page).click();
  await expect(page.locator('body')).toHaveAttribute('data-step', '3');
}

test('Von der PDF bis zum Spielen', async ({ page, leggio }) => {
  await recognize(page, leggio);
  expect(await studio(page, () => [leggioWerkstatt.source, leggioWerkstatt.issues.length])).toEqual(['pdf', 0]);
  // Haupttaste drücken, bis nichts mehr zu tun ist
  for (let i = 0; i < 12 && await page.locator('body').getAttribute('data-step') === '3'; i++) {
    const open = await studio(page, () => leggioWerkstatt.issues.filter((x) => x.state === 'open').length);
    await main(page).click();
    if (open) await page.locator('[data-edit="ok"]').click().catch(() => {});
  }
  await expect(page.locator('body')).toHaveAttribute('data-step', '4');
  await page.locator('#orderAsk [data-sk="confirm"]').click().catch(() => {});
  await main(page).click();
  await expect(page).toHaveURL(/index\.html/);
  await expect(page.locator('body')).toHaveClass(/has-score/, { timeout: 20_000 });
  expect(readFileSync(join(leggio.dir, 'Menüett.musicxml'), 'utf8')).toContain('<score-partwise');
  await page.keyboard.press('Enter');
  await expect.poll(() => studio(page, () => leggio.state?.measureIndex ?? 0), { timeout: 20_000 }).toBeGreaterThan(0);
});

test('Takt-Editor: Note ändern, anhören, rückgängig, übernehmen', async ({ page, leggio }) => {
  await recognize(page, leggio, { from: 'demo-rondo.pdf', name: 'Rondo' });
  const pitches = (measure) => studio(page, (n) => leggioWerkstatt.extracted.measures[n - 1].notes.map((x) => `${x.midi}:${x.dur}`).join(' '), measure);
  const editor = page.locator('#dlgEdit'), tool = (name) => editor.getByRole('button', { name, exact: true });
  const right = await studio(page, async (path) => {
    const { extractNotes } = await import('/src/omr/notes.js');
    return extractNotes(await (await fetch(path)).text()).measures.slice(0, 2).map((m) => m.notes.map((x) => `${x.midi}:${x.dur}`).join(' '));
  }, '/samples/demo-rondo.musicxml');
  expect(await pitches(1)).not.toBe(right[0]);

  /** Kopf anklicken: der wievielte von links, bei gleicher Lage der obere zuerst. Das Bild fängt den Klick, nicht der Kopf. */
  const click = async (nth) => {
    const heads = await page.locator('#edPage ellipse').evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => [r.x + r.width / 2, r.y + r.height / 2]).sort((a, b) => (Math.abs(a[0] - b[0]) > 20 ? a[0] - b[0] : a[1] - b[1])));
    await page.mouse.click(...heads[nth]);
  };

  // Takt 1: Der erste Basston liegt eine Oktave zu tief
  await main(page).click();
  await page.keyboard.press('e');
  await expect(editor).toBeVisible();
  await click(1);
  await tool('Eine Oktave höher').click();
  await tool('Rückgängig').click();
  await expect(page.locator('#edAccept')).toBeDisabled();
  await tool('Wiederholen').click();
  await tool('Anhören').click();
  await expect(tool('Anhören').or(tool('Anhalten'))).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#edAccept').click();
  await expect(editor).toBeHidden();
  await expect.poll(() => pitches(1)).toBe(right[0]);

  // Takt 2: Die erste Achtel ist als Viertel gelesen
  await main(page).click();
  await page.keyboard.press('e');
  await expect(page.locator('#edTitle')).toHaveText('Takt 2 bearbeiten');
  await click(0);
  await tool('Achtel').click();
  await page.locator('#edAccept').click();
  await expect.poll(() => pitches(2)).toBe(right[1]);
  await expect(page.locator('#todoNum')).toHaveText('0');
});

test('Abbrechen beendet Audiveris wirklich', async ({ page, leggio }) => {
  writeFileSync(join(leggio.desk, 'langsam'), '');
  await leggio.put('demo-minuet.pdf', 'Lang.pdf');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Lang' }).getByRole('button', { name: 'Einlesen', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-step', '2', { timeout: 20_000 });
  await useAudiveris(page);
  await main(page).click();
  const pid = join(leggio.desk, 'pid');
  await expect.poll(() => existsSync(pid) && readFileSync(pid, 'utf8')).toBeTruthy();
  await page.locator('#btnOmrCancel').click();
  await expect(page.locator('#run')).toBeHidden();
  await expect.poll(() => { try { process.kill(Number(readFileSync(pid, 'utf8')), 0); return 'läuft noch'; } catch { return 'beendet'; } }).toBe('beendet');
  await expect(main(page)).toBeEnabled();
});

test('Zwei Stücke nebenbei einlesen', async ({ page, leggio }) => {
  test.setTimeout(90_000);
  await leggio.put('demo-minuet.pdf', 'Eins.pdf');
  await leggio.put('demo-rondo.pdf', 'Zwei.pdf');
  await page.reload();
  await page.getByRole('button', { name: /^2 Stücke einlesen/ }).click();
  await page.locator('dialog').getByRole('button', { name: 'Einlesen', exact: true }).click();
  for (const name of ['Eins', 'Zwei']) await expect(page.locator('#library .row', { hasText: name })).toContainText(/zu prüfen|Stellen? offen|mit Noten/, { timeout: 60_000 });
});

test('Vor Audiveris schaut Claude auf den Scan, ohne Schlüssel oder abgeschaltet fragt Leggio selbst', async ({ page, leggio }) => {
  const sent = []; // nur gezählt: Den Inhalt der Anfrage gibt Playwright in Firefox nicht her
  await page.route('**/api/prescan', (route) => {
    sent.push(route.request().url());
    return route.fulfill({ json: { data: { features: {}, notes: '' }, switches: { fingerings: true }, reasons: {}, usage: {}, model: 'claude-haiku-5-5' } });
  });
  const orders = [];
  page.on('request', (r) => { if (r.url().includes('/api/omr?')) orders.push(new URL(r.url()).searchParams.get('switches')); });
  const look = page.getByRole('group', { name: 'Hier hilft dein Blick' }), sum = page.locator('#swSum');
  const ask = look.getByRole('button', { name: 'Claude nachsehen lassen' });
  const read = async (from, name, more = '') => {
    await leggio.put(from, `${name}.pdf`);
    if (more) appendFileSync(join(leggio.dir, `${name}.pdf`), more);
    await page.goto(leggio.url);
    await page.locator('#library .row', { hasText: name }).getByRole('button', { name: 'Einlesen', exact: true }).click();
    await expect(main(page)).toBeEnabled({ timeout: 20_000 });
    await expect(page.locator('body')).toHaveAttribute('data-step', '2');
  };

  // Ohne Schlüssel: Leggio fragt selbst, und Audiveris bekommt die Häkchen
  await read('demo-rondo.pdf', 'Ohne Zugang');
  await expect(sum).toHaveText('Audiveris-Standard');
  await expect(ask).toBeHidden();
  await look.getByLabel('Klein gedruckte Noten').check();
  await expect(sum).toHaveText('2 abweichend vom Standard');
  await expect(look).toBeVisible();
  await main(page).click();
  await expect.poll(() => orders.length).toBe(1);
  expect(JSON.parse(orders[0])).toMatchObject({ smallHeads: true, smallBeams: true, fingerings: false });
  await expect(page.locator('#run')).toBeHidden({ timeout: 30_000 });
  await expect(look).toBeHidden();
  expect(sent).toHaveLength(0);

  // Mit Schlüssel: von selbst, und Audiveris bekommt die Häkchen
  const key = await page.request.post(`${leggio.url}api/config`, { headers: { 'X-Leggio': '1' }, data: { apiKey: 'sk-ant-nur-zum-testen' } });
  expect(key.ok()).toBe(true);
  await read('demo-wiegenlied.pdf', 'Von selbst');
  await expect(sum).toHaveText('1 abweichend vom Standard');
  await expect(look).toBeHidden();
  expect(sent).toHaveLength(1);
  await main(page).click();
  await expect.poll(() => orders.length).toBe(2);
  expect(JSON.parse(orders[1]).fingerings).toBe(true);
  await expect(page.locator('#run')).toBeHidden({ timeout: 30_000 });

  // Abgeschaltet: Leggio fragt selbst und bietet Claude nur an
  await page.evaluate(() => localStorage.setItem('leggio.ws.autoPrescan', '0'));
  await read('demo-wiegenlied.pdf', 'Abgeschaltet', '\n'); // ein Byte mehr: ein anderer Scan, den Claude noch nicht kennt
  await expect(ask).toBeVisible();
  expect(sent).toHaveLength(1);
  await ask.click();
  await expect(sum).toHaveText('1 abweichend vom Standard');
  await expect(look).toBeHidden();
  expect(sent).toHaveLength(2);
});
