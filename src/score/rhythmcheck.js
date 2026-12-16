/**
 * Leggio – Taktlängen-Prüfung (Regelprüfung ohne Bild und ohne KI).
 *
 * Idee aus dem Prüfprozess der MirrorMind Public Shelf: Bevor Noten einzeln verglichen werden, muss
 * jeder Takt *rhythmisch aufgehen*. Ein Takt in 3/4 fasst drei Viertel; enthält eine Stimme mehr,
 * hat die Notenerkennung (OMR) einen Notenwert, einen Punkt oder eine Triole falsch gelesen. Diese
 * Fehler sieht die Pixelprüfung nicht (sie prüft nur, ob ein Kopf auf der richtigen Höhe sitzt),
 * und sie verschieben für den Blattwender alle folgenden Einsätze im Takt.
 *
 * Geprüft wird je Takt und Stimme (`part` + `voice`):
 *  - zu lang: eine Stimme endet hinter dem Taktende → fast immer ein Lesefehler (hoch)
 *  - zu kurz: keine Stimme füllt den Takt → Lesefehler, außer bei erklärbaren Teiltakten:
 *    Auftakt (erster Takt), `implicit="yes"`, zwei aufeinanderfolgende Teiltakte, die zusammen einen
 *    Takt ergeben (Takt über Zeilenwechsel oder Wiederholung geteilt), Teiltakte an Wiederholungen,
 *    Volten und Doppelstrichen sowie der Schlusstakt
 *  - Stimme zu kurz: eine Stimme, die sonst (≥ 95 % der Takte) jeden Takt füllt, ist hier kürzer (mittel)
 *  - Lücke in einer Stimme: eine Stimme hat mitten im Takt ein Loch ohne Pause (niedrig, nur Hinweis)
 *
 * Läuft ohne DOM (Node und Browser). Alle Längen in Vierteln.
 */

import { parseXML } from './musicxml.js';

const EPS = 1e-6;
const VOICE_HABIT = 0.95; // Anteil der Takte, in denen eine Stimme voll ist, ab dem „zu kurz“ auffällt
const child = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n, name) => { const c = child(n, name); return c ? c.text.trim() : ''; };
const num = (n, name, d = NaN) => { const v = parseFloat(txt(n, name)); return Number.isFinite(v) ? v : d; };

/** Viertel als lesbarer Text: 3 → "3/4", 1.5 → "3/8", 0.333… → "1/12". */
export function quarterText(q) {
  if (!Number.isFinite(q)) return '?';
  if (Math.abs(q) < EPS) return '0';
  // als Bruch von Ganzen mit kleinem Nenner
  for (const den of [1, 2, 4, 8, 16, 32, 64, 3, 6, 12, 24, 48, 5, 10, 20, 7, 14, 28]) {
    const n = (q * den) / 4;
    if (Math.abs(n - Math.round(n)) < 1e-4) return `${Math.round(n)}/${den}`;
  }
  return `${q.toFixed(3)} Viertel`;
}

/** Kapazität einer Taktart in Vierteln; mehrere <beats>/<beat-type>-Paare und „3+2“ werden addiert. */
function timeCapacity(time) {
  if (!time || child(time, 'senza-misura')) return null;
  const beats = kids(time, 'beats');
  const types = kids(time, 'beat-type');
  if (!beats.length || !types.length) return null;
  let q = 0;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i].text.trim().split('+').reduce((a, x) => a + Number(x), 0);
    const t = Number((types[i] || types[types.length - 1]).text.trim());
    if (!(b > 0) || !(t > 0)) return null;
    q += (b * 4) / t;
  }
  return q;
}

function timeLabel(time) {
  if (!time) return '';
  if (child(time, 'senza-misura')) return 'ohne Takt';
  const beats = kids(time, 'beats').map((b) => b.text.trim());
  const types = kids(time, 'beat-type').map((b) => b.text.trim());
  return beats.map((b, i) => `${b}/${types[i] || types[types.length - 1]}`).join('+');
}

/**
 * Taktlängen einer MusicXML (partwise) prüfen.
 * @param {string} text MusicXML
 * @returns {{
 *   measures: Array<{index:number, number:string, implicit:boolean, capacity:number|null, timeLabel:string,
 *     filled:number, voices:Array<{part:string, voice:string, staff:number, sum:number, end:number, gaps:number}>,
 *     status:'ok'|'over'|'short'|'pickup'|'partial'|'final'|'split'|'empty'|'free', reason:string}>,
 *   issues: Array<{measureIndex:number, number:string, kind:string, severity:'high'|'medium'|'low', title:string, description:string}>,
 *   summary: {measures:number, over:number, short:number, voice:number, gaps:number, explained:number}
 * }}
 */
export function checkRhythm(text) {
  const root = parseXML(text);
  if (root.name !== 'score-partwise') throw new Error('Taktlängen-Prüfung: nur partwise-MusicXML');
  const parts = kids(root, 'part');
  const partMeasures = parts.map((p) => kids(p, 'measure'));
  const count = Math.max(0, ...partMeasures.map((m) => m.length));
  const state = parts.map(() => ({ divisions: 1, capacity: 4, timeLabel: '4/4' }));

  const measures = [];
  for (let mi = 0; mi < count; mi++) {
    let number = String(mi + 1), implicit = false;
    let capacity = null, label = '';
    const voices = new Map();
    let filled = 0;
    let boundary = { repeatForward: false, repeatBackward: false, ending: false, doubleBar: false, final: false };

    for (let pi = 0; pi < parts.length; pi++) {
      const m = partMeasures[pi][mi];
      if (!m) continue;
      const st = state[pi];
      if (pi === 0 || !partMeasures[0][mi]) {
        if (m.attrs.number !== undefined) number = m.attrs.number;
        implicit = m.attrs.implicit === 'yes';
      }
      let cursor = 0, partEnd = 0, timeSeen = false;
      for (const el of m.children) {
        if (el.name === 'attributes') {
          const d = num(el, 'divisions');
          if (d > 0) st.divisions = d;
          const time = child(el, 'time');
          // Taktwechsel mitten im Takt sind selten; gezählt wird die Taktart am Taktanfang
          if (time && (cursor < EPS || !timeSeen)) {
            st.capacity = timeCapacity(time);
            st.timeLabel = timeLabel(time);
          }
          timeSeen = true;
        } else if (el.name === 'note') {
          if (child(el, 'grace')) continue;
          const dur = Math.max(0, num(el, 'duration', 0)) / st.divisions;
          if (child(el, 'chord')) continue; // Akkordtöne teilen Einsatz und Dauer mit der Hauptnote
          const vKey = `${parts[pi].attrs.id || pi}:${txt(el, 'voice') || '1'}`;
          let v = voices.get(vKey);
          if (!v) {
            v = { part: parts[pi].attrs.id || String(pi), voice: txt(el, 'voice') || '1', staff: parseInt(txt(el, 'staff') || '1', 10), sum: 0, end: 0, gaps: 0, first: cursor };
            voices.set(vKey, v);
          }
          if (cursor > v.end + EPS && v.sum > EPS) v.gaps += cursor - v.end; // Loch ohne Pause/forward
          if (v.sum < EPS && cursor > EPS) v.first = Math.min(v.first, cursor);
          v.sum += dur;
          cursor += dur;
          v.end = Math.max(v.end, cursor);
          partEnd = Math.max(partEnd, cursor);
        } else if (el.name === 'backup') {
          cursor = Math.max(0, cursor - num(el, 'duration', 0) / st.divisions);
        } else if (el.name === 'forward') {
          const d = num(el, 'duration', 0) / st.divisions;
          const vName = txt(el, 'voice');
          if (vName) {
            const vKey = `${parts[pi].attrs.id || pi}:${vName}`;
            const v = voices.get(vKey);
            if (v) { v.end = Math.max(v.end, cursor + d); v.sum += d; }
            else voices.set(vKey, { part: parts[pi].attrs.id || String(pi), voice: vName, staff: parseInt(txt(el, 'staff') || '1', 10), sum: d, end: cursor + d, gaps: 0, first: cursor });
          }
          cursor += d;
          partEnd = Math.max(partEnd, cursor);
        } else if (el.name === 'barline') {
          const rep = child(el, 'repeat');
          if (rep && rep.attrs.direction === 'forward') boundary.repeatForward = true;
          if (rep && rep.attrs.direction === 'backward') boundary.repeatBackward = true;
          if (child(el, 'ending')) boundary.ending = true;
          const style = txt(el, 'bar-style');
          if (style === 'light-light' || style === 'heavy-light') boundary.doubleBar = true;
          if (style === 'light-heavy') { boundary.doubleBar = true; if (!rep) boundary.final = true; }
        }
      }
      filled = Math.max(filled, partEnd);
      if (pi === 0) { capacity = st.capacity; label = st.timeLabel; }
    }
    measures.push({
      index: mi, number, implicit, capacity, timeLabel: label, filled,
      voices: [...voices.values()].map(({ first, ...v }) => ({ ...v, sum: round(v.sum), end: round(v.end), gaps: round(v.gaps) })),
      boundary, status: 'ok', reason: '',
    });
  }

  // Bewertung
  const issues = [];
  const M = measures.length;
  const shortOf = (m) => m.capacity !== null && m.filled < m.capacity - EPS && m.filled > EPS;
  for (let i = 0; i < M; i++) {
    const m = measures[i];
    if (m.capacity === null) { m.status = 'free'; m.reason = 'Taktart ohne festes Maß'; continue; }
    if (m.filled < EPS) { m.status = 'empty'; m.reason = 'leer'; continue; }
    const over = m.voices.filter((v) => v.end > m.capacity + EPS);
    if (over.length) {
      m.status = 'over';
      const worst = over.reduce((a, b) => (b.end > a.end ? b : a));
      m.reason = `Stimme ${worst.voice} hat ${quarterText(worst.end)} statt ${quarterText(m.capacity)}`;
      const last = i === M - 1;
      issues.push({
        measureIndex: i, number: m.number, kind: 'Taktlänge', severity: last ? 'low' : 'high',
        title: `Takt ${m.number}: zu lang`,
        description: `${m.timeLabel} fasst ${quarterText(m.capacity)}, ${over.length > 1 ? `${over.length} Stimmen sind` : `Stimme ${worst.voice} (Zeile ${worst.staff}) ist`} länger (${quarterText(worst.end)}). `
          + (last ? 'Im Schlusstakt manchmal so gedruckt (lange Fermate); mit dem Original vergleichen.' : 'Meist ein falsch gelesener Notenwert, Punkt oder eine Triole. Bei Kadenzen oder Rezitativ-Takten auch so gedruckt.'),
      });
      continue;
    }
    if (shortOf(m)) {
      const prev = measures[i - 1], next = measures[i + 1];
      const pairsWith = (o) => o && shortOf(o) && Math.abs(o.filled + m.filled - m.capacity) < EPS;
      let explained = '';
      if (i === 0) explained = 'Auftakt';
      else if (i === M - 1) explained = 'Schlusstakt (ergänzt den Auftakt oder endet früher)';
      else if (pairsWith(prev) || pairsWith(next)) explained = 'geteilter Takt (zwei Teile ergeben einen Takt)';
      else if (m.implicit) explained = 'als Teiltakt markiert (implicit)';
      else if (m.boundary.repeatForward || m.boundary.repeatBackward || m.boundary.ending || m.boundary.doubleBar
        || (prev && (prev.boundary.repeatBackward || prev.boundary.doubleBar)) || (next && (next.boundary.repeatForward || next.boundary.ending))) explained = 'Teiltakt an Wiederholung, Volte oder Doppelstrich';
      if (explained) {
        m.status = i === 0 ? 'pickup' : i === M - 1 ? 'final' : explained.startsWith('geteilt') ? 'split' : 'partial';
        m.reason = `${explained}: ${quarterText(m.filled)} von ${quarterText(m.capacity)}`;
      } else {
        m.status = 'short';
        m.reason = `nur ${quarterText(m.filled)} von ${quarterText(m.capacity)}`;
        issues.push({
          measureIndex: i, number: m.number, kind: 'Taktlänge', severity: 'medium',
          title: `Takt ${m.number}: zu kurz`,
          description: `${m.timeLabel} fasst ${quarterText(m.capacity)}, keine Stimme kommt über ${quarterText(m.filled)}. Fehlt eine Note oder Pause, oder wurde ein Notenwert zu kurz gelesen?`,
        });
      }
    }
    const gappy = m.voices.filter((v) => v.gaps > EPS);
    if (gappy.length && m.status !== 'over') {
      const g = gappy[0];
      issues.push({
        measureIndex: i, number: m.number, kind: 'Stimme', severity: 'low',
        title: `Takt ${m.number}: Lücke in Stimme ${g.voice}`,
        description: `Stimme ${g.voice} (Zeile ${g.staff}) setzt nach einer Lücke von ${quarterText(g.gaps)} ohne Pause wieder ein. Oft harmlos (unsichtbare Pause), manchmal fehlt eine Note.`,
      });
    }
  }
  // Stimme kürzer als sonst: Eine Stimme, die in (fast) allen Takten bis zum Taktende reicht, ist in
  // einem Takt kürzer → meist halbierter Notenwert, vergessener Punkt oder fehlende Note. Nebenstimmen,
  // die oft nur stellenweise da sind, werden nicht gemeldet (in geprüften Noten üblich).
  const habit = new Map();
  for (const m of measures) {
    if (m.status !== 'ok') continue;
    for (const v of m.voices) {
      const k = `${v.part}:${v.voice}`;
      const h = habit.get(k) || { n: 0, full: 0 };
      h.n++; if (v.sum >= m.capacity - EPS) h.full++;
      habit.set(k, h);
    }
  }
  for (const m of measures) {
    if (m.status !== 'ok') continue;
    const short = m.voices.filter((v) => {
      const h = habit.get(`${v.part}:${v.voice}`);
      if (!h || v.sum >= m.capacity - EPS) return false;
      // ohne diesen Takt gerechnet: in wie vielen anderen Takten ist die Stimme voll?
      return h.n - 1 >= 4 && h.full / (h.n - 1) >= VOICE_HABIT;
    });
    if (!short.length) continue;
    const v = short[0];
    m.status = 'voice';
    m.reason = `Stimme ${v.voice} hat nur ${quarterText(v.sum)} von ${quarterText(m.capacity)}`;
    issues.push({
      measureIndex: m.index, number: m.number, kind: 'Taktlänge', severity: 'medium',
      title: `Takt ${m.number}: Stimme ${v.voice} zu kurz`,
      description: `Stimme ${v.voice} (Zeile ${v.staff}) füllt sonst jeden Takt, hier nur ${quarterText(v.sum)} von ${quarterText(m.capacity)}. Halbierter Notenwert, fehlender Punkt oder fehlende Note/Pause?`,
    });
  }
  issues.sort((a, b) => a.measureIndex - b.measureIndex);

  const summary = {
    measures: M,
    over: measures.filter((m) => m.status === 'over').length,
    short: measures.filter((m) => m.status === 'short').length,
    voice: measures.filter((m) => m.status === 'voice').length,
    gaps: issues.filter((x) => x.kind === 'Stimme').length,
    explained: measures.filter((m) => ['pickup', 'final', 'split', 'partial'].includes(m.status)).length,
  };
  return { measures, issues, summary };
}

function round(x) { return Math.round(x * 1e6) / 1e6; }
