// Speicherung: Einstellungen und Annotationen (localStorage), Datei-Hash, Export/Import.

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
  fit: 'height',           // 'height' | 'width'
  spread: 'auto',          // 'auto' | 'single' | 'double'
  leadBeats: 2,
  sensitivity: 0.5,
  input: 'sim',            // 'audio' | 'midi' | 'sim'
  audioDeviceId: '',
  midiInputId: '',
  simTempo: 1,             // Faktor auf das Partiturtempo
  simErrors: 0,            // 0..1 Fehlerrate im Simulator
  simSound: true,          // Simulator hörbar abspielen
  simVolume: 0.6,
  audioOutputId: '',       // Lautsprecher/Kopfhörer für den Simulator ('' = Standard)
  xmlZoom: 1,
  pdfZoom: 1,              // Faktor auf die eingepasste PDF-Seite
  xmlMeasuresPerSystem: 0, // 0 = automatisch
  autoTurn: true,
  showHighlight: true,
  fingerDigit: '1',
});

export function loadSettings() {
  try {
    const raw = (localStorage.getItem(SETTINGS_KEY) ?? localStorage.getItem(LEGACY_SETTINGS_KEY));
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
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
  // Fallback (sollte auf localhost nicht nötig sein): FNV-1a 64 über die Bytes
  const u8 = new Uint8Array(buf);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < u8.length; i++) {
    h1 = Math.imul(h1 ^ u8[i], 16777619) >>> 0;
    h2 = Math.imul(h2 ^ u8[(u8.length - 1 - i)], 2246822519) >>> 0;
  }
  return 'fnv' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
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

export function saveAnnotationDoc(doc) {
  if (!doc?.file?.hash) return;
  try { writeMigrating(ANNOT_PREFIX + doc.file.hash, LEGACY_ANNOT_PREFIX + doc.file.hash, JSON.stringify(doc)); } catch (e) {
    console.warn('Annotationen konnten nicht gespeichert werden', e);
  }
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
    out.items = doc.items.filter((it) => it && (it.kind === 'finger' || it.kind === 'text') && it.anchor && it.id)
      .map((it) => ({ id: String(it.id), kind: it.kind, value: String(it.value ?? ''), anchor: { ...it.anchor } }));
  }
  return out;
}

export function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
