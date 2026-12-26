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

test('Notensatz im Kurs: Markierung und Welle liegen frei unter den Noten, die letzte Zeile ist so breit wie die anderen', async ({ page }) => {
  await page.getByRole('button', { name: 'Klavier lernen' }).click();
  await lesson(page, 'Drei Töne').getByRole('button', { name: 'Anfangen' }).click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await page.keyboard.press('Escape');
  const got = await app(page, () => {
    const { view } = leggio;
    const mi = view.systems.at(-1).measures[2]; // E D C D: das mittlere C hängt unter den Linien
    view.setHard([{ from: mi, to: mi }]);
    view.setHighlight({ measureIndex: mi, beat: 0 });
    const box = document.querySelector('.hl-measure').getBoundingClientRect();
    const inBar = (sel) => [...document.querySelectorAll(sel)].map((n) => n.getBoundingClientRect()).filter((r) => r.left > box.left && r.right < box.right && r.top > box.top - 5 && r.top < box.bottom + 40);
    const wave = document.querySelector('.hard-mark');
    return {
      line: box.bottom - 2, wave: wave.getBoundingClientRect().top,
      notes: Math.max(...inBar('.vf-notehead').map((r) => r.bottom)),
      names: Math.min(...inBar('.xml-sheet text').map((r) => r.top)), // Zeilenkasten, die Schrift beginnt tiefer
      ends: view.systems.map((s) => { const m = view.measures[s.measures.at(-1)]; return Math.round(m.x + m.w); }),
    };
  });
  expect(got.line).toBeGreaterThan(got.notes + 2);
  expect(got.wave).toBeGreaterThan(got.notes);
  expect(got.line).toBeLessThan(got.names + 8);
  expect(Math.abs(got.ends[0] - got.ends[1])).toBeLessThan(3);
});
