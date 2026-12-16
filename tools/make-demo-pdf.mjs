/**
 * PSheetHero – erzeugt aus einer MusicXML-Datei ein A4-PDF (mit OSMD in Headless-Chrome gesetzt)
 * und die passende Seitenzuordnung <name>.pagemap.json – für Demos des PDF-Modus.
 *
 * Aufruf (Entwicklungswerkzeug, braucht Playwright + Chrome):
 *   node tools/make-demo-pdf.mjs samples/demo-minuet.musicxml [zoom=1.2]
 * Umgebungsvariablen: OSMD_PATH (Standard vendor/osmd/opensheetmusicdisplay.min.js),
 *   CHROME (Standard /usr/bin/google-chrome)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const input = process.argv[2] || 'samples/demo-minuet.musicxml';
const zoom = parseFloat(process.argv[3] || '1.2');
const osmdPath = process.env.OSMD_PATH || join(root, 'vendor/osmd/opensheetmusicdisplay.min.js');
const xml = readFileSync(join(root, input), 'utf8');

let chromium;
try { ({ chromium } = await import('playwright')); } catch {
  const req = createRequire(import.meta.url);
  ({ chromium } = req(join(process.env.NODE_PATH || '/opt/node22/lib/node_modules', 'playwright')));
}

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const page = await browser.newPage();
await page.setContent(`<!DOCTYPE html><html><head><style>
  @page { size: A4; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
  #osmd { width: 794px; }
  #osmd > div { break-after: page; overflow: hidden; height: 1122px; }
  #osmd > div:last-child { break-after: auto; }
  #osmd svg { display: block; }
</style></head><body><div id="osmd"></div></body></html>`);
await page.addScriptTag({ content: readFileSync(osmdPath, 'utf8') });
const pageMap = await page.evaluate(async ({ xml, zoom }) => {
  const osmd = new window.opensheetmusicdisplay.OpenSheetMusicDisplay('osmd', {
    autoResize: false, backend: 'svg', pageFormat: 'A4_P', drawPartNames: false, newPageFromXML: false, drawCredits: false, drawTitle: true, drawComposer: true,
  });
  await osmd.load(xml);
  osmd.Zoom = zoom;
  osmd.render();
  return osmd.GraphicSheet.MusicPages.map((p, i) => {
    let first = Infinity;
    for (const sys of p.MusicSystems) for (const col of sys.GraphicalMeasures) for (const gm of col) {
      if (gm?.parentSourceMeasure) first = Math.min(first, gm.parentSourceMeasure.measureListIndex);
    }
    return { page: i + 1, firstMeasureIndex: Number.isFinite(first) ? first : 0 };
  });
}, { xml, zoom });
const out = join(root, input.replace(/\.(musicxml|xml)$/i, '.pdf'));
await page.pdf({ path: out, format: 'A4', printBackground: true, margin: { top: 0, bottom: 0, left: 0, right: 0 } });
writeFileSync(out.replace(/\.pdf$/, '.pagemap.json'), JSON.stringify({ source: basename(input), pageMap }, null, 2) + '\n');
console.log(`${out}: ${pageMap.length} Seiten`, JSON.stringify(pageMap));
await browser.close();
