// „Blatt“: Seite, Zeilen, Gesetzt für dasselbe Stück, und Seiten zuschneiden. Eintragungen bleiben dabei an ihrer Note.
import { expect, test } from './buehne.mjs';

const open = async (page, leggio) => {
  await leggio.put('demo-rondo.pdf', 'Rondo.pdf');
  await leggio.put('demo-rondo.musicxml', 'Rondo.musicxml');
  await page.reload();
  await again(page);
};
const again = async (page) => {
  await page.locator('#library .row', { hasText: 'Rondo' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
};
const sheet = async (page, name) => {
  if (await page.evaluate(() => document.body.dataset.deck) !== 'view') await page.locator('#btnView').click();
  await page.locator(`[data-sheet="${name}"]`).click();
  await expect(page.locator(`[data-sheet="${name}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => [leggio.kind, leggio.view.continuous || false]), name).toEqual([name === 'set' ? 'xml' : 'pdf', name === 'rows']);
};
/** Takt und Höhe über der obersten Notenlinie (in Linienabständen), wo die Eintragungen gerade zu sehen sind */
const spots = (page) => page.evaluate(async () => {
  const { hitMeasure } = await import('/src/score/layout.js');
  return [...document.querySelectorAll('.annot')].map((e) => {
    const r = e.parentNode.getBoundingClientRect(), x = r.left + parseFloat(e.style.left), y = r.top + parseFloat(e.style.top), a = leggio.view.anchorFromPoint(x, y);
    return a && { bar: hitMeasure(leggio.layout, a.page, a.x, a.y).measureIndex, x: a.x, y: a.y };
  });
});

test('Fingersatz bleibt in jeder Ansicht an seiner Note, auch einer, der in „Gesetzt“ entsteht', async ({ page, leggio }) => {
  await open(page, leggio);
  await sheet(page, 'set');
  await page.keyboard.press('Escape');
  await page.locator('.act[data-activity="write"]').click();
  // Über den dritten Takt
  const at = await page.evaluate(() => { const v = leggio.view, m = v.measures[2], r = v.sheets[0].el.getBoundingClientRect(); return { x: r.left + v.beatX(m, 1), y: r.top + m.top - 2 * v.systems[m.sys].staves[0].spacing }; });
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => page.evaluate(() => leggio.doc.items.map((i) => [i.kind, i.anchor.mode]))).toEqual([['finger', 'pdf']]);
  // Leggio sucht die Schläge im Druck im Hintergrund, manchmal erst nach dem Eintragen. Die Zahl bleibt trotzdem an ihrer Note
  await expect.poll(() => page.evaluate(() => !!leggio.layout.spots), { timeout: 20_000 }).toBe(true);
  const [first] = await spots(page);
  expect(first.bar).toBe(2);
  const box = await page.locator('.annot').boundingBox();
  expect(Math.abs(box.x + box.width / 2 - at.x)).toBeLessThan(12); // springt nach dem Tippen nicht weg
  await page.locator('#btnDone').click();
  for (const name of ['page', 'rows', 'set']) {
    await sheet(page, name);
    await expect.poll(async () => (await spots(page))[0]?.bar, name).toBe(2);
    const [s] = await spots(page);
    expect(Math.abs(s.x - first.x), name).toBeLessThan(0.004);
    expect(Math.abs(s.y - first.y), name).toBeLessThan(0.004);
  }
  // Gemerkt für dieses Stück
  await page.reload();
  await again(page);
  await expect.poll(() => page.evaluate(() => leggio.kind)).toBe('xml');
  await expect.poll(async () => (await spots(page))[0]?.bar).toBe(2);
});

test('Vorspielen läuft in „Gesetzt“ mit, beim Wechsel bleibt der Takt', async ({ page, leggio }) => {
  await open(page, leggio);
  await sheet(page, 'set');
  await page.keyboard.press('Escape');
  await page.locator('#btnPlay').click();
  await expect.poll(() => page.evaluate(() => leggio.state?.measureIndex ?? 0), { timeout: 20_000 }).toBeGreaterThan(2);
  await expect(page.locator('.xml-content .hl-layer.on')).toHaveCount(1);
  await sheet(page, 'page');
  await expect(page.locator('.pdf-page .hl-layer.on')).toHaveCount(1);
  expect(await page.evaluate(() => leggio.listening)).toBe(true);
});

test('Zuschneiden: Rand weg, Eintragungen und Takte bleiben, nach dem Neuladen auch', async ({ page, leggio }) => {
  await open(page, leggio);
  const seen = () => page.evaluate(() => { const s = leggio.view.slots[0], f = (s.frame || s.el).getBoundingClientRect(); return { w: f.width, h: f.height, sheet: s.w, corner: leggio.view.anchorFromPoint(f.left + 2, f.top + 2) }; });
  const before = await seen();
  expect(before.corner.x).toBeLessThan(0.02);
  await page.locator('#btnTitle').click();
  await page.locator('#btnCrop').click();
  await page.getByRole('button', { name: 'Ganze Seite', exact: true }).click();
  const dot = page.locator('.scan-dot').first(), b = await dot.boundingBox(), sheetBox = await page.locator('.crop-page').boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + sheetBox.width * 0.08, y + sheetBox.height * 0.05, { steps: 4 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(page.locator('#cropSheet')).toBeHidden();
  const crop = await page.evaluate(() => leggio.doc.crop[1]);
  expect(crop[0]).toBeCloseTo(0.08, 1);
  expect(crop[1]).toBeCloseTo(0.05, 1);
  await expect.poll(async () => (await seen()).corner.x).toBeCloseTo(crop[0], 1);
  const after = await seen();
  expect(after.sheet).toBeGreaterThan(before.sheet); // die Noten sind größer geworden
  // „Zeilen“ kommt damit zurecht
  await sheet(page, 'rows');
  await expect(page.locator('.pdf-row canvas').first()).toBeAttached();
  await sheet(page, 'page');
  await page.reload();
  await again(page);
  expect(await page.evaluate(() => leggio.doc.crop[1])).toEqual(crop);
  await expect.poll(async () => (await seen()).corner.x).toBeCloseTo(crop[0], 1);
  await page.locator('#btnTitle').click();
  await page.locator('#btnCrop').click();
  await page.getByRole('button', { name: 'Alle Seiten wieder ganz' }).click();
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect.poll(async () => (await seen()).corner.x).toBeLessThan(0.02);
  expect(await page.evaluate(() => 'crop' in leggio.doc)).toBe(false);
});

test.describe('Laptop und Tablet', () => {
  test.use({ homeNet: true });
  test('Der Zuschnitt gilt auf beiden, „Gesetzt“ wählt jedes Gerät für sich', async ({ page, leggio, browser }) => {
    await open(page, leggio);
    await page.evaluate(() => fetch('/api/tablet/start', { method: 'POST', headers: { 'X-Leggio': '1' } }));
    await page.reload();
    await again(page);
    const st = await page.evaluate(() => fetch('/api/tablet', { headers: { 'X-Leggio': '1' } }).then((r) => r.json()));
    const tab = await (await browser.newContext({ viewport: { width: 800, height: 1280 }, hasTouch: true, locale: 'de-DE' })).newPage(), wrong = [];
    tab.on('pageerror', (e) => wrong.push(String(e)));
    await tab.goto(st.urls[0].url + st.pairing.path);
    await expect.poll(() => tab.evaluate(() => window.leggioApi?.state.layoutStatus), { timeout: 20_000 }).toBe('ready');
    await tab.locator('#btnSetup').click();
    await tab.locator('#btnView').click();
    await tab.locator('[data-sheet="set"]').click();
    await expect.poll(() => tab.evaluate(() => leggioApi.state.kind)).toBe('xml');
    expect(await tab.evaluate(() => { const r = [...document.querySelectorAll('.deck[data-for="view"] .key')].filter((k) => k.offsetWidth); return r.every((k) => k.getBoundingClientRect().right <= innerWidth + 1 && k.scrollWidth <= k.clientWidth + 1); })).toBe(true);
    expect(await page.evaluate(() => leggio.kind)).toBe('pdf');
    await tab.keyboard.press('Escape');
    await tab.locator('#btnTitle').click();
    await tab.locator('#btnCrop').click();
    await tab.locator('#cropKeys .lit').click(); // der Vorschlag
    const crop = () => leggioApi.state.pdf.crop;
    await expect.poll(() => page.evaluate(crop)).not.toBe(null);
    expect(await page.evaluate(crop)).toEqual(await tab.evaluate(crop));
    // und zurück vom Laptop
    await page.locator('#btnTitle').click();
    await page.locator('#btnCrop').click();
    await page.getByRole('button', { name: 'Alle Seiten wieder ganz' }).or(page.getByRole('button', { name: 'Ganze Seite', exact: true })).first().click();
    for (const t of await page.locator('#cropStrip .scan-thumb').all()) { await t.click(); await page.getByRole('button', { name: 'Ganze Seite', exact: true }).click(); }
    await page.locator('#cropKeys .lit').click();
    await expect.poll(() => tab.evaluate(crop)).toBe(null);
    expect(wrong).toEqual([]);
  });
});
