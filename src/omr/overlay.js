/**
 * Leggio – Overlay zeichnen: die erkannten Noten als halbtransparente „Geister“-Notenköpfe
 * genau dort, wo sie laut MusicXML auf den gefundenen Notenlinien stehen müssten.
 * Sitzt ein Geisterkopf nicht auf dem gedruckten Kopf, ist die Erkennung (oder die Zuordnung)
 * an dieser Stelle falsch – das sieht man sofort, auch ohne Sprachmodell.
 *
 * Zeichnet in Pixelkoordinaten des Analysebildes (gleiches Koordinatensystem wie geometry.js).
 */

import { bowCurve, bowsOf } from './bows.js';
import { noteLabel } from './notes.js';

export const COLORS = {
  ok: [28, 132, 120],        // Petrol: passt
  weak: [205, 140, 20],      // Bernstein: unsicher
  offstep: [205, 40, 40],    // Rot: eine Stufe daneben
  nohead: [205, 40, 40],     // Rot: kein Kopf an der Stelle
  edited: [40, 90, 220],     // Blau: von Hand korrigiert
  claude: [150, 60, 190],    // Violett: von der KI-Prüfung gemeldet
  rest: [150, 95, 45],       // Braun: Pause, wird nicht gegen das Bild geprüft
  none: [28, 132, 120],
};

const ACC = { 1: '♯', 2: '𝄪', '-1': '♭', '-2': '𝄫', 0: '♮' };

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array} placed      layoutNotes(...) – nur Takte dieser Seite
 * @param {{opacity?:number, labels?:boolean, boxes?:boolean, selected?:string|null, flagged?:Map<number,string>,
 *          edited?:Set<string>, focusMeasure?:number|null, lengths?:Map<number,string>, hiddenChecks?:boolean,
 *          bows?:{absent?:Array, extra?:Set<string>, fresh?:Set<string>}}} opts   bows: Vergleich mit der anderen Fassung (compareBows)
 */
/**
 * Wiederholungen, Klammern und Sprünge als Schilder über den Takten, für die Frage nach der Spielreihenfolge.
 * @param {Array<{pm:object, last?:object, side:'start'|'end'|'span', text:string}>} signs
 *   pm: Takt mit Kasten; last: letzter Takt einer Klammer auf demselben System
 * @param {number} [px]  Pixel der Zeichenfläche je Bildschirmpixel, damit die Schrift nie zu klein wird
 * @returns {Array<{measureIndex:number, x0:number, y0:number, x1:number, y1:number}>} Flächen zum Anklicken
 */
export function drawSigns(ctx, signs, px = 1) {
  const hits = [], rows = new Map();
  ctx.save();
  for (const { pm, last = pm, side, text } of signs) {
    const s = Math.max(pm.staves[0]?.spacing || 10, 9 * px), h = s * 2.1;
    ctx.font = `600 ${Math.round(s * 1.35)}px "Instrument Sans", system-ui, sans-serif`;
    const w = ctx.measureText(text).width + s * 1.4;
    // Mehrere Schilder an einem Takt stehen übereinander
    const row = rows.get(pm.measureIndex) || 0;
    rows.set(pm.measureIndex, row + 1);
    const y = Math.max(2, pm.box.top - h * (row + 1) - s * 0.35 * (row + 1));
    const x = Math.max(2, Math.min(ctx.canvas.width - w - 2, side === 'end' ? pm.box.x1 - w : pm.box.x0));
    ctx.strokeStyle = ctx.fillStyle = 'rgb(196, 122, 10)';
    ctx.lineWidth = Math.max(3, s * 0.3);
    if (side === 'span') { ctx.beginPath(); ctx.moveTo(pm.box.x0, pm.box.top); ctx.lineTo(last.box.x1, pm.box.top); ctx.stroke(); }
    else line(ctx, side === 'end' ? pm.box.x1 : pm.box.x0, y + h / 2, side === 'end' ? pm.box.x1 : pm.box.x0, pm.box.bottom);
    ctx.fillStyle = 'rgb(242, 181, 75)';
    roundRect(ctx, x, y, w, h, s * 0.35); ctx.fill();
    ctx.fillStyle = '#15120d'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + s * 0.7, y + h / 2 + s * 0.05);
    hits.push({ measureIndex: pm.measureIndex, x0: x, y0: y, x1: x + w, y1: y + h });
  }
  ctx.restore();
  return hits;
}

export function drawOverlay(ctx, placed, opts = {}) {
  const alpha = opts.opacity ?? 0.75;
  ctx.save();
  ctx.lineCap = 'round';
  const where = new Map(placed.flatMap((pm) => (pm.box ? pm.notes.map((n) => [n.id, { n, pm }]) : [])));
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
      // Taktlänge geht nicht auf: wie viel fehlt oder zu viel ist, oben rechts am Kasten
      const len = opts.lengths?.get(pm.measureIndex);
      if (len) {
        ctx.font = `700 ${Math.round(s * 1.15)}px system-ui, sans-serif`;
        const w = ctx.measureText(len).width + s * 0.8, h = s * 1.55, x = pm.box.x1 - w, y = pm.box.top - h - s * 0.1;
        roundRect(ctx, x, y, w, h, s * 0.35);
        ctx.fillStyle = rgba(COLORS.offstep, 0.95); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
        ctx.fillText(len, x + s * 0.4, y + h / 2);
      }
    }
    drawBows(ctx, pm, s, alpha, opts, where);
    for (const n of pm.notes) {
      const staff = pm.staves[n.staff];
      if (!staff) continue;
      if (n.rest) {
        if (!n.note?.hidden) drawRest(ctx, n, s, opts.edited?.has(n.id) ? COLORS.edited : COLORS.rest, alpha);
        if (opts.selected === n.id) {
          ctx.lineWidth = Math.max(2, s * 0.16); ctx.strokeStyle = rgba(COLORS.edited, 1);
          roundRect(ctx, n.x - s * 1.2, n.y - s * 2, s * 2.4, s * 4, s * 0.4); ctx.stroke();
        }
        continue;
      }
      const kind = opts.edited?.has(n.id) ? 'edited' : (n.check || 'none');
      const col = COLORS[kind] || COLORS.ok;
      const sel = opts.selected === n.id;
      // Hilfslinien
      ctx.strokeStyle = rgba(col, alpha * 0.9);
      ctx.lineWidth = Math.max(1, s * 0.1);
      const gap = s * (staff.ledger || 1);
      for (let ly = staff.top - gap; ly >= n.y - s * 0.26; ly -= gap) line(ctx, n.x - s * 0.95, ly, n.x + s * 0.95, ly);
      for (let ly = staff.bottom + gap; ly <= n.y + s * 0.26; ly += gap) line(ctx, n.x - s * 0.95, ly, n.x + s * 0.95, ly);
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

/** Gelesene Akkorde: Das gedruckte Symbol ist unterlegt, darüber steht klein, was Leggio verstanden hat. */
export function drawChords(ctx, marks, opacity = 0.75) {
  ctx.save();
  ctx.textBaseline = 'bottom';
  for (const { name, x0, x1, y, s } of marks) {
    const text = name.replace(/#/g, '♯').replace(/(?<=[A-G])b|b(?=\d)/g, '♭'), col = x1 === null ? COLORS.edited : COLORS.ok;
    ctx.font = `600 ${Math.round(s * 1.1)}px system-ui, sans-serif`;
    if (x1 !== null) { roundRect(ctx, x0 - 0.3 * s, y - 0.95 * s, x1 - x0 + 0.6 * s, 1.9 * s, s * 0.35); ctx.fillStyle = rgba(col, 0.22 * opacity); ctx.fill(); }
    const w = ctx.measureText(text).width, base = x1 === null ? y : y - 1.05 * s;
    ctx.fillStyle = `rgba(255,255,255,${Math.min(0.9, opacity + 0.1)})`;
    ctx.fillRect(x0 - 2, base - 1.2 * s, w + 4, 1.25 * s);
    ctx.fillStyle = rgba(col, Math.min(1, opacity + 0.2));
    ctx.fillText(text, x0, base);
  }
  ctx.restore();
}

/**
 * Halte- und Bindebögen eines Takts, mit hellem Rand, damit man sie neben dem gedruckten Bogen sieht. Über den
 * Taktstrich geht ein Bogen bis zur Note im Nachbartakt, am Zeilenende läuft er aus. Rot gestrichelt: ein Bogen
 * ohne zweites Ende, oder einer, der in dieser Fassung fehlt.
 */
function drawBows(ctx, pm, s, alpha, opts, where) {
  const stroke = (bow, col, dashed) => {
    const c = bowCurve(bow, pm.box, s), w = bow.kind === 'tie' ? 0.24 : 0.17;
    ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.bezierCurveTo(...c.slice(2));
    ctx.setLineDash([]);
    ctx.lineWidth = s * (w + 0.22); ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.7).toFixed(3)})`; ctx.stroke();
    if (dashed) ctx.setLineDash([s * 0.5, s * 0.42]);
    ctx.lineWidth = Math.max(1.5, s * w); ctx.strokeStyle = rgba(col, Math.min(1, alpha + 0.15)); ctx.stroke();
    ctx.setLineDash([]);
  };
  const near = (id) => { const o = where.get(id); return o && o.pm.page === pm.page && o.pm.system === pm.system ? o.n : null; };
  for (const bow of bowsOf(pm)) {
    let { a, b } = bow;
    const slur = bow.kind === 'slur', far = (n, type) => (slur ? n.note.slurs.find((x) => x.type === type && !pm.notes.some((o) => o.id === x.other))?.other : type === 'start' ? n.note.tieTo : n.note.tieFrom);
    if (!b) b = near(far(a, 'start'));
    else if (!a && near(far(b, 'stop'))) continue; // zeichnet der Takt, in dem er anfängt
    const wrong = opts.bows?.extra?.has(bow.key), kind = opts.bows?.fresh?.has(bow.key) || (!opts.bows && !slur && opts.edited?.has((a || b).id)) ? COLORS.edited : COLORS.ok;
    stroke({ ...bow, a, b }, wrong || bow.loose ? COLORS.offstep : kind, bow.loose);
  }
  for (const bow of opts.bows?.absent || []) stroke(bow, COLORS.offstep, true);
}

/**
 * Pause als farbiges Zeichen in einem hellen Feld. Das Feld macht sie auch dann sichtbar, wenn sie
 * genau auf der gedruckten Pause liegt. Selbst gezeichnet, weil nicht jede Schrift Pausenzeichen hat.
 */
function drawRest(ctx, n, s, col, alpha) {
  const type = n.note.measureRest || !n.note.type ? 'whole' : n.note.type;
  const hooks = { eighth: 1, '16th': 2, '32nd': 3, '64th': 4, '128th': 5 }[type] || 0;
  const block = type === 'whole' || type === 'half' || type === 'breve';
  const { x, y } = n, dots = n.note.dots || 0;
  const hw = block ? s * 0.95 : s * 0.75, hh = block ? s * 0.8 : s * (hooks > 2 ? 0.95 + hooks * 0.45 : 1.6);
  ctx.save();
  roundRect(ctx, x - hw, y - hh, hw * 2 + dots * s * 0.5, hh * 2, s * 0.3);
  ctx.fillStyle = rgba(col, alpha * 0.22); ctx.fill();
  ctx.lineWidth = Math.max(1, s * 0.09); ctx.strokeStyle = rgba(col, alpha * 0.9); ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle = rgba(col, alpha);
  const dot = (cx, cy, r) => { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); };
  if (type === 'breve') ctx.fillRect(x - s * 0.3, y - s * 0.5, s * 0.6, s);
  else if (type === 'whole') ctx.fillRect(x - s * 0.6, y, s * 1.2, s * 0.5);  // hängt an der Linie
  else if (type === 'half') ctx.fillRect(x - s * 0.6, y - s * 0.5, s * 1.2, s * 0.5); // liegt auf der Linie
  else if (hooks) {
    const top = y - s * (hooks * 0.5), bottom = y + s * (hooks * 0.5 + 0.5);
    const at = (py) => x + s * 0.45 - ((py - top) / (bottom - top)) * s * 0.6;
    ctx.lineWidth = Math.max(1.5, s * 0.15);
    line(ctx, at(top), top, at(bottom), bottom);
    for (let i = 0; i < hooks; i++) {
      const hy = top + i * s;
      dot(at(hy) - s * 0.7, hy + s * 0.05, s * 0.2);
      ctx.beginPath(); ctx.moveTo(at(hy) - s * 0.7, hy + s * 0.2); ctx.quadraticCurveTo(at(hy) - s * 0.25, hy + s * 0.4, at(hy), hy); ctx.stroke();
    }
  } else { // Viertel (und Unbekanntes)
    ctx.lineWidth = Math.max(1.5, s * 0.24); ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x - s * 0.25, y - s * 1.35); ctx.lineTo(x + s * 0.3, y - s * 0.65); ctx.lineTo(x - s * 0.25, y - s * 0.05); ctx.lineTo(x + s * 0.35, y + s * 0.65);
    ctx.quadraticCurveTo(x - s * 0.55, y + s * 0.4, x + s * 0.05, y + s * 1.3);
    ctx.stroke();
  }
  for (let i = 0; i < dots; i++) dot(x + s * (0.8 + i * 0.5), y - s * 0.25, s * 0.16);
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
