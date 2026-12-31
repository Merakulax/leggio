// Metronom am Tablet, während der Laptop zuhört: Der Klang richtet sich nach dem Mikrofon am anderen Gerät.
import { expect, test } from './buehne.mjs';

test.use({ homeNet: true });
test.skip(!!process.env.LEGGIO_STUMM, 'ohne Tonausgabe läuft kein Metronom');

test('Am Tablet klingt der gewählte Klang, und Becken, solange der Laptop zuhört', async ({ page, leggio, browser }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream; // ein stilles Mikrofon
  });
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await page.evaluate(() => fetch('/api/tablet/start', { method: 'POST', headers: { 'X-Leggio': '1' } }));
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).locator('.lift').click();
  await expect.poll(() => page.evaluate(() => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
  const st = await page.evaluate(() => fetch('/api/tablet', { headers: { 'X-Leggio': '1' } }).then((r) => r.json()));
  const tab = await (await browser.newContext({ viewport: { width: 1280, height: 752 }, hasTouch: true, locale: 'de-DE' })).newPage();
  await tab.goto(st.urls[0].url + st.pairing.path);
  await expect(tab.locator('body')).toHaveClass(/has-score/);
  await tab.locator('#btnMetro').click();
  await tab.locator('.metro-go').click();
  await expect(tab.locator('.metro-go')).toHaveAttribute('aria-pressed', 'true');
  await expect(tab.locator('#metroSoundText')).toHaveText('Holz');
  for (const [width, height] of [[1138, 712], [800, 1232]]) { // nichts darf unter den Rand rutschen
    await tab.setViewportSize({ width, height });
    await expect.poll(() => tab.evaluate(() => Math.max(...[...document.querySelectorAll('.pult .key')].filter((k) => k.offsetParent).map((k) => k.getBoundingClientRect().bottom)) <= innerHeight)).toBe(true);
  }
  await page.bringToFront(); // in Firefox startet der Ton nur im vorderen Fenster
  await page.locator('#btnListen').click();
  await expect(page.locator('body')).toHaveClass(/listening/);
  await expect(tab.locator('#metroSoundText')).toHaveText('Becken');
  await page.locator('#btnListen').click();
  await expect(tab.locator('#metroSoundText')).toHaveText('Holz');
  await tab.context().close();
});
