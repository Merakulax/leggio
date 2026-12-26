/** Kleines ZIP ohne Kompression bauen (die Prüfsumme bleibt 0, Leggio liest sie nicht). @param {Record<string, Uint8Array>} files */
export function storedZip(files) {
  const local = [], central = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const label = Buffer.from(name), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(label.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(at, 42);
    local.push(head, label, data); central.push(entry, label);
    at += 30 + label.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, dir, end]));
}
