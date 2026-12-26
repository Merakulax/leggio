/**
 * Leggio – Spielreihenfolge: Klammern (Volten) und gedruckte Sprünge deuten und den Ablauf mit Wiederholungen,
 * D.C., D.S., Fine und Coda auffalten. Rein rechnend, bekommt die Takte vom Parser (musicxml.js).
 *
 * Notenprogramme und Scans lassen gern etwas weg: das Ende einer Klammer, die „2.“, die Wirkung eines gedruckten „D.C.“.
 * Hier wird ergänzt, was sich aus dem Übrigen eindeutig ergibt. Was mehrdeutig ist, bleibt ohne Wirkung und lässt sich in
 * „Noten einlesen“ von Hand setzen.
 */

/** Woran ein gedrucktes Sprungwort zu erkennen ist („D.C. al Fine“ gehört zum Da capo, „gli DC“ zu nichts). */
const AFTER = /(?=\W*$|\W+(?:al|alla|e|et|and|und|ma|senza|poi|sin|fin|con|without|no|till|until|to|bis|ohne)\b)/.source;
export const JUMP_WORDS = {
  tocoda: /\bto\s+(?:the\s+)?coda\b|\bzur\s+coda\b/i,
  fine: /^\W*fine\W*$/i,
  dacapo: new RegExp(String.raw`\bd\.\s?c\b\.?${AFTER}|^\W*dc\s+al\b|\bda\s+capo\b`, 'i'),
  dalsegno: new RegExp(String.raw`\bd\.\s?s\b\.?${AFTER}|^\W*ds\s+al\b|\bdal\s+segno\b`, 'i'),
  coda: /^\W*coda\W*$/i, // sonst das Zeichen
};
const TRIO = /^\W*trio\b/i, MINUET = /^\W*(?:m\.\s?d|men|min)/i;

const same = (a, b) => String(a || '') === String(b || '');
/** Anfänge der Sätze. Jeder wird für sich gespielt, Wiederholungen und Sprünge führen nie hinaus. */
const movementStarts = (measures) => measures.flatMap((m, i) => (!i || m.movement ? [i] : []));

// ---------------------------------------------------------------------------------------------
// Klammern

/** „1, 2“, „1.-3.“, „1.2.“ → Nummern */
export function parseEndingNumbers(str) {
  const out = [];
  for (const tok of String(str || '').replace(/\./g, ' ').replace(/\s*[-–]\s*/g, '-').split(/[,\s]+/)) {
    const r = /^(\d+)-(\d+)$/.exec(tok);
    if (r) for (let k = +r[1]; k <= +r[2] && k < +r[1] + 32; k++) out.push(k);
    else if (parseInt(tok, 10) > 0) out.push(parseInt(tok, 10));
  }
  return out;
}

/** Von wo bis wo reicht jede Klammer? Fehlt ihr Ende, ergibt es sich aus Wiederholungszeichen und der nächsten Klammer. */
function findBrackets(measures, raw, from, to) {
  const out = [];
  const starts = [];
  for (let i = from; i < to; i++) if (raw[i].start) starts.push(i);
  const has = (key, a, b) => { for (let i = a; i <= b; i++) if (measures[i].repeat[key]) return i; return -1; };
  starts.forEach((s, k) => {
    const next = starts[k + 1] ?? to, before = out.at(-1), adjacent = before?.to === s - 1;
    const numbers = raw[s].start.length ? raw[s].start : [adjacent ? Math.max(...before.numbers) + 1 : 1];
    const goesOn = next < to && Math.min(...raw[next].start, Infinity) > Math.max(...numbers); // auf die „1.“ folgt eine „2.“
    let end = -1;
    for (let i = s; i < next && end < 0; i++) if (raw[i].stop) end = i;
    if (end < 0) {
      const back = has('backward', s, next - 1), forward = has('forward', s + 1, next - 1);
      if (back >= 0 && (forward < 0 || back < forward) && (goesOn || back === s || numbers.includes(1))) end = back;
      else end = goesOn && forward < 0 ? next - 1 : s;
    } else if (goesOn && has('backward', s, next - 1) === next - 1 && has('forward', s + 1, next - 1) < 0) end = next - 1; // zu kurz gezeichnet: Sie reicht bis zum Wiederholungszeichen vor der nächsten
    out.push({ from: s, to: end, numbers });
  });
  // Nur das Ende steht da, der Anfang fehlt
  for (let i = from; i < to; i++) {
    if (!raw[i].stop || !measures[i].repeat.backward || out.some((b) => b.from <= i && i <= b.to)) continue;
    const next = raw[i + 1]?.start, numbers = raw[i].stopNumbers.length ? raw[i].stopNumbers : next && Math.min(...next) > 1 ? Array.from({ length: Math.min(...next) - 1 }, (_, k) => k + 1) : null;
    if (numbers) out.push({ from: i, to: i, numbers });
  }
  return out.sort((a, b) => a.from - b.from);
}

/**
 * Trägt die Klammern in die Takte ein: `ending` (Nummern), `endingGroup` (zusammengehörige Klammern), `endingEnd` (letzter Takt
 * einer Klammer), `endingIsLast` (die Klammer, mit der es weitergeht).
 * @param {Array} measures
 * @param {Array<{start:number[]|null, stop:boolean, stopNumbers:number[]}>} raw  was an den Taktstrichen steht
 */
export function assignEndings(measures, raw) {
  for (const m of measures) Object.assign(m, { ending: null, endingGroup: -1, endingEnd: false, endingIsLast: false });
  const starts = movementStarts(measures);
  let group = -1;
  starts.forEach((from, k) => {
    let seen = [], last = null;
    const groups = [];
    for (const b of findBrackets(measures, raw, from, starts[k + 1] ?? measures.length)) {
      const adjacent = last?.to === b.from - 1;
      if (adjacent && same(last.numbers, b.numbers) && !measures[last.to].repeat.backward && !measures[b.from].repeat.forward) { last.to = b.to; continue; } // am Zeilenende geteilt
      if (!adjacent || b.numbers.some((n) => seen.includes(n))) { seen = []; groups.push([]); }
      seen.push(...b.numbers);
      groups.at(-1).push(last = b);
    }
    for (const g of groups) {
      group++;
      const top = g.reduce((a, b) => (Math.max(...b.numbers) >= Math.max(...a.numbers) ? b : a));
      // Eine „1.“ mit Wiederholungszeichen, aber ohne „2.“: Beim letzten Mal geht es dahinter weiter
      const open = g.length === 1 && top.numbers.includes(1) && measures[top.to].repeat.backward;
      for (const b of g) for (let i = b.from; i <= b.to; i++) Object.assign(measures[i], { ending: b.numbers.slice(), endingGroup: group, endingEnd: i === b.to, endingIsLast: b === top && !open });
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Gedruckte Sprünge ohne Wirkung

/**
 * „D.C.“, „D.S.“, „Fine“, „To Coda“ und die Zeichen für Segno und Coda, die nur gedruckt dastehen (ohne <sound>), als Sprünge
 * in `jump` eintragen. Nur was eindeutig ist: ein D.S. braucht ein Segno, ein D.C. einen klaren Anfang.
 * Dazu kommen beim D.C./D.S. `late` (so viele Takte später endet der Abschnitt erst, das Wort steht oft etwas zu früh) und
 * `until` (so viele Takte davor endet das Menuett, wenn nach dem Trio nur „D.C.“ und nirgends „Fine“ steht).
 * @param {Array} measures
 * @param {Array<{words:string[], segno:boolean, coda:boolean, key:boolean, sectionEnd:boolean}>} print
 */
export function readPrintedJumps(measures, print) {
  const starts = movementStarts(measures);
  starts.forEach((from, k) => {
    const to = starts[k + 1] ?? measures.length;
    const all = [];
    for (let i = from; i < to; i++) all.push(i);
    const jump = (i) => measures[i].jump;
    const says = (i, re) => print[i].words.some((w) => re.test(w));
    const told = (kind) => all.some((i) => jump(i)[kind]);
    const ends = (i) => print[i].sectionEnd || measures[i].repeat.backward || i === to - 1 || measures[i + 1].repeat.forward || jump(i + 1).coda;

    if (!told('segno')) for (const i of all) if (print[i].segno) jump(i).segno = true;
    for (const kind of ['fine', 'tocoda']) for (const i of all) if (says(i, JUMP_WORDS[kind])) jump(i)[kind] = true;
    if (!told('coda')) {
      // Das Zeichen steht oft zweimal: wo es zur Coda geht und wo sie beginnt
      const signs = all.filter((i) => !jump(i).tocoda && (print[i].coda || says(i, JUMP_WORDS.coda)));
      if (signs.length > 1 && !told('tocoda')) jump(signs[0]).tocoda = true;
      if (signs.length) jump(signs.at(-1)).coda = true;
    }
    const late = (i) => { for (let d = 0; d < 3 && i + d < to; d++) if (ends(i + d)) return d; return 0; };
    for (const i of all) {
      if (i === from || jump(i).dacapo || jump(i).dalsegno) continue;
      if (says(i, JUMP_WORDS.dalsegno)) {
        if (told('segno')) Object.assign(jump(i), { dalsegno: true, late: late(i) });
      } else if (says(i, JUMP_WORDS.dacapo)) {
        const fine = all.findLast((x) => x < i && jump(x).fine) ?? -1;
        // Neue Taktart unterwegs: vielleicht ein neuer Satz, und „von vorn“ meint dessen Anfang
        const change = all.find((x) => x > from && !same(measures[x].timeSig, measures[x - 1].timeSig));
        if (change !== undefined && change <= (fine < 0 ? i : fine)) continue;
        Object.assign(jump(i), { dacapo: true, late: late(i) });
        if (fine >= 0 || told('tocoda')) continue;
        // Das Trio trägt seinen Namen, wechselt die Tonart oder ist der dritte Teil („Menuetto D.C.“)
        const parts = all.filter((x) => x > from && x <= i && ends(x - 1) && !(measures[x].ending && measures[x].endingGroup === measures[x - 1].endingGroup));
        const trio = parts.find((x) => says(x, TRIO)) ?? parts.find((x) => print[x].key) ?? (says(i, MINUET) ? parts[1] : undefined);
        if (trio !== undefined) jump(i).until = i - trio + 1;
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Auffalten

/**
 * Performed order as onsets and measures.
 * `performanceMeasures[k].perfIndex` is the first onset at or after the start of that performed measure.
 * @param {Array<{measureIndex:number, after?:string}>} steps  from unfoldSteps
 */
export function performanceFrom(measures, events, steps) {
  const firstEventOfMeasure = new Array(measures.length + 1).fill(0);
  {
    let e = 0;
    for (let mi = 0; mi < measures.length; mi++) {
      while (e < events.length && events[e].measureIndex < mi) e++;
      firstEventOfMeasure[mi] = e;
    }
    firstEventOfMeasure[measures.length] = events.length;
  }
  const performance = [];
  const performanceMeasures = [];
  let perfBeat = 0;
  for (const step of steps) {
    const mi = step.measureIndex;
    performanceMeasures.push({ ...step, perfBeat, perfIndex: performance.length });
    for (let e = firstEventOfMeasure[mi]; e < firstEventOfMeasure[mi + 1]; e++) {
      performance.push({ eventId: events[e].id, perfBeat: perfBeat + events[e].beatInMeasure, measureIndex: mi });
    }
    perfBeat += measures[mi].beats;
  }

  return { performance, performanceMeasures, totalPerfBeats: perfBeat };
}

/**
 * Unfold repeats, voltas and D.C./D.S./Fine/Coda into the performed order of measure indices.
 * Conventions: jump marks act at the end of their measure (segno/coda mark its beginning);
 * after a D.C./D.S. repeats are not taken again and only the last volta is played, up to the coda.
 * @param {Array} measures
 * @param {{maxPerformedMeasures?:number, skipRepeats?:boolean}} [opts]  skipRepeats: ignore repeat signs and
 *   play only the last volta; D.C./D.S. are still followed, they belong to the form of the piece
 * @returns {number[]}
 */
export function unfoldMeasureOrder(measures, opts = {}) {
  return unfoldSteps(measures, opts).map((s) => s.measureIndex);
}

/**
 * Like unfoldMeasureOrder, but marks measures played after a jump: `after: 'dacapo' | 'dalsegno'`.
 * Every movement (`movement` at its first measure) is played on its own: repeats and jumps never leave it.
 */
export function unfoldSteps(measures, opts = {}) {
  const starts = movementStarts(measures);
  if (starts.length < 2) return unfoldMovement(measures, opts);
  return starts.flatMap((from, k) => unfoldMovement(measures.slice(from, starts[k + 1]), opts).map((s) => ({ ...s, measureIndex: s.measureIndex + from })));
}

function unfoldMovement(measures, opts) {
  const M = measures.length;
  const order = [];
  const maxLen = opts.maxPerformedMeasures || Math.max(2000, M * 20);
  const once = !!opts.skipRepeats;
  const jumpAt = (k) => measures[k]?.jump || {};
  const having = (kind) => measures.flatMap((m, k) => (m.jump?.[kind] ? [k] : []));
  const segnos = having('segno'), codas = having('coda');
  const codaAfter = (k) => codas.find((c) => c > k) ?? codas.find((c) => c < k) ?? -1;
  // where each D.C./D.S. acts, a printed one possibly a little after its word
  const leaves = new Map([...having('dacapo'), ...having('dalsegno')].map((k) => [Math.min(M - 1, k + (jumpAt(k).late || 0)), k]));
  const returns = leaves.size > 0;

  const startsBracket = (k) => !!measures[k].ending && (k === 0 || measures[k - 1].endingGroup !== measures[k].endingGroup || !same(measures[k - 1].ending, measures[k].ending));
  const startsGroup = (k) => startsBracket(k) && measures[k - 1]?.endingGroup !== measures[k].endingGroup;
  const covers = (group, pass) => measures.some((m) => m.endingGroup === group && m.ending.includes(pass));
  // the bracket before the last one always leads back, even if its repeat sign got lost
  const leadsBack = (k) => {
    const m = measures[k], next = measures[k + 1];
    if (m.repeat?.backward) return true;
    return !!m.ending && m.endingEnd && !m.endingIsLast && next?.endingGroup === m.endingGroup && !leaves.has(k) && !m.jump?.tocoda && !m.jump?.fine;
  };

  let i = 0;
  let repStart = 0;
  let pass = 1;
  let after = null;      // 'dacapo' | 'dalsegno'
  let again = false;     // playing for a second time after a jump: no repeats
  let entered = true;    // the next measure is played whatever its bracket says
  let inside = false;    // the repeat began inside a bracket, going back there needs no decision
  let until = -1;        // the da capo ends here although no „Fine“ is printed
  const taken = new Set();
  /** Does the repeat sign in this measure lead back once more? */
  const more = (m) => pass < (m.repeat?.times || 2) || (!!m.ending && (m.endingIsLast ? m.ending.includes(pass + 1) : pass <= Math.max(...m.ending)));
  // "To Coda" without any D.C./D.S. belongs to the repeat around it: the jump is taken the last time through
  const isLastPass = (from) => {
    for (let k = from; k < M && (k === from || !measures[k].repeat?.forward); k++) if (measures[k].repeat?.backward) return pass > 1 && !more(measures[k]);
    return false;
  };
  const section = (k) => { repStart = k; pass = 1; inside = false; };

  while (i < M && order.length < maxLen) {
    const m = measures[i], jump = jumpAt(i);
    if (startsBracket(i) && !(entered && i > 0)) {
      const play = again || once ? m.endingIsLast
        : m.ending.includes(pass) || (m.endingIsLast && !covers(m.endingGroup, pass)) || (pass === 1 && startsGroup(i));
      if (!play) {
        while (i + 1 < M && measures[i + 1].endingGroup === m.endingGroup && same(measures[i + 1].ending, m.ending)) i++;
        i++;
        if (measures[i]?.endingGroup !== m.endingGroup) section(i); // no bracket for this pass: the piece goes on behind them
        continue;
      }
    }
    entered = false;
    if (m.repeat?.forward && repStart !== i) { section(i); inside = !!m.ending && !startsGroup(i); }
    order.push(after ? { measureIndex: i, after } : { measureIndex: i });
    if (again && (jump.fine || (i === until && !codas.some((c) => c > i)))) break;
    if (again && (jump.tocoda || i === until) && codaAfter(i) >= 0 && !taken.has(`coda ${i}`)) {
      taken.add(`coda ${i}`);
      i = codaAfter(i); section(i); again = false; entered = true; until = -1;
      continue;
    }
    if (!returns && jump.tocoda && codaAfter(i) > i && !taken.has(`coda ${i}`) && isLastPass(i)) { taken.add(`coda ${i}`); i = codaAfter(i); section(i); entered = true; continue; }
    if (leadsBack(i) && !again && !once) {
      if (more(m)) { pass++; i = repStart; entered = inside; continue; }
      section(i + 1);
    } else if (m.ending && m.endingEnd && m.endingIsLast && !inside) section(i + 1);
    const from = leaves.get(i);
    if (from !== undefined && !taken.has(from) && !again) {
      taken.add(from);
      after = jumpAt(from).dacapo ? 'dacapo' : 'dalsegno';
      until = after === 'dacapo' && jumpAt(from).until ? from - jumpAt(from).until : -1;
      i = after === 'dacapo' ? 0 : segnos.findLast((k) => k <= i) ?? segnos[0] ?? 0;
      section(i); again = true; entered = true;
      continue;
    }
    i++;
  }
  return order;
}
