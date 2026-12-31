// Regal am Tablet: zwei Fenster, Laptop und gekoppeltes Tablet, über einen echten Server
import { expect, test } from './buehne.mjs';

test.use({ homeNet: true });

/** Freigabe starten, Schalter an, Tablet koppeln. */
async function pair(page, browser, viewport = { width: 1280, height: 752 }) {
  await page.evaluate(() => fetch('/api/tablet/start', { method: 'POST', headers: { 'X-Leggio': '1' } }));
  await page.locator('#chkTabletShelf').evaluate((c) => { if (!c.checked) c.click(); });
  await page.reload();
  const st = await page.evaluate(() => fetch('/api/tablet', { headers: { 'X-Leggio': '1' } }).then((r) => r.json()));
  const tab = await (await browser.newContext({ viewport, hasTouch: true, locale: 'de-DE' })).newPage();
  const wrong = [];
  tab.on('pageerror', (e) => wrong.push(String(e)));
  await tab.goto(st.urls[0].url + st.pairing.path);
  await expect(tab.locator('#tabShelfList .row').first()).toBeVisible();
  return { tab, wrong };
}

test('Regal am Tablet: Bilder, eigene Stücke, Sortierung, schwere Stelle üben', async ({ page, leggio, browser }) => {
  await leggio.put('demo-rondo.pdf', 'Klassik/Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Klassik/Rondo.musicxml');
  await leggio.put('demo-wiegenlied.pdf', 'Wiegenlied.pdf');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).locator('.lift').click();
  await expect(page.locator('body')).toHaveClass(/has-score/);
  await page.evaluate(() => { // geübt, und an einer Stelle hakt es
    const { doc, score } = window.leggioApi.state;
    doc.practice = { n: score.measures.length, bars: { 2: '000', 4: '1121', 6: '000' }, names: { 4: '5' } };
    document.querySelector('#chkSkipRepeats').click(); // speichert
    document.querySelector('#chkSkipRepeats').click();
  });
  await page.waitForTimeout(800);
  await page.locator('#btnClose').click();
  const { tab, wrong } = await pair(page, browser);
  const own = tab.locator('#tabShelfList .row');
  await expect(own.filter({ hasText: 'Für Elise' })).toHaveCount(0); // Freies steht nicht zwischen den eigenen
  await expect(own.filter({ hasText: 'Wiegenlied' }).locator('.cover img')).toBeVisible();
  await tab.getByRole('button', { name: 'Zuletzt', exact: true }).tap();
  await expect(own.first()).toContainText('Rondo');
  await tab.locator('#tabShelfMaps .key', { hasText: 'Schwere Stellen' }).tap();
  await expect(tab.locator('.hard-row')).toHaveCount(1);
  await expect(tab.locator('.hard-row')).toContainText('Takt 5');
  await tab.locator('.hard-row').tap();
  await expect(tab.locator('#tabShelf')).toBeHidden();
  await expect.poll(() => tab.evaluate(() => window.leggioApi.state.range)).toEqual([3, 5]);
  await expect(tab.locator('#drillNow')).toBeVisible();
  expect(wrong).toEqual([]);
  await tab.context().close();
});

test('Klavierkurs am Tablet: Schritt öffnen, Erklärung, durchgespielt, nächster Schritt', async ({ page, browser }) => {
  const { tab, wrong } = await pair(page, browser, { width: 800, height: 1232 });
  await tab.locator('#tabShelfMaps .key', { hasText: 'Klavier lernen' }).tap();
  await tab.locator('.lesson.here .key').tap();
  const told = tab.locator('dialog.ask-box');
  await expect(told).toContainText('Schritt 1');
  await expect(page.locator('dialog.ask-box')).toHaveCount(0); // am Laptop liest sie niemand
  await tab.keyboard.press('Escape');
  await tab.evaluate(() => { // als hätte das Tablet selbst zugehört
    const piece = window.leggioApi.remote.piece.id;
    return fetch('/tablet/msg', { method: 'POST', headers: { 'X-Leggio': '1' }, body: JSON.stringify({ t: 'follow', piece, passed: 'smooth' }) });
  });
  await expect(tab.locator('#lessonAsk')).toContainText('Ohne Stocken');
  await tab.locator('#lessonAsk .key', { hasText: 'Noch mal' }).tap();
  await expect(tab.locator('#lessonAsk')).toBeHidden();
  await tab.locator('#btnTabShelf').tap();
  await expect(tab.locator('.lesson.here')).toContainText('2'); // Stand vom Laptop, die Seite „Klavier lernen“ geht gleich auf
  await tab.waitForTimeout(2100); // so oft darf ein Tablet öffnen
  await tab.locator('.lesson.here .key').tap();
  await expect(told).toContainText('Schritt 2');
  expect(wrong).toEqual([]);
  await tab.context().close();
});
