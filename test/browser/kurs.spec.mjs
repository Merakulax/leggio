// Klavier lernen und Freie Stücke: vom Regal bis zum gespielten Ton.
import { expect, test } from './buehne.mjs';

const app = (page, fn, arg) => page.evaluate(fn, arg);
const lesson = (page, name) => page.locator('#library .lesson', { hasText: name });

test('Kurs: Erklärung, durchspielen, weiter zum nächsten Schritt', async ({ page }) => {
  test.setTimeout(90_000);
  await page.getByRole('button', { name: 'Klavier lernen' }).click();
  await expect(page.locator('#library .lesson')).toHaveCount(16);
  await lesson(page, 'Drei Töne').getByRole('button', { name: 'Anfangen' }).click();
  const say = page.locator('dialog[open]');
  await expect(say).toContainText('Schritt 1: Drei Töne');
  await expect(say.locator('.fresh svg')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#lessonAsk')).toBeHidden();

  // Ein Probelauf spielt das Stück einmal durch; das Ende wird erkannt, im Kurs zählt es nicht
  await page.locator('#btnTempo').click();
  for (let i = 0; i < 12; i++) await page.locator('[data-bpm="5"]').click();
  await page.keyboard.press('Escape');
  await page.locator('#btnMic').click();
  await page.locator('#listenPanel .tabs [data-tab="trial"]').click();
  await page.locator('#btnTrial').click();
  await expect(page.locator('#lessonAsk')).toContainText('durchgespielt', { timeout: 40_000, ignoreCase: true });
  expect(await app(page, () => localStorage.getItem('leggio.kurs'))).toBe(null);
  await page.locator('#lessonAsk').getByRole('button', { name: 'Schritt 2' }).click();
  await expect(say).toContainText('Mary hat ein kleines Lamm');
  await page.keyboard.press('Escape');
  await page.locator('#btnClose').click();
  await expect(lesson(page, 'Drei Töne')).toBeVisible(); // zurück zum Kurs, nicht zu „Alle Stücke“
});

test('Freies Stück öffnen: Takte im Druck gefunden, danach steht es im Regal', async ({ page }) => {
  await page.getByRole('button', { name: 'Freie Stücke' }).click();
  await page.locator('#library .free', { hasText: 'Musette' }).getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => app(page, () => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
  await expect(page.locator('#pieceTitle')).toHaveText('Musette D-Dur');
  await page.locator('#btnClose').click();
  await page.getByRole('button', { name: 'Alle Stücke' }).click();
  await expect(page.locator('#library .row', { hasText: 'Musette D-Dur' })).toBeVisible();
});
