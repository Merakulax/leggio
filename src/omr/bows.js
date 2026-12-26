/**
 * Leggio – Halte- und Bindebögen: welche Bögen ein gelegter Takt hat, wie sie gezeichnet werden, und wie sie
 * über den Taktstrich hinweg in der Partitur zusammenpassen. Läuft ohne DOM (Node und Browser).
 *
 * Ein Bogen über den Taktstrich hat zwei Enden in zwei Takten. Wird ein Takt neu geschrieben, muss deshalb auch
 * der Nachbar stimmen (joinTies, writeSlurs). Welche Enden zusammengehören, sagt extractNotes: tieTo/tieFrom
 * und slurs[].other.
 *
 * Die Lesung im Takt-Editor führt Bindebögen als Liste: reading.slurs = [{from, to, far?}], from und to sind die
 * Kennungen (`u`) der Noten. Liegt ein Ende in einem anderen Takt, ist es null und `far` die Noten-ID dort
 * (fehlt der Partner auch in der Partitur, ist `far` leer).
 */

import { parseXML } from '../score/musicxml.js';
import { num, tr } from '../i18n.js';
import { serializeXML } from './edit.js';
import { extractNotes, noteLabel } from './notes.js';
import { onsets, parsePitch } from './correct.js';
import { allNotes, groups, idsOf, isRest } from './readingedit.js';

// ---------------------------------------------------------------------------------------------
// Bögen eines gelegten Takts

/**
 * Bögen, die in diesem Takt anfangen oder enden.
 * @param {object} pm Takt aus layoutNotes
 * @returns {Array<{kind:'tie'|'slur', key:string, a:object|null, b:object|null, loose:boolean, up:boolean, over:Array}>}
 *   a und b sind die gelegten Noten; null: das Ende liegt nicht in diesem Takt. loose: Es gibt gar kein anderes Ende.
 */
export function bowsOf(pm) {
  const by = new Map(pm.notes.map((n) => [n.id, n])), out = [], at = (n) => `${n.staff}|${Math.round(n.note.onset * 960)}|${n.grace ? 'g' : ''}${n.note.step}${n.note.alter}${n.note.octave}`;
  const middle = (n) => { const st = pm.staves[n.staff]; return st ? (st.top + st.bottom) / 2 : n.y; };
  for (const n of pm.notes) {
    const o = n.note;
    if (!o || n.rest) continue;
    if (o.tieStart || o.tieStop) {
      // Im Akkord gehen die oberen Bögen nach oben und die unteren nach unten, sonst weg vom Hals
      const mates = pm.notes.filter((x) => x.staff === n.staff && !x.rest && !x.grace && x.note.voice === o.voice && Math.abs(x.note.onset - o.onset) < 1e-6 && (x.note.tieStart || x.note.tieStop)).sort((p, q) => p.y - q.y);
      const i = mates.indexOf(n), up = mates.length > 1 ? i < mates.length / 2 : n.y <= middle(n);
      if (o.tieStart) out.push({ kind: 'tie', key: `t>${at(n)}`, a: n, b: by.get(o.tieTo) || null, loose: !o.tieTo, up, over: [] });
      if (o.tieStop && !by.has(o.tieFrom)) out.push({ kind: 'tie', key: `t<${at(n)}`, a: null, b: n, loose: !o.tieFrom, up, over: [] });
    }
    for (const s of o.slurs || []) {
      const mate = by.get(s.other) || null;
      if (s.type === 'stop' && mate) continue; // steht schon beim Anfang
      const [a, b] = s.type === 'start' ? [n, mate] : [null, n], ends = [a, b].filter(Boolean);
      const over = pm.notes.filter((x) => !x.rest && ends.some((e) => e.staff === x.staff) && x.x > (a ? a.x - 1 : -Infinity) && x.x < (b ? b.x + 1 : Infinity));
      const up = over.reduce((sum, x) => sum + x.y - middle(x), 0) <= 0;
      out.push({ kind: 'slur', key: `s${a ? at(a) : ''}>${b ? at(b) : ''}`, a, b, loose: !s.other, up, over });
    }
  }
  return out;
}

/** Unterschiede zweier Fassungen eines Takts: `absent` steht nur in `after`, `extra` (Schlüssel) nur in `before`. */
export function compareBows(before, after) {
  const A = bowsOf(before), B = bowsOf(after), a = new Set(A.map((x) => x.key)), b = new Set(B.map((x) => x.key));
  return { absent: B.filter((x) => !a.has(x.key)), extra: new Set(A.filter((x) => !b.has(x.key)).map((x) => x.key)), fresh: new Set(B.filter((x) => !a.has(x.key)).map((x) => x.key)) };
}

/**
 * Linie eines Bogens als kubische Kurve [x0, y0, x1, y1, x2, y2, x3, y3].
 * @param {{kind:string, a:{x,y}|null, b:{x,y}|null, up:boolean, over?:Array<{y:number}>}} bow
 * @param {{x0:number, x1:number}} box Taktkasten; ein Ende in einem anderen Takt läuft etwas darüber hinaus
 * @param {number} s Linienabstand
 */
export function bowCurve({ kind, a, b, up, over = [] }, box, s) {
  const dir = up ? -1 : 1, slur = kind === 'slur';
  const xa = a ? a.x + (slur ? 0 : 0.6 * s) : Math.max(box.x0 - 0.9 * s, b.x - 4 * s), xb = b ? b.x - (slur ? 0 : 0.6 * s) : Math.max(box.x1 + 0.9 * s, a.x + 1.5 * s);
  const ends = [a, b].filter(Boolean), off = (slur ? 1.2 : 0.65) * s;
  // Ein Bindebogen beginnt außen am Akkord und geht über alle Köpfe dazwischen hinweg
  const near = (e) => { const ys = over.filter((n) => Math.abs(n.x - e.x) < 0.5 * s && (n.staff === undefined || n.staff === e.staff)).map((n) => n.y); return (up ? Math.min(e.y, ...ys) : Math.max(e.y, ...ys)) + dir * off; };
  const ya = near(a || b), yb = near(b || a), len = Math.abs(xb - xa);
  let lift = slur ? Math.min(2.6 * s, 0.7 * s + 0.12 * len) : Math.min(1.5 * s, 0.6 * s + 0.08 * len);
  if (slur && ends.length) for (const n of over) {
    const t = Math.min(1, Math.max(0, (n.x - xa) / (xb - xa || 1))), h = 3 * t * (1 - t);
    if (h > 0.3) lift = Math.max(lift, (dir * (n.y + dir * 0.9 * s - (ya + (yb - ya) * t))) / h);
  }
  lift *= dir;
  return [xa, ya, xa + 0.25 * (xb - xa), ya + lift, xb - 0.25 * (xb - xa), yb + lift, xb, yb];
}
export const curvePath = (c) => { const [x0, y0, ...r] = c.map((v) => v.toFixed(1)); return `M${x0} ${y0}C${r.join(' ')}`; };

// ---------------------------------------------------------------------------------------------
// Bindebögen in der Lesung des Takt-Editors

/** Bindebögen eines Takts, bezogen auf die Noten der Lesung. */
export function slursOf(reading, measure) {
  const ids = idsOf(reading, measure), u = new Map(allNotes(reading).map((x) => [ids.get(`${x.staff}:${x.voice}:${x.index}`), x.n.u])), out = [];
  for (const n of measure.notes) for (const s of n.slurs || []) {
    const inside = measure.notes.some((o) => o.id === s.other);
    if (s.type === 'stop' && inside) continue;
    const from = s.type === 'start' ? u.get(n.id) : null, to = s.type === 'stop' ? u.get(n.id) : inside ? u.get(s.other) : null;
    if (from || to) out.push({ from: from ?? null, to: to ?? null, ...(inside ? {} : { far: s.other || '' }) });
  }
  return out;
}

const place = (reading) => {
  const map = new Map();
  let i = 0;
  for (const s of reading.staves) for (const v of s.voices) { const on = onsets(v); v.forEach((n, k) => map.set(n.u, { u: n.u, n, staff: s.staff, on: on[k], i: i++ })); }
  return map;
};
const before = (a, b) => a.on < b.on - 1e-6 || (Math.abs(a.on - b.on) < 1e-6 && a.staff === b.staff && a.n.grace && a.i < b.i);

/** Nach einer Änderung: Fehlt die Note an einem Bogenende, nimmt die nächstgelegene der Zeile den Bogen; bleibt keiner übrig, fällt er weg. */
export function followSlurs(old, reading) {
  const list = reading.slurs || old?.slurs;
  if (!list) return reading;
  const now = place(reading), was = old ? place(old) : now;
  const move = (u) => {
    if (u === null || (now.has(u) && !isRest(now.get(u).n))) return u;
    const o = was.get(u);
    if (!o) return undefined;
    return [...now.values()].filter((x) => x.staff === o.staff && !isRest(x.n) && !x.n.chord && !x.n.grace).sort((p, q) => Math.abs(p.on - o.on) - Math.abs(q.on - o.on))[0]?.u;
  };
  const slurs = list.map((s) => ({ ...s, from: move(s.from), to: move(s.to) })).filter((s) => s.from !== undefined && s.to !== undefined && (s.from === null || s.to === null || before(now.get(s.from), now.get(s.to))));
  return { ...reading, slurs };
}

/** Bögen, die eine Auswahl betreffen: beide Enden gewählt; bei einem einzelnen Anschlag genügt ein Ende. */
export function slursIn(reading, sel) {
  const chords = reading.staves.flatMap((s) => s.voices.flatMap((v) => groups(v).map((g) => g.notes.map((n) => n.u)))), chosen = chords.filter((c) => c.some((u) => sel.has(u))), all = new Set(chosen.flat());
  return (reading.slurs || []).filter((s) => { const ends = [s.from, s.to].filter((u) => u !== null); return chosen.length === 1 ? ends.some((u) => all.has(u)) : ends.length === 2 && ends.every((u) => all.has(u)); });
}

/**
 * Bindebogen vom ersten zum letzten ausgewählten Anschlag; ist nur einer gewählt, bis zum ersten Ton des nächsten Takts.
 * @param {Array<string|null>} next je Zeile die ID des ersten Tons im nächsten Takt
 * @returns {object|null} null: hier geht kein Bogen
 */
export function addSlur(reading, sel, next = []) {
  const at = place(reading), heads = reading.staves.flatMap((s) => s.voices.flatMap((v) => groups(v).filter((g) => g.notes.some((n) => sel.has(n.u) && !isRest(n))).map((g) => at.get(g.notes[0].u)))).sort((a, b) => a.on - b.on || a.i - b.i);
  if (!heads.length) return null;
  const from = heads[0], to = heads.at(-1);
  if (from !== to) return before(from, to) ? { ...reading, slurs: [...(reading.slurs || []), { from: from.u, to: to.u }] } : null;
  const far = next[from.staff - 1];
  return far ? { ...reading, slurs: [...(reading.slurs || []), { from: from.u, to: null, far }] } : null;
}
export const dropSlurs = (reading, gone) => ({ ...reading, slurs: (reading.slurs || []).filter((s) => !gone.includes(s)) });

/** Neue und entfernte Bindebögen als kurze Zeilen für Protokoll und Bestätigung. */
export function describeSlurs(old, reading, { timeSig = [4, 4], staffCount = 2 } = {}) {
  const texts = (r) => {
    const at = place(r), end = (u, far) => { const x = at.get(u); return x ? tr`${noteLabel(parsePitch(x.n.pitch))} (Zählzeit ${num(Math.round((1 + (x.on * timeSig[1]) / 4) * 100) / 100)})` : far; };
    return (r.slurs || []).map((s) => { const x = at.get(s.from ?? s.to), text = tr`Bindebogen von ${end(s.from, tr('einem früheren Takt'))} bis ${end(s.to, tr('in einen späteren Takt'))}`; return staffCount > 1 && x ? tr`Zeile ${x.staff}: ${text}` : text; });
  };
  const a = texts(old), b = texts(reading);
  return [...b.filter((t) => !a.includes(t)).map((t) => tr`${t} neu`), ...a.filter((t) => !b.includes(t)).map((t) => tr`${t} entfernt`)];
}

// ---------------------------------------------------------------------------------------------
// In die Partitur schreiben

const el = (name, attrs = {}, children = [], text = '') => ({ name, attrs, children, text: String(text) });
const kids = (n, name) => n.children.filter((c) => c.name === name);
function finder(xml) {
  const doc = parseXML(xml), root = doc.name === '#document' ? doc.children.find((c) => c.name.startsWith('score-')) : doc, parts = kids(root, 'part').map((p) => kids(p, 'measure'));
  return { doc, node: (id) => { const [mi, pi, seq] = id.split(':').map(Number); return kids(parts[pi][mi], 'note')[seq]; } };
}
/** <notations> einer Note; fehlt es, an die Stelle, die MusicXML verlangt (vor lyric, play und listen). */
function notationsOf(note) {
  const have = kids(note, 'notations')[0];
  if (have) return have;
  const at = note.children.findIndex((c) => ['lyric', 'play', 'listen'].includes(c.name)), nt = el('notations');
  note.children.splice(at < 0 ? note.children.length : at, 0, nt);
  return nt;
}
const tidy = (note) => { note.children = note.children.filter((c) => c.name !== 'notations' || c.children.length); };

function addTie(note, type) {
  // Reihenfolge laut MusicXML: Tonhöhe, Dauer, tie, Stimme; erst das Ende, dann der Anfang
  const last = note.children.findLastIndex((c) => ['grace', 'cue', 'chord', 'pitch', 'duration'].includes(c.name) || (c.name === 'tie' && type === 'start'));
  note.children.splice(last + 1, 0, el('tie', { type }));
  const nt = notationsOf(note), k = type === 'start' ? nt.children.findLastIndex((c) => c.name === 'tied') + 1 : 0;
  nt.children.splice(k, 0, el('tied', { type }));
}
function dropTie(note, type) {
  note.children = note.children.filter((c) => c.name !== 'tie' || c.attrs.type !== type);
  for (const nt of kids(note, 'notations')) nt.children = nt.children.filter((c) => c.name !== 'tied' || c.attrs.type !== type);
  tidy(note);
}

/**
 * Haltebögen über die Taktstriche von Takt mi mit den Nachbartakten abgleichen: Ein neuer Bogen bekommt sein
 * zweites Ende, ein entfernter verliert es. Hat sich dagegen die Tonhöhe geändert, bleibt das Ende im Nachbartakt
 * stehen und wird als offener Bogen angezeigt, denn oft steckt derselbe Lesefehler auch dort.
 * @param {object} old extractNotes der Partitur, bevor Takt mi geschrieben wurde
 */
export function joinTies(xml, old, mi) {
  const ex = extractNotes(xml), todo = [];
  const same = (a, b) => a.staff === b.staff && a.step === b.step && a.alter === b.alter && a.octave === b.octave && !a.grace && !b.grace;
  for (const k of [mi - 1, mi]) {
    const L = ex.measures[k], R = ex.measures[k + 1];
    if (!L || !R) continue;
    const outs = L.notes.filter((n) => !n.rest && Math.abs(n.onset + n.dur - L.lenBeats) < 1e-3), ins = R.notes.filter((n) => !n.rest && n.onset < 1e-6);
    const linked = (n, key) => old.measures[+n.id.split(':')[0]]?.notes.find((o) => o.id === n.id)?.[key]; // Noten des Nachbartakts behalten ihre ID
    // Haben zwei Stimmen denselben Ton, genügt es, wenn gleich viele Bögen abgehen wie ankommen
    const open = (a) => outs.filter((o) => same(o, a) && o.tieStart).length - ins.filter((o) => same(o, a) && o.tieStop).length, balance = new Map();
    for (const a of outs) for (const b of ins) {
      if (!same(a, b) || !!a.tieStart === !!b.tieStop) continue;
      const tone = `${a.staff}|${a.step}${a.alter}${a.octave}`, left = balance.get(tone) ?? open(a);
      if (!left) continue;
      balance.set(tone, left - Math.sign(left));
      const [mine, other, key, type] = k === mi ? [a.tieStart, b, 'tieFrom', 'stop'] : [b.tieStop, a, 'tieTo', 'start'];
      if (mine) todo.push([other.id, type, true]);
      else if (linked(other, key)) todo.push([other.id, type, false]);
      else todo.push([k === mi ? a.id : b.id, k === mi ? 'start' : 'stop', true]); // offenes Ende im Nachbartakt, das jetzt passt
    }
  }
  if (!todo.length) return xml;
  const { doc, node } = finder(xml), done = new Set();
  for (const [id, type, on] of todo) {
    if (done.has(`${id}${type}`)) continue;
    done.add(`${id}${type}`);
    (on ? addTie : dropTie)(node(id), type);
  }
  return serializeXML(doc);
}

/**
 * Bindebögen von Takt mi so setzen, wie die Lesung sie führt. Unveränderte bleiben unberührt; bei Bögen in andere
 * Takte wird auch das Ende dort gesetzt oder entfernt. Ohne `reading.slurs` bleibt alles, wie es ist.
 */
export function writeSlurs(xml, mi, reading) {
  if (!reading.slurs) return xml;
  const ex = extractNotes(xml), m = ex.measures[mi], ids = idsOf(reading, m), id = new Map(allNotes(reading).map((x) => [x.n.u, ids.get(`${x.staff}:${x.voice}:${x.index}`)]));
  const want = new Map();
  for (const s of reading.slurs) {
    const a = s.from === null ? s.far : id.get(s.from), b = s.to === null ? s.far : id.get(s.to);
    want.set(`${a || ''}>${b || ''}`, [a, b]);
  }
  const gone = [], mine = new Set(m.notes.map((n) => n.id));
  for (const n of m.notes) for (const s of n.slurs || []) {
    const [a, b] = s.type === 'start' ? [n.id, s.other] : [s.other, n.id];
    if (s.type === 'stop' && mine.has(a)) continue; // schon beim Anfang gezählt
    if (!want.delete(`${a || ''}>${b || ''}`)) gone.push([a, b]);
  }
  return setSlurs(xml, ex, gone, [...want.values()].filter(([a, b]) => a && b));
}

/**
 * Bindebögen entfernen und setzen.
 * @param {object} ex extractNotes(xml)
 * @param {Array<[string|null, string|null]>} gone Noten-IDs von Anfang und Ende; null, wo die Partitur keines hat
 * @param {Array<[string, string]>} fresh
 */
export function setSlurs(xml, ex, gone, fresh) {
  if (!gone.length && !fresh.length) return xml;
  const all = ex.measures.flatMap((x) => x.notes.flatMap((n) => (n.slurs || []).filter((s) => s.type === 'start' || !s.other).map((s) => ({ number: s.number, a: s.type === 'start' ? n.id : null, b: s.type === 'start' ? s.other : n.id }))));
  const out = new Set(gone.map(([a, b]) => `${a || ''}>${b || ''}`)), off = all.filter((s) => out.has(`${s.a || ''}>${s.b || ''}`)), left = all.filter((s) => !off.includes(s));
  const { doc, node } = finder(xml), bar = (x) => +x.split(':')[0];
  for (const s of off) for (const [x, type] of [[s.a, 'start'], [s.b, 'stop']]) {
    if (!x) continue;
    for (const nt of kids(node(x), 'notations')) nt.children = nt.children.filter((c) => c.name !== 'slur' || c.attrs.type !== type || (c.attrs.number || '1') !== s.number);
    tidy(node(x));
  }
  for (const [a, b] of fresh) {
    // Nummer, die im selben Zeitraum kein anderer Bogen benutzt
    const used = new Set(left.filter((s) => bar(s.a || s.b) <= bar(b) && bar(s.b || s.a) >= bar(a)).map((s) => s.number));
    let number = 1;
    while (used.has(String(number)) && number < 16) number++;
    left.push({ a, b, number: String(number) });
    notationsOf(node(a)).children.push(el('slur', { type: 'start', number: String(number) }));
    notationsOf(node(b)).children.push(el('slur', { type: 'stop', number: String(number) }));
  }
  return serializeXML(doc);
}
