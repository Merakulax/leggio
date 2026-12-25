/**
 * @file synth.js – kleiner Klavierklang für den Simulator (Web Audio, ohne Samples).
 *
 * Jeder Ton: drei Teiltöne mit leichter Verstimmung, schneller Anschlag, exponentielles Abklingen,
 * hohe Töne klingen kürzer. Reicht, um beim Simulieren zu hören, was gerade „gespielt“ wird.
 * Ausgabegerät: `AudioContext.setSinkId` (Chrome/Edge ab 110); sonst das Standardgerät von Windows.
 */
import { marked } from '../i18n.js';

let ctx = null;
let master = null;
const voices = new Map(); // pitch → [{ gain, oscs }]

function ensureContext() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) throw new Error('Web Audio wird von diesem Browser nicht unterstützt');
    ctx = new AC({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = 0.5;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
  }
  return ctx;
}

/** Muss aus einer Nutzeraktion heraus aufgerufen werden (Autoplay-Regel der Browser). */
export async function resumeSynth() {
  const c = ensureContext();
  if (c.state !== 'running') await c.resume();
  return c;
}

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

const freq = (p) => 440 * Math.pow(2, (p - 69) / 12);

export function noteOn(pitch, velocity = 80) {
  const c = ensureContext();
  if (c.state !== 'running') c.resume().catch(() => {});
  const t = c.currentTime;
  const f = freq(pitch);
  const amp = 0.12 + 0.28 * Math.pow(Math.max(1, Math.min(127, velocity)) / 127, 1.5);
  const decay = Math.max(0.5, 4.5 - (pitch - 40) * 0.06); // hohe Töne klingen kürzer
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(amp, t + 0.006);
  gain.gain.setTargetAtTime(amp * 0.35, t + 0.006, 0.12);
  gain.gain.setTargetAtTime(0.0001, t + 0.25, decay / 3);
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = Math.min(12000, f * 8 + 800);
  gain.connect(filter).connect(master);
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
  const list = voices.get(pitch) || [];
  const v = { gain, oscs };
  list.push(v);
  voices.set(pitch, list);
  // Von selbst ausgeklungene Stimme austragen und Knoten lösen
  oscs[0].onended = () => {
    const l = voices.get(pitch);
    const i = l ? l.indexOf(v) : -1;
    if (i >= 0) l.splice(i, 1);
    if (l && !l.length) voices.delete(pitch);
    try { gain.disconnect(); } catch { /* schon getrennt */ }
  };
}

export function noteOff(pitch) {
  if (!ctx) return;
  const list = voices.get(pitch);
  const v = list?.shift();
  if (!v) return;
  if (!list.length) voices.delete(pitch);
  const t = ctx.currentTime;
  v.gain.gain.cancelScheduledValues(t);
  v.gain.gain.setTargetAtTime(0.0001, t, 0.08);
  for (const o of v.oscs) { try { o.stop(t + 0.6); } catch { /* schon gestoppt */ } }
  v.oscs[0].onended = () => { try { v.gain.disconnect(); } catch { /* schon getrennt */ } };
}

export function allOff() {
  for (const p of [...voices.keys()]) while (voices.get(p)?.length) noteOff(p);
}
