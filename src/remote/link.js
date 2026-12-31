/**
 * Leggio – Verbindung Laptop ⇄ Server ⇄ Tablet, gleiche Technik auf beiden Seiten:
 *  - Empfang über einen offenen fetch-Strom, eine JSON-Zeile je Nachricht. (EventSource könnte den Kopf
 *    X-Leggio nicht mitschicken, und für WebSocket bräuchte der Server ein zusätzliches Paket.)
 *  - Versand als POST, streng nacheinander. Veraltete Positionsmeldungen werden dabei übersprungen.
 */

const HEAD = { 'X-Leggio': '1' };
const SILENCE_MS = 12000; // der Server meldet sich alle 5 s – länger still heißt: Verbindung tot
const RETRY_MS = [300, 700, 1500, 3000, 5000];
// Nach dem Aufwachen nicht so lange warten: die alte Verbindung ist dann meist tot, ohne dass es jemand gemerkt hat
const STALE_UP_MS = 6000, STALE_TRY_MS = 2500;

export class Link {
  /**
   * @param {{streamUrl:string, sendUrl:string, onMessage:(m:object)=>void, onUp?:()=>void, onDown?:(status:number)=>void}} o
   */
  constructor(o) {
    this.o = o;
    this.up = false;
    this.closed = true;
    this.queue = [];
    this._try = 0;
    this._heard = 0; // Uhrzeit des letzten Lebenszeichens; Date.now(), weil performance.now() im Tiefschlaf stehen bleiben kann
    this._wake = () => {
      if (document.visibilityState !== 'visible' || this.closed) return;
      if (Date.now() - this._heard > (this.up ? STALE_UP_MS : STALE_TRY_MS)) { this._hurry = true; this._abort?.abort(); }
      if (!this.up) this._retryNow();
    };
  }

  open() {
    if (!this.closed) return;
    this.closed = false;
    document.addEventListener('visibilitychange', this._wake);
    window.addEventListener('online', this._wake);
    this._run();
  }

  close() {
    this.closed = true;
    document.removeEventListener('visibilitychange', this._wake);
    window.removeEventListener('online', this._wake);
    this._abort?.abort();
    this._retryNow();
    this.queue = [];
    this.up = false;
  }

  _retryNow() { this._try = 0; this._skipWait?.(); }

  async _run() {
    while (!this.closed) {
      const status = await this._stream().catch(() => 0);
      const was = this.up;
      this.up = false;
      this.queue = []; // Offenes schickt die Gegenseite nach dem Wiederverbinden neu (siehe docsync)
      if (this.closed) return;
      if (was || status) this.o.onDown?.(status);
      if (this.closed) return;
      const hurry = this._hurry;
      this._hurry = false;
      const wait = hurry ? 0 : RETRY_MS[Math.min(this._try++, RETRY_MS.length - 1)];
      await new Promise((r) => { const t = setTimeout(r, wait); this._skipWait = () => { clearTimeout(t); r(); }; });
      this._skipWait = null;
    }
  }

  async _stream() {
    const ac = (this._abort = new AbortController());
    let dog = 0;
    const alive = () => { this._heard = Date.now(); clearTimeout(dog); dog = setTimeout(() => ac.abort(), SILENCE_MS); };
    alive();
    try {
      const res = await fetch(this.o.streamUrl, { headers: HEAD, signal: ac.signal, cache: 'no-store' });
      if (!res.ok) return res.status;
      this.up = true; this._try = 0;
      this.o.onUp?.();
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return 0;
        alive();
        buf += dec.decode(value, { stream: true });
        for (let i; (i = buf.indexOf('\n')) >= 0;) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line) continue;
          let m = null;
          try { m = JSON.parse(line); } catch { continue; }
          if (m.t === 'ping') continue;
          try { this.o.onMessage(m); } catch (e) { console.error('Nachricht vom Laptop/Tablet:', e); }
        }
      }
    } finally { clearTimeout(dog); }
  }

  /** Nachricht einreihen. Nachrichten mit gleichem `slot` ersetzen einander, solange sie noch warten. */
  send(msg, slot = null) {
    if (!this.up) return false;
    if (slot) this.queue = this.queue.filter((q) => q.slot !== slot);
    this.queue.push({ msg, slot });
    this._flush();
    return true;
  }

  async _flush() {
    if (this._sending) return;
    this._sending = true;
    try {
      while (this.queue.length && this.up) {
        const { msg } = this.queue.shift();
        const r = await fetch(this.o.sendUrl, { method: 'POST', headers: { ...HEAD, 'Content-Type': 'application/json' }, body: JSON.stringify(msg) }).catch(() => null);
        // Nicht angekommen: neu verbinden, dabei gleicht sich alles wieder ab
        if (!r || r.status >= 500 || r.status === 409) { this.queue = []; this._abort?.abort(); break; }
        if (!r.ok) console.warn('Nachricht abgelehnt:', r.status, msg.t);
      }
    } finally { this._sending = false; }
  }
}

/** Zufällige Kennung; crypto.getRandomValues gibt es auch ohne secure context. */
export function randomId() {
  return [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(36).padStart(2, '0')).join('');
}
