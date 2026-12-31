// Notenpult: Stück öffnen, vorspielen, umblättern, Ansichten, Eintragungen, Lied einfügen.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './buehne.mjs';

const app = (page, fn, arg) => page.evaluate(fn, arg);
/** Stück mit Noten aus dem Regal öffnen und warten, bis die Takte im Bild gefunden sind. */
async function open(page, leggio, name = 'Rondo', from = 'demo-rondo') {
  await leggio.put(`${from}.pdf`, `${name}.pdf`);
  await leggio.put(`${from}.musicxml`, `${name}.musicxml`);
  await page.reload();
  await page.locator('#library .row', { hasText: name }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => app(page, () => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
}
/** Anteil dunkler Punkte im sichtbaren Notenbild: 0 heißt leere Seite */
const ink = (page) => app(page, () => {
  let dark = 0, all = 0;
  for (const c of document.querySelectorAll('#stage canvas')) {
    const r = c.getBoundingClientRect();
    if (!c.width || r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight) continue;
    const copy = Object.assign(document.createElement('canvas'), { width: 600, height: 600 }), ctx = copy.getContext('2d');
    ctx.drawImage(c, 0, 0, 600, 600);
    const { data } = ctx.getImageData(0, 0, 600, 600);
    for (let i = 0; i < data.length; i += 16) { all++; if (data[i + 3] > 128 && data[i] < 160) dark++; }
  }
  return all ? dark / all : 0;
});

test('Vorspielen: es klingt, die Markierung läuft mit und Leggio blättert um', async ({ page, leggio }) => {
  test.setTimeout(90_000);
  await open(page, leggio);
  await app(page, () => leggioApi.jumpToMeasure(45)); // kurz vor dem Ende der zweiten Seite
  const before = await app(page, () => leggio.view.page);
  await page.locator('#btnPlay').click();
  await expect(page.locator('body')).toHaveClass(/listening/);
  await expect.poll(() => app(page, () => leggio.state?.measureIndex ?? 0), { timeout: 20_000 }).toBeGreaterThan(47);
  // Ohne Lautsprecher bleibt Firefox stumm (Chromium nicht) und Leggio sagt es
  const silent = page.getByText('Dieser Rechner gibt keinen Ton aus.');
  if (process.env.LEGGIO_STUMM) await expect(silent).toBeVisible();
  else {
    await expect.poll(() => app(page, async () => (await import('/src/input/synth.js')).canSound())).toBe(true);
    await expect(silent).toBeHidden();
  }
  await expect.poll(() => app(page, () => leggio.view.page), { timeout: 40_000 }).toBeGreaterThan(before);
  await page.locator('#btnPlay').click();
  await expect(page.locator('body')).not.toHaveClass(/listening/);
});

test('Zeilen: Eine Wiederholung, die aufs Bild passt, bleibt beim Vorspielen stehen', async ({ page, leggio }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await leggio.put('frei/mozart-rondo-alla-turca.pdf', 'Marsch.pdf');
  await leggio.put('frei/mozart-rondo-alla-turca.mxl', 'Marsch.mxl');
  await page.reload();
  await page.locator('#library .row', { hasText: 'Marsch' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => app(page, () => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
  await app(page, () => leggio.view.setLayout({ fit: 'rows', zoom: 1.5 }));
  await expect.poll(() => app(page, () => !!leggio.view._cut), { timeout: 20_000 }).toBe(true); // danach bricht nichts mehr neu um
  await expect(page.locator('.rows-title')).toHaveText(/Türkischer Marsch.*Wolfgang Amadeus Mozart/); // die gedruckte Überschrift fällt beim Schneiden weg
  await app(page, () => leggioApi.jumpToMeasure(50)); // kurz vor dem Sprung zurück zu Takt 45, eine Zeile darüber
  await page.waitForTimeout(1200); // bis der Sprung ausgerollt ist
  await app(page, () => {
    const { view } = leggio;
    view.scroller.scrollTop = view._rowOfMeasure(32).el.offsetTop; // so steht es, wenn man von vorn hierher gespielt hat
  });
  await page.waitForTimeout(500);
  await app(page, () => {
    window.seen = { tops: [], bars: [] };
    setInterval(() => { seen.tops.push(leggio.view.scroller.scrollTop); if (seen.bars.at(-1) !== leggio.state?.measureIndex) seen.bars.push(leggio.state?.measureIndex); }, 50);
  });
  await page.locator('#btnPlay').click();
  const back = () => app(page, () => seen.bars.findIndex((m, i) => i && m < seen.bars[i - 1] && m < 49));
  await expect.poll(back, { timeout: 40_000 }).toBeGreaterThan(0);
  await expect.poll(() => app(page, () => leggio.state.measureIndex), { timeout: 20_000 }).toBeGreaterThan(46);
  const { tops, bars } = await app(page, () => seen);
  expect(tops.every((t, i) => !i || t >= tops[i - 1] - 2), `Takte ${bars}; Stände ${[...new Set(tops)]}`).toBe(true);
  await page.locator('#btnPlay').click();
});

test('Blättern und Ansichten: Die Noten sind immer zu sehen', async ({ page, leggio }) => {
  await open(page, leggio);
  await expect.poll(() => ink(page)).toBeGreaterThan(0.005);
  const first = await page.locator('#pageInd').textContent();
  await page.keyboard.press('PageDown');
  await expect(page.locator('#pageInd')).not.toHaveText(first);
  await expect.poll(() => ink(page)).toBeGreaterThan(0.005);
  await page.keyboard.press('PageUp');
  await expect(page.locator('#pageInd')).toHaveText(first);
  await page.locator('#btnView').click();
  for (const fit of ['width', 'rows', 'height']) {
    await page.locator(`[data-fit="${fit}"]`).click();
    await expect(page.locator(`[data-fit="${fit}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => ink(page), fit).toBeGreaterThan(0.005);
  }
  for (let i = 0; i < 4; i++) await page.keyboard.press('+');
  await expect(page.locator('#zoomText')).not.toHaveText('100 %');
  await expect.poll(() => ink(page)).toBeGreaterThan(0.003);
});

test.describe('Tablet', () => {
  const upright = { width: 800, height: 1220 }, flat = { width: 1280, height: 740 };
  test.use({ viewport: upright, hasTouch: true });
  test('Drehen und „Höhe“: Die ganze Seite ist zu sehen, auch wenn vorher vergrößert war', async ({ page, leggio }) => {
    await open(page, leggio);
    /** Zoom und wie weit das Blatt über seine Fläche oder unter das Pult ragt */
    const seen = () => app(page, () => {
      const stage = document.querySelector('#stage').getBoundingClientRect(), pult = document.querySelector('.pult').getBoundingClientRect();
      const end = pult.top > 0 ? Math.min(stage.bottom, pult.top) : stage.bottom, { view } = leggio;
      const over = Math.max(...view.spreads[view.pager.index].slots.map((s) => { const r = s.el.getBoundingClientRect(); return Math.max(r.bottom - end, stage.top - r.top); }));
      return { zoom: view.zoom, whole: over <= 0 };
    });
    const pinch = (f) => app(page, (by) => { leggio.view.previewZoom(by, 400, 500); return leggio.view.commitZoom(by, 400, 500); }, f);
    await expect.poll(seen).toEqual({ zoom: 1, whole: true });
    await page.locator('#btnSetup').click();
    await page.locator('#btnView').click();
    await expect.poll(seen, 'Menü „Ansicht“ offen').toEqual({ zoom: 1, whole: true });
    await page.locator('#btnZoomIn').click();
    await page.locator('#btnZoomIn').click();
    await expect.poll(async () => (await seen()).zoom).toBe(1.32);
    await page.setViewportSize(flat);
    await expect.poll(seen, 'quer').toEqual({ zoom: 1, whole: true });
    await expect(page.locator('#zoomText')).toHaveText('100 %');
    await page.setViewportSize(upright);
    await expect.poll(async () => (await seen()).zoom, 'hochkant bleibt gemerkt').toBe(1.32);
    await page.locator('[data-fit="height"]').click();
    await expect.poll(seen, '„Höhe“').toEqual({ zoom: 1, whole: true });
    expect(await pinch(1.3)).toBe(1.3);
    expect(await pinch(0.82), 'fast ganz herausgezoomt').toBe(1);
    await expect.poll(seen).toEqual({ zoom: 1, whole: true });
  });
});

test('Schwere Stelle: steht in der Liste, wird wiederholt, bis sie dreimal ohne Stocken geht', async ({ page, leggio }) => {
  test.setTimeout(90_000);
  await open(page, leggio);
  await app(page, async () => {
    const n = leggio.score.measures.length;
    leggio.doc.practice = { n, bars: { ...Object.fromEntries(Array.from({ length: n }, (_, m) => [m, '000'])), 5: '011011' } };
    (await import('/src/annot/storage.js')).saveAnnotationDoc(leggio.doc);
  });
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await app(page, () => leggioApi.setFollowMode('ueben'));
  await expect(page.locator('.hard-text').first()).toHaveText('1 Stelle');
  await expect(page.locator('.hard-mark')).toHaveCount(0); // im Blatt nur auf Wunsch
  await page.locator('#btnHard').click();
  await page.locator('label', { hasText: 'Im Blatt anzeigen' }).click();
  await expect(page.locator('.hard-mark')).toBeVisible();
  await page.locator('label', { hasText: 'Im Blatt anzeigen' }).click();
  await expect(page.locator('.hard-mark')).toHaveCount(0);
  await page.locator('#hardList').getByRole('button', { name: 'Takt 6' }).click();
  await expect.poll(() => app(page, () => leggio.range)).toEqual([4, 6]);
  await expect(page.locator('#drillNow')).toContainText('○○○');
  await app(page, () => leggioApi.startListening('sim'));
  await expect(page.locator('#drillAsk')).toContainText('Takt 6 sitzt.', { timeout: 60_000 });
  await page.locator('#drillAsk').getByRole('button', { name: 'Fertig' }).click();
  await expect.poll(() => app(page, () => leggio.range)).toBe(null);
  await expect(page.locator('#drillNow')).toBeHidden();
});

test('Demo als Notensatz wird gesetzt und spielt', async ({ page }) => {
  await page.locator('#library .row', { hasText: 'Demo als Notensatz' }).getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect(page.locator('#stage svg:visible').first()).toBeVisible();
  await page.keyboard.press('p');
  await expect.poll(() => app(page, () => leggio.state?.measureIndex ?? 0), { timeout: 20_000 }).toBeGreaterThan(1);
});

test('Eintragungen: Fingersatz, Zeichen und Strich bleiben und werden im Noten-Ordner gesichert', async ({ page, leggio }) => {
  await open(page, leggio);
  const box = await page.locator('#stage').boundingBox(), at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.keyboard.press('g');
  await page.keyboard.press('3');
  await page.mouse.click(...at(0.3, 0.3));
  await page.keyboard.press('n');
  await page.locator('[data-value="mf"]').click();
  await page.mouse.click(...at(0.35, 0.45));
  await page.keyboard.press('s');
  await page.mouse.move(...at(0.25, 0.6));
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(...at(0.25 + i * 0.01, 0.6 + (i % 2) * 0.01));
  await page.mouse.up();
  const kinds = () => app(page, () => (leggio.doc?.items || []).map((i) => i.kind).sort());
  await expect.poll(kinds).toHaveLength(3);
  const set = await kinds();
  await page.keyboard.press('Control+z');
  await expect.poll(kinds).toHaveLength(2);
  await page.keyboard.press('Control+y');
  await expect.poll(kinds).toEqual(set);
  await expect.poll(() => { try { return readdirSync(join(leggio.dir, '.leggio', 'eintragungen')).length; } catch { return 0; } }).toBe(1);
  // Browserdaten weg: Die Eintragungen kommen aus dem Ordner zurück
  await app(page, () => localStorage.clear());
  await page.reload();
  await page.locator('#library .row', { hasText: 'Rondo' }).getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(kinds).toEqual(set);
});

test('Lied mit Akkorden einfügen: wird zu Klaviernoten', async ({ page }) => {
  // Über die echte Zwischenablage: Ein nachgebautes Einfügen-Ereignis kommt in Firefox leer an
  await app(page, () => { document.body.append(Object.assign(document.createElement('textarea'), { id: 'probe', value: '[Verse]\nC        G\nAlle Zeilen sind erfunden\nAm       F\nNur zum Testen hier\nC        G      C\nund das reicht mir' })); });
  await page.locator('#probe').focus();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await app(page, () => document.querySelector('#probe').remove());
  await page.keyboard.press('Control+v');
  await expect(page.locator('body')).toHaveClass(/has-song/, { timeout: 15_000 });
  await expect(page.locator('#stage svg:visible').first()).toBeVisible();
});
