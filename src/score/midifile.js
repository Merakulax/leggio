/**
 * Leggio – Standard-MIDI-Datei (.mid/.midi) lesen.
 *
 * MIDI ist kein MusicXML: Es speichert *Ereignisse* (Taste gedrückt/losgelassen, Tempo, Taktart),
 * aber keine Notenschrift (keine Notenwerte, Vorzeichen-Schreibweise, Systeme, Seiten). Für das
 * Score-Following reichen die Ereignisse; für die Anzeige wird daraus mit `midiToMusicXML`
 * (src/score/writer.js) eine quantisierte MusicXML erzeugt.
 *
 * Läuft ohne DOM in Node und im Browser.
 */

const DRUM_CHANNEL = 9; // Kanal 10 (0-basiert 9) = Schlagzeug, für Klaviernoten ignoriert

/** true, wenn die Bytes wie eine Standard-MIDI-Datei aussehen. */
export function isMidi(bytes) {
  return bytes && bytes.length > 14 && bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64; // "MThd"
}

/**
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {{
 *   format:number, ppq:number,
 *   tracks: Array<{ name:string, notes:Array<{pitch:number, velocity:number, tick:number, durTicks:number, channel:number}> }>,
 *   tempos: Array<{tick:number, usPerQuarter:number}>,
 *   timeSigs: Array<{tick:number, num:number, den:number}>,
 *   keySigs: Array<{tick:number, fifths:number, minor:boolean}>,
 *   title: string,
 * }}
 */
export function parseMidi(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isMidi(bytes)) throw new Error('Keine MIDI-Datei (Kennung „MThd“ fehlt)');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = dv.getUint32(4);
  const format = dv.getUint16(8);
  const ntrks = dv.getUint16(10);
  const division = dv.getUint16(12);
  let ppq;
  if (division & 0x8000) {
    // SMPTE-Zeitbasis: in Ticks pro Viertel bei 120 BPM umrechnen (selten, Näherung)
    const fps = 256 - (division >> 8);
    const tpf = division & 0xff;
    ppq = Math.round((fps * tpf) / 2) || 480;
  } else {
    ppq = division || 480;
  }

  const tracks = [];
  const tempos = [];
  const timeSigs = [];
  const keySigs = [];
  let title = '';
  let p = 8 + headerLen;
  for (let t = 0; t < ntrks && p + 8 <= bytes.length; t++) {
    const id = String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
    const len = dv.getUint32(p + 4);
    const start = p + 8;
    const end = Math.min(bytes.length, start + len);
    p = start + len;
    if (id !== 'MTrk') { t--; continue; } // unbekannter Chunk: überspringen
    const tr = readTrack(bytes, start, end);
    if (tr.name && !title && t === 0) title = tr.name;
    tempos.push(...tr.tempos);
    timeSigs.push(...tr.timeSigs);
    keySigs.push(...tr.keySigs);
    tracks.push({ name: tr.name, notes: tr.notes });
  }
  const byTick = (a, b) => a.tick - b.tick;
  tempos.sort(byTick); timeSigs.sort(byTick); keySigs.sort(byTick);
  return { format, ppq, tracks, tempos, timeSigs, keySigs, title };
}

/** Variable-Länge-Zahl lesen; null, wenn die Spur vorher endet. */
function readVLQ(bytes, pos, end) {
  let v = 0;
  for (let k = 0; k < 4; k++) {
    if (pos >= end) return null;
    const b = bytes[pos++];
    v = (v << 7) | (b & 0x7f);
    if (!(b & 0x80)) break;
  }
  return [v, pos];
}

function readTrack(bytes, pos, end) {
  const notes = [];
  const tempos = [];
  const timeSigs = [];
  const keySigs = [];
  let name = '';
  const open = new Map(); // channel*128+pitch → [{tick, velocity}] (FIFO)
  let tick = 0;
  let status = 0;
  const noteOff = (ch, pitch, at) => {
    const key = ch * 128 + pitch;
    const q = open.get(key);
    if (!q || !q.length) return;
    const on = q.shift();
    notes.push({ pitch, velocity: on.velocity, tick: on.tick, durTicks: Math.max(1, at - on.tick), channel: ch });
  };
  // Jeder Lesezugriff bleibt innerhalb der Spur: eine abgeschnittene Spur endet einfach,
  // statt Bytes des nächsten Chunks („MTrk“) als Noten zu lesen.
  const need = (n) => pos + n <= end;
  while (pos < end) {
    const d = readVLQ(bytes, pos, end);
    if (!d) break;
    let delta;
    [delta, pos] = d;
    tick += delta;
    if (!need(1)) break;
    let b = bytes[pos];
    if (b & 0x80) { status = b; pos++; } else if (!status) { pos++; continue; } // Running Status
    const type = status & 0xf0;
    const ch = status & 0x0f;
    if (status === 0xff) {
      if (!need(1)) break;
      const metaType = bytes[pos++];
      const l = readVLQ(bytes, pos, end);
      if (!l) break;
      let len;
      [len, pos] = l;
      if (!need(len)) break;
      const data = bytes.subarray(pos, pos + len);
      pos += len;
      status = 0; // Meta/SysEx heben Running Status auf
      if (metaType === 0x03 && !name) name = text(data).trim();
      else if (metaType === 0x51 && len >= 3 && ((data[0] << 16) | (data[1] << 8) | data[2]) > 0) tempos.push({ tick, usPerQuarter: (data[0] << 16) | (data[1] << 8) | data[2] });
      else if (metaType === 0x58 && len >= 2 && data[0] > 0 && data[1] <= 6) timeSigs.push({ tick, num: data[0], den: 2 ** data[1] });
      else if (metaType === 0x59 && len >= 2) keySigs.push({ tick, fifths: (data[0] << 24) >> 24, minor: data[1] === 1 });
      else if (metaType === 0x2f) break;
      continue;
    }
    if (status === 0xf0 || status === 0xf7) {
      const l = readVLQ(bytes, pos, end);
      if (!l) break;
      let len;
      [len, pos] = l;
      pos += len;
      status = 0;
      continue;
    }
    const dataLen = type === 0xc0 || type === 0xd0 ? 1 : 2;
    if (!need(dataLen)) break;
    if (type === 0x90 || type === 0x80) {
      const pitch = bytes[pos++] & 0x7f;
      const vel = bytes[pos++] & 0x7f;
      if (type === 0x90 && vel > 0) {
        const key = ch * 128 + pitch;
        if (!open.has(key)) open.set(key, []);
        open.get(key).push({ tick, velocity: vel });
      } else {
        noteOff(ch, pitch, tick);
      }
    } else if (type === 0xa0 || type === 0xb0 || type === 0xe0) {
      pos += 2;
    } else if (type === 0xc0 || type === 0xd0) {
      pos += 1;
    } else {
      pos++; // Unbekannt: weiter, um nicht hängenzubleiben
    }
  }
  // Nie losgelassene Noten am Spurende schließen
  for (const [key, q] of open) for (const on of q) notes.push({ pitch: key % 128, velocity: on.velocity, tick: on.tick, durTicks: Math.max(1, tick - on.tick), channel: Math.floor(key / 128) });
  notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  return { name, notes, tempos, timeSigs, keySigs };
}

/** Text-Ereignis: meist UTF-8, in alten Dateien Latin-1. Steuerzeichen werden entfernt. */
function text(data) {
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { s = ''; for (const c of data) s += String.fromCharCode(c); }
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/**
 * MIDI-Daten in die neutrale Form für den MusicXML-Schreiber bringen (Zeiten in Vierteln).
 * Klaviersatz: zwei Spuren mit Noten → rechte/linke Hand nach mittlerer Tonhöhe;
 * sonst alles zusammen und am Teilungston (Standard c', MIDI 60) auf zwei Systeme verteilen.
 * @param {ReturnType<typeof parseMidi>} midi
 * @param {{splitPitch?:number, includeDrums?:boolean}} [opts]
 */
export function midiToNeutral(midi, opts = {}) {
  const splitPitch = opts.splitPitch ?? 60;
  const q = midi.ppq;
  const toBeat = (tick) => tick / q;
  const usable = midi.tracks
    .map((t) => ({ name: t.name, notes: t.notes.filter((n) => opts.includeDrums || n.channel !== DRUM_CHANNEL) }))
    .filter((t) => t.notes.length);
  const conv = (n) => ({ onset: toBeat(n.tick), dur: toBeat(n.durTicks), midi: n.pitch, velocity: n.velocity });
  let upper, lower;
  if (usable.length === 2 && opts.splitByTrack !== false) {
    const avg = (t) => t.notes.reduce((s, n) => s + n.pitch, 0) / t.notes.length;
    const [a, b] = avg(usable[0]) >= avg(usable[1]) ? usable : [usable[1], usable[0]];
    upper = a.notes.map(conv);
    lower = b.notes.map(conv);
  } else {
    const all = usable.flatMap((t) => t.notes).map(conv);
    upper = all.filter((n) => n.midi >= splitPitch);
    lower = all.filter((n) => n.midi < splitPitch);
  }
  const byOnset = (a, b) => a.onset - b.onset || a.midi - b.midi;
  upper.sort(byOnset); lower.sort(byOnset);
  const staves = [{ clef: 'G', notes: upper }];
  if (lower.length) staves.push({ clef: 'F', notes: lower });
  const ts = midi.timeSigs.length ? midi.timeSigs : [{ tick: 0, num: 4, den: 4 }];
  const ks = midi.keySigs[0];
  const tempo = midi.tempos[0] ? Math.round(60e6 / midi.tempos[0].usPerQuarter) : null;
  return {
    title: midi.title || '',
    timeSigs: ts.map((t) => ({ beat: toBeat(t.tick), num: t.num, den: t.den })),
    keyFifths: ks ? ks.fifths : null, // null = aus den Tönen schätzen
    tempoBpm: tempo,
    staves,
  };
}
