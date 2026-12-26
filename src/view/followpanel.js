/**
 * Leggio – Bedienung des Mithörens: welcher Bereich geübt wird, wie flink Leggio beim Üben mitspringt, wo es die Stelle
 * vermutet, und die Nachfrage, bevor es weit weg geht. Kennt nur DOM und Rückrufe, nichts vom Follower; läuft auf Laptop und Tablet.
 */

import { onLang, tr } from '../i18n.js';

const ASK = () => `<p class="jump-text"></p><div class="g2"><button class="key mid lit jump-yes">${tr('Ja')}</button><button class="key mid jump-no">${tr('Nein')}</button></div>`;

/**
 * @param {object} els
 * @param {HTMLElement} els.ask       Nachfrage, blendet sich selbst ein und aus
 * @param {HTMLElement} els.button    Knopf für den Übebereich, sein `.follow-text` zeigt ihn
 * @param {HTMLInputElement} els.from, els.to  Taktnummern des Übebereichs
 * @param {HTMLInputElement} els.quick  Schalter „Schneller mitspringen“
 * @param {HTMLDetailsElement} els.now, els.map  Schaubild, wo Leggio die Stelle vermutet
 * @param {object} app
 * @param {(on:boolean) => void} app.onQuick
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
  let cur = { quick: false, range: null, ask: -1, askMeasure: 0, measure: 0 };
  const { from, to } = els;

  for (const inp of [from, to]) {
    inp.addEventListener('focus', () => inp.select());
    inp.addEventListener('change', readRange);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
  }
  els.quick.onchange = () => { els.quick.blur(); app.onQuick(els.quick.checked); els.quick.checked = cur.quick; };

  function buildAsk() {
    els.ask.innerHTML = ASK();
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
    els.button.querySelector('.follow-text').textContent = cur.range ? rangeText(cur.range) : tr('aus');
    els.quick.checked = cur.quick;
    if (document.activeElement !== from && document.activeElement !== to) {
      from.value = cur.range ? app.label(cur.range[0]) : '';
      to.value = cur.range ? app.label(cur.range[1]) : '';
    }
  }

  function renderAsk() {
    if (cur.ask >= 0) els.ask.querySelector('.jump-text').textContent = tr`Weiter bei Takt ${app.label(cur.askMeasure)} (Seite ${app.pageOf(cur.askMeasure)})?`;
    els.ask.hidden = cur.ask < 0;
  }

  /** Wo Leggio die Stelle vermutet: ein Balken je Takt, Seitengrenzen als Striche. */
  function draw() {
    if (els.now.closest('[hidden]:not(details)')) return; // Schublade zu
    const d = app.distribution();
    els.now.hidden = !d;
    if (!d?.length || !els.now.open) return;
    const cv = els.map;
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
  buildAsk();
  render();
  onLang(() => { buildAsk(); render(); renderAsk(); });

  return {
    /** Neuer Stand; nur was sich ändert, wird angefasst (kommt beim Spielen etwa 20-mal je Sekunde). */
    update(next) {
      const old = cur;
      cur = { ...cur, ...next };
      if (old.quick !== cur.quick || String(old.range) !== String(cur.range) || next.force) render();
      if ((old.ask >= 0) !== (cur.ask >= 0) || (cur.ask >= 0 && old.askMeasure !== cur.askMeasure)) renderAsk();
    },
  };
}
