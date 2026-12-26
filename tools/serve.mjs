// Lokaler Server: statische Dateien + Werkstatt-API (tools/api.mjs). Aufruf: node tools/serve.mjs [port]
import http from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi, readBody } from './api.mjs';
import { configDir } from './config.mjs';
import { createTabletShare } from './tablet.mjs';

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.xml': 'application/xml', '.musicxml': 'application/xml', '.mxl': 'application/octet-stream',
  '.pdf': 'application/pdf', '.mid': 'audio/midi', '.midi': 'audio/midi', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.ogg': 'audio/ogg',
};

/** Nur Anfragen an localhost zulassen (Schutz gegen DNS-Rebinding). */
export function hostAllowed(host, port) {
  if (!host) return false;
  const h = String(host).toLowerCase();
  return [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(h);
}

/** Fremde Seiten dürfen die API nicht ansprechen: Origin muss (falls gesetzt) unser eigener sein. */
export function originAllowed(origin, port) {
  if (!origin) return true;
  try { const u = new URL(origin); return u.protocol === 'http:' && hostAllowed(u.host, port); } catch { return false; }
}

/**
 * URL-Pfad → Datei im Programmordner oder null (verboten). Versteckte Pfadteile (.git, .leggio, …)
 * werden unabhängig von Groß-/Kleinschreibung gesperrt; Symlinks dürfen nicht hinausführen.
 */
export async function resolveStatic(root, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0')) return null;
  if (p.endsWith('/')) p += 'index.html';
  const segs = p.split(/[\\/]+/).filter(Boolean);
  if (segs.some((s) => s.startsWith('.') || s.includes(':'))) return null;
  const file = resolve(root, ...segs);
  if (!(file === root || file.startsWith(root + sep))) return null;
  let real;
  try { real = await realpath(file); } catch { return undefined; }
  const realRoot = await realpath(root);
  if (!(real === realRoot || real.startsWith(realRoot + sep))) return null;
  return real;
}

/** Datei aus dem Programmordner ausliefern (GET/HEAD). */
async function serveStatic(root, req, res, urlPath) {
  const file = await resolveStatic(root, urlPath);
  if (file === null) { res.writeHead(403).end(); return; }
  if (file === undefined) { res.writeHead(404).end('not found'); return; }
  const st = await stat(file);
  if (!st.isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': types[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : await readFile(file));
}

/** opts: cfgDir, lanPort (Port fürs Tablet, Standard port + 1), addresses und windows (Tests) */
export function createServer(root, port, opts = {}) {
  // Freigabe fürs Tablet: eigener Server auf eigenem Port, läuft erst nach Knopfdruck (tools/tablet.mjs)
  const tablet = createTabletShare({ root, cfgDir: opts.cfgDir || configDir(), port: opts.lanPort ?? port + 1, addresses: opts.addresses, windows: opts.windows, serveStatic, readBody });
  const api = createApi(root, { ...opts, tablet });
  const server = http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req.headers.host, port)) { res.writeHead(421, { 'Content-Type': 'text/plain' }).end('Nur über localhost erreichbar'); return; }
      if (await api(req, res, { originOk: originAllowed(req.headers.origin, port) })) return; // Werkstatt-API (/api/...)
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      await serveStatic(root, req, res, new URL(req.url, 'http://localhost').pathname);
    } catch { if (!res.headersSent) res.writeHead(404).end('not found'); }
  });
  server.on('close', () => tablet.stop());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const port = Number(process.argv[2] || process.env.PORT || 8765);
  createServer(root, port).listen(port, '127.0.0.1', () => console.log(`Leggio läuft: http://localhost:${port}/`));
}
