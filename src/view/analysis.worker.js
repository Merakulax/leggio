// Notenlinien, Taktstriche und Taktzuordnung im Hintergrund berechnen (siehe pageanalysis.js).
import { createAnalysis } from './analysis.js';

const run = createAnalysis();
self.onmessage = (e) => {
  const { id, op, args } = e.data;
  try { self.postMessage({ id, ok: true, value: run[op](...args) ?? null }); } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
