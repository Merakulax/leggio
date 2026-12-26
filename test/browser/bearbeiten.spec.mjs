// Noten bearbeiten: importierte MusicXML ohne PDF Takt für Takt ändern. Die Datei im Noten-Ordner bleibt dabei, wie sie ist.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './buehne.mjs';

const n = (step, octave, extra = '') => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type>${extra}</note>`;
const REST = '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>';
const start = (more = '') => `<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>${more}</attributes>`;
const part = (id, bars) => `<part id="${id}">${bars.map((b, i) => `<measure number="${i + 1}">${b}</measure>`).join('')}</part>`;
const XML = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Violine</part-name></score-part><score-part id="P2"><part-name>Klavier</part-name></score-part></part-list>${
  part('P1', [start('<staff-details print-object="no"/>') + REST, REST, REST, REST])}${
  part('P2', [start() + n('C', 5) + n('D', 5) + n('E', 5) + n('F', 5), n('G', 4) + n('A', 4) + n('B', 4) + n('C', 5), n('E', 4) + n('F', 4) + n('G', 4), n('C', 4) + n('D', 4) + n('E', 4) + n('C', 4)])}</score-partwise>`;

const tones = (page) => page.evaluate(() => leggio.score?.performance.flatMap((p) => leggio.score.events[p.eventId].pitches).join(' ') ?? '');
const openBar = async (page, x) => { // Mitte des Takts antippen, wie ihn das Blatt zeigt
  const box = await page.locator('.xml-sheet').first().boundingBox();
  await page.mouse.click(box.x + box.width * x, box.y + box.height * 0.6);
};

test('Importierte Noten: leere Zeile fehlt, Takt ändern, zurück am Pult, wieder wie in der Datei', async ({ page, leggio }) => {
  const file = join(leggio.dir, 'Probe.musicxml');
  writeFileSync(file, XML);
  await page.reload();
  const open = () => page.locator('#library .row', { hasText: 'Probe' }).first().getByRole('button', { name: 'Öffnen', exact: true }).click();
  await open();
  await expect(page.locator('#btnCheck')).toBeVisible();
  expect(await page.evaluate(() => leggio.xmlText.match(/<part /g).length), 'die versteckte leere Zeile').toBe(1);
  await expect.poll(() => tones(page)).not.toBe('');
  const before = await tones(page);

  await page.locator('#btnCheck').click();
  await expect(page.locator('#pieceName')).toHaveText('Probe');
  // Takt 3 ist zu kurz und steht deshalb in der Leiste
  await page.getByRole('button', { name: /^Takt 3/ }).click();
  await expect(page.locator('#dlgEdit')).toBeVisible();
  await expect(page.locator('#edOpen')).toContainText('Noch offen');
  await expect(page.locator('#dlgEdit .ed-page .hd')).toHaveCount(3);
  await page.locator('#dlgEdit').getByRole('button', { name: 'Abbrechen' }).click();

  await openBar(page, 0.2);
  await expect(page.locator('#dlgEdit')).toBeVisible();
  await expect(page.locator('#edOpen')).toHaveText('Die Taktlänge geht auf.');
  const heads = page.locator('#dlgEdit .ed-page .hd');
  await expect(heads).toHaveCount(4);
  const head = await heads.nth(1).boundingBox();
  await page.mouse.click(head.x + head.width / 2, head.y + head.height / 2);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.locator('#dlgEdit').getByRole('button', { name: 'Übernehmen', exact: true }).click();
  await expect(page.locator('#saveMeta')).toContainText('Gespeichert');

  await page.locator('#btnDone').click();
  await expect(page.locator('#pieceTitle')).toHaveText('Probe');
  await expect.poll(() => tones(page)).not.toBe('');
  const after = await tones(page);
  expect(after).not.toBe(before);
  expect(after.split(' ').length).toBe(before.split(' ').length);
  expect(readFileSync(file, 'utf8'), 'die Datei selbst').toBe(XML);

  // Über das Regal geöffnet: wieder mit den Änderungen
  await page.locator('#btnClose').click();
  await open();
  await expect.poll(() => tones(page)).toBe(after);

  await page.locator('#btnCheck').click();
  await page.locator('#btnReset').click();
  await expect(page.locator('#btnReset')).toBeDisabled();
  await page.locator('#btnDone').click();
  await expect(page.locator('#pieceTitle')).toHaveText('Probe');
  await expect.poll(() => tones(page)).toBe(before);
});
