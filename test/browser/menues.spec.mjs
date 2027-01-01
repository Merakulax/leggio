// Menüs: Alles Wichtige passt ohne Rollen auf einen kleinen Laptop, in beiden Sprachen, und tut, was darauf steht.
import { expect, test } from './buehne.mjs';

const open = async (page, leggio, button) => {
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).first().getByRole('button', { name: button, exact: true }).click();
  await expect.poll(() => page.evaluate(() => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
};
/** Was rollen müsste oder über den Rand der Leiste ragt */
const over = (page) => page.evaluate(() => {
  const list = [], pult = document.querySelector('#pult'), edge = pult.getBoundingClientRect().right;
  for (const id of ['#pult', '#listenPanel', '#more']) { const e = document.querySelector(id); if (!e.hidden && e.scrollHeight > e.clientHeight + 1) list.push(`${id} ${e.scrollHeight}/${e.clientHeight}`); }
  for (const key of pult.querySelectorAll('.key')) if (key.getClientRects().length && (key.scrollWidth > key.clientWidth + 1 || key.getBoundingClientRect().right > edge + 1)) list.push(key.textContent.trim());
  return list;
});

for (const [locale, button] of [['de-DE', 'Öffnen'], ['en-US', 'Open']]) {
  test.describe(locale, () => {
    test.use({ locale });
    test('Kein Menü muss auf dem Laptop gerollt werden', async ({ page, leggio }) => {
      await open(page, leggio, button);
      await expect(page.locator('#autoText')).toHaveText({ 'de-DE': 'von selbst', 'en-US': 'automatic' }[locale]);
      const fits = async (name) => expect.soft(await over(page), name).toEqual([]);
      const click = (id) => page.locator(id).click();
      for (const activity of ['play', 'practice']) { await click(`.act[data-activity="${activity}"]`); await fits(activity); }
      for (const id of ['#btnView', '#btnTempo', '#btnTurning', '#btnRange', '#btnHard', '#btnHere']) { await click(id); await fits(id); await page.keyboard.press('Escape'); }
      await click('#btnView');
      for (const sheet of ['rows', 'set', 'page']) { await click(`[data-sheet="${sheet}"]`); await expect(page.locator(`[data-sheet="${sheet}"]`)).toHaveAttribute('aria-pressed', 'true'); await fits(sheet); }
      await click('#btnTerms'); await fits('terms'); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
      await click('#btnMic');
      for (const tab of ['mic', 'sound', 'voices', 'trial']) { await click(`#listenPanel .tabs [data-tab="${tab}"]`); await fits(tab); }
      expect.soft(await page.locator('#listenPanel .tabs').evaluate((e) => new Set([...e.children].filter((b) => b.offsetWidth).map((b) => b.offsetTop)).size), 'Reiter in einer Reihe').toBe(1);
      await click('#btnTurning'); await click('#btnCamera'); await fits('camera');
      await page.keyboard.press('Escape');
      await click('.act[data-activity="write"]');
      for (const group of ['dyn', 'pedal', 'sign', 'word']) { await click(`.tools [data-group="${group}"]`); await fits(group); }
      await click('#btnErase'); await fits('erase');
      await click('#btnDone');
      await click('#btnTitle');
      // „Aufbau“ fehlt hier: Es hat ein Suchfeld und darf länger werden
      for (const tab of ['piece', 'app', 'tablet']) { await click(`#more .tabs [data-part="${tab}"]`); await fits(tab); }
    });
  });
}

test('„Tablet verbinden“ zeigt den QR-Code sofort, von selbst startet nichts', async ({ page, leggio }) => {
  // Test-Rechner haben oft kein Heimnetz: eine Adresse nachreichen
  await page.route(/\/api\/tablet(\/\w+)?$/, async (route) => {
    const answer = await route.fetch(), said = await answer.json();
    if (Array.isArray(said.urls)) said.urls = [{ url: 'http://192.168.0.2:8766/', address: '192.168.0.2', name: 'WLAN', kind: 'wlan' }];
    await route.fulfill({ response: answer, json: said });
  });
  const sharing = () => page.evaluate(() => fetch('/api/tablet', { headers: { 'X-Leggio': '1' } }).then((r) => r.json()).then((s) => !!s.running));
  expect(await sharing()).toBe(false);
  await page.locator('#btnTabletEmpty').click();
  await expect(page.locator('#tabQr svg')).toBeVisible();
  expect(await sharing()).toBe(true);
  await page.locator('#tabStop').click();
  await expect.poll(sharing).toBe(false);
});

test('Beim Eintragen zu einem Takt springen: danach geht es mit demselben Werkzeug weiter', async ({ page, leggio }) => {
  await open(page, leggio, 'Öffnen');
  const mode = () => page.evaluate(() => document.body.dataset.annotMode);
  await page.locator('.act[data-activity="write"]').click();
  await page.locator('.tools [data-tool="ink"]').click();
  await page.locator('#btnMeasure').click();
  expect(await mode()).toBe('position');
  await page.keyboard.press('5');
  await page.keyboard.press('Enter');
  await expect.poll(mode).toBe('ink');
  await page.keyboard.press('t');
  await page.keyboard.press('Escape');
  await expect.poll(mode).toBe('ink');
  await page.locator('#btnMeasure').click();
  await page.locator('.act[data-activity="practice"]').click();
  await expect.poll(mode).toBe('none');
});
