/**
 * Leggio – Taktlängen-Prüfung (Regelprüfung ohne Bild und ohne KI).
 *
 * Idee aus dem Prüfprozess der MirrorMind Public Shelf: Bevor Noten einzeln verglichen werden, muss
 * jeder Takt *rhythmisch aufgehen*. Ein Takt in 3/4 fasst drei Viertel; enthält eine Stimme mehr,
 * hat die Notenerkennung (OMR) einen Notenwert, einen Punkt oder eine Triole falsch gelesen. Diese
 * Fehler sieht die Pixelprüfung nicht (sie prüft nur, ob ein Kopf auf der richtigen Höhe sitzt),
 * und sie verschieben für den Blattwender alle folgenden Einsätze im Takt.
 *
 * Geprüft wird je Takt und Stimme (`part` + `voice`), jede Stimme gegen die Taktart ihres Parts:
 *  - zu lang: eine Stimme (oder ein `<forward>`) endet hinter dem Taktende → fast immer ein Lesefehler
 *  - zu kurz: kein Part füllt den Takt → Lesefehler, außer bei erklärbaren Teiltakten:
 *    Auftakt (erster Takt), Schlusstakt, `implicit="yes"`, zwei aufeinanderfolgende Teiltakte, die
 *    zusammen einen Takt ergeben (Takt über Zeilenwechsel oder Wiederholung geteilt), und Teiltakte
 *    direkt an Wiederholungen, Volten oder Doppelstrichen
 *  - Stimme zu kurz: eine Stimme, die sonst (fast) jeden Takt füllt, ist hier kürzer
 *  - Lücke in einer Stimme: ein Loch mitten in einer Stimme ohne Pause (niedrig, nur Hinweis)
 *  - leerer Takt: weder Noten noch Pausen (mittel)
 *
 * Taktartwechsel gelten ab dem Takt, an dessen Anfang sie stehen. Ein `<time>` nach den ersten
 * Noten (z. B. die Vorankündigung am Zeilenende) gilt erst ab dem nächsten Takt.
 * Läuft ohne DOM (Node und Browser). Alle Längen in Vierteln.
 */

import { tr } from '../i18n.js';
import { parseXML } from './musicxml.js';

const EPS = 1e-6;
/** Höchstens so viel Anteil der übrigen Takte darf eine „volle“ Stimme kurz sein (mind. 1 Takt). */
const VOICE_SLACK = 0.05;
const child = (n, name) => (n ? n.children.find((c) => c.name === name) || null : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n, name) => { const c = child(n, name); return c ? c.text.trim() : ''; };
const num = (n, name, d = NaN) => { const v = parseFloat(txt(n, name)); return Number.isFinite(v) ? v : d; };

/** Viertel als lesbarer Text: 3 → "3/4", 1.5 → "3/8", 0.333… → "1/12". */
export function quarterText(q) {
  if (!Number.isFinite(q)) return '?';
  if (Math.abs(q) < EPS) return '0';
  // als Bruch von Ganzen mit kleinem Nenner
  for (const den of [1, 2, 4, 8, 16, 32, 64, 3, 6, 12, 24, 48, 5, 10, 20, 40, 80, 7, 14, 28]) {
    const n = (q * den) / 4;
    if (Math.round(n) !== 0 && Math.abs(n - Math.round(n)) < 1e-4) return `${Math.round(n)}/${den}`;
  }
  return tr`${q.toFixed(3)} Viertel`;
}

/** Zwei Längen so schreiben, dass sie sich sichtbar unterscheiden. */
function twoTexts(a, b) {
  const ta = quarterText(a), tb = quarterText(b);
  return ta !== tb ? [ta, tb] : [tr`${a.toFixed(4)} Viertel`, tr`${b.toFixed(4)} Viertel`];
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
  if (child(time, 'senza-misura')) return tr('ohne Takt');
  const beats = kids(time, 'beats').map((b) => b.text.trim());
  const types = kids(time, 'beat-type').map((b) => b.text.trim());
  if (!beats.length) return '?';
  return beats.map((b, i) => `${b}/${types[i] || types[types.length - 1] || '?'}`).join('+');
}

/** Länge der Vereinigung von Intervallen [a, b). */
function coveredLength(intervals) {
  if (!intervals.length) return 0;
  const s = intervals.slice().sort((x, y) => x[0] - y[0]);
  let total = 0, [a, b] = s[0];
  for (let i = 1; i < s.length; i++) {
    const [c, d] = s[i];
    if (c > b + EPS) { total += b - a; a = c; b = d; } else if (d > b) b = d;
  }
  return total + (b - a);
}

/**
 * Taktlängen einer MusicXML (partwise) prüfen.
 * @param {string} text MusicXML
 * @returns {{
 *   measures: Array<{index:number, number:string, implicit:boolean, capacity:number|null, timeLabel:string,
 *     filled:number, parts:Array<{part:string, capacity:number|null, timeLabel:string, filled:number}>,
 *     voices:Array<{part:string, voice:string, staff:number, capacity:number|null, sum:number, end:number, gaps:number}>,
 *     status:'ok'|'over'|'short'|'voice'|'pickup'|'partial'|'final'|'split'|'empty'|'free', reason:string}>,
 *   issues: Array<{measureIndex:number, number:string, code:string, kind:string, severity:'high'|'medium'|'low', title:string, description:string}>,
 *   summary: {measures:number, over:number, short:number, voice:number, empty:number, gaps:number, explained:number}
 * }}
 */
export function checkRhythm(text) {
  const root = parseXML(text);
  if (root.name !== 'score-partwise') throw new Error('Taktlängen-Prüfung: nur partwise-MusicXML');
  const parts = kids(root, 'part');
  const multi = parts.length > 1;
  const partId = (pi) => parts[pi].attrs.id || `P${pi + 1}`;
  const partMeasures = parts.map((p) => kids(p, 'measure'));
  const count = Math.max(0, ...partMeasures.map((m) => m.length));
  const state = parts.map(() => ({ divisions: 1, capacity: 4, timeLabel: '4/4', pendingTime: null }));

  const measures = [];
  for (let mi = 0; mi < count; mi++) {
    let number = null, implicit = false;
    const voices = new Map();
    const partInfo = [];
    const boundary = { leftRepeat: false, leftDouble: false, rightRepeat: false, rightDouble: false, ending: false };

    for (let pi = 0; pi < parts.length; pi++) {
      const m = partMeasures[pi][mi];
      if (!m) continue;
      const st = state[pi];
      // ein am Ende des vorigen Takts angekündigter Taktwechsel gilt jetzt
      if (st.pendingTime) { st.capacity = st.pendingTime.capacity; st.timeLabel = st.pendingTime.label; st.pendingTime = null; }
      if (number === null) {
        number = m.attrs.number !== undefined ? m.attrs.number : String(mi + 1);
        implicit = m.attrs.implicit === 'yes';
      }
      let cursor = 0, partEnd = 0, lastOnset = 0, lastVoice = null, pendingForward = null;
      const voiceOf = (name, staff) => {
        const key = `${partId(pi)}:${name}`;
        let v = voices.get(key);
        if (!v) { v = { part: partId(pi), voice: name, staff, capacity: st.capacity, intervals: [], end: 0, gaps: 0, last: null }; voices.set(key, v); }
        return v;
      };
      const occupy = (v, a, b) => {
        if (v.last !== null && a > v.last + EPS) v.gaps += a - v.last; // Loch ohne Pause/forward
        v.intervals.push([a, b]);
        v.last = v.last === null ? b : Math.max(v.last, b);
        v.end = Math.max(v.end, b);
      };
      for (const el of m.children) {
        if (el.name === 'attributes') {
          const d = num(el, 'divisions');
          if (d > 0) st.divisions = d;
          const time = child(el, 'time');
          if (time) {
            const t = { capacity: timeCapacity(time), label: timeLabel(time) };
            // vor der ersten Note: gilt für diesen Takt; danach: Vorankündigung für den nächsten
            if (partEnd < EPS) { st.capacity = t.capacity; st.timeLabel = t.label; } else st.pendingTime = t;
          }
        } else if (el.name === 'note') {
          if (child(el, 'grace')) continue;
          const dur = Math.max(0, num(el, 'duration', 0)) / st.divisions;
          const name = txt(el, 'voice') || '1';
          const staff = parseInt(txt(el, 'staff') || '1', 10);
          const v = voiceOf(name, staff);
          v.capacity = st.capacity;
          if (child(el, 'chord')) {
            // Akkordton: gleicher Einsatz wie die Hauptnote; zählt nur, wenn er länger klingt
            if (lastOnset + dur > v.end) v.end = lastOnset + dur;
            partEnd = Math.max(partEnd, lastOnset + dur);
            continue;
          }
          if (pendingForward && pendingForward.end <= cursor + EPS) {
            // <forward> ohne <voice> direkt vor dieser Note gehört zu ihrer Stimme
            occupy(v, pendingForward.start, pendingForward.end);
            pendingForward = null;
          }
          lastOnset = cursor;
          occupy(v, cursor, cursor + dur);
          cursor += dur;
          lastVoice = v;
          partEnd = Math.max(partEnd, cursor);
        } else if (el.name === 'backup') {
          cursor = Math.max(0, cursor - num(el, 'duration', 0) / st.divisions);
          pendingForward = null;
        } else if (el.name === 'forward') {
          const d = num(el, 'duration', 0) / st.divisions;
          const name = txt(el, 'voice');
          if (name) occupy(voiceOf(name, parseInt(txt(el, 'staff') || '1', 10)), cursor, cursor + d);
          else if (lastVoice && Math.abs(lastVoice.last - cursor) < EPS) occupy(lastVoice, cursor, cursor + d);
          else pendingForward = { start: cursor, end: cursor + d };
          cursor += d;
          partEnd = Math.max(partEnd, cursor);
        } else if (el.name === 'barline') {
          const left = el.attrs.location === 'left';
          const rep = child(el, 'repeat');
          if (rep && rep.attrs.direction === 'forward') boundary.leftRepeat = true;
          if (rep && rep.attrs.direction === 'backward') boundary.rightRepeat = true;
          if (child(el, 'ending')) boundary.ending = true;
          const style = txt(el, 'bar-style');
          if (['light-light', 'heavy-light', 'light-heavy', 'heavy-heavy'].includes(style)) {
            if (left) boundary.leftDouble = true; else boundary.rightDouble = true;
          }
        }
      }
      partInfo.push({ part: partId(pi), capacity: st.capacity, timeLabel: st.timeLabel, filled: round(partEnd) });
    }
    const p0 = partInfo[0] || { capacity: null, timeLabel: '', filled: 0 };
    measures.push({
      index: mi, number: number ?? String(mi + 1), implicit, capacity: p0.capacity, timeLabel: p0.timeLabel,
      filled: p0.filled, parts: partInfo,
      voices: [...voices.values()].map((v) => ({ part: v.part, voice: v.voice, staff: v.staff, capacity: v.capacity, sum: round(coveredLength(v.intervals)), end: round(v.end), gaps: round(v.gaps) })),
      boundary, status: 'ok', reason: '',
    });
  }

  // ------------------------------------------------------------------------------------------
  // Bewertung
  const issues = [];
  const M = measures.length;
  const vName = (v) => (multi ? tr`Stimme ${v.voice} in ${v.part} (Zeile ${v.staff})` : tr`Stimme ${v.voice} (Zeile ${v.staff})`);
  const measured = (m) => m.parts.filter((p) => p.capacity !== null);
  /** Takt ist kurz, wenn jeder Part mit fester Taktart unter seiner Kapazität bleibt (aber nicht leer ist). */
  const shortOf = (m) => {
    const ps = measured(m);
    return ps.length > 0 && ps.every((p) => p.filled < p.capacity - EPS) && ps.some((p) => p.filled > EPS);
  };
  const isEmpty = (m) => m.parts.every((p) => p.filled < EPS);

  // Teiltakt-Paare (Takt über Zeilenumbruch oder Wiederholung geteilt): von links nach rechts,
  // jeder Takt höchstens einmal; Auftakt und Schlusstakt sind ausgenommen
  const pairedWith = new Map();
  for (let i = 1; i < M - 2; i++) {
    const a = measures[i], b = measures[i + 1];
    if (pairedWith.has(i) || !shortOf(a) || !shortOf(b) || a.capacity !== b.capacity) continue;
    if (Math.abs(a.filled + b.filled - a.capacity) < EPS) { pairedWith.set(i, i + 1); pairedWith.set(i + 1, i); }
  }

  const hasRest = (m) => measures.some((o) => o !== m && shortOf(o) && o.capacity === m.capacity && Math.abs(o.filled + m.filled - m.capacity) < EPS);
  for (let i = 0; i < M; i++) {
    const m = measures[i];
    if (!measured(m).length) { m.status = 'free'; m.reason = tr('Taktart ohne festes Maß'); continue; }
    if (isEmpty(m)) {
      m.status = 'empty'; m.reason = tr('leer');
      issues.push({
        measureIndex: i, number: m.number, code: 'empty', kind: tr('Taktlänge'), severity: 'medium',
        title: tr`Takt ${m.number}: leer`,
        description: tr('Der Takt enthält weder Noten noch Pausen. Fehlt eine Ganztaktpause, oder wurde der Inhalt nicht erkannt?'),
      });
      continue;
    }
    const last = i === M - 1;
    const overVoices = m.voices.filter((v) => v.capacity !== null && v.end > v.capacity + EPS);
    const overParts = measured(m).filter((p) => p.filled > p.capacity + EPS);
    if (overVoices.length || overParts.length) {
      m.status = 'over';
      const worst = overVoices.length ? overVoices.reduce((a, b) => (b.end - b.capacity > a.end - a.capacity ? b : a)) : null;
      const cap = worst ? worst.capacity : overParts[0].capacity;
      const end = worst ? worst.end : overParts[0].filled;
      const label = (worst ? m.parts.find((p) => p.part === worst.part) : overParts[0])?.timeLabel || m.timeLabel;
      const [tEnd, tCap] = twoTexts(end, cap);
      m.reason = tr`${worst ? vName(worst) : tr('ein Sprung (forward)')} hat ${tEnd} statt ${tCap}`;
      const who = overVoices.length > 1 ? tr`${overVoices.length} Stimmen sind länger, am längsten ${vName(worst)} mit ${tEnd}`
        : worst ? tr`${vName(worst)} ist länger (${tEnd})` : tr`ein unsichtbarer Sprung (forward) reicht bis ${tEnd}`;
      issues.push({
        measureIndex: i, number: m.number, code: 'over', kind: tr('Taktlänge'), severity: last ? 'low' : 'high',
        title: tr`Takt ${m.number}: zu lang`,
        description: `${tr`${label} fasst ${tCap}, ${who}.`} ${last ? tr('Im Schlusstakt manchmal so gedruckt (lange Fermate); mit dem Original vergleichen.')
          : tr('Meist ein falsch gelesener Notenwert, Punkt oder eine Triole. Bei Kadenzen oder Rezitativ-Takten auch so gedruckt.')}`,
      });
      continue;
    }
    if (shortOf(m)) {
      const prev = measures[i - 1], next = measures[i + 1];
      let explained = '';
      if (i === 0) explained = tr('Auftakt');
      else if (last) explained = tr('Schlusstakt (ergänzt den Auftakt oder endet früher)');
      else if (pairedWith.has(i)) explained = tr('geteilter Takt (zwei Teile ergeben einen Takt)');
      else if (m.implicit) explained = tr('als Teiltakt markiert (implicit)');
      else if (m.boundary.leftRepeat || m.boundary.rightRepeat || m.boundary.ending || prev?.boundary.rightRepeat || next?.boundary.leftRepeat || next?.boundary.ending
        // Ein Doppelstrich allein teilt keinen Takt: Es muss irgendwo den fehlenden Rest geben, sonst fehlt eine Note
        || ((m.boundary.leftDouble || m.boundary.rightDouble || prev?.boundary.rightDouble || next?.boundary.leftDouble) && hasRest(m))) explained = tr('Teiltakt an Wiederholung, Volte oder Doppelstrich');
      const [tFill, tCap] = twoTexts(m.filled, m.capacity);
      if (explained) {
        m.status = i === 0 ? 'pickup' : last ? 'final' : pairedWith.has(i) ? 'split' : 'partial';
        m.reason = tr`${explained}: ${tFill} von ${tCap}`;
      } else {
        m.status = 'short';
        m.reason = tr`nur ${tFill} von ${tCap}`;
        issues.push({
          measureIndex: i, number: m.number, code: 'short', kind: tr('Taktlänge'), severity: 'medium',
          title: tr`Takt ${m.number}: zu kurz`,
          description: tr`${m.timeLabel} fasst ${tCap}, keine Stimme kommt über ${tFill}. Fehlt eine Note oder Pause, oder wurde ein Notenwert zu kurz gelesen?`,
        });
      }
    }
    for (const g of m.voices.filter((v) => v.gaps > EPS)) {
      issues.push({
        measureIndex: i, number: m.number, code: `gap:${g.part}:${g.voice}`, kind: tr('Stimme'), severity: 'low',
        title: tr`Takt ${m.number}: Lücke in Stimme ${g.voice}`,
        description: tr`${vName(g)} setzt nach einer Lücke von ${quarterText(g.gaps)} ohne Pause wieder ein. Oft harmlos (unsichtbare Pause), manchmal fehlt eine Note.`,
      });
    }
  }

  // Stimme kürzer als sonst: Eine Stimme, die in (fast) allen anderen Takten bis zum Taktende reicht,
  // ist in diesem Takt kürzer → meist halbierter Notenwert, vergessener Punkt oder fehlende Note.
  // Nebenstimmen, die oft nur stellenweise da sind, werden nicht gemeldet (in geprüften Noten üblich).
  const full = (v) => v.capacity !== null && v.sum >= v.capacity - EPS;
  const habit = new Map();
  for (const m of measures) {
    if (m.status !== 'ok') continue;
    for (const v of m.voices) {
      const k = `${v.part}:${v.voice}`;
      const h = habit.get(k) || { n: 0, full: 0 };
      h.n++; if (full(v)) h.full++;
      habit.set(k, h);
    }
  }
  for (const m of measures) {
    if (m.status !== 'ok') continue;
    const short = m.voices.filter((v) => {
      const h = habit.get(`${v.part}:${v.voice}`);
      if (!h || v.capacity === null || full(v)) return false;
      // ohne diesen Takt gerechnet: Wie oft fehlt die Stimme in den anderen Takten?
      const others = h.n - 1, misses = others - h.full;
      return others >= 4 && misses <= Math.max(1, Math.floor(VOICE_SLACK * others));
    });
    if (!short.length) continue;
    m.status = 'voice';
    m.shortVoices = short.map((v) => ({ part: v.part, voice: v.voice, staff: v.staff, sum: v.sum, capacity: v.capacity }));
    m.reason = short.map((v) => {
      const missing = quarterText(v.capacity - v.sum), is = quarterText(v.sum), want = quarterText(v.capacity);
      return v.end < v.capacity - EPS && v.gaps < EPS ? tr`in ${vName(v)} fehlen ${missing} am Taktende (${is} statt ${want})` : tr`in ${vName(v)} fehlen ${missing} (${is} statt ${want})`;
    }).join('; ');
    for (const v of short) {
      issues.push({
        measureIndex: m.index, number: m.number, code: `voice:${v.part}:${v.voice}`, kind: tr('Taktlänge'), severity: 'medium',
        title: tr`Takt ${m.number}: Stimme ${v.voice} zu kurz`,
        description: tr`${vName(v)} füllt sonst jeden Takt, hier nur ${quarterText(v.sum)} von ${quarterText(v.capacity)}. Halbierter Notenwert, fehlender Punkt oder fehlende Note/Pause?`,
      });
    }
  }
  issues.sort((a, b) => a.measureIndex - b.measureIndex);

  const summary = {
    measures: M,
    over: measures.filter((m) => m.status === 'over').length,
    short: measures.filter((m) => m.status === 'short').length,
    voice: measures.filter((m) => m.status === 'voice').length,
    empty: measures.filter((m) => m.status === 'empty').length,
    gaps: issues.filter((x) => x.code.startsWith('gap:')).length,
    explained: measures.filter((m) => ['pickup', 'final', 'split', 'partial'].includes(m.status)).length,
  };
  return { measures, issues, summary };
}

/** Kurzmarke für einen Takt, dessen Länge nicht aufgeht: „+1/8“ (zu viel), „−3/20“ (fehlt), „leer“; sonst null. */
export function lengthMark(m) {
  if (!m) return null;
  if (m.status === 'empty') return tr('leer');
  const vs = m.voices.filter((v) => v.capacity !== null);
  if (m.status === 'over') {
    const d = Math.max(0, ...vs.map((v) => v.end - v.capacity), ...m.parts.filter((p) => p.capacity !== null).map((p) => p.filled - p.capacity));
    return `+${quarterText(d)}`;
  }
  if (m.status === 'short') return `−${quarterText(m.capacity - m.filled)}`;
  if (m.status === 'voice') return `−${quarterText(Math.max(...(m.shortVoices || []).map((v) => v.capacity - v.sum)))}`;
  return null;
}

function round(x) { return Math.round(x * 1e6) / 1e6; }
