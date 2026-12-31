/**
 * Leggio – Sprache der Oberfläche: Deutsch oder Englisch, umschaltbar im laufenden Betrieb.
 *
 * Deutsch steht im Quelltext und ist zugleich der Schlüssel; src/i18n.en.js kennt das englische Gegenstück:
 *
 *   tr`Takt ${n} gibt es nicht.`     Schlüssel „Takt {0} gibt es nicht.“ (auch tr('Fertig'))
 *   marked({ a: 'Notiz' })           Texte, die erst später mit tr(…) gezeigt werden; hier nur markiert
 *   said(e)                          fertige deutsche Meldung (Fehler aus Lesern und vom Server) übersetzen
 *   onLang(fn)                       fn schreibt alles neu, was nicht im HTML steht
 *
 * Mehrzahl sind zwei eigene Sätze: n === 1 ? tr`${n} Takt` : tr`${n} Takte`. Was im HTML steht, übersetzt
 * translatePage. Ob nirgends eine Übersetzung fehlt, prüft test/i18n.test.mjs. Ohne Seite (Node, Worker): Deutsch.
 */
import { EN } from './i18n.en.js';

export const LANGS = { de: 'Deutsch', en: 'English' };
const KEY = 'leggio.lang';
const PAGE = typeof document !== 'undefined';

let current = 'de';
if (PAGE) {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* gesperrt */ }
  current = Object.hasOwn(LANGS, saved || '') ? saved : /^de\b/i.test(navigator.language || '') ? 'de' : 'en';
}

export const lang = () => current;
/** Für Datum und Uhrzeit. */
export const locale = () => (current === 'de' ? 'de-DE' : /^en\b/i.test(navigator.language || '') ? navigator.language : 'en-GB');
/** Zahl mit Komma oder Punkt. */
export const num = (v) => (current === 'de' ? String(v).replace('.', ',') : String(v));

const keys = new WeakMap(); // Teile eines Templates → Schlüssel; tr läuft beim Spielen bis zu 60-mal pro Sekunde
export function tr(text, ...values) {
  let key = text;
  if (typeof text !== 'string') {
    key = keys.get(text);
    if (key === undefined) keys.set(text, key = text.reduce((a, part, i) => `${a}{${i - 1}}${part}`));
  }
  return fill(current === 'de' ? key : EN[key] ?? key, values);
}
const fill = (text, values) => (values.length ? text.replace(/\{(\d+)\}/g, (_, i) => values[i]) : text);

export const marked = (x) => x;

// ---- Fertige Texte: Platzhalter im Schlüssel wieder finden ----

let patterns = null;
/** @param {string|Error} text  deutsche Meldung; Unbekanntes bleibt, wie es ist */
export function said(text) {
  const s = String(text?.message ?? text ?? '');
  if (current === 'de' || !s) return s;
  if (Object.hasOwn(EN, s)) return EN[s];
  patterns ??= Object.keys(EN).filter((k) => /\{\d+\}/.test(k) && /[a-zäöüß]{3}/i.test(k.replace(/\{\d+\}/g, '')))
    .sort((a, b) => b.length - a.length)
    .map((k) => ({ k, re: new RegExp(`^${k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d+\}/g, '([^]*?)')}$`), at: [...k.matchAll(/\{(\d+)\}/g)].map((m) => +m[1]) }));
  for (const { k, re, at } of patterns) {
    const m = re.exec(s);
    if (!m) continue;
    const values = [];
    at.forEach((n, i) => { values[n] = said(m[i + 1]); });
    return fill(EN[k], values);
  }
  return s;
}

// ---- Was im HTML steht ----

const ATTRS = ['title', 'aria-label', 'placeholder'];
/** Ein Absatz mit <b>, <a> oder <code> darin wird am Stück übersetzt, alles andere je Textstück. */
export const whole = (el) => el.localName === 'p' && el.children.length > 0 && [...el.children].every((c) => /^(b|a|code|small)$/.test(c.localName));
export const tidy = (s) => s.replace(/\s+/g, ' ').trim();
/** Ohne zwei Buchstaben am Stück (auch „r.H.“) gibt es nichts zu übersetzen. */
export const WORDS = /[a-zäöüß]\.?[a-zäöüß]/i;

let page = null; // { get, set, key, last }[]; von JavaScript Überschriebenes bleibt unberührt
function collect(root) {
  const out = [];
  const add = (raw, get, set) => { const key = tidy(raw); if (WORDS.test(key)) out.push({ get, set: (s) => set(raw.replace(raw.trim(), () => s)), key, last: raw }); };
  const visit = (node) => {
    if (node.nodeType === 3) { add(node.data, () => node.data, (s) => { node.data = s; }); return; }
    if (node.nodeType !== 1 || /^(script|style|svg)$/.test(node.localName)) return;
    for (const a of ATTRS) if (node.hasAttribute(a)) add(node.getAttribute(a), () => node.getAttribute(a), (s) => node.setAttribute(a, s));
    if (whole(node)) add(node.innerHTML, () => node.innerHTML, (s) => { node.innerHTML = s; });
    else node.childNodes.forEach(visit);
  };
  visit(root);
  return out;
}

/** Beim Start aufrufen, bevor etwas anderes in die Seite schreibt. */
export function translatePage() {
  page ??= collect(document.documentElement);
  document.documentElement.lang = current;
  for (const x of page) {
    if (x.get() !== x.last) continue;
    x.set(tr(x.key));
    x.last = x.get();
  }
}

const listeners = new Set();
export const onLang = (fn) => { listeners.add(fn); };
export function setLang(l) {
  if (l === current || !Object.hasOwn(LANGS, l)) return;
  current = l;
  try { localStorage.setItem(KEY, l); } catch { /* gilt dann nur bis zum Neuladen */ }
  translatePage();
  for (const fn of listeners) fn();
}
