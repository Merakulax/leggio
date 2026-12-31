// Fallende Tasten: starten, richtig und falsch spielen, anhalten, Ergebnis; ein eingefügtes Lied; der Klavierkurs auf dem Handy.
import { expect, test } from './buehne.mjs';

const app = (page, fn, arg) => page.evaluate(fn, arg);
const demo = async (page) => {
  await page.waitForFunction(() => window.leggioApi);
  await app(page, () => leggioApi.loadDemo(false));
  await expect(page.locator('#btnFalling')).toBeVisible();
};
/** Auf dem Bildschirm spielen, ohne Klavier */
const begin = async (page) => {
  await page.locator('[data-fall-input="screen"]').click();
  await page.locator('#fallGo').click();
  await expect(page.locator('#fall')).toHaveAttribute('data-state', 'play', { timeout: 20_000 });
};
/** Wo man drücken muss: die offenen Töne des nächsten Griffs, um `off` Halbtöne daneben */
const spots = (page, off = 0) => app(page, (by) => {
  const f = leggioApi.falling, r = document.querySelector('#fallStage').getBoundingClientRect(), g = f.geometry;
  return f.game.current.notes.filter((n) => n.mine && !n.state).map((n) => { const k = g.keyRect(n.pitch + by); return [r.x + k.x + k.w / 2, r.y + g.top + (k.black ? 15 : g.tall * 0.85)]; });
}, off);
const tap = async (page, off) => { for (const [x, y] of await spots(page, off)) await page.mouse.click(x, y); };
const stats = (page) => app(page, () => ({ ...leggioApi.falling.game.stats }));
/** Den Rest auslassen und bis zum Ergebnis laufen */
const toEnd = async (page) => {
  await app(page, () => { const { game } = leggioApi.falling; while (game.current) game.skip(); game.pos = game.track.end; });
  await expect(page.locator('#fallResult')).toBeVisible();
};

test('Fallende Tasten: wartet auf die richtige Taste, zählt, hält an und rechnet ab', async ({ page }) => {
  await demo(page);
  await page.locator('#btnFalling').click();
  await expect(page.locator('#fallCard')).toBeVisible();
  await begin(page);
  await expect(page.locator('#fallSay')).toContainText('links G, rechts H', { timeout: 15_000 });
  const off = () => app(page, () => { const { game } = leggioApi.falling; return Math.abs(game.pos - game.current.t); });
  await expect.poll(off).toBeLessThan(1); // die Bahn gleitet an die Note zurück und steht
  await tap(page, 1);
  expect(await stats(page)).toMatchObject({ done: 0, wrong: 2 });
  expect(await off()).toBeLessThan(1);
  await tap(page);
  expect(await stats(page)).toMatchObject({ done: 1, good: 0 });
  await expect(page.locator('#fallSay')).toHaveText('');
  for (let i = 0; i < 3; i++) await tap(page);
  expect(await stats(page)).toMatchObject({ done: 4, good: 3, streak: 3 });

  // Lange gedrückte Leertaste hält an und startet nicht gleich wieder
  await page.keyboard.down(' ');
  await page.keyboard.down(' ');
  await page.keyboard.up(' ');
  await expect(page.locator('#fallHead')).toHaveText('Angehalten');
  await page.locator('#fallGo').click();
  await expect(page.locator('#fall')).toHaveAttribute('data-state', 'play');
  expect((await stats(page)).done).toBe(4);

  await toEnd(page);
  await expect(page.locator('#fallShare')).toContainText('3 von');
  await page.keyboard.press('Escape');
  await expect(page.locator('#fall')).toBeHidden();
  await expect(page.locator('#pult')).not.toHaveAttribute('inert', /.*/);
});

test('Fallende Tasten: Im Tempo läuft es weiter, und nur die gewählte Hand ist dran', async ({ page }) => {
  await demo(page);
  await page.keyboard.press('f');
  await page.locator('[data-fall-mode="flow"]').click();
  await page.locator('[data-fall-hand="0"]').click();
  await begin(page);
  expect(await app(page, () => [...new Set(leggioApi.falling.game.track.groups.flatMap((g) => g.notes.filter((n) => n.mine).map((n) => n.line)))])).toEqual(['0/1']);
  await expect.poll(async () => (await stats(page)).done, { timeout: 15_000 }).toBeGreaterThan(1);
  expect((await stats(page)).good).toBe(0);
});

test('Fallende Tasten: Tempo vorher und beim Spielen stellen, und die Wahl bleibt', async ({ page }) => {
  await demo(page);
  await page.keyboard.press('f');
  await page.locator('#fallSpeed').fill('0.6');
  await expect(page.locator('#fallSpeedSay')).toContainText('60 %');
  await page.locator('#fallFaster').click();
  await expect(page.locator('#fallSpeedSay')).toContainText('65 %');
  await page.locator('#fallFollow').click();
  await begin(page);
  await expect(page.locator('#fallPaceSay')).toHaveText('65 %');
  await page.locator('#fallSlow1').click();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#fallPaceSay')).toHaveText('55 %');
  expect(await app(page, () => leggioApi.falling.game.tempo)).toBeCloseTo(0.55 / 0.65, 5);
  await page.keyboard.press(' ');
  await expect(page.locator('#fallSpeedSay')).toContainText('55 %');
  await expect(page.locator('#fallFollow')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('[data-fall-mode="flow"]').click();
  await expect(page.locator('#fallFollow')).toBeHidden();
});

test('Fallende Tasten: Strg+Z und Entf ändern dahinter nichts am Blatt', async ({ page }) => {
  await demo(page);
  const count = () => app(page, () => leggioApi.state.doc.items.length);
  const box = await page.locator('#stage').boundingBox();
  await page.keyboard.press('g');
  await page.keyboard.press('3');
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.35);
  await expect.poll(count).toBe(1);
  await page.keyboard.press('f');
  await expect(page.locator('#fallCard')).toBeVisible();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Delete');
  expect(await count()).toBe(1);
});

test('Fallende Tasten: ein eingefügtes Lied zeigt Text, und der Akkord zählt in jeder Lage', async ({ page }) => {
  await app(page, () => { document.body.append(Object.assign(document.createElement('textarea'), { id: 'probe', value: '[Verse]\nC        G\nAlle Zeilen sind erfunden\nAm       F\nNur zum Testen hier\nC        G      C\nund das reicht mir' })); });
  await page.locator('#probe').focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await app(page, () => document.querySelector('#probe').remove());
  await page.keyboard.press('Control+v');
  await expect(page.locator('body')).toHaveClass(/has-song/, { timeout: 15_000 });
  await page.locator('#btnFalling').click();
  await begin(page);
  await expect(page.locator('#fallSay')).toContainText('C + E + G', { timeout: 15_000 });
  await expect(page.locator('#fallSung b')).toContainText('Alle');
  await app(page, () => { for (const pitch of [52, 55, 60]) leggioApi.falling.game.press({ pitch, time: performance.now() }); });
  expect((await stats(page)).done).toBe(1);
});

test('Fallende Tasten: in einem Kursschritt auch auf dem Handy zu finden', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /Klavier lernen/ }).first().click();
  await page.getByRole('button', { name: 'Anfangen' }).click();
  await page.getByRole('button', { name: 'Selbst spielen' }).waitFor();
  await page.keyboard.press('Escape');
  const key = page.locator('#btnFalling');
  await expect(key).toBeInViewport({ ratio: 1 });
  await key.click();
  await begin(page);
  for (const id of ['#fallSlow1', '#fallFast1', '#fallPause']) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
  await toEnd(page);
  await expect(page.locator('#fallGo')).toBeInViewport({ ratio: 1 });
});

test('Fallende Tasten: so breit wie am Klavier, einstellbar und gemerkt; was daneben liegt, geht nicht verloren', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await demo(page);
  await page.keyboard.press('f');
  await page.locator('[data-fall-size="real"]').click();
  await expect(page.locator('#fallFit')).toBeVisible();
  const geo = () => app(page, () => { const { white, x0 } = leggioApi.falling.geometry; return { white, x0 }; });
  const before = await geo();
  for (let i = 0; i < 5; i++) await page.locator('#fallWider').click();
  expect((await geo()).white).toBeCloseTo(before.white + 5, 3);
  const { x0 } = await geo();
  await page.mouse.move(500, 600);
  await page.mouse.down();
  await page.mouse.move(420, 600, { steps: 4 });
  await page.mouse.up();
  expect((await geo()).x0).toBeCloseTo(x0 - 80, 0);
  const set = await geo();
  await page.locator('#fallFitDone').click();
  await expect(page.locator('#fallCard')).toBeVisible();
  await begin(page);
  await app(page, () => { const { game } = leggioApi.falling; for (const n of game.current.notes) game.press({ pitch: n.pitch, time: performance.now() }); });
  expect((await stats(page)).done).toBe(1);

  await page.reload();
  await demo(page);
  await page.keyboard.press('f');
  await expect(page.locator('#fallCard')).toBeVisible();
  expect((await geo()).white).toBeCloseTo(set.white, 3);
  expect((await geo()).x0).toBeCloseTo(set.x0, 0);
});

test('Fallende Tasten: Aussehen wählen, dahinter läuft das Stück, und die Wahl bleibt', async ({ page }) => {
  await demo(page);
  await page.locator('#btnFalling').click();
  await begin(page);
  await tap(page);
  await page.locator('#fallLookTop').click(); // mitten im Spiel: hält an
  await expect(page.locator('#fallLook')).toBeVisible();
  const done = (await stats(page)).done, look = () => app(page, () => leggioApi.falling.look);
  const shot = () => page.locator('#fallStage').screenshot();
  const first = await shot();
  await expect.poll(async () => first.equals(await shot())).toBe(false);
  await page.locator('[data-fall-fx="smoke"]').click();
  await page.locator('[data-fall-colors="gold"]').click();
  expect(await look()).toMatchObject({ style: 'glut', sparks: true, smoke: false, colors: 'gold' });
  await page.locator('[data-fall-colors="own"]').click(); // beginnt bei dem, was zu sehen ist
  expect(await look()).toMatchObject({ colors: 'own', right: '#e8b33c', left: '#9364f0' });
  await expect(page.locator('#fallAlike')).toBeHidden();
  await page.locator('#fallLeft').fill('#e8a03c');
  await expect(page.locator('#fallAlike')).toBeVisible();
  await page.locator('[data-fall-style="schlicht"]').click();
  await expect(page.locator('#fallFx')).toBeHidden();
  await page.locator('#fallLookDone').click();
  await expect(page.locator('#fallHead')).toHaveText('Angehalten');
  await page.locator('#fallGo').click(); // die Ansicht hat am Spiel nichts geändert
  await expect(page.locator('#fall')).toHaveAttribute('data-state', 'play');
  expect((await stats(page)).done).toBe(done);
  await tap(page);
  expect((await stats(page)).done).toBe(done + 1);

  await page.reload();
  await demo(page);
  expect(await look()).toMatchObject({ style: 'schlicht', smoke: false, colors: 'own', left: '#e8a03c' });
});

test('Fallende Tasten am Tablet: keine Tasten zum Antippen, und ein gesperrtes Mikrofon führt zum Freischalten', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
  await page.route((u) => u.pathname === '/', async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, body: (await r.text()).replace('<head>', '<head><meta name="leggio-role" content="tablet">') });
  });
  await page.route(/\/tablet\/stream/, (route) => route.fulfill({ contentType: 'text/event-stream', body: 'retry: 600000\n\n' })); // ohne Laptop dahinter
  await page.reload();
  await demo(page);
  await app(page, () => document.querySelector('#btnFalling').click());
  await expect(page.locator('#fallCard')).toBeVisible();
  await expect(page.locator('[data-fall-input="screen"]')).toBeHidden();
  await expect(page.locator('#fallScreen')).toBeHidden();
  await expect(page.locator('#fallInputSay')).toContainText('noch gesperrt');
  await expect(page.locator('#fallGo')).toBeDisabled();
  await page.locator('#fallUnlock').click();
  await expect(page.locator('#fall')).toBeHidden();
  await expect(page.locator('#earSetup')).toBeVisible();
});
