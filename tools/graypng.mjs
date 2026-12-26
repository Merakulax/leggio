/**
 * PNG lesen und schreiben, nur so viel wie für Seitenbilder aus dem Browser nötig ist: 8 Bit je Kanal, ohne Zeilensprung.
 * Der Server hat keine Zeichenfläche, und für einen Ausschnitt lohnt keine Abhängigkeit.
 */
import { promisify } from 'node:util';
import { deflate, inflate } from 'node:zlib';

const pack = promisify(deflate), unpack = promisify(inflate);
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** node:zlib hat crc32 erst seit Node 20.15 und 22.2. */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (bytes) => { let c = ~0; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/**
 * @param {Buffer} png
 * @returns {Promise<{data:Uint8Array, width:number, height:number}>} erster Farbkanal; Seitenbilder sind grau
 */
export async function readGray(png) {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) throw new Error('Kein PNG');
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), n = CHANNELS[png[25]];
  if (png[24] !== 8 || !n || png[28]) throw new Error('PNG-Art nicht unterstützt');
  const parts = [];
  for (let at = 8; at + 12 <= png.length;) {
    const len = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const stride = width * n, raw = await unpack(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error('PNG unvollständig');
  const data = new Uint8Array(width * height);
  let above = new Uint8Array(stride), line = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1), filter = raw[from];
    for (let i = 0; i < stride; i++) {
      const a = i < n ? 0 : line[i - n], b = above[i], c = i < n ? 0 : above[i - n];
      line[i] = raw[from + 1 + i] + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth(a, b, c) : 0);
    }
    for (let x = 0; x < width; x++) data[y * width + x] = line[x * n];
    [above, line] = [line, above];
  }
  return { data, width, height };
}

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** @param {{data:Uint8Array, width:number, height:number}} img @returns {Promise<Buffer>} */
export async function writeGray({ data, width, height }) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'latin1');
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8;
  return Buffer.concat([SIGNATURE, chunk('IHDR', head), chunk('IDAT', await pack(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Streifen über die ganze Breite, oben und unten mit weißem Rand, verkleinert oder vergrößert.
 * @param {{data:Uint8Array, width:number, height:number}} img
 * @param {{top:number, bottom:number, margin:number, scale:number}} o
 */
export function strip({ data, width, height }, { top, bottom, margin, scale }) {
  const y0 = Math.max(0, Math.round(top)), h = Math.min(height, Math.round(bottom)) - y0;
  const W = Math.round(width * scale), H = Math.round((h + 2 * margin) * scale), out = new Uint8Array(W * H).fill(255);
  const at = (x, y) => (y < 0 || y >= h ? 255 : data[(y + y0) * width + Math.min(width - 1, x)]);
  for (let y = 0; y < H; y++) {
    const sy = Math.max(0, (y + 0.5) / scale - 0.5) - margin, fy = Math.floor(sy), dy = sy - fy;
    if (fy < -1 || fy >= h) continue;
    for (let x = 0; x < W; x++) {
      const sx = Math.max(0, (x + 0.5) / scale - 0.5), fx = Math.floor(sx), dx = sx - fx;
      out[y * W + x] = (at(fx, fy) * (1 - dx) + at(fx + 1, fy) * dx) * (1 - dy) + (at(fx, fy + 1) * (1 - dx) + at(fx + 1, fy + 1) * dx) * dy + 0.5;
    }
  }
  return { data: out, width: W, height: H };
}
