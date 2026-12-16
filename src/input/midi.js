/**
 * @file midi.js – Web MIDI → NoteEvents auf dem NoteBus.
 *
 * Hört auf alle MIDI-Eingänge oder einen gewählten, wandelt Note-on/Note-off in NoteEvents
 * (`source: 'midi'`, `confidence: 1`; Note-on mit Velocity 0 = Note-off), leitet das
 * Haltepedal (CC64) als `bus.fire('pedal', {down, value, time})` weiter und reagiert auf
 * An-/Abstecken von Geräten (`bus.fire('midi-devices', inputs)`). Beim Abstecken oder bei
 * „All Notes Off“ (CC120/123) werden hängende Töne mit Note-off beendet.
 *
 * Zeiten: MIDIMessageEvent.timeStamp (performance.now()-Uhr); fehlt er, performance.now().
 * `parseMidiMessage()` ist rein und in Node testbar; `requestMIDIAccess` kann injiziert werden.
 */

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Web MIDI im Browser verfügbar? (Chrome/Edge: ja; sicherer Kontext nötig) */
export function isMidiSupported() {
  return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
}

/**
 * Rohe MIDI-Bytes → Ereignis oder null.
 * @param {Uint8Array|number[]} data
 * @param {number} time
 * @returns {null|{kind:'note',ev:Object,channel:number}|{kind:'pedal',down:boolean,value:number,channel:number,time:number}|{kind:'allOff',channel:number,time:number}}
 */
export function parseMidiMessage(data, time) {
  if (!data || data.length < 2) return null;
  const status = data[0] & 0xf0;
  const channel = data[0] & 0x0f;
  const d1 = data[1] & 0x7f;
  const d2 = (data.length > 2 ? data[2] : 0) & 0x7f;
  if (status === 0x90 || status === 0x80) {
    const on = status === 0x90 && d2 > 0;
    return {
      kind: 'note',
      channel,
      ev: { type: on ? 'on' : 'off', pitch: d1, velocity: on ? d2 : 0, time, source: 'midi', confidence: 1 },
    };
  }
  if (status === 0xb0) {
    if (d1 === 64) return { kind: 'pedal', down: d2 >= 64, value: d2, channel, time };
    if (d1 === 120 || d1 === 123) return { kind: 'allOff', channel, time };
  }
  return null;
}

/**
 * MIDI starten.
 * @param {{emit:Function, fire?:Function}} bus
 * @param {Object} [opts]
 * @param {string|null} [opts.inputId]   nur diesen Eingang (Standard: alle)
 * @param {number|null} [opts.channel]   nur diesen Kanal 0..15 (Standard: alle)
 * @param {(inputs:Object[])=>void} [opts.onDevicesChanged]
 * @param {(ev:Object)=>void} [opts.onEvent]
 * @param {()=>Promise<any>} [opts.requestMIDIAccess] für Tests
 * @returns {Promise<{stop:()=>void, inputs:{id:string,name:string,manufacturer:string,state:string,active:boolean}[], selectInput:(id:string|null)=>void, access:any}>}
 */
export async function startMidi(bus, opts = {}) {
  const request = opts.requestMIDIAccess
    || (isMidiSupported() ? () => navigator.requestMIDIAccess({ sysex: false }) : null);
  if (!request) throw new Error('Web MIDI wird von diesem Browser nicht unterstützt (Chrome/Edge verwenden).');
  const access = await request();

  let selected = opts.inputId ?? null;
  const attached = new Map(); // id → input
  const held = new Map();     // id → Set(pitch)
  let pedalDown = false;
  let stopped = false;

  const fire = (name, payload) => bus?.fire && bus.fire(name, payload);
  const emit = (ev) => {
    if (bus?.emit) bus.emit(ev);
    if (opts.onEvent) opts.onEvent(ev);
  };

  const releaseAll = (id, time) => {
    const set = held.get(id);
    if (!set) return;
    for (const p of set) emit({ type: 'off', pitch: p, velocity: 0, time, source: 'midi', confidence: 1 });
    set.clear();
  };

  const handler = (input) => (e) => {
    if (stopped) return;
    const time = e.timeStamp > 0 ? e.timeStamp : nowMs();
    const m = parseMidiMessage(e.data, time);
    if (!m) return;
    if (opts.channel != null && m.channel !== opts.channel) return;
    if (m.kind === 'note') {
      let set = held.get(input.id);
      if (!set) held.set(input.id, (set = new Set()));
      if (m.ev.type === 'on') set.add(m.ev.pitch); else set.delete(m.ev.pitch);
      emit(m.ev);
    } else if (m.kind === 'pedal') {
      if (m.down !== pedalDown) {
        pedalDown = m.down;
        fire('pedal', { down: m.down, value: m.value, time: m.time });
      }
    } else if (m.kind === 'allOff') {
      releaseAll(input.id, m.time);
    }
  };

  const listInputs = () => {
    const out = [];
    access.inputs.forEach((inp) => out.push({
      id: inp.id, name: inp.name || 'MIDI-Eingang', manufacturer: inp.manufacturer || '',
      state: inp.state, active: attached.has(inp.id),
    }));
    return out;
  };

  const attach = (input) => {
    if (stopped || attached.has(input.id) || input.state === 'disconnected') return;
    if (selected && input.id !== selected) return;
    input.onmidimessage = handler(input);
    attached.set(input.id, input);
  };
  const detach = (input) => {
    const a = attached.get(input.id);
    if (!a) return;
    a.onmidimessage = null;
    attached.delete(input.id);
    releaseAll(input.id, nowMs());
  };
  const refresh = () => {
    access.inputs.forEach((inp) => {
      if (inp.state === 'disconnected' || (selected && inp.id !== selected)) detach(inp);
      else attach(inp);
    });
    const list = listInputs();
    fire('midi-devices', list);
    if (opts.onDevicesChanged) opts.onDevicesChanged(list);
  };

  const prevState = access.onstatechange;
  access.onstatechange = (e) => {
    if (typeof prevState === 'function') prevState(e);
    if (stopped || !e?.port || e.port.type !== 'input') return;
    refresh();
  };
  refresh();

  return {
    access,
    get inputs() { return listInputs(); },
    /** anderen Eingang wählen (null = alle) */
    selectInput(id) { selected = id || null; refresh(); },
    stop() {
      if (stopped) return;
      for (const inp of [...attached.values()]) detach(inp);
      stopped = true;
      access.onstatechange = prevState || null;
    },
  };
}

/**
 * MIDI-Eingänge auflisten (fragt ggf. die Web-MIDI-Freigabe an).
 * @returns {Promise<{id:string,name:string,manufacturer:string,state:string}[]>}
 */
export async function listMidiInputs(opts = {}) {
  const request = opts.requestMIDIAccess
    || (isMidiSupported() ? () => navigator.requestMIDIAccess({ sysex: false }) : null);
  if (!request) return [];
  const access = await request();
  const out = [];
  access.inputs.forEach((inp) => out.push({ id: inp.id, name: inp.name || 'MIDI-Eingang', manufacturer: inp.manufacturer || '', state: inp.state }));
  return out;
}
