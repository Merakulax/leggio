// Speicherung: Einstellungen und Annotationen (localStorage), Datei-Hash, Export/Import.

import { sha256Hex } from '../core/sha256.js';
import { normalizeSwing } from '../score/swing.js';
import { normalizeVoices } from '../score/voices.js';

const SETTINGS_KEY = 'leggio.settings.v1';
const ANNOT_PREFIX = 'leggio.annot.v1.';
// Schlüssel aus der Zeit vor der Umbenennung in Leggio (ehemals PSheetHero): werden weiter gelesen,
// damit nichts verloren geht, und beim nächsten erfolgreichen Speichern entfernt.
const LEGACY_SETTINGS_KEY = 'psheethero.settings.v1';
const LEGACY_ANNOT_PREFIX = 'psheethero.annot.v1.';

/**
 * Schreibt unter dem neuen Schlüssel und entfernt danach den Legacy-Schlüssel, damit alte
 * (evtl. inzwischen gelöschte) Daten nicht doppelt liegen bleiben oder beim Laden zurückkehren.
 * Ist der Speicher voll, wird zuerst der Legacy-Schlüssel freigegeben und einmal erneut geschrieben.
 */
function writeMigrating(key, legacyKey, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    if (localStorage.getItem(legacyKey) === null) throw e;
    localStorage.removeItem(legacyKey);
    localStorage.setItem(key, value);
  }
  localStorage.removeItem(legacyKey);
}

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'light',          // 'light' | 'dark' | 'sepia'
  paper: false,            // Papierkorn auf dem Blatt, Holz darunter
  fit: 'height',           // 'height' | 'width' | 'rows' (Takte in Zeilen neu umbrochen)
  spread: 'auto',          // 'auto' | 'single' | 'double' | 'triple'
  leadBeats: 2,
  sensitivity: 0.5,
  input: 'audio',          // 'audio' | 'midi'
  tabletMic: false,        // Tablet: selbst zuhören statt des Laptops
  cameraGesture: 'head',   // Blättern mit der Kamera: 'head' (Kopf drehen) | 'wink' (zwinkern); an ist sie nie von selbst
  cameraSensitivity: 0.5,
  audioDeviceId: '',
  audioDeviceLabel: '',    // Name des Mikrofons (findet es wieder, falls sich die ID ändert)
  midiInputId: '',
  simTempo: 1,             // Faktor auf das Partiturtempo
  simErrors: 0,            // 0..1 Anteil falscher Töne im Simulator
  simRhythm: 0,            // 0..1 Anteil Rhythmusfehler: zu früh, zu spät, zu kurz, zu lang, Stocken
  simPauses: false,        // Simulator macht ab und zu lange Pausen, wie beim Notenlesen
  simSound: true,          // Simulator hörbar abspielen
  simVolume: 0.6,
  tabletShelf: false,      // Tablet sieht die Titel im Regal und darf Stücke öffnen
  tabletSound: false,      // Ton aus dem Tablet, solange eines verbunden ist
  simDynamics: true,       // Simulator spielt laut und leise, Akzente, Staccato und Pedal
  simVoicing: false,       // … hebt die Oberstimme hervor, auch ohne Zeichen; aus, weil es nicht in den Noten steht (früher simLively, ab Werk an)
  simChords: 'held',       // … und zu Leadsheets eine Begleitung: 'off' | 'held' | 'beats' | 'broken', siehe score/backing.js
  simChordVolume: 0.6,     // wie laut, gemessen an der Melodie
  sound: 'grand',          // Klang beim Abspielen: 'grand' | 'epiano' | 'plain', siehe input/synth.js
  audioOutputId: '',       // Lautsprecher/Kopfhörer für den Simulator ('' = Standard)
  metroBpm: 80,            // freies Metronom: Schläge pro Minute
  metroBeats: 4,           // … Schläge je Takt, 1 = keiner betont
  metroSound: 'wood',      // … Klang: 'wood' | 'tick' | 'drum' | 'beep' | 'hihat', siehe input/metronome.js
  metroLoud: 'mid',        // … 'soft' | 'mid' | 'loud'
  xmlZoom: 1,
  pdfZoom: 1,              // Faktor auf die eingepasste PDF-Seite, Bildschirm quer
  pdfZoomTall: 1,          // dasselbe hochkant
  rowZoom: 1,              // Notengröße in der Zeilen-Ansicht (1 = wie „Seiten auf Höhe“)
  xmlMeasuresPerSystem: 0, // 0 = automatisch
  autoTurn: true,
  followMode: 'ueben',     // 'hier' | 'ueben' | 'frei': wie leicht die verfolgte Stelle springt
  practiceMode: 'ueben',   // 'ueben' | 'frei': wohin „Üben“ nach „Spielen“ zurückkehrt
  showHighlight: true,
  fingerDigit: '1',
  ink: null,               // zuletzt benutzter Stift { tool, color, pen, marker }
  penSeen: false,          // ein Eingabestift war schon da: Finger wischen dann, statt zu schreiben
  annotSize: 1,            // Größe neuer Fingersätze und Notizen
  chords: false,           // Akkordnamen zu den Noten zeigen
  chordPlace: 'under',     // 'over' | 'between' | 'under': wo sie stehen
  chordPlacePrinted: 'over', // dasselbe, wo der eigene Notensatz die Namen schon über den Noten trägt
  chordLook: 'band',       // 'name' | 'band' | 'tick'
  chordTint: false,        // je Grundton eine Farbe
  chordGerman: false,      // H und B statt B und B♭
  fingerDraws: false,      // trotzdem auch mit dem Finger schreiben
});

export function loadSettings() {
  try {
    const raw = (localStorage.getItem(SETTINGS_KEY) ?? localStorage.getItem(LEGACY_SETTINGS_KEY));
    if (!raw) return { ...DEFAULT_SETTINGS };
    const own = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    if (own.input === 'sim') own.input = 'audio'; // früher eine Eingabe, heute die Tasten „Vorspielen“ und „Probelauf“
    return own;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try { writeMigrating(SETTINGS_KEY, LEGACY_SETTINGS_KEY, JSON.stringify(settings)); } catch { /* voll/gesperrt */ }
}

/** SHA-256 der Dateibytes als Hex-String. */
export async function hashBytes(bytes) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Ohne secure context (Tablet über http://192.168.…) fehlt crypto.subtle – derselbe Hash, nur langsamer
  return sha256Hex(new Uint8Array(buf));
}

export function emptyAnnotationDoc(file) {
  return { version: 1, file: { name: file?.name || '', hash: file?.hash || '' }, pageMap: [], items: [] };
}

export function loadAnnotationDoc(hash, name = '') {
  if (!hash) return emptyAnnotationDoc({ name, hash });
  try {
    const raw = (localStorage.getItem(ANNOT_PREFIX + hash) ?? localStorage.getItem(LEGACY_ANNOT_PREFIX + hash));
    if (!raw) return emptyAnnotationDoc({ name, hash });
    return normalizeDoc(JSON.parse(raw), { name, hash });
  } catch {
    return emptyAnnotationDoc({ name, hash });
  }
}

/** Wie gespeichert, ohne ein leeres Dokument zu erfinden. @returns {object|null} */
export function storedAnnotationDoc(hash) {
  try {
    const raw = localStorage.getItem(ANNOT_PREFIX + hash) ?? localStorage.getItem(LEGACY_ANNOT_PREFIX + hash);
    return raw ? normalizeDoc(JSON.parse(raw)) : null;
  } catch { return null; }
}

/** Hashes aller Dateien, zu denen etwas gespeichert ist. */
export function annotatedHashes() {
  const out = new Set();
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i), prefix = [ANNOT_PREFIX, LEGACY_ANNOT_PREFIX].find((p) => k.startsWith(p));
    if (prefix) out.add(k.slice(prefix.length));
  }
  return [...out];
}

export function saveAnnotationDoc(doc) {
  if (!doc?.file?.hash) return;
  try { writeMigrating(ANNOT_PREFIX + doc.file.hash, LEGACY_ANNOT_PREFIX + doc.file.hash, JSON.stringify(doc)); } catch (e) {
    console.warn('Annotationen konnten nicht gespeichert werden', e);
  }
}

/** Alle Eintragungen zu einer Datei samt Seitenzuordnung und Tempo löschen. */
export function deleteAnnotationDoc(hash) {
  for (const prefix of [ANNOT_PREFIX, LEGACY_ANNOT_PREFIX]) localStorage.removeItem(prefix + hash);
}

/** Prüft/ergänzt ein geladenes Dokument (Import oder localStorage). */
export function normalizeDoc(doc, file) {
  if (!doc || typeof doc !== 'object') throw new Error('Keine gültige Annotationsdatei');
  const out = emptyAnnotationDoc(file || doc.file);
  if (Array.isArray(doc.pageMap)) {
    out.pageMap = doc.pageMap
      .filter((p) => p && Number.isFinite(+p.page) && Number.isFinite(+p.firstMeasureIndex))
      .map((p) => ({ page: +p.page, firstMeasureIndex: +p.firstMeasureIndex }));
  }
  if (doc.pageMapAuto) out.pageMapAuto = true;
  if (Array.isArray(doc.items)) {
    // Unbekannte Arten werden durchgereicht (neuere Version, andere Werkzeuge), nicht gelöscht.
    out.items = doc.items.filter((it) => it && typeof it.kind === 'string' && it.kind && it.anchor && it.id)
      .map((it) => {
        const item = { ...it, id: String(it.id), kind: it.kind, value: String(it.value ?? ''), anchor: { ...it.anchor } };
        if (it.end && typeof it.end === 'object') item.end = { ...it.end };
        return item;
      });
  }
  const t = normalizeTempo(doc.tempo);
  if (t) out.tempo = t;
  if (doc.skipRepeats === true) out.skipRepeats = true;
  if (doc.steadyTempo === true) out.steadyTempo = true;
  // Von Claude bestimmte Akkorde (src/ui/chords.js); welche noch gelten, zeigt die Kennung je Takt
  if (Array.isArray(doc.chords?.bars)) out.chords = doc.chords;
  // Beim Üben gezählt (src/ui/hardplaces.js): je notiertem Takt eine Ziffer je Mal
  if (Number.isInteger(doc.practice?.n) && doc.practice.bars && typeof doc.practice.bars === 'object') {
    const bars = Object.fromEntries(Object.entries(doc.practice.bars).filter(([m, v]) => +m >= 0 && +m < doc.practice.n && typeof v === 'string' && /^[0-7]{1,12}$/.test(v)));
    const names = Object.fromEntries(Object.entries(doc.practice.names || {}).filter(([m, v]) => bars[m] && typeof v === 'string' && v.length <= 12)); // gedruckte Taktnummern
    if (Object.keys(bars).length) out.practice = { n: doc.practice.n, bars, ...(Object.keys(names).length && { names }) };
  }
  // Aus einem Scan gelesene Wörter (src/ui/terms.js), je Seite; eine neue Fassung der Suche liest neu
  if (doc.words?.pages && typeof doc.words.pages === 'object') out.words = doc.words;
  const swing = normalizeSwing(doc.swing);
  if (swing) out.swing = swing;
  const voices = normalizeVoices(doc.voices);
  if (voices) out.voices = voices;
  // Takt-Layout (wo die Takte auf den Seiten stehen) – Inhalt prüft src/score/layout.js beim Benutzen
  if (doc.layout && typeof doc.layout === 'object' && Array.isArray(doc.layout.measures)) out.layout = doc.layout;
  return out;
}

/**
 * Stücktempo wie in MusicXML (<metronome>: beat-unit, beat-unit-dot, per-minute).
 * @returns {{bpm:number, beatUnit:string, dots:number}|null}
 */
export function normalizeTempo(t) {
  if (!t || typeof t !== 'object') return null;
  const bpm = Number(t.bpm);
  const units = ['whole', 'half', 'quarter', 'eighth', '16th'];
  if (!(bpm >= 10 && bpm <= 400) || !units.includes(t.beatUnit)) return null;
  return { bpm: Math.round(bpm * 10) / 10, beatUnit: t.beatUnit, dots: t.dots ? 1 : 0 };
}

export function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
