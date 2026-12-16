// Leggio – Verdrahtung der Oberfläche:
// Dateien laden → Ansicht (PDF | MusicXML) → NoteBus → ScoreFollower → PageTurner → Ansicht.

import {
  loadSettings, saveSettings, hashBytes, loadAnnotationDoc, saveAnnotationDoc,
  normalizeDoc, downloadJSON,
} from './annot/storage.js';
import { AnnotationManager } from './annot/annotations.js';
import { PdfView } from './view/pdfview.js';
import { XmlView } from './view/xmlview.js';

// ---------------------------------------------------------------------------
// Module der anderen Teile defensiv laden (fehlende Module legen die UI nicht lahm)

async function tryImport(path) {
  try { return await import(path); } catch (e) { console.warn(`Modul ${path} nicht verfügbar:`, e.message); return null; }
}
const [busMod, xmlMod, followMod, turnMod, simMod, audioMod, midiMod, writerMod, omrStore, synthMod, libMod] = await Promise.all([
  tryImport('./core/bus.js'),
  tryImport('./score/musicxml.js'),
  tryImport('./follow/follower.js'),
  tryImport('./turn/pageturner.js'),
  tryImport('./input/simulator.js'),
  tryImport('./input/audio.js'),
  tryImport('./input/midi.js'),
  tryImport('./score/writer.js'),   // MIDI-Datei → MusicXML
  tryImport('./omr/store.js'),      // eingelesene Noten (IndexedDB)
  tryImport('./input/synth.js'),    // Klang für den Simulator
  tryImport('./library.js'),        // Startseite: zuletzt geöffnet, Noten-Ordner
]);

/** Minimaler Ersatz-Bus, falls src/core/bus.js fehlt (gleiche Schnittstelle). */
class FallbackBus {
  constructor() { this.subs = new Set(); this.ch = new Map(); }
  emit(ev) { for (const f of this.subs) f(ev); }
  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  on(name, fn) { if (!this.ch.has(name)) this.ch.set(name, new Set()); this.ch.get(name).add(fn); return () => this.ch.get(name).delete(fn); }
  fire(name, payload) { for (const f of this.ch.get(name) || []) f(payload); }
}
const BusClass = busMod?.NoteBus || busMod?.default || FallbackBus;

// ---------------------------------------------------------------------------
// Zustand

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const body = document.body;
const stage = $('#stage');

const settings = loadSettings();
const S = {
  view: null,            // PdfView | XmlView
  kind: 'empty',         // 'empty' | 'pdf' | 'xml'
  score: null,           // Score-Modell (für Follower), falls MusicXML vorhanden
  xmlText: null,
  files: { pdf: null, xml: null },  // { name, hash }
  doc: null,             // Annotationsdokument (pageMap + items)
  bus: new BusClass(),
  follower: null,
  turner: null,
  turnerKey: '',
  input: null,           // aktive Eingabe { kind, stop() }
  listening: false,
  learn: false,
  state: null,           // letzter Follower-Zustand
  heardNote: false,
  pending: null,         // Lade-Token gegen Rennbedingungen
};
window.leggio = S; // für Fehlersuche in der Konsole

const annots = new AnnotationManager({
  getView: () => S.view,
  onChange: () => scheduleSave(),
});
annots.onDigit = (d) => setDigit(d);

// ---------------------------------------------------------------------------
// Hilfen

function toast(msg, { error = false, ms = 3200 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

let saveTimer = 0;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { if (S.doc) saveAnnotationDoc(S.doc); }, 300);
}
function persistSettings() { saveSettings(settings); }

const stem = (name) => (name || '').replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');

function measureLabel(mi) {
  const m = S.score?.measures?.[mi];
  return m ? String(m.number ?? mi + 1) : String(mi + 1);
}

// ---------------------------------------------------------------------------
// Dateien laden

async function readFileItem(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const name = file.name || 'Noten';
  const head = String.fromCharCode(...buf.subarray(0, 5));
  let kind = null;
  if (head.startsWith('%PDF') || /\.pdf$/i.test(name)) kind = 'pdf';
  else if (head.startsWith('MThd') || /\.midi?$/i.test(name)) kind = 'midi';
  else if (head.startsWith('PK') || /\.mxl$/i.test(name)) kind = 'mxl';
  else if (/\.(musicxml|xml)$/i.test(name) || head.startsWith('<')) kind = 'xml';
  else if (buf[0] === 0xef || buf[0] === 0xfe || buf[0] === 0xff) kind = 'xml';
  return { kind, name, bytes: buf };
}

async function openFiles(fileList, { attachXml = false, libPath = null } = {}) {
  const files = [...fileList];
  if (!files.length) return;
  let items;
  try { items = await Promise.all(files.map(readFileItem)); } catch (e) { toast(`Datei konnte nicht gelesen werden: ${e.message}`, { error: true }); return; }
  // MIDI-Dateien in (quantisierte) MusicXML umwandeln; danach wie MusicXML behandeln
  for (const it of items) {
    if (it.kind !== 'midi') continue;
    try {
      if (!writerMod?.midiToMusicXML) throw new Error('MIDI-Import nicht verfügbar');
      const xml = writerMod.midiToMusicXML(it.bytes, { title: it.name.replace(/\.[^.]+$/, '') });
      it.bytes = new TextEncoder().encode(xml);
      it.kind = 'xml';
      toast(`MIDI „${it.name}“ umgewandelt – Notenwerte sind aus den Zeiten geschätzt.`, { ms: 4500 });
    } catch (e) {
      toast(`MIDI konnte nicht gelesen werden: ${e.message}`, { error: true });
      it.kind = 'failed'; // eigene Meldung kam schon, nicht zusätzlich „Unbekanntes Format“
    }
  }
  if (libPath && items[0]) items[0].libPath = libPath; // erste Datei stammt aus dem Noten-Ordner
  const unknown = items.filter((i) => !i.kind);
  if (unknown.length) toast(`Unbekanntes Format: ${unknown.map((u) => u.name).join(', ')}`, { error: true });
  const pdf = items.find((i) => i.kind === 'pdf');
  const xml = items.find((i) => i.kind === 'xml' || i.kind === 'mxl');
  if (pdf && xml) return loadScore({ pdf, xml });
  if (pdf) {
    // PDF allein: mit geladener Partitur verbinden, wenn sie offenbar zum selben Stück gehört
    if (S.score && stem(pdf.name) && stem(pdf.name) === stem(S.files.xml?.name)) {
      return loadScore({ pdf, xmlKeep: true });
    }
    return loadScore({ pdf });
  }
  if (xml) {
    if (S.kind === 'pdf' && (attachXml || !S.score)) return attachScoreToPdf(xml);
    return loadScore({ xml });
  }
}

async function xmlTextFrom(item) {
  if (item.kind === 'mxl') {
    if (!xmlMod?.extractMxl) throw new Error('MXL wird nicht unterstützt (musicxml.js fehlt)');
    return xmlMod.extractMxl(item.bytes);
  }
  // UTF-16 mit BOM berücksichtigen
  const b = item.bytes;
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  return new TextDecoder('utf-8').decode(b);
}

function parseScore(text, name) {
  if (!xmlMod?.parseMusicXML) return null;
  try {
    const sc = xmlMod.parseMusicXML(text);
    if (!sc.title && name) sc.title = name.replace(/\.[^.]+$/, '');
    if (!sc.measures?.length || !sc.performance?.length) { toast('Die Partitur enthält keine spielbaren Noten.', { error: true }); }
    return sc;
  } catch (e) {
    console.warn(e);
    toast(`MusicXML konnte nicht ausgewertet werden: ${e.message}`, { error: true });
    return null;
  }
}

/**
 * @param {{pdf?, xml?, xmlKeep?, pageMapDefault?}} p  Dateien als {name, bytes, kind}
 */
async function loadScore({ pdf, xml, xmlKeep = false, pageMapDefault = null }) {
  const token = (S.pending = {});
  body.classList.add('loading');
  stopListening();
  setLearn(false);
  try {
    let score = xmlKeep ? S.score : null, xmlText = xmlKeep ? S.xmlText : null, xmlFile = xmlKeep ? S.files.xml : null;
    if (xml) {
      xmlText = await xmlTextFrom(xml);
      score = parseScore(xmlText, xml.name);
      xmlFile = { name: xml.name, hash: await hashBytes(xml.bytes) };
    }
    const pdfFile = pdf ? { name: pdf.name, hash: await hashBytes(pdf.bytes) } : null;
    const libPath = (pdf || xml)?.libPath || null;
    if (pdfFile || xml) libMod?.rememberRecent({ name: (pdf || xml).name, hash: pdfFile?.hash, libPath: libPath || undefined, kind: pdf ? 'pdf' : 'xml' });
    if (token !== S.pending) return;

    destroyView();
    S.score = score; S.xmlText = xmlText;
    S.files = { pdf: pdfFile, xml: xmlFile };
    S.state = null; S.heardNote = false;

    if (pdf) {
      const view = new PdfView(stage, { onRendered: onViewRendered, onPageChange: onPageChanged });
      view.setLayout({ fit: settings.fit, spread: settings.spread, zoom: settings.pdfZoom || 1 });
      S.view = view; S.kind = 'pdf';
      body.dataset.view = 'pdf';
      await view.load(pdf.bytes);
      if (token !== S.pending) return;
      S.doc = loadAnnotationDoc(pdfFile.hash, pdfFile.name);
      // In der Werkstatt erkannte und geprüfte Noten zu genau dieser PDF? Dann gleich verbinden.
      if (!score && omrStore?.getEntry) {
        const saved = await omrStore.getEntry(pdfFile.hash).catch(() => null);
        if (token !== S.pending) return;
        if (saved?.xml) {
          const sc = parseScore(saved.xml, saved.name);
          if (sc) {
            score = sc; xmlText = saved.xml;
            xmlFile = { name: `${saved.name.replace(/\.[^.]+$/, '')} (eingelesen).musicxml`, hash: 'werkstatt:' + pdfFile.hash };
            S.score = score; S.xmlText = xmlText; S.files.xml = xmlFile;
            // Nur eine automatisch erzeugte Seitenzuordnung ersetzen – eine von Hand gesetzte oder gelernte bleibt.
            if (validPageMap(saved.pageMap, view.pageCount) && (S.doc.pageMapAuto === true || !validPageMap(S.doc.pageMap, view.pageCount))) {
              S.doc.pageMap = saved.pageMap.map((p) => ({ ...p }));
              S.doc.pageMapAuto = false;
            }
            const open = saved.review?.open || 0;
            toast(`Eingelesene Noten verbunden${open ? ` (${open} Stellen noch ungeprüft)` : ''}.`, { ms: 4500 });
          }
        }
      }
      if (!validPageMap(S.doc.pageMap, view.pageCount)) {
        S.doc.pageMap = validPageMap(pageMapDefault, view.pageCount) ? pageMapDefault : evenPageMap(view.pageCount);
        S.doc.pageMapAuto = !validPageMap(pageMapDefault, view.pageCount);
      }
    } else {
      const view = new XmlView(stage, { onRendered: onViewRendered, onPageChange: onPageChanged, onLayout: onXmlLayout });
      view.setTaktZoom({ zoom: settings.xmlZoom, measuresPerSystem: settings.xmlMeasuresPerSystem });
      S.view = view; S.kind = 'xml';
      body.dataset.view = 'xml';
      S.doc = loadAnnotationDoc(xmlFile.hash, xmlFile.name);
      await view.load(xmlText, xml?.name?.replace(/\.[^.]+$/, ''));
      if (token !== S.pending) return;
    }
    annots.setDoc(S.doc);
    setupFollower();
    updateTitle();
    updatePageIndicator();
    renderPageMapTable();
    if (S.kind === 'pdf' && !S.score) toast('PDF geladen. Für automatisches Blättern die passende MusicXML-Datei dazuladen (Menü).', { ms: 5000 });
  } catch (e) {
    console.error(e);
    toast(`Laden fehlgeschlagen: ${e.message}`, { error: true, ms: 6000 });
    if (!S.view) showEmpty();
  } finally {
    if (token === S.pending) body.classList.remove('loading');
  }
}

async function attachScoreToPdf(xml) {
  try {
    const text = await xmlTextFrom(xml);
    const score = parseScore(text, xml.name);
    if (!score) return;
    S.score = score; S.xmlText = text;
    S.files.xml = { name: xml.name, hash: await hashBytes(xml.bytes) };
    if (S.doc?.pageMapAuto || !validPageMap(S.doc.pageMap, S.view.pageCount)) {
      S.doc.pageMap = evenPageMap(S.view.pageCount);
      S.doc.pageMapAuto = true;
    }
    setupFollower();
    updateTitle();
    renderPageMapTable();
    toast(`Partitur „${score.title || xml.name}“ verbunden – PDF-Modus mit Partitur.`);
  } catch (e) {
    toast(`MusicXML konnte nicht geladen werden: ${e.message}`, { error: true });
  }
}

async function fetchItem(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const name = decodeURIComponent(url.split('/').pop());
  return readFileItem(new File([bytes], name));
}

const DEMO = { xml: 'samples/demo-minuet.musicxml', pdf: 'samples/demo-minuet.pdf', pagemap: 'samples/demo-minuet.pagemap.json' };

async function loadDemo(withPdf = false) {
  try {
    const xml = await fetchItem(DEMO.xml);
    if (!withPdf) return loadScore({ xml });
    const pdf = await fetchItem(DEMO.pdf);
    let pm = null;
    try { const r = await fetch(DEMO.pagemap); if (r.ok) { const j = await r.json(); pm = Array.isArray(j) ? j : j.pageMap; } } catch { /* optional */ }
    return loadScore({ pdf, xml, pageMapDefault: pm });
  } catch (e) {
    toast(`Demo konnte nicht geladen werden (${e.message}). Bitte über tools/serve.mjs starten.`, { error: true, ms: 6000 });
  }
}

function destroyView() {
  if (S.view) { S.view.destroy(); S.view = null; }
  stage.textContent = '';
}

function showEmpty() {
  stopListening();
  destroyView();
  S.kind = 'empty'; S.score = null; S.doc = null; S.follower = null; S.turner = null;
  body.dataset.view = 'empty';
  annots.setDoc(null);
  setTool('none');
  refreshLibrary();
}

// Startseite: zuletzt geöffnet + Noten-Ordner
async function openLibraryFile(f) {
  try {
    const files = [await libMod.fetchLibraryFile(f.path)];
    if (f.score) files.push(await libMod.fetchLibraryFile(f.score));
    await openFiles(files, { libPath: f.path });
  } catch (e) { toast(`Konnte „${f.name}“ nicht öffnen: ${e.message}`, { error: true }); }
}
async function openStoredScore(hash) {
  const e = await omrStore?.getEntry(hash).catch(() => null);
  if (!e?.pdf) { toast('Eingelesene Noten nicht gefunden.', { error: true }); return; }
  await loadScore({ pdf: { kind: 'pdf', name: e.name, bytes: new Uint8Array(await e.pdf.arrayBuffer()) } });
}
function refreshLibrary() {
  if (!libMod || S.kind !== 'empty') return;
  libMod.renderLibrary($('#library'), { openLib: openLibraryFile, openStored: openStoredScore, listStored: omrStore?.listEntries, toast }).catch((e) => console.warn(e));
}

function updateTitle() {
  const t = S.score?.title || (S.files.pdf || S.files.xml)?.name?.replace(/\.[^.]+$/, '') || '–';
  $('#pieceTitle').textContent = t;
  document.title = `${t} – Leggio`;
  let mode = '';
  if (S.kind === 'pdf') mode = S.score ? 'PDF-Modus mit Partitur' : 'PDF-Modus (ohne Partitur)';
  else if (S.kind === 'xml') mode = 'MusicXML-Modus';
  $('#pieceMode').textContent = mode;
  $('#btnListen').disabled = !S.score || !S.follower;
  $('#btnListen').title = S.score ? 'Zuhören starten/stoppen (Enter)' : 'Für das Mitverfolgen wird eine MusicXML-Partitur benötigt';
}

// ---------------------------------------------------------------------------
// Seitenzuordnung (PDF)

function validPageMap(pm, pageCount) {
  return Array.isArray(pm) && pm.length === pageCount && pm.every((p, i) => p.page === i + 1 && Number.isFinite(p.firstMeasureIndex));
}

function evenPageMap(pageCount) {
  const M = S.score?.measures?.length || pageCount;
  return Array.from({ length: pageCount }, (_, i) => ({ page: i + 1, firstMeasureIndex: Math.round((i * M) / pageCount) }));
}

/** Seitenzuordnung für den PageTurner (1-basierte Seiten). */
function turnerPageMap() {
  if (!S.view) return [];
  if (S.kind === 'xml') return S.view.pageMap();
  return S.doc?.pageMap || [];
}

function renderPageMapTable() {
  const tb = $('#pmBody');
  tb.textContent = '';
  if (S.kind !== 'pdf' || !S.doc) return;
  $('#pmNoScore').hidden = !!S.score;
  const visible = new Set(S.view.visiblePages());
  for (const entry of S.doc.pageMap) {
    const tr = document.createElement('tr');
    if (visible.has(entry.page)) tr.className = 'current';
    const td1 = document.createElement('td');
    const go = document.createElement('button');
    go.className = 'btn'; go.textContent = `Seite ${entry.page}`; go.title = 'Seite anzeigen';
    go.onclick = () => manualShow(entry.page);
    td1.appendChild(go);
    const td2 = document.createElement('td');
    const inp = document.createElement('input');
    inp.type = 'text'; inp.inputMode = 'numeric';
    inp.value = measureLabel(entry.firstMeasureIndex);
    inp.disabled = !S.score || entry.page === 1;
    inp.onchange = () => {
      const mi = findMeasureByNumber(inp.value.trim());
      if (mi == null) { toast(`Takt „${inp.value}“ nicht gefunden`, { error: true }); inp.value = measureLabel(entry.firstMeasureIndex); return; }
      entry.firstMeasureIndex = mi;
      S.doc.pageMapAuto = false;
      pageMapChanged();
    };
    td2.appendChild(inp);
    tr.append(td1, td2);
    tb.appendChild(tr);
  }
}

function pageMapChanged() {
  // monoton halten
  const pm = S.doc.pageMap;
  for (let i = 1; i < pm.length; i++) if (pm[i].firstMeasureIndex < pm[i - 1].firstMeasureIndex) pm[i].firstMeasureIndex = pm[i - 1].firstMeasureIndex;
  scheduleSave();
  rebuildTurner(true);
  renderPageMapTable();
}

function findMeasureByNumber(txt) {
  if (!S.score || !txt) return null;
  const ms = S.score.measures;
  let i = ms.findIndex((m) => String(m.number) === txt);
  if (i < 0 && /^\d+$/.test(txt)) {
    const n = +txt;
    i = ms.findIndex((m) => parseInt(m.number, 10) === n);
    if (i < 0 && n >= 1 && n <= ms.length) i = n - 1;
  }
  return i >= 0 ? i : null;
}

function setLearn(on) {
  S.learn = on && S.kind === 'pdf' && !!S.score;
  $('#btnPmLearn').classList.toggle('active', S.learn);
  $('#pmLearnHint').hidden = !S.learn;
  $('#learnBadge').hidden = !S.learn;
}

/** Lernmodus: beim manuellen Weiterblättern den Anfang der nächsten Seite aufzeichnen. */
function learnOnTurn(fromPages) {
  if (!S.learn || !S.listening || !S.state || !S.heardNote) return;
  const nextPage = fromPages[fromPages.length - 1] + 1;
  const entry = S.doc.pageMap.find((p) => p.page === nextPage);
  if (!entry) return;
  const mi = Math.min((S.score.measures.length - 1), (S.state.measureIndex ?? 0) + 1);
  entry.firstMeasureIndex = mi;
  S.doc.pageMapAuto = false;
  // folgende Seiten dürfen nicht davor liegen
  for (const p of S.doc.pageMap) if (p.page > nextPage && p.firstMeasureIndex < mi) p.firstMeasureIndex = mi;
  pageMapChanged();
  toast(`Seite ${nextPage} beginnt bei Takt ${measureLabel(mi)}`, { ms: 1800 });
}

// ---------------------------------------------------------------------------
// Follower & PageTurner

function setupFollower() {
  S.follower = null; S.turner = null; S.turnerKey = '';
  if (!S.score) { updateTitle(); updateStatus(); return; }
  const FollowerClass = followMod?.ScoreFollower || followMod?.default;
  if (!FollowerClass) { toast('Mitverfolgen nicht verfügbar (follower.js fehlt).', { error: true }); updateTitle(); return; }
  try {
    S.follower = new FollowerClass(S.score);
    S.follower.onPosition?.((st) => onFollowerState(st));
  } catch (e) {
    console.error(e);
    S.follower = null;
    toast(`Mitverfolgen konnte nicht gestartet werden: ${e.message}`, { error: true });
  }
  rebuildTurner(true);
  updateTitle();
  updateStatus();
}

function rebuildTurner(force = false) {
  if (!S.score || !S.view) { S.turner = null; return; }
  const pm = turnerPageMap();
  const spread = S.view.isDouble ? 2 : 1;
  const key = JSON.stringify([pm, settings.leadBeats, spread]);
  if (!force && key === S.turnerKey && S.turner) return;
  S.turnerKey = key;
  const TurnerClass = turnMod?.PageTurner || turnMod?.default;
  if (!TurnerClass || !pm.length) { S.turner = null; return; }
  try {
    S.turner = new TurnerClass(S.score, pm, {
      leadBeats: settings.leadBeats, minConfidence: 0.6, spread, currentPage: S.view.visiblePages()[0] || 1,
    });
  } catch (e) {
    console.error(e);
    S.turner = null;
  }
}

/** Manuelles Blättern dem PageTurner melden (Sperrzeit für automatisches Blättern). */
function notifyTurnerManual(page) {
  const t = S.turner;
  if (!t) return;
  const now = S.state?.timeMs > 0 ? Math.max(S.state.timeMs, performance.now()) : performance.now();
  try { (t.notifyManualTurn || t.manualTurn)?.call(t, page, now); } catch (e) { console.warn(e); }
}

function onFollowerState(st) {
  if (!st) return;
  S.state = { ...st };
  // Automatisch umblättern
  if (S.turner && settings.autoTurn && S.listening && !S.learn) {
    let r = null;
    try { r = S.turner.update(S.state); } catch (e) { console.warn(e); }
    if (r && r.page && !S.view.visiblePages().includes(r.page)) S.view.showPage(r.page);
  }
  // Hinweis an die Audioerkennung (informierte Transkription), nur bei neuer Position
  if (S.input?.kind === 'audio' && st.perfIndex !== S.expectedFor) {
    S.expectedFor = st.perfIndex;
    if (S.follower.expectedPitches) {
      try {
        const pitches = S.follower.expectedPitches(2);
        if (S.bus.fire) S.bus.fire('expected', pitches); // audio.js hört auf 'expected'
        else S.input.obj?.setExpected?.(pitches);
      } catch (e) { console.warn(e); }
    }
  }
  scheduleStatus();
}

let statusRaf = 0;
function scheduleStatus() {
  if (statusRaf) return;
  statusRaf = requestAnimationFrame(() => { statusRaf = 0; updateStatus(); });
}

/** Schlag innerhalb des Takts aus dem Follower-Zustand (stetig, falls perfBeat mitläuft). */
function beatInMeasure(st) {
  const sc = S.score;
  if (!sc || st.perfIndex == null) return null;
  const pe = sc.performance[st.perfIndex];
  if (!pe) return null;
  const ev = eventById(pe.eventId);
  if (!ev) return null;
  const startPerf = pe.perfBeat - ev.beatInMeasure;
  const m = sc.measures[pe.measureIndex];
  const b = (st.perfBeat ?? pe.perfBeat) - startPerf;
  return Math.max(0, Math.min(m?.beats ?? b, b));
}
let evIndex = null, evIndexScore = null;
function eventById(id) {
  if (evIndexScore !== S.score) { evIndex = new Map(S.score.events.map((e) => [e.id, e])); evIndexScore = S.score; }
  return evIndex.get(id);
}

function followState(st) {
  if (!S.listening && !st) return 'idle';
  if (!st || !S.heardNote) return S.listening ? 'wait' : 'idle';
  if (st.lost) return 'lost';
  if ((st.confidence ?? 0) < 0.6) return 'unsure';
  return 'follow';
}
const STATE_TEXT = { idle: 'bereit', wait: 'wartet …', follow: 'folgt', unsure: 'unsicher', lost: 'verloren' };

function updateStatus() {
  syncSimTempo();
  const st = S.state;
  const fs = followState(st);
  const chip = $('#stateChip');
  chip.dataset.state = fs; chip.textContent = STATE_TEXT[fs];
  const mini = $('#miniStatus'); mini.dataset.state = fs;
  const inp = $('#inpMeasure');
  const mtxt = st && st.measureIndex != null ? measureLabel(st.measureIndex) : '–';
  if (document.activeElement !== inp) inp.value = mtxt;
  $('#statConf').textContent = st && S.heardNote ? `${Math.round((st.confidence ?? 0) * 100)} %` : '–';
  $('#statTempo').textContent = st?.tempoBpm ? `${Math.round(st.tempoBpm)}` : (S.score?.tempoBpm ? `${Math.round(S.score.tempoBpm)}` : '–');
  $('#miniText').textContent = `Takt ${mtxt} · ${STATE_TEXT[fs]}`;
  // Markierung (nur MusicXML-Modus kennt Taktpositionen)
  if (S.view && st && S.heardNote && settings.showHighlight) {
    if (S.kind === 'xml') {
      S.view.setHighlight({ measureIndex: st.measureIndex, beat: beatInMeasure(st), uncertain: fs !== 'follow' });
    } else {
      S.view.setHighlight({ page: pdfPageOfMeasure(st.measureIndex) });
    }
  } else S.view?.setHighlight(null);
}

function pdfPageOfMeasure(mi) {
  const pm = S.doc?.pageMap || [];
  let p = 1;
  for (const e of pm) if (e.firstMeasureIndex <= mi) p = e.page;
  return p;
}

// ---------------------------------------------------------------------------
// Eingaben: Mikrofon, MIDI, Simulator

let tickTimer = 0;
let unsubNotes = null;
let unsubLevel = null;

let starting = false; // verhindert zwei Eingaben bei schnellem Doppelklick
async function startListening() {
  if (S.listening || starting || !S.follower) return;
  const kind = settings.input;
  S.heardNote = false;
  S.expectedFor = -1;
  starting = true;
  try {
    S.input = await createInput(kind);
  } catch (e) {
    console.warn('Eingabe konnte nicht gestartet werden:', e?.message || e);
    toast(inputErrorText(kind, e), { error: true, ms: 6000 });
    return;
  } finally {
    starting = false;
  }
  S.listening = true;
  body.classList.add('listening');
  $('#btnListen .label').textContent = 'Stopp';
  unsubNotes = S.bus.subscribe((ev) => {
    if (ev.type === 'on') {
      if (!S.heardNote) { S.heardNote = true; }
      if (S.input?.kind !== 'audio') pulseMeter(ev.velocity / 127);
    }
    try { S.follower.onNote(ev); } catch (e) { console.warn(e); }
  });
  const offs = [];
  if (S.bus.on) {
    offs.push(S.bus.on('level', (v) => setMeter(typeof v === 'number' ? v : (v?.meter ?? v?.level ?? 0))));
    offs.push(S.bus.on('audio-ended', () => { toast('Das Mikrofon wurde getrennt.', { error: true }); stopListening(); }));
    offs.push(S.bus.on('midi-devices', (list) => refreshDevices(list)));
  }
  unsubLevel = () => offs.forEach((f) => typeof f === 'function' && f());
  tickTimer = setInterval(() => {
    try { S.follower.tick?.(performance.now()); } catch (e) { console.warn(e); }
    if (S.input?.kind !== 'audio') decayMeter();
  }, 50);
  armAutoHide();
  updateStatus();
}

function inputErrorText(kind, e) {
  if (kind === 'audio') {
    if (e?.name === 'NotAllowedError') return 'Kein Zugriff auf das Mikrofon. Bitte im Browser erlauben (Schloss-Symbol in der Adresszeile).';
    if (e?.name === 'NotFoundError') return 'Kein Mikrofon gefunden.';
    return `Mikrofon konnte nicht gestartet werden: ${e?.message || e}`;
  }
  if (kind === 'midi') return `MIDI nicht verfügbar: ${e?.message || e}`;
  return `Eingabe konnte nicht gestartet werden: ${e?.message || e}`;
}

function stopListening() {
  if (!S.listening) return;
  S.listening = false;
  clearInterval(tickTimer);
  unsubNotes?.(); unsubNotes = null;
  unsubLevel?.(); unsubLevel = null;
  try { S.input?.stop(); } catch (e) { console.warn(e); }
  S.input = null;
  body.classList.remove('listening');
  $('#btnListen .label').textContent = 'Zuhören';
  showChrome();
  setMeter(0);
  updateStatus();
}

function toggleListening() { if (S.listening) stopListening(); else startListening(); }

/** Erzeugt die gewählte Eingabe; gibt { kind, stop() } zurück. */
async function createInput(kind) {
  const bus = S.bus;
  if (kind === 'sim') {
    const Sim = simMod?.ScoreSimulator;
    if (!Sim) throw new Error('Simulator nicht verfügbar');
    const err = settings.simErrors || 0;
    const startPerfIndex = S.state?.perfIndex ?? 0;
    // Klang: muss in der Klick-Geste gestartet werden, sonst bleibt Chrome stumm
    // Klang immer verbinden; ob er erklingt, entscheidet der Ton-Knopf (ohne Neustart des Simulators)
    let unsubSound = null;
    if (synthMod) {
      try {
        if (settings.simSound) await synthMod.resumeSynth();
        synthMod.setVolume(settings.simVolume);
        if (settings.audioOutputId) await synthMod.setOutput(settings.audioOutputId).catch(() => {});
        unsubSound = bus.subscribe((ev) => {
          if (ev.type === 'on') { if (settings.simSound) synthMod.noteOn(ev.pitch, ev.velocity); }
          else if (ev.type === 'off') synthMod.noteOff(ev.pitch);
        });
      } catch (e) { toast(`Kein Ton: ${e.message}`, { error: true }); }
    }
    const sim = new Sim(S.score, bus, {
      tempoBpm: (S.score.tempoBpm || 100) * settings.simTempo,
      wrongNoteRate: err, dropRate: err / 2, extraNoteRate: err / 2,
      tempoDrift: 0.01, startPerfIndex: startPerfIndex > 0 ? startPerfIndex : 0,
      seed: (Date.now() & 0xffff) + 1,
      onEnd: () => setTimeout(() => { if (S.input?.sim === sim) { stopListening(); toast('Simulator: Ende des Stücks'); } }, 1500),
    });
    sim.start();
    appliedSimTempo = settings.simTempo;
    return { kind, sim, stop: () => { sim.stop(); unsubSound?.(); synthMod?.allOff(); } };
  }
  if (kind === 'audio') {
    const start = audioMod?.startMicrophone || audioMod?.startAudio;
    if (!start) throw new Error('Audioeingabe (audio.js) nicht verfügbar');
    const h = await start(bus, { deviceId: settings.audioDeviceId || undefined, sensitivity: settings.sensitivity });
    refreshDevices();
    if (h?.deviceLabel) toast(`Mikrofon: ${h.deviceLabel}`, { ms: 2000 });
    return { kind, obj: h, stop: () => h?.stop?.() };
  }
  if (kind === 'midi') {
    if (!midiMod?.startMidi) throw new Error('MIDI-Eingabe (midi.js) nicht verfügbar');
    const h = await midiMod.startMidi(bus, { inputId: settings.midiInputId || null });
    const n = h?.inputs?.length ?? 0;
    toast(n ? `MIDI: ${h.inputs.map((i) => i.name).join(', ')}` : 'Kein MIDI-Gerät gefunden – bitte anschließen.', { ms: 3000, error: !n });
    refreshDevices(h?.inputs);
    return { kind, obj: h, stop: () => h?.stop?.() };
  }
  throw new Error(`Unbekannte Eingabe ${kind}`);
}

// Pegelanzeige
const meterFill = $('#meterFill');
let meterValue = 0;
function setMeter(v) {
  meterValue = Math.max(0, Math.min(1, v || 0));
  meterFill.style.transform = `scaleX(${meterValue.toFixed(3)})`;
}
function pulseMeter(v) { setMeter(Math.max(meterValue, 0.35 + 0.65 * v)); }
function decayMeter() { if (meterValue > 0) setMeter(meterValue * 0.8 - 0.01); }

async function refreshDevices(midiList) {
  const sel = $('#selDevice');
  const kind = settings.input;
  sel.hidden = kind === 'sim';
  $('#simCtl').hidden = kind !== 'sim';
  if (kind === 'sim') { sel.textContent = ''; return; }
  const opts = [];
  if (kind === 'audio') {
    let devs = [];
    try { devs = audioMod?.listAudioInputs ? await audioMod.listAudioInputs() : []; } catch { /* egal */ }
    opts.push(['', 'Standard-Mikrofon']);
    for (const d of devs) if (d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications') opts.push([d.deviceId, d.label]);
  } else if (kind === 'midi') {
    let inputs = midiList || S.input?.obj?.inputs || null;
    // Freigabe nur auf Nutzeraktion anfragen (nicht beim Seitenstart)
    if (!inputs && refreshDevices.userAction && midiMod?.listMidiInputs) {
      try { inputs = await midiMod.listMidiInputs(); } catch { inputs = null; }
    }
    opts.push(['', 'Alle MIDI-Eingänge']);
    for (const i of inputs || []) opts.push([i.id, i.name || i.id]);
  }
  if (settings.input !== kind) return; // inzwischen umgeschaltet
  sel.textContent = '';
  for (const [v, t] of opts) sel.appendChild(new Option(t, v));
  const want = kind === 'audio' ? settings.audioDeviceId : settings.midiInputId;
  sel.value = opts.some(([v]) => v === want) ? want : '';
}

// ---------------------------------------------------------------------------
// Blättern

function manualTurn(dir) {
  if (!S.view) return;
  // Bei "Breite einpassen" zuerst innerhalb der Seite scrollen
  if (S.kind === 'pdf' && settings.fit === 'width') {
    const sc = S.view.stage;
    const step = sc.clientHeight * 0.85;
    if (dir > 0 && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 4) { sc.scrollBy({ top: step, behavior: 'smooth' }); return; }
    if (dir < 0 && sc.scrollTop > 4) { sc.scrollBy({ top: -step, behavior: 'smooth' }); return; }
  }
  const from = S.view.visiblePages();
  const ok = dir > 0 ? S.view.next() : S.view.prev();
  if (ok) {
    notifyTurnerManual(S.view.visiblePages()[0]);
    if (dir > 0) learnOnTurn(from);
  }
}

function manualShow(page) {
  if (S.view?.showPage(page)) notifyTurnerManual(page);
}

function onPageChanged() {
  updatePageIndicator();
  renderPageMapTableHighlight();
}

function onViewRendered() {
  annots.render();
  rebuildTurner();
  updateStatus();
}

function onXmlLayout() {
  rebuildTurner();
  updatePageIndicator();
}

function updatePageIndicator() {
  if (!S.view) { $('#pageInd').textContent = '–'; return; }
  const v = S.view.visiblePages();
  const n = S.view.pageCount;
  $('#pageInd').textContent = v.length > 1 ? `${v[0]}–${v[v.length - 1]} / ${n}` : `${v[0]} / ${n}`;
  $('#btnPrev').disabled = !S.view.canPrev();
  $('#btnNext').disabled = !S.view.canNext();
}

function renderPageMapTableHighlight() {
  if (S.kind !== 'pdf' || $('#pageMapPanel').hidden) return;
  const visible = new Set(S.view.visiblePages());
  $$('#pmBody tr').forEach((tr, i) => tr.classList.toggle('current', visible.has(i + 1)));
}

// ---------------------------------------------------------------------------
// "Hier bin ich"

function perfIndexFor(measureIndex, beat = 0) {
  const sc = S.score;
  if (!sc) return null;
  const cands = [];
  sc.performance.forEach((pe, i) => {
    if (pe.measureIndex !== measureIndex) return;
    const ev = eventById(pe.eventId);
    cands.push({ i, b: ev ? ev.beatInMeasure : 0 });
  });
  if (!cands.length) {
    // Takt ohne Anschlag (Pause): nächster Anschlag danach
    const i = sc.performance.findIndex((pe) => pe.measureIndex > measureIndex);
    return i >= 0 ? i : null;
  }
  // Wiederholungen: Durchgang wählen, der der aktuellen Position am nächsten liegt
  const cur = S.state?.perfIndex ?? 0;
  const groups = [];
  for (const c of cands) {
    const g = groups[groups.length - 1];
    if (g && c.i === g[g.length - 1].i + 1) g.push(c); else groups.push([c]);
  }
  let best = groups[0];
  for (const g of groups) if (Math.abs(g[0].i - cur) < Math.abs(best[0].i - cur)) best = g;
  let pick = best[0];
  for (const c of best) if (c.b <= beat + 0.05) pick = c;
  return pick.i;
}

function jumpToMeasure(measureIndex, beat = 0) {
  if (!S.follower) { toast('Zum Mitverfolgen wird eine MusicXML-Partitur benötigt.', { error: true }); return; }
  const pi = perfIndexFor(measureIndex, beat);
  if (pi == null) return;
  try {
    S.follower.jumpTo(pi);
  } catch (e) { console.warn(e); }
  const pe = S.score.performance[pi];
  const st = S.follower.state ? { ...S.follower.state } : null;
  S.state = st && st.perfIndex === pi ? st : { ...(st || {}), perfIndex: pi, eventId: pe.eventId, measureIndex: pe.measureIndex, perfBeat: pe.perfBeat, confidence: st?.confidence ?? 1, lost: false };
  S.heardNote = true;
  // Ansicht nachziehen
  if (S.kind === 'xml') { const p = S.view.pageOfMeasure(pe.measureIndex); if (!S.view.visiblePages().includes(p)) manualShow(p); }
  else { const p = pdfPageOfMeasure(pe.measureIndex); if (!S.view.visiblePages().includes(p)) manualShow(p); }
  notifyTurnerManual(S.view.visiblePages()[0]);
  updateStatus();
  toast(`Position: Takt ${measureLabel(pe.measureIndex)}`, { ms: 1500 });
}

function handlePositionClick(ev) {
  if (S.kind === 'xml') {
    const hit = S.view.measureAt(ev.clientX, ev.clientY);
    if (hit) jumpToMeasure(hit.measureIndex, hit.beat);
    return;
  }
  // PDF: Taktpositionen unbekannt → aus Seitenzuordnung und Höhe schätzen
  const pt = S.view.pagePointAt(ev.clientX, ev.clientY);
  if (!pt || !S.score) { if (!S.score) toast('Zum Mitverfolgen wird eine MusicXML-Partitur benötigt.', { error: true }); return; }
  const pm = S.doc.pageMap;
  const e = pm.find((p) => p.page === pt.page);
  const next = pm.find((p) => p.page === pt.page + 1);
  const first = e?.firstMeasureIndex ?? 0;
  const last = Math.max(first, (next ? next.firstMeasureIndex : S.score.measures.length) - 1);
  const f = Math.max(0, Math.min(0.999, (pt.y - 0.08) / 0.86));
  const mi = Math.round(first + f * (last - first));
  jumpToMeasure(mi, 0);
}

// ---------------------------------------------------------------------------
// Werkzeuge, Bedienung

function setTool(tool) {
  $$('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  annots.setMode(tool === 'finger' || tool === 'text' ? tool : 'none');
  body.dataset.annotMode = tool;
}

function setDigit(d) {
  settings.fingerDigit = String(d);
  persistSettings();
  annots.digit = String(d);
  $$('#fingerPalette .digit').forEach((b) => b.classList.toggle('active', b.dataset.digit === String(d)));
}

stage.addEventListener('click', (ev) => {
  if (!S.view || ev.button !== 0) return;
  if (closeOverlays()) return;
  const tool = body.dataset.annotMode;
  if (tool === 'finger' || tool === 'text') { annots.handleScoreClick(ev); return; }
  if (tool === 'position') { handlePositionClick(ev); return; }
  if (ev.target.closest('.annot')) return;
  // Klick links/rechts blättert
  const w = window.innerWidth;
  if (ev.clientX < w * 0.5) manualTurn(-1); else manualTurn(1);
});
stage.addEventListener('contextmenu', (ev) => { if (!ev.target.closest('.annot')) ev.preventDefault(); });

$$('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
$$('#fingerPalette .digit').forEach((b) => b.addEventListener('click', () => annots.setDigit(b.dataset.digit) ?? setDigit(b.dataset.digit)));

$('#btnOpen').onclick = () => openDialog();
$('#btnOpenEmpty').onclick = () => openDialog();
$('#btnDemo').onclick = () => loadDemo(false);
$('#btnDemoPdf').onclick = () => loadDemo(true);
$('#btnPrev').onclick = () => manualTurn(-1);
$('#btnNext').onclick = () => manualTurn(1);
$('#btnListen').onclick = () => toggleListening();

let attachNext = false;
function openDialog(attach = false) { attachNext = attach; $('#fileInput').value = ''; $('#fileInput').click(); }
$('#fileInput').addEventListener('change', (e) => { const a = attachNext; attachNext = false; openFiles(e.target.files, { attachXml: a }); });

// Mit der Maus geklickte Knöpfe nicht fokussiert lassen: sonst löst die Leertaste (Pedal) sie erneut aus
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && e.detail > 0 && !b.closest('.panel-body .pm-table')) b.blur();
});

// Ansichtseinstellungen
$('#selSpread').value = settings.spread;
$('#selFit').value = settings.fit;
$('#selMeasures').value = String(settings.xmlMeasuresPerSystem);
$('#selSpread').onchange = (e) => { settings.spread = e.target.value; persistSettings(); S.kind === 'pdf' && S.view.setLayout({ spread: settings.spread }); rebuildTurner(true); updatePageIndicator(); e.target.blur(); };
$('#selFit').onchange = (e) => { settings.fit = e.target.value; persistSettings(); S.kind === 'pdf' && S.view.setLayout({ fit: settings.fit }); e.target.blur(); };
$('#selMeasures').onchange = (e) => { settings.xmlMeasuresPerSystem = +e.target.value; persistSettings(); S.kind === 'xml' && S.view.setTaktZoom({ measuresPerSystem: settings.xmlMeasuresPerSystem }); e.target.blur(); };
function zoomBy(f) {
  if (S.kind === 'pdf') {
    settings.pdfZoom = Math.max(1, Math.min(4, Math.round((settings.pdfZoom || 1) * f * 100) / 100));
    if (settings.pdfZoom < 1.03) settings.pdfZoom = 1;
    persistSettings();
    S.view.setLayout({ zoom: settings.pdfZoom });
    return;
  }
  if (S.kind !== 'xml') return;
  settings.xmlZoom = Math.max(0.4, Math.min(3, Math.round(settings.xmlZoom * f * 100) / 100));
  persistSettings();
  S.view.setTaktZoom({ zoom: settings.xmlZoom });
}
$('#btnZoomIn').onclick = () => zoomBy(1.15);
$('#btnZoomOut').onclick = () => zoomBy(1 / 1.15);

// Eingabewahl
$('#selInput').value = settings.input;
$('#selInput').onchange = (e) => {
  const was = S.listening;
  stopListening();
  settings.input = e.target.value; persistSettings();
  refreshDevices.userAction = true;
  refreshDevices();
  e.target.blur();
  if (was) startListening();
};
$('#selDevice').onchange = (e) => {
  if (settings.input === 'audio') settings.audioDeviceId = e.target.value; else settings.midiInputId = e.target.value;
  persistSettings();
  e.target.blur();
  if (S.listening) { stopListening(); startListening(); }
};

// Taktnummer eingeben → springen
$('#inpMeasure').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const mi = findMeasureByNumber(e.target.value.trim());
    e.target.blur();
    if (mi == null) toast(`Takt „${e.target.value}“ nicht gefunden`, { error: true }); else jumpToMeasure(mi, 0);
  } else if (e.key === 'Escape') { e.target.blur(); updateStatus(); }
});
$('#inpMeasure').addEventListener('focus', (e) => e.target.select());
$('#inpMeasure').addEventListener('blur', () => updateStatus());

// Menü
$('#btnMenu').onclick = (e) => { e.stopPropagation(); toggleMenu(); };
function toggleMenu(force) {
  const m = $('#menu');
  const show = force ?? m.hidden;
  closeOverlays();
  m.hidden = !show;
}
$('#menu').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  $('#menu').hidden = true;
  ({
    open: () => openDialog(),
    attachXml: () => openDialog(true),
    werkstatt: () => { location.href = 'einlesen.html'; },
    export: exportAnnotations,
    import: () => { $('#importInput').value = ''; $('#importInput').click(); },
    clearAnnot: () => { if (S.doc && S.doc.items.length && confirm(`Alle ${S.doc.items.length} Annotationen dieser Noten löschen?`)) annots.clearAll(); },
    settings: () => openPanel('#settings'),
    fullscreen: toggleFullscreen,
    help: () => openPanel('#help'),
    close: showEmpty,
  })[act]?.();
});
document.addEventListener('click', (e) => {
  if (!$('#menu').hidden && !e.target.closest('#menu') && !e.target.closest('#btnMenu')) $('#menu').hidden = true;
});

function openPanel(sel) {
  closeOverlays();
  $(sel).hidden = false;
  if (sel === '#pageMapPanel') renderPageMapTable();
  showChrome();
}
/** Schließt offene Menüs/Panels; true, wenn etwas offen war. */
function closeOverlays() {
  let any = false;
  for (const sel of ['#menu', '#settings', '#pageMapPanel', '#help']) {
    if (!$(sel).hidden) { $(sel).hidden = true; any = true; }
  }
  return any;
}
$$('[data-close]').forEach((b) => b.addEventListener('click', () => { b.closest('.panel, .modal').hidden = true; }));
$('#help').addEventListener('click', (e) => { if (e.target.id === 'help') $('#help').hidden = true; });
$('#btnPageMap').onclick = () => ($('#pageMapPanel').hidden ? openPanel('#pageMapPanel') : ($('#pageMapPanel').hidden = true));
$('#btnPmEven').onclick = () => {
  if (S.kind !== 'pdf') return;
  S.doc.pageMap = evenPageMap(S.view.pageCount); S.doc.pageMapAuto = true;
  pageMapChanged();
};
$('#btnPmLearn').onclick = () => {
  if (!S.score) { toast('Für den Lernmodus wird eine MusicXML-Partitur benötigt.', { error: true }); return; }
  setLearn(!S.learn);
  if (S.learn) toast('Lernmodus: Zuhören starten, spielen und im letzten Takt jeder Seite umblättern.', { ms: 5000 });
};

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

// Export / Import
function exportAnnotations() {
  if (!S.doc) { toast('Keine Noten geladen.'); return; }
  const base = (S.doc.file.name || 'noten').replace(/\.[^.]+$/, '');
  const { pageMapAuto, ...doc } = S.doc;
  void pageMapAuto;
  downloadJSON(doc, `${base}.annotationen.json`);
}
$('#importInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f || !S.doc) return;
  try {
    const json = JSON.parse(await f.text());
    if (json.file?.hash && json.file.hash !== S.doc.file.hash &&
      !confirm('Die Annotationen gehören zu einer anderen Datei (Hash weicht ab). Trotzdem übernehmen?')) return;
    const doc = normalizeDoc(json, S.doc.file);
    if (!validPageMap(doc.pageMap, S.kind === 'pdf' ? S.view.pageCount : -1)) doc.pageMap = S.doc.pageMap;
    S.doc = doc;
    annots.setDoc(doc);
    saveAnnotationDoc(doc);
    rebuildTurner(true);
    renderPageMapTable();
    toast(`${doc.items.length} Annotationen importiert.`);
  } catch (err) {
    toast(`Import fehlgeschlagen: ${err.message}`, { error: true });
  }
});

// Einstellungen-Panel
function applyTheme() {
  body.dataset.theme = settings.theme;
  $$('#themeRow [data-theme]').forEach((b) => b.classList.toggle('active', b.dataset.theme === settings.theme));
}
$$('#themeRow [data-theme]').forEach((b) => b.addEventListener('click', () => { settings.theme = b.dataset.theme; persistSettings(); applyTheme(); }));
function bindRange(id, valId, key, fmt, after) {
  const el = $(id), val = $(valId);
  el.value = settings[key];
  val.textContent = fmt(settings[key]);
  el.addEventListener('input', () => { settings[key] = +el.value; val.textContent = fmt(settings[key]); persistSettings(); after?.(); });
  // Fokus zurückgeben, damit Pfeiltasten/Pedal wieder blättern
  el.addEventListener('change', () => el.blur());
}
bindRange('#rngLead', '#valLead', 'leadBeats', (v) => String(v).replace('.', ','), () => rebuildTurner(true));
bindRange('#rngSens', '#valSens', 'sensitivity', (v) => `${Math.round(v * 100)} %`, () => {
  const o = S.input?.obj; o?.setSensitivity?.(settings.sensitivity);
});
// Simulator-Tempo: Regler in den Einstellungen und in der Statusleiste zeigen denselben Wert
function simTempoText() {
  const bpm = S.score?.tempoBpm ? ` · ${Math.round(S.score.tempoBpm * settings.simTempo)} BPM` : '';
  return `${Math.round(settings.simTempo * 100)} %${bpm}`;
}
function syncSimTempo() {
  for (const [r, v] of [['#rngSimTempo', '#valSimTempo'], ['#rngSimTempoBar', '#valSimTempoBar']]) { $(r).value = settings.simTempo; $(v).textContent = simTempoText(); }
}
let simTempoTimer = 0, appliedSimTempo = null;
function applySimTempo() {
  const sim = S.input?.sim;
  if (!sim || appliedSimTempo === settings.simTempo) return;
  appliedSimTempo = settings.simTempo;
  sim.setTempo?.((S.score?.tempoBpm || 100) * settings.simTempo);
}
for (const id of ['#rngSimTempo', '#rngSimTempoBar']) {
  $(id).addEventListener('input', (e) => {
    settings.simTempo = +e.target.value; persistSettings(); syncSimTempo();
    // Beim Ziehen nicht bei jedem Pixel neu ansetzen: erst nach kurzer Ruhe übernehmen
    clearTimeout(simTempoTimer);
    simTempoTimer = setTimeout(applySimTempo, 200);
  });
  $(id).addEventListener('change', (e) => { clearTimeout(simTempoTimer); applySimTempo(); e.target.blur(); });
}
syncSimTempo();
bindRange('#rngSimVol', '#valSimVol', 'simVolume', (v) => `${Math.round(v * 100)} %`, () => synthMod?.setVolume(settings.simVolume));
function setSimSound(on) {
  settings.simSound = on; persistSettings();
  $('#chkSimSound').checked = on;
  $('#btnSimSound').setAttribute('aria-pressed', String(on));
  body.classList.toggle('sim-muted', !on);
  if (!on) synthMod?.allOff();
  else synthMod?.resumeSynth().catch(() => {}); // Klick = Nutzergeste: Audio darf jetzt starten
}
$('#chkSimSound').checked = settings.simSound;
body.classList.toggle('sim-muted', !settings.simSound);
$('#btnSimSound').setAttribute('aria-pressed', String(settings.simSound));
$('#chkSimSound').onchange = (e) => { setSimSound(e.target.checked); e.target.blur(); };
$('#btnSimSound').onclick = () => setSimSound(!settings.simSound);
async function refreshOutputs() {
  const sel = $('#selOutput');
  if (!synthMod?.canChooseOutput()) {
    sel.disabled = true;
    $('#outputHint').textContent = 'Dieser Browser kann das Ausgabegerät nicht wählen – es gilt das Standardgerät von Windows (Lautstärkemixer).';
    return;
  }
  let outs = [];
  try { outs = await synthMod.listOutputs(); } catch { /* egal */ }
  sel.textContent = '';
  sel.appendChild(new Option('Standard (Windows)', ''));
  for (const o of outs) if (o.id && o.id !== 'default' && o.id !== 'communications') sel.appendChild(new Option(o.label, o.id));
  sel.value = [...sel.options].some((o) => o.value === settings.audioOutputId) ? settings.audioOutputId : '';
  $('#outputHint').textContent = outs.some((o) => o.label.startsWith('Ausgabe '))
    ? 'Gerätenamen zeigt der Browser erst, wenn einmal das Mikrofon erlaubt wurde.' : '';
}
$('#selOutput').onchange = async (e) => {
  settings.audioOutputId = e.target.value; persistSettings(); e.target.blur();
  try { await synthMod?.setOutput(settings.audioOutputId); } catch (err) { toast(`Ausgabegerät: ${err.message}`, { error: true }); }
};
refreshOutputs();
navigator.mediaDevices?.addEventListener?.('devicechange', refreshOutputs);
bindRange('#rngSimErr', '#valSimErr', 'simErrors', (v) => `${Math.round(v * 100)} %`);
$('#chkAutoTurn').checked = settings.autoTurn;
$('#chkAutoTurn').onchange = (e) => { settings.autoTurn = e.target.checked; persistSettings(); e.target.blur(); };
$('#chkHighlight').checked = settings.showHighlight;
$('#chkHighlight').onchange = (e) => { e.target.blur(); settings.showHighlight = e.target.checked; persistSettings(); body.classList.toggle('no-highlight', !settings.showHighlight); updateStatus(); };
body.classList.toggle('no-highlight', !settings.showHighlight);

// ---------------------------------------------------------------------------
// Tastatur (inkl. Bluetooth-Pedale: senden Pfeil-/Bild-Tasten)

// Strg + Mausrad zoomt die Noten statt der ganzen Seite (sonst wächst nur die Bedienleiste)
// Mehrere Rad-Rasten werden gesammelt und einmal angewendet (Neuaufbau/Rendern ist teuer)
let wheelZoom = 1, wheelTimer = 0;
stage.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !S.view) return;
  e.preventDefault();
  wheelZoom *= Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.002);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => { const f = wheelZoom; wheelZoom = 1; zoomBy(f); }, 140);
}, { passive: false });

window.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(t.tagName)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  const has = !!S.view;
  if (/^(ArrowRight|ArrowDown|PageDown| )$/.test(k)) {
    if (!has) return;
    e.preventDefault();
    if (S.kind === 'pdf' && k !== 'ArrowRight' && S.view.scrollStep?.(1)) return;
    if (!e.repeat) manualTurn(1); showChromeIfIdle(); return;
  }
  if (/^(ArrowLeft|ArrowUp|PageUp)$/.test(k)) {
    if (!has) return;
    e.preventDefault();
    if (S.kind === 'pdf' && k !== 'ArrowLeft' && S.view.scrollStep?.(-1)) return;
    if (!e.repeat) manualTurn(-1); return;
  }
  if (k === 'Home' && has) { e.preventDefault(); manualShow(1); return; }
  if (k === 'End' && has) { e.preventDefault(); manualShow(S.view.pageCount); return; }
  if (k === 'Escape') { if (!closeOverlays()) setTool('none'); return; }
  if (k === '?' || (k === 'F1')) { e.preventDefault(); $('#help').hidden ? openPanel('#help') : ($('#help').hidden = true); return; }
  if (k === 'Enter' && has) { e.preventDefault(); toggleListening(); return; }
  const lower = k.toLowerCase();
  if (lower === 'o') { openDialog(); return; }
  if (lower === 'v') { toggleFullscreen(); return; }
  if (lower === 'e') { $('#settings').hidden ? openPanel('#settings') : ($('#settings').hidden = true); return; }
  if (!has) return;
  if (lower === 'g') setTool(body.dataset.annotMode === 'finger' ? 'none' : 'finger');
  else if (lower === 'n') setTool(body.dataset.annotMode === 'text' ? 'none' : 'text');
  else if (lower === 'h') setTool(body.dataset.annotMode === 'position' ? 'none' : 'position');
  else if (k === '+' || k === '=') zoomBy(1.15);
  else if (k === '-') zoomBy(1 / 1.15);
  else if (/^[1-5]$/.test(k)) { setDigit(k); if (body.dataset.annotMode !== 'finger') setTool('finger'); }
});

// ---------------------------------------------------------------------------
// Leisten automatisch ausblenden (beim Spielen)

let hideTimer = 0;
function showChrome() { body.classList.remove('chrome-hidden'); clearTimeout(hideTimer); if (S.listening) armAutoHide(); }
function armAutoHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (!S.listening) return;
    if (!$('#menu').hidden || !$('#settings').hidden || !$('#pageMapPanel').hidden || !$('#help').hidden) { armAutoHide(); return; }
    if (document.querySelector('.bar:hover') || document.activeElement?.matches?.('.bar input, .bar select')) { armAutoHide(); return; }
    document.activeElement?.blur?.();
    body.classList.add('chrome-hidden');
  }, 2500);
}
function showChromeIfIdle() { /* Pedale sollen die Leisten nicht einblenden */ }
let lastMove = { x: -1, y: -1 };
window.addEventListener('mousemove', (e) => {
  if (Math.abs(e.clientX - lastMove.x) + Math.abs(e.clientY - lastMove.y) < 4) return;
  lastMove = { x: e.clientX, y: e.clientY };
  showChrome();
}, { passive: true });

// ---------------------------------------------------------------------------
// Drag & Drop

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropOverlay').hidden = false; });
window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropOverlay').hidden = true; });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
  openFiles(e.dataTransfer.files);
});

// ---------------------------------------------------------------------------
// Start

applyTheme();
setDigit(settings.fingerDigit || '1');
refreshDevices();
updateStatus();
navigator.mediaDevices?.addEventListener?.('devicechange', () => settings.input === 'audio' && refreshDevices());
// PDF-Demo anbieten, wenn vorhanden (HEAD-Anfrage, still)
fetch(DEMO.pdf, { method: 'HEAD' }).then((r) => { if (r.ok) $('#btnDemoPdf').hidden = false; }).catch(() => {});

// Aus der Werkstatt kommend: PDF + geprüfte Noten aus IndexedDB öffnen
{
  const wsHash = new URLSearchParams(location.search).get('werkstatt');
  if (wsHash && omrStore?.getEntry) {
    omrStore.getEntry(wsHash).then(async (e) => {
      history.replaceState(null, '', location.pathname);
      if (!e?.pdf) { toast('Eingelesene Noten nicht gefunden.', { error: true }); return; }
      const bytes = new Uint8Array(await e.pdf.arrayBuffer());
      await loadScore({ pdf: { kind: 'pdf', name: e.name, bytes } });
    }).catch((err) => toast(`Eingelesene Noten konnten nicht geladen werden: ${err.message}`, { error: true }));
  }
}

refreshLibrary();
window.addEventListener('focus', refreshLibrary);
// Noten-Ordner in den Einstellungen (nur mit Node-Server)
fetch('/api/status', { headers: { 'X-Leggio': '1' } }).then((r) => (r.ok ? r.json() : null)).then((st) => {
  if (!st?.library) { $('#libSettings').hidden = true; return; }
  $('#inpLibDir').value = st.library.dir;
}).catch(() => { $('#libSettings').hidden = true; });
$('#btnLibDir').onclick = async () => {
  try { await libMod.setLibraryDir($('#inpLibDir').value); toast('Noten-Ordner gespeichert.'); refreshLibrary(); }
  catch (e) { toast(e.message, { error: true }); }
}; // neue Dateien im Ordner nach Rückkehr ins Fenster zeigen

// Für automatisierte Tests
window.leggioApi = { openFiles, loadDemo, jumpToMeasure, manualTurn, setTool, startListening, stopListening, get state() { return S; } };
