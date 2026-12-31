// Finger, Maus oder Stift auf den Noten liegen lassen: dorthin springen und kurz hineinhören. Echte Touch-Ereignisse gibt es nur über CDP.
import { expect, test } from './buehne.mjs';

const app = (page, fn, arg) => page.evaluate(fn, arg);
test.use({ hasTouch: true });
test.skip(({ browserName }) => browserName !== 'chromium', 'Berührungen lassen sich nur in Chromium nachstellen');

async function open(page, leggio, name = 'Rondo') {
  for (const end of ['pdf', 'musicxml']) await leggio.put(`demo-${name.toLowerCase()}.${end}`, `${name}.${end}`);
  await page.reload();
  await page.locator('#library .row', { hasText: `${name}` }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await expect.poll(() => app(page, () => leggio.layoutStatus), { timeout: 20_000 }).toBe('ready');
  await page.waitForTimeout(400);
}
/** Bildschirmstelle eines Schlags in einem sichtbaren Takt */
const spot = (page, mi, beat) => app(page, async ([m, b]) => {
  const { beatX, measureRect } = await import('/src/score/layout.js');
  const r = measureRect(leggio.layout, m), s = leggio.view.slots.find((q) => q.page === r.page).el.getBoundingClientRect();
  return { x: s.left + beatX(leggio.layout, m, b, leggio.score.measures[m].beats) * s.width, y: s.top + ((r.top + r.bottom) / 2) * s.height };
}, [mi, beat]);
async function finger(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ ...p, id })) });
  return { down: (...p) => send('touchStart', ...p), move: (...p) => send('touchMove', ...p), up: () => send('touchEnd') };
}
const where = (page) => app(page, () => (leggio.state ? { mi: leggio.state.measureIndex, beat: leggio.score.events.find((e) => e.id === leggio.score.performance[leggio.state.perfIndex].eventId).beatInMeasure, page: leggio.view.page } : null));
const hidden = (page) => app(page, () => document.body.classList.contains('chrome-hidden'));
const card = '#passMenu';
/** Zwei Takte der ersten Seite, die nur einmal vorkommen, und ein Takt, der mehrfach vorkommt */
const bars = (page) => app(page, async () => {
  const { passesOf } = await import('/src/score/passes.js');
  const n = (m) => passesOf(leggio.score, m).length, all = leggio.score.measures.map((_, m) => m).filter((m) => leggio.view.visiblePages().includes(leggio.layout.systems[leggio.layout.measures[m]?.system]?.page));
  return { once: all.filter((m) => n(m) === 1), twice: all.filter((m) => n(m) > 1), beats: Object.fromEntries(all.map((m) => [m, [...new Set(leggio.score.events.filter((e) => e.measureIndex === m).map((e) => e.beatInMeasure))]])) };
});

test('Finger liegen lassen: springt genau dorthin, schieben zielt, „Anhören“ klingt', async ({ page, leggio }) => {
  await open(page, leggio);
  const f = await finger(page), { once, beats } = await bars(page);
  const [, a, b] = once, beat = beats[b].at(-1), first = await page.locator('#pageInd').textContent();
  // liegen lassen, zu einer anderen Note schieben, loslassen
  const pa = await spot(page, a, 0), pb = await spot(page, b, beat);
  await f.down(pa);
  await expect(page.locator(card)).toBeVisible();
  expect(await where(page)).toBe(null); // noch wird nur gezeigt
  await f.move({ x: (pa.x + pb.x) / 2, y: pb.y });
  await f.move({ x: pb.x - 3, y: pb.y }); // knapp vor der Note zählt sie schon
  await f.up();
  await expect.poll(() => where(page)).toEqual({ mi: b, beat, page: 1 });
  expect(await page.locator('#pageInd').textContent()).toBe(first);
  // anhören und stoppen
  const hear = page.locator('#passHear');
  await expect(hear).toHaveText('Anhören');
  await hear.tap();
  await expect(hear).toHaveText('Stopp');
  await expect(hear).toHaveText('Anhören', { timeout: 10_000 }); // eine Taktlänge, dann ist Schluss
  await hear.tap();
  await expect(hear).toHaveText('Stopp');
  await hear.tap();
  await expect(hear).toHaveText('Anhören');
  expect((await where(page)).mi).toBe(b);
  await expect(page.locator(card)).toBeHidden({ timeout: 8_000 });
});

test('Kurz tippen, zwei Finger und Wischen bleiben, wie sie waren', async ({ page, leggio }) => {
  await open(page, leggio);
  const f = await finger(page), { once } = await bars(page), pa = await spot(page, once[1], 0), first = await page.locator('#pageInd').textContent();
  // kurz tippen: Pult weg, Pult da
  const box = await page.locator('#stage').boundingBox(), mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const was = await hidden(page);
  await f.down(mid); await f.up();
  await expect.poll(() => hidden(page)).toBe(!was);
  // zweiter Finger: kein Sprung
  const before = await where(page);
  await f.down(pa); await f.down(pa, { x: pa.x + 150, y: pa.y + 60 });
  await page.waitForTimeout(600);
  await f.up();
  expect(await where(page)).toEqual(before);
  await expect(page.locator(card)).toBeHidden();
  // langsam wischen: blättert und springt nicht
  const from = { x: box.x + box.width * 0.85, y: mid.y };
  await f.down(from);
  for (let i = 1; i <= 20; i++) { await f.move({ x: from.x - i * box.width * 0.035, y: from.y }); await page.waitForTimeout(30); }
  await f.up();
  await expect(page.locator('#pageInd')).not.toHaveText(first);
  expect(await where(page)).toEqual(before);
});

test('Maus halten springt, klicken blättert; bei mehreren Durchgängen wird gefragt', async ({ page, leggio }) => {
  await open(page, leggio, 'Minuet');
  const { twice } = await bars(page), first = await page.locator('#pageInd').textContent();
  expect(twice.length).toBeGreaterThan(1);
  const p = await spot(page, twice[1], 0);
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.waitForTimeout(600); await page.mouse.up();
  await expect(page.locator('#passRow button')).toHaveCount(2);
  await expect(page.locator('#passHear')).toBeVisible();
  await page.locator('#passRow button').nth(1).click();
  await expect.poll(async () => (await where(page))?.mi).toBe(twice[1]);
  expect(await app(page, () => leggio.state.perfIndex)).toBeGreaterThan(await app(page, async (m) => (await import('/src/score/passes.js')).passesOf(leggio.score, m)[0].perfIndex, twice[1]));
  await expect(page.locator('#pageInd')).toHaveText(first);
  const box = await page.locator('#stage').boundingBox();
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2);
  await expect(page.locator('#pageInd')).not.toHaveText(first);
});

test('Stift: liegen lassen springt, danach bewegt schreibt er', async ({ page, leggio }) => {
  await open(page, leggio);
  const cdp = await page.context().newCDPSession(page), { once } = await bars(page), p = await spot(page, once[3], 0), q = await spot(page, once[5], 0);
  const pen = (type, at) => cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: 0.5 });
  const items = () => app(page, () => (leggio.doc.items || []).length);
  await pen('mousePressed', p); await page.waitForTimeout(600);
  await expect(page.locator(card)).toBeVisible();
  await pen('mouseReleased', p);
  await expect.poll(async () => (await where(page))?.mi).toBe(once[3]);
  expect(await items()).toBe(0);
  await pen('mousePressed', q); await page.waitForTimeout(600);
  for (let i = 1; i <= 8; i++) await pen('mouseMoved', { x: q.x + i * 6, y: q.y + (i % 2) * 5 });
  await pen('mouseReleased', { x: q.x + 48, y: q.y });
  await expect.poll(items).toBe(1);
  expect((await where(page)).mi).toBe(once[3]);
});
