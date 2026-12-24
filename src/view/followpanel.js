/**
 * Leggio – Bedienung des Mithörens: wie leicht die Stelle springt, welcher Bereich geübt wird, und die
 * Nachfrage, bevor es weit weg geht. Kennt nur DOM und Rückrufe, nichts vom Follower; läuft auf Laptop und Tablet.
 *
 * Bekommt leere Elemente übergeben und füllt sie selbst; wo sie auf der Seite stehen, ist ihm egal.
 */

export const MODE_TEXT = {
  hier: { name: 'Bleib hier', hint: 'Springt nur auf der sichtbaren Seite oder ein paar Takte weit. Vor weiteren Sprüngen fragt Leggio. Selbst umblättern geht immer.' },
  ueben: { name: 'Üben', hint: 'Springt bei Neuansätzen mit, aber erst, wenn die neue Stelle klar ist. Je weiter weg, desto klarer muss sie sein.' },
  frei: { name: 'Spring mit', hint: 'Findet neue Stellen am schnellsten, springt dafür öfter falsch.' },
};

const BODY = `
  <fieldset>
    <legend>Beim Neuansetzen</legend>
    <div class="seg-row follow-modes" role="radiogroup" aria-label="Wie leicht die Stelle springt"></div>
    <p class="hint small follow-hint"></p>
  </fieldset>
  <fieldset>
    <legend>Nur hier üben</legend>
    <div class="field-row range-row">Takt <input class="sel range-from" inputmode="numeric" autocomplete="off" aria-label="von Takt"> bis <input class="sel range-to" inputmode="numeric" autocomplete="off" aria-label="bis Takt"></div>
    <div class="field-row"><button class="btn range-page">Diese Seite</button><button class="btn range-off">Aufheben</button></div>
  </fieldset>
  <fieldset class="where" hidden>
    <legend>Wo Leggio die Stelle vermutet</legend>
    <canvas class="where-map" aria-hidden="true"></canvas>
    <p class="hint small">Ganzes Stück von links nach rechts, Striche sind Seitenwechsel. Je höher der Balken, desto wahrscheinlicher.</p>
  </fieldset>`;
const ASK = '<span class="jump-text"></span><button class="btn primary jump-yes">Ja</button><button class="btn jump-no">Nein</button>';

/**
 * @param {{body:HTMLElement, ask:HTMLElement, button?:HTMLElement}} els  Einstellungen, Nachfrage (blendet sich selbst
 *   ein und aus), Knopf zum Öffnen (sein `.follow-text` zeigt Stufe oder Übebereich)
 * @param {object} app
 * @param {(mode:string) => void} app.onMode
 * @param {(range:[number,number]|null) => void} app.onRange  notierte Takte (Index), einschließlich
 * @param {(perfIndex:number, yes:boolean) => void} app.onAnswer
 * @param {(measureIndex:number) => string} app.label          Taktnummer zum Index
 * @param {(text:string) => number|null} app.find              Index zur Taktnummer
 * @param {() => [number,number]|null} app.visible             sichtbare Takte
 * @param {(measureIndex:number) => number} app.pageOf
 * @param {() => number[]} app.pageStarts                      erster Takt jeder Seite
 * @param {() => Float64Array|null} app.distribution           Wahrscheinlichkeit je Takt, null = nicht verfügbar (Tablet)
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createFollowPanel(els, app) {
  els.body.innerHTML = BODY;
  els.ask.innerHTML = ASK;
  const $ = (s) => els.body.querySelector(s);

  let cur = { mode: 'ueben', range: null, ask: -1, askMeasure: 0, measure: 0 };
  const from = $('.range-from'), to = $('.range-to');

  const row = $('.follow-modes');
  for (const [id, t] of Object.entries(MODE_TEXT)) {
    const b = document.createElement('button');
    b.className = 'btn seg'; b.dataset.mode = id; b.textContent = t.name;
    b.setAttribute('role', 'radio');
    b.onclick = () => app.onMode(id);
    row.appendChild(b);
  }

  function readRange() {
    if (!from.value.trim() && !to.value.trim()) { app.onRange(null); return; }
    if (!from.value.trim() || !to.value.trim()) return; // zweites Feld fehlt noch
    const a = app.find(from.value.trim()), b = app.find(to.value.trim());
    if (a == null || b == null) { app.toast(`Takt „${(a == null ? from : to).value}“ nicht gefunden`, { error: true }); return; }
    app.onRange(a <= b ? [a, b] : [b, a]);
  }
  for (const inp of [from, to]) {
    inp.addEventListener('focus', () => inp.select());
    inp.addEventListener('change', readRange);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
  }
  $('.range-page').onclick = () => { const v = app.visible(); if (v) app.onRange(v); };
  $('.range-off').onclick = () => app.onRange(null);
  els.ask.querySelector('.jump-yes').onclick = () => { if (cur.ask >= 0) app.onAnswer(cur.ask, true); };
  els.ask.querySelector('.jump-no').onclick = () => { if (cur.ask >= 0) app.onAnswer(cur.ask, false); };

  const rangeText = (r) => (r[0] === r[1] ? `Takt ${app.label(r[0])}` : `Takt ${app.label(r[0])}–${app.label(r[1])}`);

  function render() {
    const t = MODE_TEXT[cur.mode] || MODE_TEXT.ueben;
    if (els.button) {
      els.button.querySelector('.follow-text').textContent = cur.range ? rangeText(cur.range) : t.name;
      els.button.classList.toggle('ranged', !!cur.range);
    }
    for (const b of row.children) {
      const on = b.dataset.mode === cur.mode;
      b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on));
    }
    $('.follow-hint').textContent = cur.range ? 'Solange ein Übebereich gesetzt ist, bleibt die Verfolgung darin; die Stufe gilt danach wieder.' : t.hint;
    if (document.activeElement !== from && document.activeElement !== to) {
      from.value = cur.range ? app.label(cur.range[0]) : '';
      to.value = cur.range ? app.label(cur.range[1]) : '';
    }
    $('.range-off').disabled = !cur.range;
  }

  function renderAsk() {
    if (cur.ask >= 0) els.ask.querySelector('.jump-text').textContent = `Weiter bei Takt ${app.label(cur.askMeasure)} (Seite ${app.pageOf(cur.askMeasure)})?`;
    els.ask.hidden = cur.ask < 0;
  }

  /** Wo Leggio die Stelle vermutet: ein Balken je Takt, Seitengrenzen als Striche. */
  function draw() {
    if (!els.body.offsetParent && !els.body.getClientRects().length) return; // nicht zu sehen
    const d = app.distribution();
    $('.where').hidden = !d;
    if (!d || !d.length) return;
    const cv = $('.where-map');
    const k = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * k)) { cv.width = Math.round(w * k); cv.height = Math.round(h * k); }
    const g = cv.getContext('2d');
    const css = getComputedStyle(document.body);
    const x = (m) => (m / d.length) * w;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, w, h);
    const v = cur.range || app.visible();
    if (v) { g.fillStyle = css.getPropertyValue('--accent-soft'); g.fillRect(x(v[0]), 0, x(v[1] + 1) - x(v[0]), h); }
    g.fillStyle = css.getPropertyValue('--line');
    for (const p of app.pageStarts()) if (p > 0) g.fillRect(Math.round(x(p)), 0, 1, h);
    g.fillStyle = css.getPropertyValue('--accent');
    const bw = Math.max(2, w / d.length - 1);
    // Wurzel: auch kleine Zweifel sollen zu sehen sein
    for (let m = 0; m < d.length; m++) if (d[m] > 0.001) { const y = Math.sqrt(d[m]) * (h - 6); g.fillRect(x(m), h - y, bw, y); }
    g.fillStyle = css.getPropertyValue('--warn');
    g.fillRect(x(cur.measure), 0, bw, 4); // gemeldete Stelle
  }
  setInterval(draw, 100);
  render();

  return {
    /** Neuer Stand; nur was sich ändert, wird angefasst (kommt beim Spielen etwa 20-mal je Sekunde). */
    update(next) {
      const old = cur;
      cur = { ...cur, ...next };
      if (old.mode !== cur.mode || String(old.range) !== String(cur.range) || next.force) render();
      if ((old.ask >= 0) !== (cur.ask >= 0) || (cur.ask >= 0 && old.askMeasure !== cur.askMeasure)) renderAsk();
    },
  };
}
