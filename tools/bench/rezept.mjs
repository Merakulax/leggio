/**
 * Leggio-Hill-Climb – das „Rezept“: eine vollständige, als JSON beschriebene Einstellung der
 * Einlese-Kette (Erkennung → Konsens → Auto-Fixes → Verdacht → Schiedsrichter → KI-Korrektur).
 *
 * Der Operator (ein Sprachmodell) ändert nur das Rezept, nie den Code. Jeder Schalter, den er
 * ändern darf, steht mit erlaubten Werten im KATALOG; alles andere wird abgelehnt. So bleibt jede
 * Runde nachvollziehbar (Diff zweier Rezepte) und ungültige Vorschläge kosten nichts.
 *
 * Bewusst NICHT im Rezept: alles, was die Referenz kennt (B-orakel des Benchmarks leitet Schalter
 * aus der Referenz ab – das wäre im Hill-Climb ein Leck der Wahrheit in die Pipeline).
 */

import { createHash } from 'node:crypto';

/**
 * Startpunkt: Audiveris mit Werkseinstellungen, keine Korrektur (= Variante A des Benchmarks).
 * Modelle: Opus korrigiert die Takte, Sonnet macht die Arbeit mit vielen Token (Prüfung, Schiedsrichter).
 */
export const START_REZEPT = Object.freeze({
  erkennung: { schalter: 'werk', liste: [] },
  vorabscan: { modell: 'claude-haiku-5-5', effort: 'medium' },
  basis: 'audiveris',
  konsens: { modus: 'aus' },
  autofix: { pixelTonhoehe: false, maxProTakt: 1, nurOhneKopf: true },
  verdacht: { regel: true, pixel: true, homr: true, ki: 'aus' },
  validator: { modell: 'claude-sonnet-5-6' },
  schiedsrichter: { an: false, modell: 'claude-sonnet-5-6', effort: 'medium', promptZusatz: '' },
  korrektur: {
    an: false, modell: 'claude-opus-5-6', effort: 'medium', maxTakteProStueck: 30, minQuellen: 1,
    kontext: { homr: true, befunde: true, overlay: false, nachbarn: false },
    annahme: 'regel', nurSicher: false, promptZusatz: '',
  },
});

/** Effort der Pipeline-Schritte. „high“ fehlt bewusst: Die 5.6-Modelle sollen hier auf low oder medium laufen. */
export const EFFORTS = ['low', 'medium'];
/** Modelle für die Pipeline-Schritte (der Operator darf nur diese wählen; --modelle erweitert). */
export const PIPELINE_MODELLE = ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'];

/**
 * Was der Operator ändern darf. typ: enum | bool | int | text | liste.
 * kosten: grobe Einordnung für den Operator (wirkt sich auf die Kostenschätzung aus).
 */
export function katalog({ modelle = PIPELINE_MODELLE, schalter = [] } = {}) {
  return {
    'erkennung.schalter': { typ: 'enum', werte: ['werk', 'alle', 'vorabscan', 'liste'], kosten: 'Audiveris-Neulauf je Stück (Minuten), vorabscan zusätzlich ~1 Haiku-Anfrage je Stück',
      text: 'Audiveris-Erkennungsschalter: werk = Werkseinstellung; alle = Vorschlags-/Fingersatz-/Tremolo-Schalter immer an; vorabscan = Claude schaut vorab auf die Seiten und schaltet passend; liste = genau die Schalter in erkennung.liste' },
    'erkennung.liste': { typ: 'liste', werte: schalter, kosten: 'Audiveris-Neulauf', text: 'Nur bei erkennung.schalter = liste: diese Audiveris-Schalter einschalten' },
    'vorabscan.modell': { typ: 'enum', werte: modelle, kosten: '1 Anfrage je Stück', text: 'Modell für den Vorabscan' },
    'vorabscan.effort': { typ: 'enum', werte: EFFORTS, text: 'Effort des Vorabscans' },
    basis: { typ: 'enum', werte: ['audiveris', 'homr'], kosten: 'kostenlos', text: 'Welche Erkennung die Ausgangsfassung liefert' },
    'konsens.modus': { typ: 'enum', werte: ['aus', 'regel', 'regel+pixel', 'zweite-immer'], kosten: 'kostenlos',
      text: 'Takte, in denen Audiveris und homr sich widersprechen: aus; regel = die zweite Lesart nehmen, wenn nur sie die Taktlänge erfüllt; regel+pixel = zusätzlich, wenn sie bei gleicher Taktlänge weniger Pixel-Befunde hat; zweite-immer = bei jedem Widerspruch die zweite Lesart (zum Ausloten)' },
    'autofix.pixelTonhoehe': { typ: 'bool', kosten: 'kostenlos', text: 'Wo die Pixelprüfung meldet, dass der gedruckte Kopf eine Stufe daneben sitzt, die Tonhöhe verschieben (Vorzeichen laut Tonart)' },
    'autofix.maxProTakt': { typ: 'int', min: 1, max: 4, text: 'Pixel-Tonhöhenkorrektur nur in Takten mit höchstens so vielen solchen Befunden' },
    'autofix.nurOhneKopf': { typ: 'bool', text: 'Pixel-Tonhöhenkorrektur nur, wenn an der erkannten Tonhöhe praktisch kein Kopf zu sehen ist (sonst ist der Nachbar-Kopf oft ein Akkord- oder Nachbarton)' },
    'verdacht.regel': { typ: 'bool', kosten: 'kostenlos', text: 'Taktlängen-Prüfung markiert verdächtige Takte (für Schiedsrichter/Korrektur)' },
    'verdacht.pixel': { typ: 'bool', kosten: 'kostenlos', text: 'Pixelprüfung markiert verdächtige Takte' },
    'verdacht.homr': { typ: 'bool', kosten: 'kostenlos', text: 'Abweichung zur zweiten Erkennung (homr) markiert verdächtige Takte' },
    'verdacht.ki': { typ: 'enum', werte: ['aus', 'verdaechtig', 'alle'], kosten: '1 Anfrage je System (alle) bzw. je verdächtigem System', text: 'KI-Prüfung (Validator wie in der App) als zusätzliche Verdachtsquelle' },
    'validator.modell': { typ: 'enum', werte: modelle, text: 'Modell der KI-Prüfung' },
    'schiedsrichter.an': { typ: 'bool', kosten: '1 Anfrage je Widerspruchs-Takt', text: 'Wo Audiveris und homr sich (nach dem Konsens) noch widersprechen, entscheidet ein Vision-Modell am Takt-Ausschnitt; bei Urteil B wird homrs Takt übernommen' },
    'schiedsrichter.modell': { typ: 'enum', werte: modelle, text: 'Modell des Schiedsrichters' },
    'schiedsrichter.effort': { typ: 'enum', werte: EFFORTS, text: 'Effort des Schiedsrichters' },
    'schiedsrichter.promptZusatz': { typ: 'text', max: 1500, text: 'Zusätzliche Anweisungen an den Schiedsrichter (englisch, allgemein formulieren)' },
    'korrektur.an': { typ: 'bool', kosten: '1 Anfrage je verdächtigem Takt (bis maxTakteProStueck)', text: 'KI liest verdächtige Takte im Bild neu und schreibt ihre Lesart in die Partitur' },
    'korrektur.modell': { typ: 'enum', werte: modelle, text: 'Modell der Takt-Korrektur' },
    'korrektur.effort': { typ: 'enum', werte: EFFORTS, text: 'Effort der Takt-Korrektur' },
    'korrektur.maxTakteProStueck': { typ: 'int', min: 1, max: 400, text: 'Höchstens so viele Takte je Stück korrigieren (die mit den meisten Verdachtsquellen zuerst)' },
    'korrektur.minQuellen': { typ: 'int', min: 1, max: 4, text: 'Nur Takte korrigieren, die mindestens so viele Verdachtsquellen markieren' },
    'korrektur.kontext.homr': { typ: 'bool', text: 'homrs Lesart des Takts im Prompt mitgeben' },
    'korrektur.kontext.befunde': { typ: 'bool', text: 'Befunde der Prüfungen (Regel/Pixel/homr/KI) im Prompt mitgeben' },
    'korrektur.kontext.overlay': { typ: 'bool', kosten: '+1 Bild je Anfrage', text: 'Zweites Bild mit eingeblendeter aktueller Erkennung mitschicken' },
    'korrektur.kontext.nachbarn': { typ: 'bool', text: 'Lesart des vorigen und nächsten Takts als Kontext mitgeben' },
    'korrektur.annahme': { typ: 'enum', werte: ['immer', 'regel', 'regel+pixel'], kosten: 'kostenlos',
      text: 'Wann die neue Lesart übernommen wird: immer; regel = nur wenn der Takt danach die Taktlänge erfüllt; regel+pixel = zusätzlich nicht mehr Pixel-Befunde als vorher' },
    'korrektur.nurSicher': { typ: 'bool', text: 'Lesarten mit Sicherheit „niedrig“ verwerfen' },
    'korrektur.promptZusatz': { typ: 'text', max: 2000, text: 'Zusätzliche Anweisungen an die Takt-Korrektur (englisch, allgemein formulieren – keine Stück- oder Taktnamen)' },
  };
}

const clone = (o) => JSON.parse(JSON.stringify(o));

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }
  o[keys[keys.length - 1]] = value;
}

/** Ein Wert aus dem Operator (als JSON-Text oder schon geparst) gegen den Katalog prüfen. */
export function checkValue(spec, raw) {
  let v = raw;
  if (typeof raw === 'string' && spec.typ !== 'text' && spec.typ !== 'enum') {
    try { v = JSON.parse(raw); } catch { /* bleibt Text */ }
  }
  if (spec.typ === 'enum') {
    if (typeof v === 'string' && v.startsWith('"')) { try { v = JSON.parse(v); } catch { /* */ } }
    if (!spec.werte.includes(v)) throw new Error(`Wert ${JSON.stringify(v)} nicht erlaubt (erlaubt: ${spec.werte.join(', ')})`);
    return v;
  }
  if (spec.typ === 'bool') {
    if (v === 'true') v = true; if (v === 'false') v = false;
    if (typeof v !== 'boolean') throw new Error(`true/false erwartet, nicht ${JSON.stringify(raw)}`);
    return v;
  }
  if (spec.typ === 'int') {
    // nur Zahlen bzw. Ziffern-Text: Number(true) = 1 und Number([1]) = 1 sollen nicht durchrutschen
    if (!(typeof v === 'number' || (typeof v === 'string' && /^\s*-?\d+\s*$/.test(v)))) throw new Error(`ganze Zahl ${spec.min}–${spec.max} erwartet, nicht ${JSON.stringify(raw)}`);
    const n = Number(v);
    if (!Number.isInteger(n) || n < spec.min || n > spec.max) throw new Error(`ganze Zahl ${spec.min}–${spec.max} erwartet, nicht ${JSON.stringify(raw)}`);
    return n;
  }
  if (spec.typ === 'text') {
    const s = String(v ?? '');
    if (s.length > spec.max) throw new Error(`Text zu lang (${s.length} > ${spec.max} Zeichen)`);
    return s;
  }
  if (spec.typ === 'liste') {
    if (!Array.isArray(v)) throw new Error(`Liste erwartet, nicht ${JSON.stringify(raw)}`);
    const bad = v.filter((x) => !spec.werte.includes(x));
    if (bad.length) throw new Error(`unbekannt: ${bad.join(', ')} (erlaubt: ${spec.werte.join(', ')})`);
    return [...new Set(v)].sort();
  }
  throw new Error(`unbekannter Typ ${spec.typ}`);
}

/**
 * Änderungen [{pfad, wert}] auf ein Rezept anwenden – nur Pfade aus dem Katalog.
 * @returns {{rezept:object, fehler:string[], geaendert:Array<{pfad,alt,neu}>}}
 */
export function applyChanges(rezept, aenderungen, kat) {
  const out = clone(rezept);
  const fehler = [], geaendert = [];
  for (const a of aenderungen || []) {
    const spec = kat[a?.pfad];
    if (!spec) { fehler.push(`Pfad „${a?.pfad}“ ist nicht änderbar`); continue; }
    try {
      const neu = checkValue(spec, a.wert);
      const alt = getPath(out, a.pfad);
      if (JSON.stringify(alt) === JSON.stringify(neu)) continue;
      setPath(out, a.pfad, neu);
      geaendert.push({ pfad: a.pfad, alt, neu });
    } catch (e) { fehler.push(`${a.pfad}: ${e.message}`); }
  }
  return { rezept: out, fehler, geaendert };
}

/** Rezept mit Standardwerten auffüllen (ältere Zustände bleiben lesbar). */
export function normalize(rezept) {
  const base = clone(START_REZEPT);
  const merge = (a, b) => {
    for (const [k, v] of Object.entries(b || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object') merge(a[k], v);
      else a[k] = v && typeof v === 'object' ? clone(v) : v; // Arrays/Objekte nie mit dem Eingang (z. B. START_REZEPT) teilen
    }
    return a;
  };
  return merge(base, rezept);
}

/** Stabiler Hash (Schlüssel für Ergebnisse/Zwischenstände). */
export function hashOf(value, len = 12) {
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
  return createHash('sha256').update(JSON.stringify(canon(value))).digest('hex').slice(0, len);
}

/** Unterschiede zweier Rezepte als Zeilen „pfad: alt → neu“ (nur Katalog-Pfade). */
export function diffRezept(a, b, kat) {
  const out = [];
  for (const p of Object.keys(kat)) {
    const x = getPath(a, p), y = getPath(b, p);
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${p}: ${short(x)} → ${short(y)}`);
  }
  return out;
}
const short = (v) => { const s = JSON.stringify(v); return s && s.length > 60 ? `${s.slice(0, 57)}…"` : s; };

/** Welche teuren Schritte nutzt das Rezept? (für die Kostenschätzung) */
export function llmSchritte(r) {
  const s = [];
  if (r.erkennung.schalter === 'vorabscan') s.push({ schritt: 'vorabscan', modell: r.vorabscan.modell });
  if (r.verdacht.ki !== 'aus') s.push({ schritt: 'validator', modell: r.validator.modell, modus: r.verdacht.ki });
  if (r.schiedsrichter.an) s.push({ schritt: 'schiedsrichter', modell: r.schiedsrichter.modell });
  if (r.korrektur.an) s.push({ schritt: 'korrektur', modell: r.korrektur.modell });
  return s;
}
