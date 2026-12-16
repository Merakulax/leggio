// Lokaler Server: statische Dateien + Werkstatt-API (tools/api.mjs). Aufruf: node tools/serve.mjs [port]
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.argv[2] || process.env.PORT || 8765);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.xml': 'application/xml', '.musicxml': 'application/xml', '.mxl': 'application/octet-stream',
  '.pdf': 'application/pdf', '.mid': 'audio/midi', '.midi': 'audio/midi', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};

const api = createApi(root);

http.createServer(async (req, res) => {
  try {
    if (await api(req, res)) return; // Werkstatt-API (/api/...)
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = normalize(join(root, p));
    if (!file.startsWith(root) || /[\\/]\.leggio([\\/]|$)/.test(file)) { res.writeHead(403).end(); return; }
    const st = await stat(file);
    if (!st.isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': types[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(await readFile(file));
  } catch { res.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => console.log(`PSheetHero läuft: http://localhost:${port}/`));
