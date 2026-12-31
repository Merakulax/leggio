// Lebende Tinte: zeichnet den entstehenden Strich auf ein Canvas über den Noten. Erst beim Absetzen wird
// daraus eine Annotation (SVG). So kostet jede Stiftbewegung nur ein kurzes Liniensegment.

import { penRadius } from './ink.js';

export class InkLayer {
  /** @param {HTMLElement} host */
  constructor(host) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ink-live';
    this.canvas.hidden = true;
    host.after(this.canvas); // neben der Notenfläche: sie wird beim Laden geleert
    this.ring = document.createElement('div');
    this.ring.className = 'erase-ring';
    this.ring.hidden = true;
    host.after(this.ring);
    this.pts = null;
  }

  /** @param {{tool:string,color:string,size:number}} style  @param {number} unit Pixel je Einheit */
  begin(style, unit) {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const r = this.host.getBoundingClientRect();
    const c = this.canvas;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } // sonst schon leer
    c.dataset.tool = style.tool;
    c.dataset.color = style.color;
    c.hidden = false;
    this.ctx = c.getContext('2d');
    this.ctx.setTransform(dpr, 0, 0, dpr, -r.left * dpr, -r.top * dpr);
    this.ctx.lineCap = this.ctx.lineJoin = 'round';
    this.ctx.strokeStyle = this.ctx.fillStyle = getComputedStyle(c).color;
    this.style = style; this.unit = unit;
    this.pts = [];
  }

  _radius(p) { return (this.style.tool === 'marker' ? this.style.size / 2 : penRadius(this.style.size, p)) * this.unit; }

  add(x, y, p = 0.5) {
    const pts = this.pts;
    const last = pts[pts.length - 1];
    if (last && Math.hypot(x - last.x, y - last.y) < 0.6) return;
    if (last) p = last.p * 0.6 + p * 0.4; // Druck glätten: Sensorrauschen macht sonst Beulen
    pts.push({ x, y, p });
    const g = this.ctx;
    g.beginPath();
    if (!last) { g.arc(x, y, this._radius(p), 0, 7); g.fill(); return; }
    // vom vorletzten zum letzten Mittelpunkt, Kontrollpunkt dazwischen: runde Linie ohne Knicke
    const prev = pts[pts.length - 3];
    g.lineWidth = 2 * this._radius((last.p + p) / 2);
    if (prev) g.moveTo((prev.x + last.x) / 2, (prev.y + last.y) / 2); else g.moveTo(last.x, last.y);
    g.quadraticCurveTo(last.x, last.y, (last.x + x) / 2, (last.y + y) / 2);
    g.stroke();
  }

  /** Strich beendet oder abgebrochen: Punkte zurückgeben, Canvas leeren. */
  end() {
    const pts = this.pts;
    this.pts = null;
    if (this.ctx) { this.ctx.setTransform(1, 0, 0, 1, 0, 0); this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }
    this.canvas.hidden = true;
    return pts || [];
  }

  showRing(x, y, r) {
    this.ring.hidden = false;
    this.ring.style.width = this.ring.style.height = `${2 * r}px`;
    this.ring.style.transform = `translate(${x - r}px, ${y - r}px)`;
  }
  hideRing() { this.ring.hidden = true; }
}
