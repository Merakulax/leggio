// Einzelne Stimmen: stumm beim Vorspielen, hervorgehoben oder ausgeblendet im Blatt, gemerkt je Stück.
import { expect, test } from './buehne.mjs';

const open = async (page, leggio, pdf = true) => {
  if (pdf) await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => page.evaluate((k) => (k ? leggio.layoutStatus === 'ready' : leggio.kind === 'xml' && !document.body.classList.contains('loading')), pdf), { timeout: 20_000 }).toBe(true);
};
const voices = async (page) => { await page.locator('#btnSound').click(); await page.locator('#listenPanel .tabs [data-tab="voices"]').click(); };
/** Wie viele Schleier liegen über Notenzeilen? */
const veils = (page) => page.evaluate(() => [...document.querySelectorAll('.voice-layer .range-veil')].filter((v) => v.offsetHeight > 5 && v.offsetWidth > 5).length);

test('Linke Hand stumm: Nur die rechte klingt, und die Stelle läuft weiter', async ({ page, leggio }) => {
  test.setTimeout(60_000);
  await open(page, leggio);
  await voices(page);
  await expect(page.locator('#voiceList .voice > span')).toHaveText(['', 'Stumm', 'Hervorheben', 'Rechte Hand', 'Linke Hand']); // in der PDF kein „Ausblenden“
  await page.locator('[data-mute="0/2"]').click();
  await expect(page.locator('#soundText')).toHaveText('1 stumm');
  await page.evaluate(() => { window.played = []; leggio.bus.subscribe((e) => { if (e.type === 'on') window.played.push(!!e.mute); }); });
  await page.locator('#btnPlay').click();
  await expect.poll(() => page.evaluate(() => leggio.state?.measureIndex ?? 0), { timeout: 20_000 }).toBeGreaterThan(2);
  const played = await page.evaluate(() => window.played);
  expect(played).toContain(true);
  expect(played).toContain(false);
  await page.locator('[data-mute="0/2"]').click(); // mitten im Spiel wieder an
  await page.evaluate(() => { window.played.length = 0; });
  await expect.poll(() => page.evaluate(() => window.played.length)).toBeGreaterThan(5);
  expect(await page.evaluate(() => window.played)).not.toContain(true);
  await page.locator('#btnPlay').click();
});

test('Hervorheben: blass in jeder Ansicht, gemerkt nach dem Neuladen', async ({ page, leggio }) => {
  await open(page, leggio);
  await voices(page);
  expect(await veils(page)).toBe(0);
  await page.locator('[data-mine="0/1"]').click();
  await expect(page.locator('[data-mine="0/1"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-mute="0/1"]')).toHaveAttribute('aria-pressed', 'true');
  expect(await veils(page)).toBeGreaterThan(3);
  await page.locator('#btnView').click();
  for (const fit of ['rows', 'height']) { await page.locator(`[data-fit="${fit}"]`).click(); await expect.poll(() => veils(page), { message: fit }).toBeGreaterThan(3); }
  await open(page, leggio);
  await expect.poll(() => veils(page)).toBeGreaterThan(3);
  await voices(page);
  await page.locator('#btnVoicesReset').click();
  expect(await veils(page)).toBe(0);
  await expect(page.locator('#btnVoicesReset')).toBeDisabled();
});

test('Hervorheben ohne PDF, im eigenen Notensatz', async ({ page, leggio }) => {
  await open(page, leggio, false);
  await voices(page);
  await page.locator('[data-front="0/2"]').click();
  expect(await veils(page)).toBeGreaterThan(3);
});

test('Ausblenden: Die Zeile fehlt im Notensatz, Takte und Stelle stimmen weiter', async ({ page, leggio }) => {
  test.setTimeout(60_000);
  await open(page, leggio, false);
  const sheet = () => page.evaluate(() => ({ staves: [...new Set(leggio.view.systems.map((s) => s.staves.length))], bars: leggio.view.measures.filter(Boolean).length }));
  const { staves, bars } = await sheet();
  expect(staves).toEqual([2]);
  await voices(page);
  await page.locator('[data-hide="0/1"]').click();
  await expect.poll(sheet).toEqual({ staves: [1], bars });
  await expect(page.locator('[data-hide="0/2"]')).toBeDisabled(); // die letzte bleibt stehen
  await page.locator('#btnPlay').click();
  await expect.poll(() => page.evaluate(() => leggio.state?.measureIndex ?? 0), { timeout: 20_000 }).toBeGreaterThan(2);
  await expect(page.locator('.hl-layer.on .hl-measure')).toBeVisible();
  await page.locator('#btnPlay').click();
  await open(page, leggio, false);
  expect(await sheet()).toEqual({ staves: [1], bars }); // gemerkt
  await voices(page);
  await page.locator('[data-mine="0/1"]').click(); // wer sie spielt, will sie sehen
  await expect.poll(sheet).toEqual({ staves, bars });
});
