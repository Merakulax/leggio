// Freies Metronom: geht ohne Stück, lässt sich im Lauf umstellen und schweigt, sobald Leggio selbst spielt.
import { expect, test } from './buehne.mjs';

/** Mitschreiben, was wirklich eingeplant und nicht zurückgenommen wurde */
const listen = (page) => page.evaluate(() => {
  const { start, stop } = AudioBufferSourceNode.prototype;
  window.klicks = [];
  AudioBufferSourceNode.prototype.start = function (at, ...rest) { if (this.buffer.duration < 1) window.klicks.push({ node: this, at }); return start.call(this, at, ...rest); };
  AudioBufferSourceNode.prototype.stop = function (...a) { window.klicks = window.klicks.filter((k) => k.node !== this); return stop.apply(this, a); };
});
const gaps = (page) => page.evaluate(() => window.klicks.map((k) => k.at).slice(-3).map((t, i, a) => (i ? Math.round((t - a[i - 1]) * 1000) : 0)).slice(1));
const run = (page) => page.locator('.metro-run:visible').first();
// Ohne Lautsprecher steht die Uhr des Klangs in Firefox still; dann sagt Leggio das, mehr gibt es nicht zu prüfen
const silent = !!process.env.LEGGIO_STUMM;

test('Im Regal, ohne Stück: einschalten, schneller stellen, Tempo tippen, ausmachen', async ({ page }) => {
  await listen(page);
  await page.keyboard.press('Escape');
  await page.locator('#btnMetroHome').click();
  await page.locator('.metro-go').click();
  if (silent) { await expect(page.getByText('Dieses Gerät gibt keinen Ton aus.')).toBeVisible(); return; }
  await expect(page.locator('.metro-go')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#metroDots .hit')).toHaveCount(1);
  expect(await gaps(page)).toEqual([750, 750]);
  await page.locator('[data-metro="5"]').click();
  await page.locator('[data-metro="5"]').click();
  await expect(page.locator('#inpMetro')).toHaveValue('90');
  expect(await gaps(page)).toEqual([667, 667].map(() => expect.closeTo(667, -1)));
  await page.locator('#inpMetro').fill('200');
  await page.keyboard.press('Enter');
  expect(await gaps(page)).toEqual([300, 300]);
  await expect(page.locator('#metroSoundText')).toHaveText('Holz');
  await page.locator('#btnMetroSound').click();
  await expect(page.locator('#metroSoundText')).toHaveText('Pendel');
  expect(await gaps(page)).toEqual([300, 300]);
  await page.locator('#btnBeatsLess').click();
  await expect(page.locator('#metroDots i')).toHaveCount(3);
  for (let i = 0; i < 4; i++) { await page.locator('#btnMetroTap').click(); await page.waitForTimeout(400); }
  const bpm = Number(await page.locator('#inpMetro').inputValue());
  expect(bpm).toBeGreaterThan(80); expect(bpm).toBeLessThan(151);
  await page.locator('[data-back]:visible').click();
  await expect(page.locator('#btnMetroHome')).toContainText('läuft');
  await page.keyboard.press('m');
  await expect(run(page)).toHaveAttribute('aria-pressed', 'false');
  const left = await page.evaluate(() => window.klicks.length);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.klicks.length)).toBe(left);
  await page.reload();
  await expect(page.locator('#btnMetroHome')).toContainText(String(bpm)); // gemerkt
  await page.locator('#btnMetroHome').click();
  await expect(page.locator('#metroSoundText')).toHaveText('Pendel');
});

test('Mit Stück: Tempo übernehmen, und Vorspielen macht das Metronom aus', async ({ page, leggio }) => {
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
  await page.locator('#btnMetro').click();
  await page.locator('#btnMetroPiece').click();
  await expect(page.locator('#inpMetro')).toHaveValue('120');
  await expect(page.locator('#btnMetroPiece')).toHaveAttribute('aria-pressed', 'true');
  if (silent) return;
  await page.keyboard.press('Escape');
  await run(page).click();
  await expect(run(page)).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#btnPlay').click();
  await expect(page.locator('body')).toHaveClass(/listening/);
  await expect(run(page)).toHaveAttribute('aria-pressed', 'false');
  await run(page).click();
  await expect(page.locator('body')).not.toHaveClass(/listening/);
  await expect(run(page)).toHaveAttribute('aria-pressed', 'true');
});

test('Solange das Mikrofon zuhört, klingt der Klick, den es überhört, danach wieder der gewählte', async ({ page, leggio }) => {
  test.skip(silent, 'ohne Tonausgabe läuft kein Metronom');
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream; // ein stilles Mikrofon
  });
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
  await listen(page);
  const last = () => page.evaluate(() => Math.round((window.klicks.at(-1)?.node.buffer.duration ?? 0) * 1000));
  await page.locator('#btnMetro').click();
  await page.locator('.metro-go').click();
  await expect(page.locator('#metroSoundText')).toHaveText('Holz');
  await expect.poll(last).toBeGreaterThan(150);
  await page.locator('#btnListen').click();
  await expect(page.locator('#metroSoundText')).toHaveText('Becken');
  await expect.poll(last).toBe(75);
  await expect(page.locator('body')).toHaveClass(/listening/);
  await page.locator('#btnListen').click();
  await expect(page.locator('#metroSoundText')).toHaveText('Holz');
  await expect.poll(last).toBeGreaterThan(150);
});
