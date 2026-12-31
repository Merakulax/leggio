// Ein Foto öffnen, geraderücken und als JPEG zurückgeben, im Hintergrund (am Tablet dauert es einige Sekunden).
import { findPage, flatten } from './flatten.js';

const MOST = 4200, VIEW = 1600; // längste Seite, mit der gerechnet und die beim Ziehen der Ecken gezeigt wird

async function jpeg(img, quality) {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return c.convertToBlob({ type: 'image/jpeg', quality });
}

/** Foto zeichnen, um turn Vierteldrehungen nach rechts gedreht. */
function draw(bitmap, turn, most) {
  const k = Math.min(1, most / Math.max(bitmap.width, bitmap.height)), w = Math.round(bitmap.width * k), h = Math.round(bitmap.height * k), side = turn % 2;
  const c = new OffscreenCanvas(side ? h : w, side ? w : h), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((turn * Math.PI) / 2);
  ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
  return c;
}

/** @param {{blob:Blob, turn:number, quad?:number[][]|null}} job  quad: Ecken in Anteilen des Fotos, null = ganzes Foto, fehlt = selbst suchen */
async function work({ blob, turn, quad }) {
  const t0 = performance.now();
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const c = draw(bitmap, turn, MOST), { width, height } = c, img = { data: c.getContext('2d').getImageData(0, 0, width, height).data, width, height };
  const view = await draw(bitmap, turn, VIEW).convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  const size = [bitmap.width, bitmap.height];
  bitmap.close();
  const share = (q) => q && q.map(([x, y]) => [x / width, y / height]);
  let found = null;
  let corners = quad ? quad.map(([x, y]) => [x * width, y * height]) : null, sure = quad !== undefined;
  if (quad === undefined) { const f = found = findPage(img); sure = f.sure; corners = f.sure ? f.quad : null; }
  const page = flatten(img, corners, { cut: quad === undefined }); // von Hand gesetzte Ecken gelten, wie sie sind
  return {
    jpeg: await jpeg(page, 0.88), view, width: page.width, height: page.height, sure, staves: page.staves, sharp: page.sharp, photoSpacing: page.photoSpacing,
    quad: share(corners),
    // Für die Auswertung (docs/FOTOS.md, „Test-Scans“): Bruchteile des gedrehten Fotos, Zeilen in Pixeln der geraden Seite
    trace: {
      turn, by: quad === undefined ? 'auto' : quad ? 'hand' : 'ganz', size, used: [width, height], quad: share(corners), sure, ...(found && !found.sure ? { why: found.why, guess: share(found.guess) } : {}),
      page: [page.width, page.height], staves: page.staves, systems: page.systems.map((s) => [s.x0, s.top, s.x1, s.bottom, s.staffIdx.length, s.measures?.length ?? 0].map(Math.round)), spacing: page.spacing, photoSpacing: page.photoSpacing, sharp: page.sharp, cuts: page.cuts, skew: page.skew, bend: page.bend, ms: Math.round(performance.now() - t0),
    },
  };
}

self.onmessage = async (e) => {
  const { id, job } = e.data;
  try { self.postMessage({ id, ok: true, value: await work(job) }); } catch (err) { self.postMessage({ id, ok: false, error: err?.message || String(err) }); }
};
