/**
 * Leggio – die Takte der Partitur nach den Takten der PDF richten.
 *
 * Audiveris hält Schlüssel und Taktart vor einem Wiederholungszeichen für einen eigenen Takt, übersieht Taktstriche und
 * verschluckt ganze Takte. Danach steht jede weitere Note im falschen Takt, und der Abgleich mit der PDF vergleicht
 * Falsches mit Falschem. In einer exportierten PDF sind die Taktstriche genau bekannt (printbars.js, `sys.exact`). Hier
 * bekommt jeder gedruckte Takt genau einen Takt der Partitur; was darin steht, liest danach printread.js. Läuft ohne DOM.
 */

import { parseXML } from '../score/musicxml.js';
import { serializeXML } from './edit.js';
import { stepBelowTop } from './inkcheck.js';
import { bySystem } from './printlayers.js';

/** Übereinstimmung zweier Mengen (F1); zwei leere passen zueinander. */
function overlap(a, b) {
  if (!a.length && !b.length) return 1;
  const left = new Map();
  for (const x of a) left.set(x, (left.get(x) || 0) + 1);
  let hit = 0;
  for (const x of b) { const c = left.get(x) || 0; if (c) { hit++; left.set(x, c - 1); } }
  return (2 * hit) / (a.length + b.length);
}

/** Alle gedruckten Takte in Lesereihenfolge mit ihren Köpfen: `heads` = Stufen unter der obersten Linie ihrer Zeile. */
export function printedMeasures(pages, glyphs) {
  return pages.flatMap((page, pi) => {
    const marks = bySystem(page, glyphs[pi] || []);
    return page.systems.flatMap((sys, si) => {
      const staves = sys.staffIdx.map((k) => page.staves[k]), s = sys.spacing;
      const off = (y, st) => Math.abs(y - (st.top + st.bottom) / 2);
      const heads = marks[si].filter((g) => g.type === 'head').map((g) => {
        const k = staves.reduce((b, st, i) => (off(g.y, st) < off(g.y, staves[b]) ? i : b), 0);
        return { x: g.x + g.w / 2, key: `${k}:${Math.round((2 * (g.y - staves[k].top)) / s)}` };
      });
      return sys.measures.map((m, i) => ({ page: pi + 1, system: si, first: i === 0, x0: m.x0, x1: m.x1, heads: heads.filter((h) => h.x > m.x0 - 0.3 * s && h.x < m.x1 - 0.3 * s).map((h) => h.key) }));
    });
  });
}

/**
 * Gelesene Takte den gedruckten zuordnen.
 * @returns {null|{steps:Array<{op:'keep'|'new'|'drop'|'join', from?:number}>, map:Array<number|null>}} null: nichts zu tun oder nicht sicher.
 *   steps in Reihenfolge: keep = Takt bleibt, new = leerer Takt, drop = Takt fällt weg, join = gehört noch zum Takt davor;
 *   map = alter Index → neuer Index
 */
export function matchMeasures(extracted, pages, glyphs) {
  const systems = pages.flatMap((p) => p.systems);
  if (!systems.length || !systems.every((s) => s.exact)) return null;
  // Wechselt die Zahl der Zeilen von System zu System, sagt die Zeile nichts über den Takt; dann zählen nur die Stufen,
  // und Noten, die in zwei gelesenen Zeilen doppelt stehen, einmal
  const mixed = systems.some((s) => s.staffIdx.length !== extracted.staffCount);
  const boxes = printedMeasures(pages, glyphs).map((b) => (mixed ? { ...b, heads: b.heads.map((h) => h.split(':')[1]) } : b));
  const read = extracted.measures.map((m) => {
    const list = m.notes.filter((n) => !n.rest && !n.grace).map((n) => ({ n, k: stepBelowTop(n, n.clef || m.clefs[n.staff]) }));
    return mixed ? list.filter(({ n, k }) => !list.some((o) => o.n.staff < n.staff && o.k === k && o.n.onset === n.onset)).map(({ k }) => String(k)) : list.map(({ n, k }) => `${n.staff}:${k}`);
  });
  const M = read.length, B = boxes.length, W = B + 1, GAP = -0.6;
  if (!M || !B) return null;
  // Vergessene Stimmen sollen die Zuordnung nicht stören: Es zählt vor allem, ob das Gelesene gedruckt ist
  const fit = (r, h) => { const both = Math.min(1, 1.15 * overlap(r, h)); return 2 * both - 1; };
  const start = (i, j) => (extracted.measures[i].newSystem === boxes[j].first ? 0 : -0.25);
  const drop = (i) => (read[i].length ? GAP : -0.15);
  const score = new Float64Array((M + 1) * W).fill(-Infinity), move = new Uint8Array((M + 1) * W);
  score[0] = 0;
  for (let i = 0; i <= M; i++) for (let j = 0; j <= B; j++) {
    if (!i && !j) continue;
    let best = -Infinity, mv = 0;
    const take = (v, m) => { if (v > best) { best = v; mv = m; } };
    if (i && j) take(score[(i - 1) * W + j - 1] + fit(read[i - 1], boxes[j - 1].heads) + start(i - 1, j - 1), 1);
    if (i) take(score[(i - 1) * W + j] + drop(i - 1), 2);
    if (j) take(score[i * W + j - 1] + GAP, 3);
    // Ein gelesener Takt über zwei gedruckte: ein übersehener Strich
    if (i && j > 1 && !boxes[j - 1].first) take(score[(i - 1) * W + j - 2] + fit(read[i - 1], [...boxes[j - 2].heads, ...boxes[j - 1].heads]) + start(i - 1, j - 2) - 0.4, 4);
    if (i > 1 && j) take(score[(i - 2) * W + j - 1] + fit([...read[i - 2], ...read[i - 1]], boxes[j - 1].heads) + start(i - 2, j - 1) - 0.4, 5);
    score[i * W + j] = best; move[i * W + j] = mv;
  }
  const steps = [];
  let good = 0;
  for (let i = M, j = B; i || j;) {
    const mv = move[i * W + j];
    if (mv === 1) { i--; j--; steps.unshift({ op: 'keep', from: i }); if (overlap(read[i], boxes[j].heads) >= 0.5) good++; } else if (mv === 2) steps.unshift({ op: 'drop', from: --i });
    else if (mv === 3) { j--; steps.unshift({ op: 'new' }); } else if (mv === 4) { i--; j -= 2; steps.unshift({ op: 'keep', from: i }, { op: 'new' }); } else { i -= 2; j--; steps.unshift({ op: 'keep', from: i }, { op: 'join', from: i + 1 }); }
  }
  if (steps.every((s) => s.op === 'keep')) return null;
  if (good < 0.5 * Math.min(M, B)) return null; // eine andere Partitur
  const map = Array(M).fill(null);
  let at = -1;
  for (const s of steps) { if (s.op === 'keep' || s.op === 'new') at++; if (s.op === 'keep' || s.op === 'join') map[s.from] = Math.max(0, at); }
  return { steps, map };
}

export const el = (name, text = '', children = [], attrs = {}) => ({ name, attrs, children, text: String(text) });
export const kids = (n, name) => n.children.filter((c) => c.name === name);
export const value = (n, name) => kids(n, name)[0]?.text.trim();

/** Angaben eines weggefallenen Takts an den Anfang des nächsten setzen; was dort schon steht, geht vor. */
function handOver(gone, next) {
  const mine = kids(gone, 'attributes').flatMap((a) => a.children), first = kids(next, 'attributes')[0];
  const key = (c) => `${c.name}${c.attrs.number || ''}`;
  if (first) first.children.push(...mine.filter((c) => !first.children.some((o) => key(o) === key(c))));
  else if (mine.length) next.children.unshift(el('attributes', '', mine));
  if (first) first.children.sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  if (gone.attrs.id && !next.attrs.id) next.attrs.id = gone.attrs.id; // Satzanfang, siehe movements.js
  const print = kids(gone, 'print')[0];
  if (print) { next.children = next.children.filter((c) => c.name !== 'print'); next.children.unshift(print); }
  const at = next.children.findLastIndex((c) => ['print', 'attributes'].includes(c.name)) + 1;
  next.children.splice(at, 0, ...gone.children.filter((c) => c.name === 'direction' || c.name === 'harmony'));
}
export const ORDER = ['footnote', 'level', 'divisions', 'key', 'time', 'staves', 'part-symbol', 'instruments', 'clef', 'staff-details', 'transpose', 'for-part', 'directive', 'measure-style'];

/** Teilung, Taktart und Zeilenzahl aus einem <attributes> merken. */
export function noteAttributes(state, a) {
  state.divisions = Number(value(a, 'divisions')) || state.divisions; state.staves = Number(value(a, 'staves')) || state.staves;
  const t = kids(a, 'time')[0];
  if (t && Number(value(t, 'beats')) && Number(value(t, 'beat-type'))) state.time = [Number(value(t, 'beats')), Number(value(t, 'beat-type'))];
}

/** Inhalt eines Takts, in dem jede Zeile nur eine ganze Pause hat. */
export function fullRest({ divisions, time, staves }) {
  const full = Math.round((divisions * time[0] * 4) / time[1]);
  return Array.from({ length: staves }, (_, k) => [
    ...(k ? [el('backup', '', [el('duration', full)])] : []),
    el('note', '', [el('rest', '', [], { measure: 'yes' }), el('duration', full), el('voice', 1 + 4 * k), ...(staves > 1 ? [el('staff', k + 1)] : [])]),
  ]).flat();
}

/**
 * @param {string} xmlText
 * @param {Array<{op:string, from?:number}>} steps  aus matchMeasures
 * @returns {string} MusicXML mit einem Takt je gedrucktem Takt; neue Takte enthalten nur eine ganze Pause
 */
export function alignMeasures(xmlText, steps) {
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  for (const part of kids(root, 'part')) {
    const old = kids(part, 'measure'), out = [];
    const state = { divisions: 1, time: [4, 4], staves: 1 };
    let waiting = [];
    for (const { op, from } of steps) {
      if (op === 'drop') { if (old[from]) waiting.push(old[from]); continue; }
      let m = old[from];
      if (op === 'join') {
        const last = out.at(-1);
        if (!m || !last) continue;
        const inner = (c, side) => c.name === 'barline' && (c.attrs.location || 'right') === side;
        last.children = [...last.children.filter((c) => !inner(c, 'right')), ...m.children.filter((c) => c.name !== 'print' && !inner(c, 'left'))];
        continue;
      }
      if (op === 'new' || !m) {
        m = el('measure', '', fullRest(state));
      }
      for (const gone of waiting.reverse()) handOver(gone, m);
      waiting = [];
      for (const a of kids(m, 'attributes')) noteAttributes(state, a);
      out.push(m);
    }
    out.forEach((m, i) => { m.attrs.number = String(i + 1); });
    part.children = [...part.children.filter((c) => c.name !== 'measure'), ...out];
  }
  return serializeXML(root);
}

/** Kürzeste Folge, in der beide Folgen der Reihe nach vorkommen; Gemeinsames nur einmal. */
function merged(a, b) {
  const len = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? 1 + len[i + 1][j + 1] : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push(a[i++]); j++; } else if (j >= b.length || (i < a.length && len[i + 1][j] >= len[i][j + 1])) out.push(a[i++]); else out.push(b[j++]);
  }
  return out;
}

/**
 * Audiveris lässt in einer einzelnen Stimme mitunter einen Takt weg. Danach stehen die Stimmen gegeneinander verschoben. Die
 * Taktnummern sagen, wo er fehlt; dort kommt ein Takt Pause hin. Was darin steht, liest danach printread.js.
 * @param {string} xmlText
 * @returns {string} dieselbe Zeichenkette, wenn alle Stimmen gleich viele Takte haben
 */
export function evenParts(xmlText) {
  const doc = parseXML(xmlText), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc;
  if (root?.name !== 'score-partwise') return xmlText;
  const parts = kids(root, 'part'), bars = parts.map((p) => kids(p, 'measure')), counts = bars.map((l) => l.length);
  if (new Set(counts).size < 2) return xmlText;
  const number = (m) => m.attrs.number ?? '', numbers = bars.map((l) => l.map(number));
  const all = numbers.reduce(merged, numbers[counts.indexOf(Math.max(...counts))]);
  for (const [pi, part] of parts.entries()) {
    const own = bars[pi], out = [], state = { divisions: 1, time: [4, 4], staves: 1 };
    let at = 0;
    for (const n of all) {
      let m = at < own.length && number(own[at]) === n ? own[at++] : null;
      if (!m) {
        // Fehlt gleich der erste Takt, stehen Schlüssel, Tonart und Taktart erst im nächsten
        const lead = !at && own[0] ? kids(own[0], 'attributes').slice(0, 1) : [];
        if (lead.length) own[0].children = own[0].children.filter((c) => c !== lead[0]);
        lead.forEach((a) => noteAttributes(state, a));
        m = el('measure', '', [...lead, ...fullRest(state)], { number: n });
      }
      for (const a of kids(m, 'attributes')) noteAttributes(state, a);
      out.push(m);
    }
    part.children = [...part.children.filter((c) => c.name !== 'measure'), ...out];
  }
  return serializeXML(root);
}

/**
 * Alles, was zu einem Stück an Takten hängt (Korrekturen, Häkchen, Befunde, Vorschläge), auf die neue Zählung umschreiben.
 * @param {object} state  corrections, claudeIssues (Listen), edited, reviewed, kiReviewed (Sets), issueState, proposals, fixNotes (Maps)
 * @param {Array<number|null>} map  aus matchMeasures
 */
export function moveReview(state, map) {
  const to = (mi) => map[mi] ?? null, id = (x) => { const [mi, ...rest] = String(x).split(':'), n = to(+mi); return n === null ? null : [n, ...rest].join(':'); };
  const key = (k) => {
    const note = /^(pdf|px|acc|8va):(?:(\d+):(?:(8va|extra):)?)?(\d+:\d+:\d+:.*|\d+:\d+:\d+)$/.exec(k);
    if (note && note[1] !== 'pdf') return id(note[4]) && `${note[1]}:${id(note[4])}`;
    const m = /^([a-z0-9]+):(\d+)(.*)$/s.exec(k);
    if (!m || m[1] === 'ki' || m[1] === 'ai') return k;
    if (to(+m[2]) === null) return null;
    // Bei Befunden zu einer Note steht dahinter noch einmal ihr Takt
    const inner = /^:((?:8va|extra):)?(\d+)(:\d+:\d+.*)$/s.exec(m[3]), rest = m[1] === 'pdf' && inner && inner[2] === m[2] ? `:${inner[1] || ''}${to(+m[2])}${inner[3]}` : m[3];
    return `${m[1]}:${to(+m[2])}${rest}`;
  };
  const ofMap = (m, f) => new Map([...m].map(([k, v]) => [f(k), v]).filter(([k]) => k !== null));
  const listed = (list) => list.map((c) => (Number.isInteger(c.measureIndex) ? { ...c, measureIndex: to(c.measureIndex), ...(c.noteId ? { noteId: id(c.noteId) } : {}) } : c)).filter((c, i) => c.measureIndex !== null || !Number.isInteger(list[i].measureIndex));
  return {
    corrections: listed(state.corrections), claudeIssues: listed(state.claudeIssues),
    edited: new Set([...state.edited].map(id).filter(Boolean)), reviewed: new Set([...state.reviewed].map(to).filter((v) => v !== null)), kiReviewed: new Set([...state.kiReviewed].map(to).filter((v) => v !== null)),
    issueState: ofMap(state.issueState, key), proposals: ofMap(state.proposals, to), fixNotes: ofMap(state.fixNotes, to),
  };
}
