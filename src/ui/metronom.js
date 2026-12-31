/**
 * Leggio – Oberfläche des freien Metronoms: Deck „Metronom“ im Pult und die Taste daneben, die es sofort an- und ausmacht.
 * Es klingt auf dem Gerät, auf dem man es einschaltet, ohne Stück und ohne den Laptop. Takt und Klick: src/input/metronome.js.
 */
import { CLICKS, clickSamples, limitBpm, MAX_BEATS, Metronome, TapTempo } from '../input/metronome.js';
import { marked, num, onLang, said, tr } from '../i18n.js';

const NAMES = { wood: marked('Holz'), tick: marked('Pendel'), drum: marked('Trommel'), beep: marked('Piepton'), hihat: marked('Becken') };
const LOUD = { soft: 0.12, mid: 0.35, loud: 1 };

/**
 * @param {{ settings:object, persist:()=>void, synth:object|null, toast:Function, piece:()=>({bpm:number, beats:number}|null),
 *   micOpen:()=>boolean, before:()=>void, changed:(on:boolean)=>void }} app
 *   micOpen: Hört hier oder am anderen Gerät ein Mikrofon zu? Dann gilt der Klang, den es überhört.
 *   piece: Tempo und Takt des offenen Stücks; before: gleich geht es los, alles andere soll schweigen
 */
export function createMetronom({ settings, persist, synth, toast, piece, micOpen, before, changed }) {
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const taps = new TapTempo();
  let ctx = null, out = null, starting = false, heard = false;
  const buffers = new Map();
  const kind = () => (micOpen() ? 'hihat' : CLICKS.includes(settings.metroSound) ? settings.metroSound : CLICKS[0]);
  function sound(strong, name) {
    const key = `${name}${strong}`;
    if (!buffers.has(key)) {
      const x = clickSamples(ctx.sampleRate, strong, name), b = ctx.createBuffer(1, x.length, ctx.sampleRate);
      b.copyToChannel(x, 0);
      buffers.set(key, b);
    }
    return buffers.get(key);
  }

  const metro = new Metronome({
    now: () => ctx?.currentTime ?? 0,
    kind() { if (heard !== micOpen()) { heard = !heard; render(); } return kind(); },
    click(strong, at, name) {
      const s = ctx.createBufferSource();
      s.buffer = sound(strong, name);
      s.connect(out);
      s.onended = () => s.disconnect();
      s.start(at);
      return () => { s.onended = null; s.stop(); s.disconnect(); };
    },
    onBeat: (beat) => { for (const dot of $('#metroDots').children) dot.classList.toggle('hit', +dot.dataset.beat === beat); },
  });
  const apply = () => metro.set({ bpm: settings.metroBpm, beats: settings.metroBeats });

  async function start() {
    if (metro.running || starting) return;
    starting = true;
    try {
      before();
      ({ ctx, out } = await synth.clickOut(settings.audioOutputId));
      if (!starting) return; // inzwischen wieder ausgemacht
      if (ctx.state !== 'running') { toast(tr('Dieses Gerät gibt keinen Ton aus. Ist ein Lautsprecher oder Kopfhörer angeschlossen?'), { error: true, ms: 6000 }); return; }
      loud();
      apply();
      metro.start();
      changed(true);
    } catch (e) { toast(tr`Kein Ton: ${said(e)}`, { error: true }); } finally { starting = false; render(); }
  }
  function stop() {
    starting = false;
    if (!metro.running) return;
    metro.stop();
    for (const dot of $('#metroDots').children) dot.classList.remove('hit');
    changed(false);
    render();
  }
  const toggle = () => (metro.running || starting ? stop() : start());
  /** Den gewählten Klang einmal vorführen, wenn das Metronom gerade nicht läuft */
  async function sample() {
    if (metro.running) return;
    try {
      ({ ctx, out } = await synth.clickOut(settings.audioOutputId));
      if (metro.running || micOpen()) return;
      loud();
      [0, 0.4, 0.8].forEach((at, i) => { const s = ctx.createBufferSource(); s.buffer = sound(!i, kind()); s.connect(out); s.start(ctx.currentTime + 0.03 + at); });
    } catch { /* ohne Ton geht das Umstellen trotzdem */ }
  }
  function loud() { if (out) out.gain.value = LOUD[settings.metroLoud] ?? LOUD.mid; }

  function set(change) {
    Object.assign(settings, change);
    persist();
    apply();
    render();
  }
  function setBpm(v) { if (v > 0) set({ metroBpm: limitBpm(Math.round(v)) }); else render(); }

  function render() {
    const on = metro.running, { metroBpm: bpm, metroBeats: beats } = settings;
    for (const b of $$('.metro-run')) {
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? tr('Metronom ausmachen (M)') : tr('Metronom einschalten (M)');
      if (b.classList.contains('icon-only')) b.setAttribute('aria-label', b.title);
      b.querySelector('use').setAttribute('href', on ? '#i-stop' : '#i-play');
    }
    $('#metroRunText').textContent = on ? tr('Stopp') : tr('Start');
    for (const e of $$('.metro-text')) e.textContent = on ? tr`läuft, ${num(bpm)}` : String(bpm);
    const inp = $('#inpMetro');
    if (document.activeElement !== inp) inp.value = bpm;
    $('#metroBeats').textContent = beats > 1 ? tr`${beats} Schläge` : tr('ohne Eins');
    $('#btnBeatsLess').disabled = beats <= 1; $('#btnBeatsMore').disabled = beats >= MAX_BEATS;
    const dots = $('#metroDots');
    if (dots.childElementCount !== beats) {
      dots.replaceChildren(...Array.from({ length: beats }, (_, i) => { const d = document.createElement('i'); d.dataset.beat = i; return d; }));
    }
    dots.classList.toggle('flat', beats === 1);
    for (const b of $$('[data-metro-loud]')) b.setAttribute('aria-pressed', String(b.dataset.metroLoud === settings.metroLoud));
    $('#metroSoundText').textContent = tr(NAMES[kind()]);
    $('#btnMetroSound').title = micOpen() ? tr('Solange Leggio zuhört, klingt das Metronom so hell, damit das Mikrofon es nicht für Noten hält. Danach gilt wieder dein Klang.') : tr('Anderer Klang');
    const p = piece();
    $('#btnMetroPiece').hidden = !p;
    if (p) {
      $('#metroPieceText').textContent = p.beats > 1 ? tr`${p.bpm}, ${p.beats} Schläge` : tr`${p.bpm}, ohne Eins`;
      $('#btnMetroPiece').setAttribute('aria-pressed', String(p.bpm === bpm && p.beats === beats));
    }
  }

  for (const b of $$('.metro-run')) b.onclick = toggle;
  for (const b of $$('[data-metro]')) b.onclick = () => setBpm(settings.metroBpm + +b.dataset.metro);
  for (const b of $$('[data-metro-loud]')) b.onclick = () => { set({ metroLoud: b.dataset.metroLoud }); loud(); };
  $('#btnMetroSound').onclick = () => {
    if (micOpen()) { toast($('#btnMetroSound').title, { ms: 6000 }); return; }
    set({ metroSound: CLICKS[(CLICKS.indexOf(kind()) + 1) % CLICKS.length] });
    sample();
  };
  $('#btnBeatsLess').onclick = () => set({ metroBeats: settings.metroBeats - 1 });
  $('#btnBeatsMore').onclick = () => set({ metroBeats: settings.metroBeats + 1 });
  $('#btnMetroPiece').onclick = () => { const p = piece(); if (p) set({ metroBpm: p.bpm, metroBeats: p.beats }); };
  // Schon beim Drücken: Beim Loslassen wäre der Schlag vorbei. Mit der Tastatur bleibt der gewöhnliche Klick
  const tap = (ms) => { const bpm = taps.tap(ms); if (bpm) setBpm(bpm); };
  $('#btnMetroTap').onpointerdown = (e) => tap(e.timeStamp);
  $('#btnMetroTap').onclick = (e) => { if (!e.detail) tap(e.timeStamp); };

  const inp = $('#inpMetro'), read = () => parseFloat(inp.value.replace(',', '.'));
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') inp.value = settings.metroBpm; inp.blur(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setBpm(settings.metroBpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1)); inp.value = settings.metroBpm; }
  });
  inp.addEventListener('focus', () => inp.select());
  inp.addEventListener('blur', () => setBpm(read()));

  onLang(render);
  render();
  return { toggle, stop, render, get running() { return metro.running; } };
}
