/**
 * Leggio – Oberfläche des freien Metronoms: Deck „Metronom“ im Pult und die Taste daneben, die es sofort an- und ausmacht.
 * Es klingt auf dem Gerät, auf dem man es einschaltet, ohne Stück und ohne den Laptop. Takt und Klick: src/input/metronome.js.
 */
import { clickSamples, limitBpm, MAX_BEATS, Metronome, TapTempo } from '../input/metronome.js';
import { num, onLang, said, tr } from '../i18n.js';

const LOUD = { soft: 0.12, mid: 0.35, loud: 1 };

/**
 * @param {{ settings:object, persist:()=>void, synth:object|null, toast:Function, piece:()=>({bpm:number, beats:number}|null),
 *   before:()=>void, changed:(on:boolean)=>void }} app
 *   piece: Tempo und Takt des offenen Stücks; before: gleich geht es los, alles andere soll schweigen
 */
export function createMetronom({ settings, persist, synth, toast, piece, before, changed }) {
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const taps = new TapTempo();
  let ctx = null, out = null, sounds = null, starting = false;

  const metro = new Metronome({
    now: () => ctx?.currentTime ?? 0,
    click(strong, at) {
      const s = ctx.createBufferSource();
      s.buffer = sounds[strong ? 1 : 0];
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
      sounds ||= [false, true].map((strong) => {
        const x = clickSamples(ctx.sampleRate, strong), b = ctx.createBuffer(1, x.length, ctx.sampleRate);
        b.copyToChannel(x, 0);
        return b;
      });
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
