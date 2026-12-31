/**
 * @file synth.js – was man hört, wenn Leggio spielt (Web Audio): der Simulator und das Anhören einzelner Takte.
 *
 * Drei Klänge: 'grand' ist ein aufgenommener Konzertflügel (vendor/salamander, alle drei Halbtöne ein Ton, dazwischen
 * schneller oder langsamer abgespielt), 'epiano' ein E-Piano aus Frequenzmodulation, 'plain' drei schlichte Teiltöne.
 * Flügel und E-Piano bekommen etwas Raum. Lässt sich der Flügel nicht laden, klingt 'plain'.
 * Ausgabegerät: `AudioContext.setSinkId` (Chrome/Edge ab 110); sonst das Standardgerät von Windows.
 */
import { marked } from '../i18n.js';
import { Lowest } from '../core/lowest.js';

let ctx = null;
let master = null;
const voices = new Map(); // pitch → [{ gain, stop }]

function ensureContext() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) throw new Error('Web Audio wird von diesem Browser nicht unterstützt');
    ctx = new AC({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = 0.5;
    connectOut(ctx, master);
  }
  return ctx;
}

/**
 * Braucht irgendwann vorher eine Berührung der Seite (Autoplay-Regel der Browser). Ohne sie käme `resume` nie zurück,
 * deshalb das Zeitlimit; ob etwas zu hören ist, sagt danach `canSound`.
 */
export async function resumeSynth() {
  const c = ensureContext();
  const ready = soundReady();
  if (c.state !== 'running') await Promise.race([c.resume(), new Promise((done) => { setTimeout(done, 1000); })]);
  // Kurz auf den Flügel warten; dauert es länger, klingt bis dahin der einfache Klang
  await Promise.race([ready, new Promise((done) => { setTimeout(done, 3000); })]);
  return c;
}

let clicks = null;
/** Ausgang für das Metronom: eigene Lautstärke, ohne Raum und ohne auf den Flügel zu warten. Aus einer Berührung heraus aufrufen. */
export async function clickOut(deviceId) {
  const c = ensureContext();
  if (!clicks) { clicks = c.createGain(); clicks.connect(c.destination); }
  if (c.state !== 'running') await Promise.race([c.resume(), new Promise((done) => { setTimeout(done, 3000); })]);
  if (deviceId) await setOutput(deviceId).catch(() => {}); // abgezogen: dann das Standardgerät
  return { ctx: c, out: clicks };
}

/** Klang schon laden, bevor jemand auf Abspielen drückt. Zu hören ist erst nach `resumeSynth` etwas. */
export async function prepareSynth() { ensureContext(); await soundReady(); }

/** Gibt der Browser schon Ton aus? */
export const canSound = () => ctx?.state === 'running';

export function setVolume(v) { ensureContext(); master.gain.value = Math.max(0, Math.min(1, v)) * 0.8; }

/** Unterstützt der Browser die Wahl des Ausgabegeräts? */
export function canChooseOutput() {
  const AC = globalThis.AudioContext;
  return !!(AC && 'setSinkId' in AC.prototype);
}

/** Ausgabegeräte (Lautsprecher/Kopfhörer). Namen gibt es erst nach einer Mikrofon-Freigabe; sonst „Gerät 1“ … */
export async function listOutputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devs = await navigator.mediaDevices.enumerateDevices();
  return devs.filter((d) => d.kind === 'audiooutput')
    .map((d, i) => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'Standard' : marked(`Ausgabe ${i + 1}`)) }));
}

export async function setOutput(deviceId) {
  const c = ensureContext();
  if (!canChooseOutput()) return false;
  await c.setSinkId(deviceId && deviceId !== 'default' ? deviceId : '');
  return true;
}

// ---------------------------------------------------------------------------------------------
// Klänge

export const SOUNDS = ['grand', 'epiano', 'plain'];
let sound = 'grand';

/** Klang wählen; gilt ab dem nächsten Ton. */
export function setSound(name) {
  sound = SOUNDS.includes(name) ? name : 'grand';
  if (ctx) soundReady();
}

const freq = (p) => 440 * Math.pow(2, (p - 69) / 12);
const loudness = (velocity) => Math.pow(Math.max(1, Math.min(127, velocity)) / 127, 1.5);

const SAMPLED = Array.from({ length: 30 }, (_, i) => 21 + 3 * i); // A0 bis C8
const GRAND_GAIN = 2.8; // so laut wie die anderen Klänge
const UNDAMPED = 90; // ab hier hat ein Flügel keine Dämpfer mehr
let grand = null;    // Tonnummer → { buffer, from }
let loading = null;

/** Der aufgenommene Ton, der `pitch` am nächsten liegt. */
export const nearestSample = (pitch) => SAMPLED[Math.max(0, Math.min(SAMPLED.length - 1, Math.round((pitch - 21) / 3)))];

/** Die Aufnahmen beginnen mit etwas Stille: bis kurz vor den Anschlag überspringen, sonst klingt alles zu spät. */
export function attackAt(samples, rate) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const i = samples.findIndex((v) => Math.abs(v) > 0.05 * peak);
  return Math.max(0, i / rate - 0.003);
}

export async function loadGrand(c, get = (url) => fetch(url)) {
  const all = await Promise.all(SAMPLED.map(async (p) => {
    const r = await get(new URL(`../../vendor/salamander/${p}.ogg`, import.meta.url));
    if (!r.ok) throw new Error(`${r.url} ${r.status}`);
    const buffer = await c.decodeAudioData(await r.arrayBuffer());
    return [p, { buffer, from: attackAt(buffer.getChannelData(0), buffer.sampleRate) }];
  }));
  return new Map(all);
}

function soundReady() {
  if (sound !== 'grand' || grand) return Promise.resolve();
  loading ||= loadGrand(ctx).then((g) => { grand = g; }, (e) => { console.warn('Flügelklang:', e); loading = null; });
  return loading;
}

/** Ausgang mit etwas Raum für die Klänge, die ihn brauchen. */
export function connectOut(c, input) {
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -14; comp.ratio.value = 4;
  const room = c.createConvolver(), wet = c.createGain();
  const n = Math.round(1.3 * c.sampleRate), impulse = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = impulse.getChannelData(ch);
    let low = 0; // gedämpfte Höhen, wie in einem Zimmer mit Teppich
    for (let i = 0; i < n; i++) { low += 0.25 * (Math.random() * 2 - 1 - low); d[i] = low * Math.pow(1 - i / n, 4); }
  }
  room.buffer = impulse;
  wet.gain.value = 0.16;
  input.connect(comp);
  input.room = c.createGain();
  input.room.connect(input);
  input.room.connect(room).connect(wet).connect(comp);
  comp.connect(c.destination);
}

/**
 * Einen Ton anschlagen.
 * @returns {{gain:GainNode, stop:(t:number, all?:boolean)=>void, source:AudioScheduledSourceNode}}  stop lässt ihn ausklingen
 */
export function strike(c, out, name, pitch, velocity, t, samples = grand) {
  if (name === 'grand' && samples) return grandNote(c, out, samples, pitch, velocity, t);
  return name === 'epiano' ? epianoNote(c, out, pitch, velocity, t) : plainNote(c, out, pitch, velocity, t);
}

/** Loslassen: Hüllkurve anhalten, wo sie ist, und in `release` Sekunden ausklingen. */
function released(gain, sources, release) {
  return (t) => {
    if (gain.gain.cancelAndHoldAtTime) gain.gain.cancelAndHoldAtTime(t); else gain.gain.cancelScheduledValues(t);
    gain.gain.setTargetAtTime(0.0001, t, release);
    for (const s of sources) { try { s.stop(t + 8 * release); } catch { /* schon gestoppt */ } }
  };
}

function grandNote(c, out, samples, pitch, velocity, t) {
  const near = nearestSample(pitch), { buffer, from } = samples.get(near);
  const src = c.createBufferSource(), gain = c.createGain(), tone = c.createBiquadFilter();
  src.buffer = buffer;
  src.playbackRate.value = Math.pow(2, (pitch - near) / 12);
  gain.gain.value = GRAND_GAIN * loudness(80) * Math.pow(velocity / 80, 2.4); // p zu f: rund 13 dB
  // Leise angeschlagen klingt ein Flügel dunkler
  tone.type = 'lowpass'; tone.Q.value = 0;
  tone.frequency.value = Math.min(20000, 1500 * Math.pow(2, velocity / 24));
  src.connect(tone).connect(gain).connect(out.room || out);
  // Die Aufnahme ist gekürzt: Ende ausblenden
  const end = t + (buffer.duration - from) / src.playbackRate.value;
  gain.gain.setValueAtTime(gain.gain.value, Math.max(t, end - 1.5));
  gain.gain.linearRampToValueAtTime(0, end);
  src.start(t, from);
  const release = released(gain, [src], 0.09);
  return { gain, source: src, stop: (at, all) => { if (all || pitch < UNDAMPED) release(at); } };
}

function epianoNote(c, out, pitch, velocity, t) {
  const f = freq(pitch), hard = loudness(velocity), gain = c.createGain();
  const decay = Math.max(0.6, 3.6 - (pitch - 40) * 0.045);
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.08 + 0.27 * hard, t + 0.004);
  gain.gain.setTargetAtTime(0.0001, t + 0.004, decay / 2);
  const osc = (hz) => { const o = c.createOscillator(); o.frequency.value = hz; o.start(t); o.stop(t + 4 * decay); return o; };
  const level = (from, to, time) => { const g = c.createGain(); g.gain.setValueAtTime(from, t); g.gain.setTargetAtTime(to, t, time); return g; };
  // Stab (Grundton, vom Anschlag angeraut) und kurzes Klingeln darüber
  const body = osc(f), growl = osc(f * 1.001), bell = osc(Math.min(f * 14, 11000));
  growl.connect(level(f * (0.6 + 2.4 * hard), f * 0.25, 0.35)).connect(body.frequency);
  body.connect(gain);
  bell.connect(level(0.05 + 0.12 * hard, 0, 0.06)).connect(gain);
  gain.connect(out.room || out);
  return { gain, source: body, stop: released(gain, [body, growl, bell], 0.07) };
}

function plainNote(c, out, pitch, velocity, t) {
  const f = freq(pitch), amp = 0.12 + 0.28 * loudness(velocity);
  const decay = Math.max(0.5, 4.5 - (pitch - 40) * 0.06); // hohe Töne klingen kürzer
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(amp, t + 0.006);
  gain.gain.setTargetAtTime(amp * 0.35, t + 0.006, 0.12);
  gain.gain.setTargetAtTime(0.0001, t + 0.25, decay / 3);
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = Math.min(12000, f * 8 + 800);
  gain.connect(filter).connect(out);
  const oscs = [[1, 1, 'triangle'], [2, 0.35, 'sine'], [3, 0.12, 'sine']].map(([k, a, type], i) => {
    const o = c.createOscillator();
    o.type = type;
    o.frequency.value = f * k * (1 + 0.0004 * k * k);
    o.detune.value = i === 0 ? 0 : 3;
    const g = c.createGain(); g.gain.value = a;
    o.connect(g).connect(gain);
    o.start(t);
    o.stop(t + decay * 2 + 0.5);
    return o;
  });
  return { gain, source: oscs[0], stop: released(gain, oscs, 0.08) };
}

// ---------------------------------------------------------------------------------------------
// Spielen

const behind = new Lowest(10e3); // Uhr der Seite minus Uhr des Klangs; die läuft in Stufen, der kleinste Abstand stimmt
let delay = 0; // bis ein Ton aus dem Lautsprecher kommt

/** Zeitpunkt für noteOn, noteOff und click, damit etwas zur Uhrzeit `ms` (performance.now) zu hören ist. */
export function timeOf(ms) {
  const c = ensureContext(), now = performance.now(), gap = now / 1000 - c.currentTime;
  if (behind.value !== null && gap - behind.value > 0.2) behind.reset(); // der Klang stand still
  const latency = c.outputLatency || c.baseLatency || 0;
  if (Math.abs(latency - delay) > 0.02) delay = latency; // kleine Schwankungen kämen sonst in den Rhythmus
  return Math.max(c.currentTime, ms / 1000 - behind.add(gap, now) - delay);
}

export function noteOn(pitch, velocity = 80, at = 0) {
  const c = ensureContext();
  // Solange der Klang steht, steht auch seine Uhr: Alles Angeschlagene käme danach auf einmal
  if (c.state !== 'running') { c.resume().catch(() => {}); return; }
  const v = strike(c, master, sound, pitch, velocity, Math.max(at, c.currentTime));
  v.from = at;
  const list = voices.get(pitch) || [];
  list.push(v);
  voices.set(pitch, list);
  // Von selbst ausgeklungene Stimme austragen und Knoten lösen
  v.source.onended = () => {
    const l = voices.get(pitch);
    const i = l ? l.indexOf(v) : -1;
    if (i >= 0) l.splice(i, 1);
    if (l && !l.length) voices.delete(pitch);
    ringing.delete(v);
    try { v.gain.disconnect(); } catch { /* schon getrennt */ }
  };
}

/** Zählzeit: kurzer, trockener Klick, der erste im Takt höher */
export function click(strong, at = 0) {
  const c = ensureContext();
  if (c.state !== 'running') return;
  const t = Math.max(at, c.currentTime), o = c.createOscillator(), g = c.createGain();
  o.frequency.value = strong ? 1600 : 1100;
  g.gain.setValueAtTime(strong ? 0.12 : 0.09, t);
  g.gain.exponentialRampToValueAtTime(0.0005, t + 0.05);
  o.connect(g).connect(master);
  o.onended = () => g.disconnect();
  o.start(t); o.stop(t + 0.06);
}

/**
 * Ein kurzes Stück auf einmal einplanen, unabhängig von noteOn: Es klingt genau im Takt, und was sonst spielt, läuft weiter.
 * @param {Array<{at:number, len:number, pitch:number, velocity:number}>} notes  Sekunden ab jetzt
 * @returns {() => void}  sofort aufhören
 */
export function playNotes(notes) {
  const c = ensureContext(), out = c.createGain(), t0 = c.currentTime + 0.06;
  out.connect(master);
  if (master.room) { out.room = c.createGain(); out.room.connect(master.room); }
  const all = notes.map((n) => {
    const v = strike(c, out, sound, n.pitch, n.velocity, t0 + n.at);
    v.stop(t0 + n.at + n.len);
    v.source.onended = () => v.gain.disconnect();
    return v;
  });
  return () => {
    for (const g of [out, out.room]) if (g) { g.gain.setTargetAtTime(0, c.currentTime, 0.03); setTimeout(() => g.disconnect(), 300); }
    for (const v of all) { try { v.source.stop(c.currentTime + 0.3); } catch { /* schon gestoppt */ } }
  };
}

const ringing = new Set(); // losgelassen, klingt aber ohne Dämpfer weiter

export function noteOff(pitch, at = 0) {
  if (!ctx) return;
  const list = voices.get(pitch);
  const v = list?.shift();
  if (!v) return;
  if (!list.length) voices.delete(pitch);
  ringing.add(v);
  v.stop(Math.max(at, ctx.currentTime));
}

export function allOff() {
  for (const p of [...voices.keys()]) while (voices.get(p)?.length) noteOff(p);
  for (const v of ringing) {
    if (v.from > ctx.currentTime) v.gain.disconnect(); // noch gar nicht angeschlagen
    v.stop(ctx.currentTime, true);
  }
  ringing.clear();
}
