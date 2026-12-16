// NoteBus: verteilt NoteEvents (MIDI, Audio, Simulator) und benannte App-Ereignisse.
export class NoteBus {
  constructor() {
    this._noteSubs = new Set();
    this._chan = new Map();
  }
  /** @param {{type:'on'|'off',pitch:number,velocity:number,time:number,source:string,confidence:number}} ev */
  emit(ev) {
    for (const fn of this._noteSubs) {
      try { fn(ev); } catch (e) { console.error('NoteBus subscriber failed', e); }
    }
  }
  subscribe(fn) { this._noteSubs.add(fn); return () => this._noteSubs.delete(fn); }
  on(name, fn) {
    if (!this._chan.has(name)) this._chan.set(name, new Set());
    this._chan.get(name).add(fn);
    return () => this._chan.get(name).delete(fn);
  }
  fire(name, payload) {
    const s = this._chan.get(name);
    if (!s) return;
    for (const fn of s) {
      try { fn(payload); } catch (e) { console.error(`handler for ${name} failed`, e); }
    }
  }
}

export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
