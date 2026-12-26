/**
 * Leggio – Blättern mit Kopf oder Augen: aus der Kopfhaltung und den Augen je Kamerabild wird „weiter“ oder „zurück“.
 *
 * Rein rechnend, ohne Kamera und DOM; die Bilder wertet src/turn/face.worker.js aus.
 *
 * Kopf ('head'): kurz zur Seite schnellen und zurück. Erst die Rückkehr löst aus: Wer auf die Tasten oder zum
 * Dirigenten schaut, bleibt dort und kommt später oder langsam zurück; außerdem sieht man wieder aufs Blatt,
 * wenn es umblättert. Schnell zur Seite und dabei nach unten ist ein Blick auf die Tasten und zählt nicht.
 *
 * Augen ('wink'): ein Auge zu, das andere bleibt offen. Verglichen wird mit den offenen Augen dieses Menschen, denn
 * jeder hat andere. Blinzeln schließt beide und zählt nicht.
 *
 * Rechts (von dir aus) heißt weiter, links zurück.
 */

/** Ab wie viel Grad der Kopf zählt und wie weit ein Auge höchstens noch offen sein darf (Anteil), je Empfindlichkeit 0 … 1 */
export const turnAngle = (sensitivity) => 26 - 16 * sensitivity;
export const winkOpen = (sensitivity) => 0.6 + 0.24 * sensitivity;

const FLICK_MS = 1000;     // so lange darf hin und zurück höchstens dauern
const PAUSE_MS = 700;      // danach zählt so lange nichts, auch nicht das Nachschwingen
const SETTLE_MS = 2500;    // wer so lange anders schaut, sitzt jetzt so
const GAP_MS = 400;        // so lange darf das Gesicht fehlen, ohne dass alles neu beginnt
const LEARN_MS = 500;      // so lange lernt Leggio die Haltung, bevor etwas zählt
const WINK_MS = 230;       // so lange muss ein Auge zu sein; ein Blinzeln ist kürzer oder trifft beide
const DOWN = 0.7;          // so viel Nicken je Grad Drehung ist noch keins

/** Haltung und Augen aus dem Ergebnis des Face Landmarkers. `aspect`: Breite durch Höhe des Bilds. */
export function readFace(landmarks, matrix, aspect) {
  const deg = 180 / Math.PI, m = matrix;
  const gap = (i, j) => Math.hypot((landmarks[i].x - landmarks[j].x) * aspect, landmarks[i].y - landmarks[j].y);
  // Lidspalte im Verhältnis zur Breite des Auges
  const open = (outer, inner, a, b, c, d) => (gap(a, b) + gap(c, d)) / (2 * gap(outer, inner) || 1);
  return {
    yaw: -Math.atan2(m[8], m[10]) * deg, // + ist rechts, von dem Menschen aus
    pitch: Math.asin(Math.max(-1, Math.min(1, -m[9]))) * deg, // + ist nach unten
    right: open(33, 133, 160, 144, 158, 153),
    left: open(362, 263, 385, 380, 387, 373),
  };
}

export class FaceGestures {
  /** @param {{ kind?: 'head'|'wink', sensitivity?: number }} [opts] */
  constructor(opts = {}) {
    this.kind = opts.kind || 'head';
    this.sensitivity = opts.sensitivity ?? 0.5;
    this.reset();
  }

  /** Ausschlag des Kopfs, −1 … 1; bei 1 ist er weit genug */
  get share() { return Math.max(-1, Math.min(1, this.turned / turnAngle(this.sensitivity))); }

  /** Haltung vergessen und neu lernen */
  reset() {
    this.base = null;   // Ruhehaltung { yaw, pitch, right, left }
    this.since = 0;     // seit wann gelernt wird
    this.last = -Infinity;
    this.swing = null;  // Kopf ist zur Seite unterwegs { at, side, peak, down, over }
    this.shut = null;   // ein Auge ist zu { at, side, done }
    this.quiet = -Infinity; // vorher zählt nichts
    this.turned = 0;    // Ausschlag gegen die Ruhehaltung in Grad, für die Anzeige
  }

  /**
   * Ein Kamerabild.
   * @param {{ yaw:number, pitch:number, right:number, left:number }|null} face null: kein Gesicht zu sehen
   * @param {number} now ms
   * @returns {-1|0|1} zurück, nichts, weiter
   */
  see(face, now) {
    if (!face) return 0;
    if (!this.base || now - this.last > GAP_MS) { this.reset(); this.base = { ...face }; this.since = now; }
    const dt = Math.max(0, Math.min(200, now - this.last));
    this.last = now;
    this.turned = face.yaw - this.base.yaw;
    if (now - this.since < LEARN_MS) { this._learn(face, dt, 150); return 0; }
    const dir = this.kind === 'wink' ? this._wink(face, now, dt) : this._head(face, now, dt);
    if (!dir || now < this.quiet) return 0;
    this.quiet = now + PAUSE_MS;
    return dir;
  }

  /** Ruhehaltung langsam nachziehen */
  _learn(face, dt, tau) {
    const k = 1 - Math.exp(-dt / tau);
    for (const key in this.base) this.base[key] += k * (face[key] - this.base[key]);
  }

  _head(face, now, dt) {
    const need = turnAngle(this.sensitivity), d = this.turned, s = this.swing;
    if (!s) {
      if (Math.abs(d) < need * 0.4) this._learn(face, dt, 1500);
      else this.swing = { at: now, side: Math.sign(d), peak: Math.abs(d), down: Math.abs(face.pitch - this.base.pitch) };
      return 0;
    }
    const out = d * s.side; // Ausschlag zu dieser Seite
    s.peak = Math.max(s.peak, out);
    s.down = Math.max(s.down, Math.abs(face.pitch - this.base.pitch));
    let hit = 0;
    if (!s.over && out < s.peak * 0.5) {
      s.over = true; // halb zurück: jetzt entscheidet sich, was es war
      if (s.peak >= need && now - s.at <= FLICK_MS && s.down <= Math.max(6, s.peak * DOWN)) hit = s.side;
    }
    if (out < need * 0.4) this.swing = null;
    else if (now - s.at > SETTLE_MS) { this.base = { ...face }; this.swing = null; }
    return hit;
  }

  _wink(face, now, dt) {
    const b = this.base, limit = winkOpen(this.sensitivity);
    const r = face.right / b.right, l = face.left / b.left;
    // Von der Seite sind die Augen verschieden breit, da lässt sich nichts vergleichen
    const front = Math.abs(this.turned) < 12;
    const side = !front ? 0 : r < limit && l > 0.8 && r / l < limit ? 1 : l < limit && r > 0.8 && l / r < limit ? -1 : 0;
    if (!side) {
      this.shut = null;
      if (Math.min(r, l) > 0.8) this._learn(face, dt, 2000);
      else if (!front) this._learn(face, dt, 4000);
      return 0;
    }
    if (this.shut?.side !== side) this.shut = { at: now, side, done: false };
    if (this.shut.done || now - this.shut.at < WINK_MS) return 0;
    this.shut.done = true; // erst wieder, wenn das Auge offen war
    return side;
  }
}
