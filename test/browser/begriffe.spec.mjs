// Begriffe: Spielanweisungen im Blatt markieren, erklären und suchen, auch auf einem Scan ohne Netz.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, sample, test } from './buehne.mjs';

const row = (page, name) => page.locator('#termList .key', { hasText: name }).first();

/** Das Wiegenlied („Fine“, „D.C. al Fine“) im eigenen Notensatz öffnen */
async function engraved(page) {
  await page.waitForFunction(() => window.leggioApi);
  await page.evaluate((text) => leggioApi.openFiles([new File([text], 'Wiegenlied.musicxml')]), await readFile(sample('demo-wiegenlied.musicxml'), 'utf8'));
  await page.waitForFunction(() => window.leggio.view?.sheets?.[0]?.svg.querySelector('text'));
}

/** Eine PDF, die nur aus einem Bild besteht, wie vom Scanner. */
function scanPdf(jpeg, w, h) {
  const parts = [Buffer.from('%PDF-1.4\n')], at = [];
  const add = (head, body) => { at.push(parts.reduce((n, p) => n + p.length, 0)); parts.push(Buffer.from(`${at.length} 0 obj\n${head}\n`), ...(body ? [Buffer.from('stream\n'), body, Buffer.from('\nendstream\n')] : []), Buffer.from('endobj\n')); };
  const paint = Buffer.from(`q 595 0 0 ${Math.round((595 * h) / w)} 0 0 cm /I Do Q`);
  add('<</Type/Catalog/Pages 2 0 R>>');
  add('<</Type/Pages/Kids[3 0 R]/Count 1>>');
  add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 ${Math.round((595 * h) / w)}]/Contents 4 0 R/Resources<</XObject<</I 5 0 R>>>>>>`);
  add(`<</Length ${paint.length}>>`, paint);
  add(`<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>`, jpeg);
  const xref = parts.reduce((n, p) => n + p.length, 0);
  parts.push(Buffer.from(`xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${at.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`));
  return Buffer.concat(parts);
}

test('Eigener Notensatz: Begriffe stehen im Pult, im Blatt markiert, und die Karte erklärt sie', async ({ page }) => {
  await engraved(page);
  await page.locator('#btnView').click();
  await page.locator('#btnTerms').click();
  await expect(row(page, 'D.C. al Fine')).toBeVisible();
  await expect(page.locator('.term-mark')).toHaveCount(2);

  const mark = await page.locator('.term-mark').first().boundingBox();
  await page.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
  await expect(page.locator('.term-card')).toContainText('Hier endet das Stück');
  await page.keyboard.press('Escape');
  await expect(page.locator('.term-card')).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-deck', 'terms');

  // Suche: auch, was nicht im Stück steht
  await page.locator('#termSearch').fill('dolce');
  await page.keyboard.press('Enter');
  await expect(page.locator('.term-card')).toContainText('Weicher, runder Ton');
  // Klangbeispiel: startet, hört auf Wunsch auf und verstummt mit der Karte
  const hear = page.locator('.term-hear');
  await hear.click();
  await expect(hear).toHaveText('Stopp');
  await hear.click();
  await expect(hear).toHaveText('Anhören');
  await page.keyboard.press('Escape'); // der Fokus ist in der Karte: Sie geht zu, das Deck bleibt
  await page.keyboard.press('w');
  await expect(page.locator('.term-mark')).toHaveCount(0);
  await expect(page.locator('.term-card')).toBeHidden();
});

test('Scan: Wörter werden aus dem Bild gelesen, auf diesem Rechner, und bleiben beim Stück', async ({ page, leggio, context }) => {
  test.setTimeout(90_000);
  const away = [];
  page.on('request', (r) => { if (!/^(blob|data):/.test(r.url()) && !r.url().startsWith(leggio.url)) away.push(r.url()); });
  await engraved(page);
  const paper = await context.newPage(), svg = await page.evaluate(() => { const s = leggio.view.sheets[0].svg, c = s.cloneNode(true), b = s.getBoundingClientRect(); c.setAttribute('width', '1700'); c.setAttribute('height', String((1700 * b.height) / b.width)); return c.outerHTML; });
  await paper.setViewportSize({ width: 1700, height: 1200 });
  await paper.setContent(`<body style="margin:0;background:#fff">${svg}`);
  await writeFile(join(leggio.dir, 'Scan.pdf'), scanPdf(await paper.screenshot({ type: 'jpeg', quality: 90 }), 1700, 1200));
  await paper.close();

  await page.reload();
  await page.locator('#library .row', { hasText: 'Scan' }).locator('.cover').click();
  await expect(page.locator('#stage canvas').first()).toBeVisible();
  await page.keyboard.press('w');
  await expect(row(page, /fine/i)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.term-mark').first()).toBeAttached();
  expect(Object.keys(await page.evaluate(() => window.leggio.doc.words.pages))).toEqual(['1']);
  expect(away).toEqual([]);
});
