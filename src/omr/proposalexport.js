/**
 * Leggio – Korrekturvorschläge als eine einzige HTML-Datei: im Browser lesbar, zum Weitergeben, und mit
 * denselben Angaben als JSON (<script id="leggio-vorschlaege">), damit man sie auch auswerten kann.
 * Läuft ohne DOM (Node und Browser).
 */

import { num, tr } from '../i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LEVELS = ['critical', 'look', 'sure'];
const list = (items, cls = '') => (items.length ? `<ul class="${cls}">${items.join('')}</ul>` : '');
const percent = (p) => (typeof p === 'number' ? `${num(Math.round(p * 100))} %` : '?');

/**
 * @param {{pdf:string, created:string, version?:object, xml?:string, stripCss?:string, levelName:Record<string,string>, items:Array<{
 *   measure:string, page:number|null, level:'critical'|'look'|'sure', reasons:string[], changes:string[], checks:Array<{ok:boolean,text:string}>,
 *   note:string, model:string, effort:string, at:string|null, suspicion:Array<number|undefined>, before:string, after:string, reading:object, error?:string,
 *   images:null|{orig:string,now:string,then:string}, strips:null|{now:string,then:string}}>}} o
 */
export function proposalsHtml({ pdf, created, xml, stripCss = '', levelName, items }) {
  const sorted = LEVELS.flatMap((l) => items.filter((i) => i.level === l));
  const data = { format: 'leggio-vorschlaege-1', pdf, created, proposals: sorted.map(({ images, strips, ...rest }) => rest), xml };
  const figure = (it, key, title) => (it.images?.[key] ? `<figure><figcaption>${esc(title)}</figcaption><img src="${it.images[key]}" alt="${esc(title)}">${it.strips?.[key] || ''}</figure>` : '');
  const card = (it) => `<article class="${it.level}">
<h2>${tr`Takt ${esc(it.measure)}`} <small>${tr`Seite ${esc(it.page ?? '–')}`}</small> <b class="level">${esc(levelName[it.level])}</b></h2>
${it.error ? `<p class="bad">${tr`Lässt sich nicht einsetzen: ${esc(it.error)}`}</p>` : ''}
${it.note ? `<p>${esc(it.note)}</p>` : ''}
<div class="figs">${figure(it, 'orig', tr('Original'))}${figure(it, 'now', tr('Jetzt in der Partitur'))}${figure(it, 'then', tr('Nach der Korrektur'))}</div>
<div class="cols"><section><h3>${tr('Änderungen')}</h3>${list(it.changes.map((c) => `<li>${esc(c)}</li>`))}</section>
<section><h3>${tr('Prüfungen')}</h3>${list([...it.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}">${esc(c.text)}</li>`), ...it.reasons.filter((r) => !it.checks.some((c) => c.text === r)).map((r) => `<li>${esc(r)}</li>`)], 'checks')}
<p class="muted">${tr('Fehlerverdacht')}: ${percent(it.suspicion[0])} → ${percent(it.suspicion[1])}</p></section></div>
<details><summary>${tr('Als Text')}</summary><pre>${esc(`${tr('Jetzt in der Partitur')}:\n${it.before}\n\n${tr('Nach der Korrektur')}:\n${it.after}`)}</pre></details>
</article>`;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(tr`Korrekturvorschläge: ${pdf}`)}</title>
<style>
${stripCss}
body{margin:0 auto;padding:24px;max-width:1500px;font:15px/1.5 system-ui,sans-serif;color:#1c1c1a;background:#f6f5f1}
h1{font-size:22px;margin:0}h2{font-size:18px;margin:0 0 6px}h3{font-size:13px;margin:12px 0 4px;color:#666}small,.muted{color:#666;font-weight:400;font-size:13px}
article{margin:20px 0;padding:16px;background:#fff;border:1px solid #ddd;border-left:5px solid #2f6f73;border-radius:8px;break-inside:avoid}
article.critical{border-left-color:#b3261e}article.look{border-left-color:#b7791f}.level{float:right;font-size:13px}
.figs{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}figure{margin:0}figcaption{font-size:12px;color:#666}img{display:block;width:100%;height:auto;border:1px solid #ddd;border-radius:6px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:0 24px}ul{margin:0;padding-left:18px}.ok{color:#2f6f3f}.bad{color:#b3261e}pre{white-space:pre-wrap;font-size:12.5px}
</style></head><body>
<h1>${esc(tr`Korrekturvorschläge: ${pdf}`)}</h1>
<p class="muted">${LEVELS.map((l) => `${esc(levelName[l])}: ${sorted.filter((i) => i.level === l).length}`).join(' · ')}</p>
<p class="muted">${tr('Bögen: rot gestrichelt fehlt, rot ist zu viel, blau ist neu.')}</p>
${sorted.map(card).join('\n')}
<script type="application/json" id="leggio-vorschlaege">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
</body></html>
`;
}
