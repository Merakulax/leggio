/**
 * Leggio – Bedienung des Mithörens: wie leicht die Stelle springt, welcher Bereich geübt wird, und die
 * Nachfrage, bevor es weit weg geht. Kennt nur DOM und Rückrufe, nichts vom Follower; läuft auf Laptop und Tablet.
 *
 * Bekommt leere Elemente übergeben und füllt sie selbst; wo sie auf der Seite stehen, ist ihm egal.
 */

import { onLang, tr, marked } from '../i18n.js';

export const MODE_TEXT = marked({
  hier: { name: 'Spielen', hint: 'Bleibt hier: Springt nur auf der sichtbaren Seite oder ein paar Takte weit. Vor weiteren Sprüngen fragt Leggio. Selbst umblättern geht immer.' },
  ueben: { name: 'Üben', hint: 'Springt bei Neuansätzen mit, aber erst, wenn die neue Stelle klar ist. Je weiter weg, desto klarer muss sie sein.' },
  frei: { name: 'Spring mit', hint: 'Üben, nur flinker: Findet neue Stellen am schnellsten, springt dafür öfter falsch.' },
});

const BODY = () => `
  <section>
    <h3>${tr('Wie weit Leggio dir folgt')}</h3>
    <div class="g3 follow-modes" role="radiogroup" aria-label="${tr('Wie leicht die Stelle springt')}"></div>
    <p class="say follow-hint"></p>
  </section>
  <section>
    <h3>${tr('Nur hier üben')}</h3>
    <div class="from-to">${tr('Takt')} <input class="num range-from" inputmode="numeric" autocomplete="off" aria-label="${tr('von Takt')}"> ${tr('bis')} <input class="num range-to" inputmode="numeric" autocomplete="off" aria-label="${tr('bis Takt')}"><button class="key range-page">${tr('Diese Seite')}</button><button class="key range-off">${tr('Aufheben')}</button></div>
  </section>
  <section class="where-now" hidden>
    <h3>${tr('Wo Leggio die Stelle vermutet')}</h3>
    <canvas class="where-map" aria-hidden="true"></canvas>
    <p class="say">${tr('Ganzes Stück von links nach rechts, Striche sind Seitenwechsel. Je höher der Balken, desto wahrscheinlicher.')}</p>
  </section>`;
const ASK = () => `<p class="jump-text"></p><div class="g2"><button class="key mid lit jump-yes">${tr('Ja')}</button><button class="key mid jump-no">${tr('Nein')}</button></div>`;

/**
 * @param {{body:HTMLElement, ask:HTMLElement, button?:HTMLElement}} els  Einstellungen, Nachfrage (blendet sich selbst
 *   ein und aus), Knopf für den Übebereich (sein `.follow-text` zeigt ihn)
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
  const $ = (s) => els.body.querySelector(s);

  let cur = { mode: 'ueben', range: null, ask: -1, askMeasure: 0, measure: 0 };
  let from, to, row;

  function build() {
    els.body.innerHTML = BODY();
    els.ask.innerHTML = ASK();
    from = $('.range-from'); to = $('.range-to'); row = $('.follow-modes');
    for (const [id, t] of Object.entries(MODE_TEXT)) {
      const b = document.createElement('button');
      b.className = 'key mid'; b.dataset.mode = id; b.textContent = tr(t.name);
      b.setAttribute('role', 'radio');
      b.onclick = () => app.onMode(id);
      row.appendChild(b);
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
  }

  function readRange() {
    if (!from.value.trim() && !to.value.trim()) { app.onRange(null); return; }
    if (!from.value.trim() || !to.value.trim()) return; // zweites Feld fehlt noch
    const a = app.find(from.value.trim()), b = app.find(to.value.trim());
    if (a == null || b == null) { app.toast(tr`Takt „${(a == null ? from : to).value}“ nicht gefunden`, { error: true }); return; }
    app.onRange(a <= b ? [a, b] : [b, a]);
  }

  const rangeText = (r) => (r[0] === r[1] ? tr`Takt ${app.label(r[0])}` : tr`Takt ${app.label(r[0])}–${app.label(r[1])}`);

  function render() {
    const t = MODE_TEXT[cur.mode] || MODE_TEXT.ueben;
    if (els.button) {
      els.button.querySelector('.follow-text').textContent = cur.range ? rangeText(cur.range) : tr('ganzes Stück');
    }
    for (const b of row.children) {
      const on = b.dataset.mode === cur.mode;
      b.setAttribute('aria-checked', String(on));
    }
    $('.follow-hint').textContent = cur.range ? tr('Solange ein Übebereich gesetzt ist, bleibt die Verfolgung darin; die Stufe gilt danach wieder.') : tr(t.hint);
    if (document.activeElement !== from && document.activeElement !== to) {
      from.value = cur.range ? app.label(cur.range[0]) : '';
      to.value = cur.range ? app.label(cur.range[1]) : '';
    }
    $('.range-off').disabled = !cur.range;
  }

  function renderAsk() {
    if (cur.ask >= 0) els.ask.querySelector('.jump-text').textContent = tr`Weiter bei Takt ${app.label(cur.askMeasure)} (Seite ${app.pageOf(cur.askMeasure)})?`;
    els.ask.hidden = cur.ask < 0;
  }

  /** Wo Leggio die Stelle vermutet: ein Balken je Takt, Seitengrenzen als Striche. */
  function draw() {
    if (!els.body.offsetParent && !els.body.getClientRects().length) return; // nicht zu sehen
    const d = app.distribution();
    $('.where-now').hidden = !d;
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
    if (v) { g.fillStyle = css.getPropertyValue('--key'); g.fillRect(x(v[0]), 0, x(v[1] + 1) - x(v[0]), h); }
    g.fillStyle = css.getPropertyValue('--line');
    for (const p of app.pageStarts()) if (p > 0) g.fillRect(Math.round(x(p)), 0, 1, h);
    g.fillStyle = css.getPropertyValue('--muted');
    const bw = Math.max(2, w / d.length - 1);
    // Wurzel: auch kleine Zweifel sollen zu sehen sein
    for (let m = 0; m < d.length; m++) if (d[m] > 0.001) { const y = Math.sqrt(d[m]) * (h - 6); g.fillRect(x(m), h - y, bw, y); }
    g.fillStyle = css.getPropertyValue('--light');
    g.fillRect(x(cur.measure), 0, bw, 4); // gemeldete Stelle
  }
  setInterval(draw, 100);
  build();
  render();
  onLang(() => { build(); render(); renderAsk(); });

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
