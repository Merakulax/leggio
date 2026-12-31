/**
 * Leggio – „Schwere Stellen“ im Pult: die Liste der Takte, an denen es beim Üben hakt, und eine davon wiederholen, bis
 * sie sitzt. Gezählt wird auf dem Gerät, das zuhört (src/follow/practice.js); das andere zeigt es nur an.
 */

import { CLEAN, Drill, PracticeLog, hardPlaces, placesToShow, remember, stillNew } from '../follow/practice.js';
import { tr } from '../i18n.js';

const NOTHING = [];

/** Was an einer Stelle hakt, in Worten. @param {{broke:number, slow:number, wrong:number}} p */
export function whyHard(p) {
  const parts = [];
  if (p.broke) parts.push(p.broke === 1 ? tr('1-mal neu angesetzt') : tr`${p.broke}-mal neu angesetzt`);
  if (p.slow) parts.push(p.slow === 1 ? tr('1-mal gezögert') : tr`${p.slow}-mal gezögert`);
  if (p.wrong) parts.push(p.wrong === 1 ? tr('1-mal falsch gegriffen') : tr`${p.wrong}-mal falsch gegriffen`);
  return parts;
}
export const hardCount = (n) => (n === 1 ? tr('1 schwere Stelle') : tr`${n} schwere Stellen`);

/**
 * @param {{list:HTMLElement, say:HTMLElement, text:HTMLElement[], reset:HTMLElement, now:HTMLElement, ask:HTMLElement}} els
 *   Liste, Satz darunter, Zweitzeile der Tasten, „Neu zählen“, Fortschritt neben der Taktzahl, Frage nach der nächsten Stelle
 * @param {object} app
 * @param {() => object|null} app.score
 * @param {() => object|null} app.doc                       Dokument des Stücks; `doc.practice` gehört diesem Modul
 * @param {(measureIndex:number) => string} app.label
 * @param {(place:[number,number]) => void} app.onStart     diese Stelle üben
 * @param {() => void} app.onEnd                            Übebereich aufheben
 * @param {() => void} app.onReset
 * @param {(measureIndex:number, what:number, trial:boolean) => void} [app.onBar]  jeder gespielte Takt; trial: vom Simulator
 * @param {() => void} app.onCount                          gezählt, bei Gelegenheit speichern
 * @param {() => void} app.onDrill                          der Fortschritt hat sich geändert, dem anderen Gerät sagen
 * @param {(places:object[]) => void} app.show              im Notenbild markieren
 */
export function createHardPlaces(els, app) {
  let log = null;       // zählt, solange zugehört wird
  let trial = null;     // Zählung mit dem Simulator, wird nicht gespeichert
  let drill = null;     // { place, range, run, next } was gerade wiederholt wird
  let places = NOTHING;
  let listed = '';      // was in der Liste steht

  const nameOf = ([a, b]) => (a === b ? tr`Takt ${app.label(a)}` : tr`Takt ${app.label(a)}–${app.label(b)}`);
  const played = (m) => app.score().performance.some((p) => p.measureIndex === m);

  /** Gezähltes des offenen Stücks; `make` legt es an. Passt die Taktzahl nicht mehr, wurden die Noten neu eingelesen. */
  function counts(make) {
    if (trial) return trial;
    const doc = app.doc(), n = app.score()?.measures.length;
    if (!doc || !n) return null;
    if (doc.practice?.n === n) return doc.practice.bars;
    return make ? (doc.practice = { n, bars: {} }).bars : null;
  }

  function onBar(measureIndex, what) {
    remember(counts(true), measureIndex, what);
    const news = !!drill?.run?.bar(measureIndex, what);
    find();
    if (news) {
      drill.clean = drill.run.clean;
      drill.next = drill.run.done ? nextAfter(drill.place) : null;
    }
    render();
    app.onBar?.(measureIndex, what, !!trial);
    if (!trial) app.onCount();
    if (news) app.onDrill();
  }

  /** Die schwerste Stelle, die nicht die eben geübte ist, oder null. */
  function nextAfter([a, b]) {
    const p = places.find((x) => x.to < a || x.from > b);
    return p ? [p.from, p.to] : null;
  }

  function button(text, small, onclick, pressed) {
    const b = document.createElement('button');
    b.className = small == null ? 'key mid' : 'key two';
    b.append(Object.assign(document.createElement('span'), { textContent: text }));
    if (small != null) b.append(Object.assign(document.createElement('small'), { textContent: small }));
    if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
    b.onclick = onclick;
    return b;
  }

  function find() {
    const bars = counts(false), kept = !trial && bars && app.doc().practice;
    // Das Regal am Tablet nennt die Takte, ohne das Stück zu laden; dort kennt niemand ihre gedruckten Nummern
    if (kept) kept.names = Object.fromEntries(Object.keys(bars).map((m) => [m, app.label(+m)]));
    // Der Probelauf ist zum Ausprobieren da, dort zählt nicht, ob das Stück noch neu ist
    places = kept ? placesToShow(kept) : bars ? hardPlaces(bars) : NOTHING;
    app.show(places);
  }
  function refresh() { find(); render(); }

  function render() {
    const same = (p) => !!drill && drill.place[0] === p.from && drill.place[1] === p.to;
    const rows = places.map((p) => [nameOf([p.from, p.to]), whyHard(p), same(p)]), key = JSON.stringify(rows);
    if (key !== listed) { // nur wenn nötig: Beim Spielen läuft das je Takt, und wer gerade tippt, soll die Taste treffen
      listed = key;
      els.list.replaceChildren(...rows.map(([name, reasons, on], i) => {
        const { from, to } = places[i];
        const b = button(name, reasons[0] || '', () => app.onStart([from, to]), on);
        b.title = reasons.join(', ');
        return b;
      }));
    }
    const counted = Object.keys(counts(false) || {}).length;
    els.reset.hidden = !counted;
    els.say.textContent = trial ? tr('Im Probelauf gezählt, das wird nicht gespeichert.')
      : places.length ? tr('Antippen, dann bleibt Leggio dort, bis die Stelle sitzt.')
        : counted && stillNew(app.doc().practice) ? tr('Das Stück ist noch neu, da ist fast alles schwer. Die Stellen stehen hier, sobald du die Hälfte flüssig spielst.')
        : counted ? tr('Bisher keine Stelle, an der du öfter hängen bleibst.')
          : tr('Üb mit „Zuhören“. Leggio merkt sich, wo du neu ansetzt oder zögerst, und nennt dir hier die Stellen.');
    const many = places.length === 1 ? tr('1 Stelle') : places.length ? tr`${places.length} Stellen` : tr('noch keine');
    for (const el of els.text) el.textContent = many;
    renderDrill();
  }

  function renderDrill() {
    els.now.hidden = !drill;
    els.ask.hidden = !drill || drill.clean < CLEAN;
    if (!drill) return;
    const [dots, text] = els.now.children;
    dots.textContent = '●'.repeat(Math.min(CLEAN, drill.clean)) + '○'.repeat(Math.max(0, CLEAN - drill.clean));
    text.textContent = tr('ohne Stocken');
    els.now.title = tr`${nameOf(drill.place)}: ${drill.clean} von ${CLEAN} Malen ohne Stocken`;
    if (els.ask.hidden) return;
    const { place, next } = drill, p = document.createElement('p'), row = document.createElement('div');
    p.textContent = next ? tr`${nameOf(place)} sitzt. Weiter mit der nächsten Stelle?` : tr`${nameOf(place)} sitzt.`;
    row.className = 'g2';
    row.append(button(tr('Noch mal'), null, () => app.onStart(place)), button(tr('Fertig'), null, () => app.onEnd()));
    els.ask.replaceChildren(p, row);
    if (!next) return;
    const go = button(nameOf(next), null, () => app.onStart(next));
    go.classList.add('lit');
    p.after(go);
  }

  els.reset.onclick = () => app.onReset();

  return {
    refresh,
    /** Zuhören beginnt. sim: mit dem Simulator, zum Ausprobieren */
    listen(score, range, sim) {
      trial = sim ? trial || {} : null;
      log = new PracticeLog(score, onBar);
      if (range) log.setRange(...range);
      if (drill && !drill.run) this.start(drill.place, this.rangeOf(drill.place)); // bisher hörte das andere Gerät zu
      refresh();
    },
    note(ev, st) { log?.note(ev, st); },
    tick(time) { log?.tick(time); },
    /** Die Stelle wurde von Hand gesetzt. */
    cut() { log?.cut(); },
    stop() { log?.cut(); log = null; },
    /** Neues Stück oder keines mehr */
    clear() { log = null; trial = null; drill = null; refresh(); },
    /** Alles Gezählte zu diesem Stück vergessen */
    reset() { if (trial) trial = {}; else delete app.doc()?.practice; refresh(); },

    /** Welcher Bereich zu einer Stelle geübt wird: mit dem Takt davor und danach, denn oft hakt der Übergang. */
    rangeOf([a, b]) {
      const last = app.score().measures.length - 1;
      return [a > 0 && played(a - 1) ? a - 1 : a, b < last && played(b + 1) ? b + 1 : b];
    },
    start(place, range) {
      const bars = [];
      for (let m = range[0]; m <= range[1]; m++) if (played(m)) bars.push(m);
      drill = { place, range, clean: 0, next: null, run: new Drill(bars) };
      render();
    },
    /** Der Übebereich hat sich geändert, vielleicht von anderswo. */
    ranged(range) {
      if (range) log?.setRange(...range); else log?.setRange();
      log?.cut();
      if (drill && String(range) !== String(drill.range)) { drill = null; render(); }
    },
    /** Stand für das andere Gerät, und von dort */
    get drill() { return drill && { place: drill.place, clean: drill.clean, next: drill.next }; },
    set drill(d) {
      if (JSON.stringify(d || null) === JSON.stringify(this.drill)) return;
      drill = d ? { ...d } : null;
      render();
    },
  };
}
