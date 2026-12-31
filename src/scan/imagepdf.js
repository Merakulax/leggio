/**
 * Leggio – aus fotografierten Seiten eine PDF machen. Die JPEGs kommen unverändert hinein (DCTDecode), jede Seite so breit
 * wie A4. Ohne DOM (Node und Browser).
 */

const A4 = 595.28;

/** Breite, Höhe und Farbkanäle eines JPEG aus seinem Kopf; null, wenn es keines ist. */
export function jpegSize(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) return null;
    const type = bytes[i + 1];
    if (type === 0xff) { i++; continue; } // Füllbyte
    if (type >= 0xc0 && type <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(type)) {
      const height = (bytes[i + 5] << 8) | bytes[i + 6], width = (bytes[i + 7] << 8) | bytes[i + 8], parts = bytes[i + 9];
      return width && height && (parts === 1 || parts === 3) ? { width, height, parts } : null;
    }
    i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
  }
  return null;
}

/**
 * @param {Uint8Array[]} pages  JPEG-Dateien
 * @returns {Uint8Array}
 */
export function imagePdf(pages) {
  if (!pages.length) throw new Error('Keine Seiten');
  const chunks = [], at = [], enc = new TextEncoder();
  let length = 0;
  const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); length += b.length; };
  const object = (n, dict, stream) => {
    at[n] = length;
    put(`${n} 0 obj\n${dict}\n`);
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
    put('endobj\n');
  };
  put('%PDF-1.4\n%\u00b5\u00b6\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ')}] >>`);
  pages.forEach((jpg, i) => {
    const size = jpegSize(jpg), n = 3 + 3 * i;
    if (!size) throw new Error('Kein JPEG');
    const h = ((A4 * size.height) / size.width).toFixed(2), draw = enc.encode(`q ${A4} 0 0 ${h} 0 0 cm /Im Do Q`);
    object(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4} ${h}] /Resources << /XObject << /Im ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    object(n + 1, `<< /Length ${draw.length} >>`, draw);
    object(n + 2, `<< /Type /XObject /Subtype /Image /Width ${size.width} /Height ${size.height} /ColorSpace /Device${size.parts === 1 ? 'Gray' : 'RGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>`, jpg);
  });
  const start = length, count = at.length;
  put(`xref\n0 ${count}\n0000000000 65535 f \n${at.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
