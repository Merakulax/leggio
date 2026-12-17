/**
 * Leggio – Overlay zeichnen: die erkannten Noten als halbtransparente „Geister“-Notenköpfe
 * genau dort, wo sie laut MusicXML auf den gefundenen Notenlinien stehen müssten.
 * Sitzt ein Geisterkopf nicht auf dem gedruckten Kopf, ist die Erkennung (oder die Zuordnung)
 * an dieser Stelle falsch – das sieht man sofort, auch ohne Sprachmodell.
 *
 * Zeichnet in Pixelkoordinaten des Analysebildes (gleiches Koordinatensystem wie geometry.js).
 */

import { noteLabel } from './notes.js';

export const COLORS = {
  ok: [28, 132, 120],        // Petrol: passt
  weak: [205, 140, 20],      // Bernstein: unsicher
  offstep: [205, 40, 40],    // Rot: eine Stufe daneben
  nohead: [205, 40, 40],     // Rot: kein Kopf an der Stelle
  edited: [40, 90, 220],     // Blau: von Hand korrigiert
  claude: [150, 60, 190],    // Violett: von der KI-Prüfung gemeldet
  rest: [120, 120, 120],
  none: [28, 132, 120],
};

const ACC = { 1: '♯', 2: '𝄪', '-1': '♭', '-2': '𝄫', 0: '♮' };

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array} placed      layoutNotes(...) – nur Takte dieser Seite
 * @param {{opacity?:number, labels?:boolean, boxes?:boolean, selected?:string|null, flagged?:Map<number,string>,
 *          edited?:Set<string>, focusMeasure?:number|null, hiddenChecks?:boolean}} opts
 */
export function drawOverlay(ctx, placed, opts = {}) {
  const alpha = opts.opacity ?? 0.75;
  ctx.save();
  ctx.lineCap = 'round';
  for (const pm of placed) {
    if (!pm.box) continue;
    const s = pm.staves[0]?.spacing || 10;
    const flag = opts.flagged?.get(pm.measureIndex);
    // Taktkasten
    if (opts.boxes !== false) {
      const st = pm.status === 'ok' && !flag ? COLORS.ok : flag === 'claude' ? COLORS.claude : flag === 'regel' ? COLORS.offstep : pm.status === 'ok' ? COLORS.weak : COLORS.offstep;
      const focus = opts.focusMeasure === pm.measureIndex;
      ctx.lineWidth = focus ? Math.max(3, s * 0.18) : Math.max(1, s * 0.07);
      ctx.strokeStyle = rgba(st, focus ? 0.95 : (pm.status === 'ok' && !flag ? 0.28 : 0.7) * alpha);
      ctx.setLineDash(pm.status === 'ok' && !flag && !focus ? [s * 0.4, s * 0.3] : []);
      roundRect(ctx, pm.box.x0, pm.box.top, pm.box.x1 - pm.box.x0, pm.box.bottom - pm.box.top, s * 0.4);
      ctx.stroke();
      ctx.setLineDash([]);
      if (focus) { ctx.fillStyle = rgba(st, 0.07); ctx.fill(); }
      // Taktnummer
      ctx.font = `600 ${Math.round(s * 1.05)}px system-ui, sans-serif`;
      ctx.fillStyle = rgba(st, Math.min(1, alpha + 0.2));
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(pm.number ?? pm.measureIndex + 1), pm.box.x0 + s * 0.3, pm.box.top - s * 0.15);
    }
    for (const n of pm.notes) {
      const staff = pm.staves[n.staff];
      if (!staff) continue;
      if (n.rest) {
        if (!opts.labels) continue;
        ctx.fillStyle = rgba(COLORS.rest, alpha * 0.8);
        ctx.font = `${Math.round(s * 1.1)}px system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.fillText('𝄽', n.x - s * 0.3, (staff.top + staff.bottom) / 2);
        continue;
      }
      const kind = opts.edited?.has(n.id) ? 'edited' : (n.check || 'none');
      const col = COLORS[kind] || COLORS.ok;
      const sel = opts.selected === n.id;
      // Hilfslinien
      ctx.strokeStyle = rgba(col, alpha * 0.9);
      ctx.lineWidth = Math.max(1, s * 0.1);
      for (let ly = staff.top - s; ly >= n.y - s * 0.26; ly -= s) line(ctx, n.x - s * 0.95, ly, n.x + s * 0.95, ly);
      for (let ly = staff.bottom + s; ly <= n.y + s * 0.26; ly += s) line(ctx, n.x - s * 0.95, ly, n.x + s * 0.95, ly);
      // Kopf (Ellipse, leicht gedreht wie im Notenstich), hohl für Halbe/Ganze
      const hollow = ['half', 'whole', 'breve'].includes(n.note?.type);
      ctx.beginPath();
      const k = n.grace ? 0.62 : 1; // Vorschlagsnoten klein wie im Druck
      ctx.ellipse(n.x, n.y, s * 0.62 * k, s * 0.44 * k, -0.35, 0, Math.PI * 2);
      if (hollow) { ctx.lineWidth = Math.max(1.5, s * 0.16); ctx.strokeStyle = rgba(col, alpha); ctx.stroke(); }
      else { ctx.fillStyle = rgba(col, alpha * 0.85); ctx.fill(); }
      if (sel) {
        ctx.lineWidth = Math.max(2, s * 0.14);
        ctx.strokeStyle = rgba(COLORS.edited, 1);
        ctx.beginPath(); ctx.ellipse(n.x, n.y, s * 1.0, s * 0.8, 0, 0, Math.PI * 2); ctx.stroke();
      }
      // Vorzeichen, wenn ausdrücklich notiert
      if (n.note?.accidental || (opts.labels && n.note?.alter)) {
        ctx.fillStyle = rgba(col, alpha);
        ctx.font = `${Math.round(s * 1.5)}px "Segoe UI Symbol", "Noto Music", system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'right';
        ctx.fillText(ACC[n.note.alter] ?? '', n.x - s * 0.75, n.y);
        ctx.textAlign = 'left';
      }
      if (opts.labels || sel || kind === 'offstep' || kind === 'nohead') {
        const label = noteLabel(n.note) + (n.suggest && kind === 'offstep' ? ` → ${n.suggest}?` : '');
        ctx.font = `600 ${Math.round(s * (sel ? 1.0 : 0.85))}px system-ui, sans-serif`;
        ctx.textBaseline = 'bottom';
        const w = ctx.measureText(label).width;
        const lx = n.x - w / 2, ly = n.y - s * 0.65;
        ctx.fillStyle = `rgba(255,255,255,${Math.min(0.9, alpha + 0.1)})`;
        ctx.fillRect(lx - 2, ly - s * 0.95, w + 4, s * 0.98);
        ctx.fillStyle = rgba(col, 1);
        ctx.fillText(label, lx, ly);
      }
    }
  }
  ctx.restore();
}

/** Treffer für einen Klick (Pixelkoordinaten): nächstgelegene Note innerhalb eines Linienabstands. */
export function hitTest(placed, x, y) {
  let best = null, bestD = Infinity;
  for (const pm of placed) {
    if (!pm.box) continue;
    const s = pm.staves[0]?.spacing || 10;
    for (const n of pm.notes) {
      if (n.rest) continue;
      const d = Math.hypot((n.x - x) / 1.3, n.y - y);
      if (d < s * 1.1 && d < bestD) { best = { measure: pm, note: n }; bestD = d; }
    }
  }
  if (best) return best;
  const pm = placed.find((p) => p.box && x >= p.box.x0 && x <= p.box.x1 && y >= p.box.top && y <= p.box.bottom);
  return pm ? { measure: pm, note: null } : null;
}

function rgba([r, g, b], a) { return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`; }
function line(ctx, x0, y0, x1, y1) { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); }
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
