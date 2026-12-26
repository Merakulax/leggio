// Blättern mit der Kamera: echte Gesichtserkennung, die Kamera ist eine Leinwand mit Bildern eines gerenderten Kopfs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, root, test } from './buehne.mjs';

const pic = (name) => `data:image/jpeg;base64,${readFileSync(join(root, 'test/fixtures/kopf', `${name}.jpg`)).toString('base64')}`;

/** Ersetzt die Kamera; `camera.show('gerade')`, null: niemand da */
async function fakeCamera(page) {
  await page.evaluate(async (pics) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 }), ctx = canvas.getContext('2d');
    const images = {};
    for (const [name, src] of Object.entries(pics)) { images[name] = Object.assign(new Image(), { src }); await images[name].decode(); }
    let now = 'gerade';
    setInterval(() => { ctx.fillStyle = '#887'; ctx.fillRect(0, 0, 640, 480); if (now) ctx.drawImage(images[now], 0, 0); }, 30);
    const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
    window.camera = {
      opened: [],
      show: (name) => { now = name; },
      async move(steps) { for (const [name, ms] of steps) { now = name; await wait(ms); } now = 'gerade'; },
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { const s = canvas.captureStream(30); window.camera.opened.push(s); return s; } });
  }, Object.fromEntries(['gerade', 'halb', 'rechts', 'zwinkern'].map((n) => [n, pic(n)])));
}

test('Mit der Kamera: Kopf schnellen und zwinkern blättern, die Kamera geht wieder aus', async ({ page, leggio, trouble }) => {
  test.setTimeout(120_000);
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf'); // ohne Noten: gerade dann blättert sonst nichts
  await page.reload();
  await page.getByRole('button', { name: '„Rondo“ öffnen' }).click();
  const at = () => page.evaluate(() => leggio.view?.page);
  await expect.poll(at).toBe(1);
  await fakeCamera(page);

  await page.locator('#btnTurning').click(); // ohne Noten gleich zur Kamera
  await page.locator('#camSection .switch').click();
  // Rechner ohne Grafikkarte: Firefox hat dann kein WebGL, und Leggio muss es sagen
  if (!await page.evaluate(() => !!new OffscreenCanvas(1, 1).getContext('webgl2'))) {
    await expect(page.getByText('WebGL ist aus')).toBeVisible();
    await expect(page.locator('#camChip')).toBeHidden();
    trouble.splice(0, trouble.length, ...trouble.filter((t) => !/NoWebGL|WebGL/.test(t)));
    return;
  }
  await expect(page.locator('#camState')).toHaveText('Leggio sieht dein Gesicht.', { timeout: 15_000 });
  await page.waitForTimeout(1200); // Haltung lernen
  const from = await at();
  await page.evaluate(() => camera.move([['halb', 120], ['rechts', 250], ['halb', 120]]));
  await expect.poll(at).toBeGreaterThan(from);

  await page.locator('[data-gesture="wink"]').click();
  await page.evaluate(() => leggio.view.showPage(1));
  await page.waitForTimeout(1200);
  await page.evaluate(() => camera.move([['zwinkern', 700]]));
  await expect.poll(at).toBeGreaterThan(from);

  await page.evaluate(() => camera.show(null));
  await expect(page.locator('#camState')).toHaveText('Leggio sieht dein Gesicht nicht.');
  await expect(page.locator('#camChip')).toHaveClass(/alarm/);
  await page.locator('#camSection .switch').click();
  await expect(page.locator('#camChip')).toBeHidden();
  expect(await page.evaluate(() => camera.opened.map((s) => s.getTracks()[0].readyState))).toEqual(['ended']);
});
