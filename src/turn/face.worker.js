// Gesicht im Kamerabild finden (Google MediaPipe Face Landmarker), abseits der Noten und des Tons. Bilder verlassen das Gerät nie.
import { FaceLandmarker } from '../../vendor/mediapipe/vision_bundle.mjs';
import { readFace } from './facegestures.js';

const vendor = (name) => new URL(`../../vendor/mediapipe/${name}`, import.meta.url).href;
/** Die großen Teile liegen gepackt bei, sonst wären sie mehr als doppelt so groß. */
async function unpack(name) {
  const r = await fetch(vendor(name));
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// Die Bibliothek schreibt auch bloße Hinweise als Fehler in die Konsole
const { error } = console;
console.error = (...a) => (/^(INFO|W\d{4}|I\d{4})\b/.test(a[0]) ? console.debug(...a) : error(...a));

// Heißt die Grafik „llvmpipe“ (Linux ohne Grafikkarte), gibt die Bibliothek auf, obwohl sie dort nur Bilder kopiert
const { getParameter } = WebGL2RenderingContext.prototype;
WebGL2RenderingContext.prototype.getParameter = function (p) {
  const v = getParameter.call(this, p);
  return p === this.RENDERER && /llvmpipe/.test(v) ? 'WebGL' : v;
};

let finder = null;
async function load() {
  // Gerechnet wird ohne Grafikkarte, aber die Bilder nimmt die Bibliothek nur über WebGL an
  if (!new OffscreenCanvas(1, 1).getContext('webgl2')) { self.postMessage({ t: 'failed', name: 'NoWebGL' }); return false; }
  const [wasm, model] = await Promise.all([unpack('vision_wasm_module_internal.wasm.gz'), unpack('face_landmarker.task.gz')]);
  const wasmBinaryPath = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
  try {
    finder = await FaceLandmarker.createFromOptions({ wasmLoaderPath: vendor('vision_wasm_module_internal.js'), wasmBinaryPath }, {
      baseOptions: { modelAssetBuffer: new Uint8Array(model), delegate: 'CPU' },
      runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true,
    });
  } finally { URL.revokeObjectURL(wasmBinaryPath); }
  return true;
}

self.onmessage = async ({ data }) => {
  if (data.t === 'load') {
    try { if (await load()) self.postMessage({ t: 'ready' }); } catch (e) { self.postMessage({ t: 'failed', error: e?.message || String(e) }); }
    return;
  }
  let face = null;
  try {
    const r = finder.detectForVideo(data.frame, data.at);
    if (r.faceLandmarks.length) face = readFace(r.faceLandmarks[0], r.facialTransformationMatrixes[0].data, data.frame.width / data.frame.height);
  } catch (e) { self.postMessage({ t: 'failed', error: e?.message || String(e) }); return; } finally { data.frame.close(); }
  self.postMessage({ t: 'face', face, at: data.at });
};
