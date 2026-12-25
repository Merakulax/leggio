/**
 * Leggio – Längenstreifen: ein Takt als Zeitachse, je Stimme eine Reihe. Jede Note und Pause ist so breit
 * wie ihr Wert, die Striche sind die Zählzeiten. So sieht man, wo etwas fehlt oder über den Takt hinausgeht
 * und welche Noten als Triole oder Quintole gelesen wurden (Zahl über der Gruppe).
 */

import { onsets, parsePitch, quarters } from './correct.js';
import { lengths } from './readingedit.js';
import { noteLabel } from './notes.js';
import { quarterText } from '../score/rhythmcheck.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const VALUE = { whole: 'Ganze', half: 'Halbe', quarter: 'Viertel', eighth: 'Achtel', '16th': '16tel', '32nd': '32tel', '64th': '64tel' };
const EPS = 1e-6;

/** N-tolen einer Stimme als Zeitspannen [{tuplet, from, to}]. */
export function tupletSpans(voice) {
  const on = onsets(voice), out = [];
  let g = null;
  voice.forEach((n, k) => {
    if (n.grace || n.chord) return;
    if (!n.tuplet) { g = null; return; }
    const q = quarters(n), base = quarters({ ...n, dots: 0, tuplet: 0 });
    if (!g || g.tuplet !== n.tuplet || g.to - g.from >= g.unit * 2 ** Math.floor(Math.log2(g.tuplet)) - EPS) { g = { tuplet: n.tuplet, from: on[k], to: on[k], unit: base }; out.push(g); }
    g.unit = Math.min(g.unit, base);
    g.to = on[k] + q;
  });
  return out.map(({ tuplet, from, to }) => ({ tuplet, from, to }));
}

/**
 * @param {object} reading Lesung (src/score/takt.js)
 * @param {[number, number]} timeSig
 * @param {{bad?: boolean}} [opts] bad = Taktlänge geht nicht auf: Lücken rot statt grau (Nebenstimmen
 *   dürfen kürzer sein). Was über den Takt hinausgeht, ist immer rot.
 * @returns {string} HTML
 */
export function rhythmStrip(reading, timeSig, { bad = false } = {}) {
  const ls = lengths(reading, timeSig);
  if (!ls.length) return '';
  const want = ls[0].want, total = Math.max(want, ...ls.map((l) => l.sum));
  const pos = (from, to) => `left:${((from / total) * 100).toFixed(2)}%;width:${(((to - from) / total) * 100).toFixed(2)}%`;
  const beats = [];
  for (let q = 0; q <= want + EPS; q += 4 / timeSig[1]) beats.push(`<i class="${q > want - EPS ? 'end' : ''}" style="left:${((q / total) * 100).toFixed(2)}%"></i>`);
  const rows = ls.map((l) => {
    const staff = reading.staves.find((s) => s.staff === l.staff), v = staff.voices[l.voice], on = onsets(v);
    const whole = v.length === 1 && v[0].pitch === 'rest' && l.sum === want;
    const cells = v.map((n, k) => {
      if (n.grace || n.chord) return '';
      const chord = [n]; for (let j = k + 1; v[j]?.chord; j++) chord.push(v[j]);
      const rest = n.pitch === 'rest', q = whole ? want : quarters(n), to = on[k] + q;
      const name = rest ? 'Pause' : chord.map((c) => noteLabel(parsePitch(c.pitch))).join(' ');
      const text = `${name}, ${n.dots ? 'punktierte ' : ''}${VALUE[n.duration]}${n.tuplet ? ` in ${n.tuplet}er-Gruppe` : ''}`;
      return `<span class="${rest ? 'rest' : 'note'}${to > want + EPS ? ' over' : ''}" style="${pos(on[k], to)}" title="${esc(text)}"></span>`;
    }).join('');
    const tup = tupletSpans(v).map((t) => `<b style="${pos(t.from, t.to)}">${t.tuplet}</b>`).join('');
    const d = l.sum - want;
    const gap = d < -EPS ? `<span class="gap${bad ? ' bad' : ''}" style="${pos(l.sum, want)}" title="Hier fehlen ${quarterText(-d)}"></span>` : '';
    const note = d > EPS ? `<em class="bad">${quarterText(d)} zu viel</em>` : d < -EPS ? `<em class="${bad ? 'bad' : ''}">${quarterText(-d)} ${bad ? 'fehlen' : 'frei'}</em>` : '<em>voll</em>';
    return `<div class="rs-row"><span class="rs-name">Zeile ${l.staff}${staff.voices.length > 1 ? `/${l.voice + 1}` : ''}</span><div class="rs-bar">${beats.join('')}${cells}${gap}${tup}</div>${note}</div>`;
  });
  return `<div class="rstrip" role="img" aria-label="Taktlänge: ${esc(ls.map((l) => `Zeile ${l.staff} ${quarterText(l.sum)} von ${quarterText(want)}`).join(', '))}">${rows.join('')}</div>`;
}
