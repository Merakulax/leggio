/**
 * @file audio.js – Mikrofon → AudioNoteDetector → NoteEvents auf dem NoteBus.
 *
 * Holt das Mikrofonsignal (getUserMedia, alle Sprachverarbeitungen AUS: Echounterdrückung,
 * Rauschunterdrückung und automatische Verstärkung würden Klavieranschläge verfälschen),
 * transportiert es per AudioWorklet (Inline-Code über Blob-URL, funktioniert auf
 * http://localhost) in Blöcken zum Hauptthread und speist den AudioNoteDetector. Erkannte
 * Töne gehen als NoteEvents (`source: 'audio'`) auf den Bus; `time` ist in der
 * performance.now()-Uhr und um die Puffer-/Eingangslatenz korrigiert (= Anschlagszeitpunkt,
 * nicht Meldezeitpunkt). Der Pegel wird als `bus.fire('level', {...})` gemeldet.
 *
 * Die Erkennung läuft im Hauptthread (≈ 2–3 % eines Kerns); ein Worker ist nicht nötig.
 *
 * WICHTIG: startMicrophone() aus einem Klick-Handler aufrufen (Autoplay-Regeln für
 * AudioContext). Gerätenamen liefert listAudioInputs() erst nach erteilter Mikrofonfreigabe.
 */

import { marked } from '../i18n.js';
import { AudioNoteDetector } from './detector.js';
import { ClickFilter } from './metronome.js';

const WORKLET_CODE = `
class LeggioCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = (options && options.processorOptions && options.processorOptions.blockSize) || 1024;
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.stopped = false;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.stopped = true; };
  }
  process(inputs) {
    if (this.stopped) return false;
    const inp = inputs[0];
    if (!inp || !inp.length) return true;
    const ch0 = inp[0], nCh = inp.length;
    for (let i = 0; i < ch0.length; i++) {
      let v = ch0[i];
      if (nCh > 1) { for (let c = 1; c < nCh; c++) v += inp[c][i]; v /= nCh; }
      this.buf[this.n++] = v;
      if (this.n === this.size) {
        this.port.postMessage({ samples: this.buf, endFrame: currentFrame + i + 1 }, [this.buf.buffer]);
        this.buf = new Float32Array(this.size);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('leggio-capture', LeggioCapture);
`;

/**
 * Verfügbare Audioeingänge. Labels sind leer, solange keine Mikrofonfreigabe besteht.
 * @returns {Promise<{deviceId:string,label:string,groupId:string}[]>}
 */
export async function listAudioInputs() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  const devs = await navigator.mediaDevices.enumerateDevices();
  return devs
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || marked(`Mikrofon ${i + 1}`), groupId: d.groupId }));
}

/**
 * Bildet Stream-Zeit (Samples seit Start) auf performance.now() ab.
 * Offset = Minimum über (Ankunftszeit − Pufferende) der letzten Sekunden: das Minimum filtert
 * Verzögerungen des Hauptthreads heraus; ein gleitendes Fenster folgt Taktdrift.
 */
class StreamClock {
  constructor(sampleRate, inputLatencyMs) {
    this.sr = sampleRate;
    this.lat = inputLatencyMs;
    this.firstFrame = null;
    this.hist = []; // [arrivalMs, offsetMs]
    this.offset = null;
  }
  /** Bei jedem Block: endFrame (Context-Frame nach dem letzten Sample), Ankunft performance.now(). */
  update(endFrame, blockLen, arrivalMs) {
    if (this.firstFrame === null) this.firstFrame = endFrame - blockLen;
    const off = arrivalMs - (endFrame / this.sr) * 1000;
    this.hist.push([arrivalMs, off]);
    while (this.hist.length && arrivalMs - this.hist[0][0] > 5000) this.hist.shift();
    let m = Infinity;
    for (const [, o] of this.hist) if (o < m) m = o;
    this.offset = m;
  }
  /** Stream-ms (ab erstem Sample) → performance.now()-ms des Anschlags. */
  toPerf(streamMs) {
    const ctxMs = ((this.firstFrame ?? 0) / this.sr) * 1000 + streamMs;
    return ctxMs + (this.offset ?? 0) - this.lat;
  }
}

/**
 * Mikrofon starten und erkannte Töne auf den Bus legen.
 * @param {{emit:Function, fire?:Function, on?:Function}} bus
 * @param {Object} [opts]
 * @param {string} [opts.deviceId]          Gerät aus listAudioInputs()
 * @param {number} [opts.sensitivity=0.5]   0..1
 * @param {number} [opts.inputLatencyMs]    zusätzliche Eingangslatenz (Standard: Track-Angabe oder 10 ms)
 * @param {boolean} [opts.listenExpected=true] bus.on('expected', pitches) → detector.setExpected
 * @param {boolean} [opts.clicks=false]     ein Metronom klickt im Raum, siehe metronome.js
 * @param {(ev:Object)=>void} [opts.onEvent] zusätzlich zum Bus
 * @param {(meter:number, level:Object)=>void} [opts.onLevel] Pegel 0..1 (+ Details), ~20×/s
 * @param {Object} [opts.detector]          weitere Optionen für AudioNoteDetector
 * @param {AudioContext} [opts.context]     vorhandenen AudioContext verwenden
 * @returns {Promise<{stop:()=>Promise<void>, detector:AudioNoteDetector, context:AudioContext,
 *   deviceLabel:string, deviceId:string, sampleRate:number, stream:MediaStream,
 *   setSensitivity:(s:number)=>void, setClicks:(on:boolean)=>void, setExpected:(p:number[])=>void, latencyMs:{treble:number,bass:number}}>}
 */
export async function startMicrophone(bus, opts = {}) {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Mikrofonzugriff nicht verfügbar (sicherer Kontext nötig: http://localhost oder https).');
  }
  const audio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 1 },
  };
  if (opts.deviceId) audio.deviceId = { exact: opts.deviceId };
  const stream = await navigator.mediaDevices.getUserMedia({ audio });
  const track = stream.getAudioTracks()[0];
  const settings = track?.getSettings ? track.getSettings() : {};

  const ownContext = !opts.context;
  const context = opts.context || new AudioContext({ latencyHint: 'interactive' });
  if (context.state === 'suspended') {
    try { await context.resume(); } catch { /* ohne Nutzergeste ggf. später */ }
  }
  const sr = context.sampleRate;
  const trackLatency = typeof settings.latency === 'number' ? settings.latency * 1000 : 10;
  const clock = new StreamClock(sr, opts.inputLatencyMs ?? trackLatency);

  const filter = new ClickFilter(sr);
  filter.on = !!opts.clicks;

  const emit = (ev) => {
    if (bus?.emit) bus.emit(ev);
    if (opts.onEvent) opts.onEvent(ev);
  };
  const detector = new AudioNoteDetector({
    sampleRate: sr,
    sensitivity: opts.sensitivity ?? 0.5,
    ...(opts.detector || {}),
    clock: (ms) => clock.toPerf(ms) - (filter.on ? filter.delayMs : 0),
    onEvent: emit,
    onLevel: (lvl) => {
      // meter: 0..1 für Pegelanzeigen (−60 dBFS … 0 dBFS)
      const meter = Math.max(0, Math.min(1, (lvl.rmsDb + 60) / 60));
      const payload = { ...lvl, meter, level: meter, time: performance.now() };
      if (bus?.fire) bus.fire('level', payload);
      if (opts.onLevel) opts.onLevel(meter, payload);
    },
  });

  const source = context.createMediaStreamSource(stream);
  const sink = context.createGain();
  sink.gain.value = 0; // Knoten muss gezogen werden, aber nichts hörbar ausgeben
  sink.connect(context.destination);

  let node, blobUrl = null;
  const onBlock = (samples, endFrame) => {
    clock.update(endFrame, samples.length, performance.now());
    detector.process(filter.process(samples));
  };
  if (context.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
    blobUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
    await context.audioWorklet.addModule(blobUrl);
    node = new AudioWorkletNode(context, 'leggio-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { blockSize: 1024 },
    });
    node.port.onmessage = (e) => onBlock(e.data.samples, e.data.endFrame);
  } else {
    // Rückfall für alte Browser
    node = context.createScriptProcessor(1024, 1, 1);
    let frames = 0;
    node.onaudioprocess = (e) => {
      const x = e.inputBuffer.getChannelData(0);
      frames += x.length;
      onBlock(new Float32Array(x), Math.round(e.playbackTime * sr) || frames);
    };
  }
  source.connect(node);
  node.connect(sink);

  let offExpected = null;
  if ((opts.listenExpected ?? true) && bus?.on) {
    offExpected = bus.on('expected', (p) => detector.setExpected(Array.isArray(p) ? p : p?.pitches || []));
  }
  const onEnded = () => bus?.fire && bus.fire('audio-ended', { deviceLabel: track?.label || '' });
  track?.addEventListener?.('ended', onEnded);

  let stopped = false;
  return {
    detector,
    context,
    stream,
    sampleRate: sr,
    deviceLabel: track?.label || 'Mikrofon',
    deviceId: settings.deviceId || opts.deviceId || '',
    latencyMs: detector.latencyMs,
    setSensitivity: (s) => detector.setSensitivity(s),
    setClicks: (on) => { filter.on = !!on; },
    setExpected: (p) => detector.setExpected(p),
    async stop() {
      if (stopped) return;
      stopped = true;
      track?.removeEventListener?.('ended', onEnded);
      if (typeof offExpected === 'function') offExpected();
      try { node.port?.postMessage('stop'); } catch { /* egal */ }
      try { source.disconnect(); node.disconnect(); sink.disconnect(); } catch { /* egal */ }
      stream.getTracks().forEach((t) => t.stop());
      detector.flush();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      if (ownContext) await context.close().catch(() => {});
    },
  };
}

/** Alias (gleiche Signatur) für Aufrufer, die `startAudio` erwarten. */
export const startAudio = startMicrophone;
