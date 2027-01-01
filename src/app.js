// Leggio – Verdrahtung der Oberfläche:
// Dateien laden → Ansicht (PDF | MusicXML) → NoteBus → ScoreFollower → PageTurner → Ansicht.

import {
  loadSettings, saveSettings, hashBytes, loadAnnotationDoc, saveAnnotationDoc, deleteAnnotationDoc,
  normalizeDoc, downloadJSON, storedAnnotationDoc, annotatedHashes,
} from './annot/storage.js';
import { createBackup } from './annot/backup.js';
import { AnnotationManager } from './annot/annotations.js';
import { InkLayer } from './annot/inklayer.js';
import { INK_COLORS, INK_SIZES } from './annot/ink.js';
import { Gestures } from './view/gestures.js';
import { PdfView, snapZoom } from './view/pdfview.js';
import { XmlView } from './view/xmlview.js';
import { validLayout, validSpots, pickLayout, hitMeasure, pageMapFromLayout, layoutCoverage, beatX, nearestBeat, describeLayout, measureRect } from './score/layout.js';
import {
  BEAT_UNITS, quarterBpm, convertTempo, unitKey, unitGlyph, unitName, unitQuarters, defaultTempo, roundBpm,
} from './score/tempo.js';
import { SWING_RATIO, canSwingEighths, printedSwing, swingInUse } from './score/swing.js';
import { dynamicsOf, loudnessOf } from './score/dynamics.js';
import { tempoWarp } from './score/tempomap.js';
import { applyPlayOrder, hasRepeats, passesOf, nearestPass, placeAt } from './score/passes.js';
import { normalizeTempo } from './annot/storage.js';
import { createFollowPanel } from './view/followpanel.js';
import { createPult } from './ui/pult.js';
import { createRuhe } from './ui/ruhe.js';
import { createWhere } from './ui/wo.js';
import { createHardPlaces } from './ui/hardplaces.js';
import { hardPlaces } from './follow/practice.js';
import { createLessons } from './ui/lessons.js';
import { createFalling } from './ui/falling.js';
import { FREE, freePiece } from './learn/free.js';
import { LESSONS } from './learn/course.js';
import { createChords } from './ui/chords.js';
import { createFingers } from './ui/fingers.js';
import { createTerms } from './ui/terms.js';
import { countsIn, patternOf } from './chords/grooves.js';
import { backingOf } from './score/backing.js';
import { fitVoices, hiddenLines, MOST_VOICES, voicesOf } from './score/voices.js';
import { createVoicePanel } from './ui/voicepanel.js';
import { printedChords } from './score/harmony.js';
import { extractNotes } from './omr/notes.js';
import { askStore, createShelf, drawCover } from './ui/regal.js';
import { doneText } from './ui/nebenbei.js';
import { enqueue, runQueue } from './omr/queue.js';
import { grayOf } from './remote/scans.js';
import { createHost } from './remote/host.js';
import { createTablet, isTablet } from './remote/tablet.js';
import { createTabletShelf } from './ui/tabletregal.js';
import { createKamera } from './ui/kamera.js';
import { createZuschnitt } from './ui/zuschnitt.js';
import { applyPatch } from './remote/docsync.js';
import { snippetOf } from './input/snippet.js';
import { SoundFeed } from './remote/sound.js';
import { keepAwake } from './remote/awake.js';
import { createFaceCam } from './ui/facecam.js';
import { createScreenUi } from './ui/wach.js';
import { offBars, pastedScore } from './score/incoming.js';
import { clipTexts, findSong, handPaste, loadSongs, saveSong } from './chords/store.js';
import { inKey, newEntry, turnKey } from './chords/song.js';
import { dropHiddenRows } from './score/rows.js';
import { LANGS, lang, setLang, onLang, num, tr, marked, said, translatePage } from './i18n.js';

translatePage();

// ---------------------------------------------------------------------------
// Module der anderen Teile defensiv laden (fehlende Module legen die UI nicht lahm)

async function tryImport(path) {
  try { return await import(path); } catch (e) { console.warn(`Modul ${path} nicht verfügbar:`, e.message); return null; }
}
const [busMod, xmlMod, followMod, turnMod, simMod, audioMod, midiMod, writerMod, omrStore, synthMod, libMod, capMod] = await Promise.all([
  tryImport('./core/bus.js'),
  tryImport('./score/musicxml.js'),
  tryImport('./follow/hands.js'),
  tryImport('./turn/pageturner.js'),
  tryImport('./input/simulator.js'),
  tryImport('./input/audio.js'),
  tryImport('./input/midi.js'),
  tryImport('./score/writer.js'),   // MIDI-Datei → MusicXML
  tryImport('./omr/store.js'),      // eingelesene Noten (IndexedDB)
  tryImport('./input/synth.js'),    // Klang für den Simulator
  tryImport('./library.js'),        // Stücke im Regal und ihre Dateien
  tryImport('./score/capella.js'),  // capella-Datei → MusicXML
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
/** Gedrückte Taste (für Aussehen und Vorlesehilfen) */
const press = (el, on) => el.setAttribute('aria-pressed', String(!!on));

const settings = loadSettings();
const S = {
  view: null,            // PdfView | XmlView: was zu sehen ist
  pdf: null,             // PdfView des Stücks, auch wenn es gerade „gesetzt“ zu sehen ist
  kind: 'empty',         // 'empty' | 'pdf' | 'xml', gehört zu view
  score: null,           // Score-Modell (für Follower), falls MusicXML vorhanden
  xmlText: null,
  files: { pdf: null, xml: null },  // { name, hash }
  libPath: null,         // Pfad der PDF im Noten-Ordner, falls von dort geöffnet
  doc: null,             // Annotationsdokument (pageMap + items)
  bus: new BusClass(),
  follower: null,
  turner: null,
  turnerKey: '',
  input: null,           // aktive Eingabe { kind, stop() }
  trouble: '',           // Störung, die am Tablet stehen bleibt, bis es wieder läuft
  remote: null,          // nur Tablet: was am Laptop läuft { play, starting, input, trouble }
  listening: false,
  learn: false,
  state: null,           // letzter Follower-Zustand
  range: null,           // Übebereich: notierte Takte [von, bis], null = ganzes Stück
  ask: -1,               // Nachfrage vor einem weiten Sprung: Stelle im Ablauf oder -1
  heardNote: false,
  pending: null,         // Lade-Token gegen Rennbedingungen
  layout: null,          // Takt-Layout der PDF (wo die Takte stehen), siehe src/score/layout.js
  layoutStatus: 'none',  // 'none' | 'searching' | 'ready' | 'failed'
  tempo: null,           // Stücktempo { bpm, beatUnit, dots }
  scoreTempoBpm: null,   // Tempo laut Partitur (Viertel/min), bevor das Stücktempo es überschreibt
  debug: false,
  lastClick: null,       // Fehlersuche: letzter Klick „Hier bin ich“
};
const WRITING = new Set(['finger', 'text', 'ink', 'erase', 'select']); // Werkzeuge, mit denen man etwas einträgt
// Tablet im Heimnetz (src/remote/): Auf dem Laptop meldet `host` Stück und Position, auf dem Tablet kommt
// beides von dort. Je Gerät gibt es nur eines von beiden.
const TABLET = isTablet();
let host = null, tablet = null, tabShelf = null, kamera = null;
window.leggio = S; // für Fehlersuche in der Konsole

const inkLayer = new InkLayer(stage);
const annots = new AnnotationManager({
  getView: () => S.view,
  onChange: () => { scheduleSave(); fingers.changed(); terms.changed(); },
  onHistory: () => updateUndoUi(),
  onSize: (size) => { settings.annotSize = size; persistSettings(); },
});
annots.size = Number(settings.annotSize) || 1;
annots.onDigit = (d) => setDigit(d);

// ---------------------------------------------------------------------------
// Hilfen

/** @param {{error?:boolean, ms?:number, go?:{text:string, fn:() => void}}} [o]  go: Taste in der Meldung */
function toast(msg, { error = false, ms = 3200, go } = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.textContent = msg;
  if (go) el.append(Object.assign(document.createElement('button'), { type: 'button', className: 'key lit', textContent: go.text, onclick: () => { el.remove(); go.fn(); } }));
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

let saveTimer = 0, countTimer = 0; // Eintragungen; beim Üben Gezähltes
function scheduleSave() {
  clearTimeout(saveTimer);
  // Beim Schreiben erst in einer Pause speichern: das Dokument als JSON abzulegen darf keinen Strich stören
  saveTimer = setTimeout(() => (gestures.busy ? scheduleSave() : flushSave()), 600);
}
/** Auf dem Laptop gespeichert, auf dem Tablet an den Laptop geschickt – dort liegt der einzige Bestand. */
function saveNow() {
  if (!S.doc) return;
  if (tablet) { tablet.docChanged(); return; }
  saveAnnotationDoc(S.doc);
  backup?.soon(S.doc.file.hash);
  host?.docChanged();
}
/** S.doc gehört erst nach dem Laden zur Ansicht. */
const shownDoc = () => (S.view && S.doc && S.doc.file.hash === (S.files.pdf || S.files.xml)?.hash ? S.doc : null);
let backupFailed = false;
const backup = TABLET ? null : createBackup({
  load: storedAnnotationDoc, save: saveAnnotationDoc, hashes: annotatedHashes, normalize: normalizeDoc, current: shownDoc,
  changed: (c) => { onDocChanged(c); host?.docChanged(); },
  failed: (e) => {
    console.warn('Sicherung:', e);
    if (!backupFailed) toast(tr`Deine Eintragungen ließen sich nicht im Noten-Ordner sichern, nur im Browser: ${said(e)}`, { error: true, ms: 7000 });
    backupFailed = true; // einmal reicht, versucht wird es bei jedem Speichern wieder
  },
});
/** Vor dem Laden: Stand im Noten-Ordner holen, falls er hier fehlt oder woanders weitergeschrieben wurde. */
async function fetchBackup(hash) {
  if (await backup?.sync(hash) === 'restored' && annotCount(hash)) toast(tr('Deine Eintragungen sind aus dem Noten-Ordner zurück.'));
}
function flushSave() {
  if (!saveTimer && !countTimer) return;
  clearTimeout(saveTimer); clearTimeout(countTimer);
  saveTimer = countTimer = 0;
  saveNow();
}
// Tablets beenden Hintergrund-Tabs ohne Vorwarnung
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);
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
  const name = file.name || tr('Noten');
  const head = String.fromCharCode(...buf.subarray(0, 5));
  let kind = null;
  if (head.startsWith('%PDF') || /\.pdf$/i.test(name)) kind = 'pdf';
  else if (head.startsWith('MThd') || /\.midi?$/i.test(name)) kind = 'midi';
  else if (/\.capx$/i.test(name)) kind = 'capx';
  else if (head.startsWith('PK') || /\.mxl$/i.test(name)) kind = 'mxl';
  else if (/\.(musicxml|xml)$/i.test(name) || head.startsWith('<')) kind = 'xml';
  else if (buf[0] === 0xef || buf[0] === 0xfe || buf[0] === 0xff) kind = 'xml';
  return { kind, name, bytes: buf };
}

function sayUnknown(items) {
  const old = items.find((i) => /\.cap$/i.test(i.name));
  toast(old ? tr`„${old.name}“ ist im alten capella-Format (.cap). Speichere die Datei in capella als .capx oder MusicXML.` : tr`Unbekanntes Format: ${items.map((i) => i.name).join(', ')}`, { error: true, ms: old ? 8000 : undefined });
}

async function openFiles(fileList, { attachXml = false, libPath = null, fresh = false } = {}) {
  const files = [...fileList];
  if (!files.length) return;
  let items;
  try { items = await Promise.all(files.map(readFileItem)); } catch (e) { toast(tr`Datei konnte nicht gelesen werden: ${said(e)}`, { error: true }); return; }
  // MIDI-Dateien in (quantisierte) MusicXML umwandeln; danach wie MusicXML behandeln
  for (const it of items) {
    if (it.kind !== 'midi') continue;
    try {
      if (!writerMod?.midiToMusicXML) throw new Error(marked('MIDI-Import nicht verfügbar'));
      const xml = writerMod.midiToMusicXML(it.bytes, { title: it.name.replace(/\.[^.]+$/, '') });
      it.bytes = new TextEncoder().encode(xml);
      it.kind = 'xml';
      toast(tr`MIDI „${it.name}“ umgewandelt, die Notenwerte sind aus den Zeiten geschätzt.`, { ms: 4500 });
    } catch (e) {
      toast(tr`MIDI konnte nicht gelesen werden: ${said(e)}`, { error: true });
      it.kind = 'failed'; // eigene Meldung kam schon, nicht zusätzlich „Unbekanntes Format“
    }
  }
  if (libPath && items[0]) items[0].libPath = libPath; // erste Datei stammt aus dem Noten-Ordner
  const unknown = items.filter((i) => !i.kind);
  if (unknown.length) sayUnknown(unknown);
  const pdf = items.find((i) => i.kind === 'pdf');
  const xml = items.find((i) => ['xml', 'mxl', 'capx'].includes(i.kind));
  if (pdf && xml) return loadScore({ pdf, xml });
  if (pdf) {
    // PDF allein: mit geladener Partitur verbinden, wenn sie offenbar zum selben Stück gehört
    if (!fresh && S.score && stem(pdf.name) && stem(pdf.name) === stem(S.files.xml?.name)) {
      return loadScore({ pdf, xmlKeep: true });
    }
    return loadScore({ pdf });
  }
  if (xml) {
    if (!fresh && S.pdf && (attachXml || !S.score)) return attachScoreToPdf(xml);
    return loadScore({ xml });
  }
}

/** Text einer Notendatei, ohne die leeren Zeilen, die sie selbst als versteckt kennzeichnet. */
const scoreTextFrom = async (item) => { const text = await xmlTextFrom(item); try { return dropHiddenRows(text); } catch { return text; } };
async function xmlTextFrom(item) {
  if (item.kind === 'mxl') {
    if (!xmlMod?.extractMxl) throw new Error(marked('MXL wird nicht unterstützt (musicxml.js fehlt)'));
    return xmlMod.extractMxl(item.bytes);
  }
  if (item.kind === 'capx') return capMod.capxToMusicXML(item.bytes);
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
    if (!sc.measures?.length || !sc.performance?.length) { toast(tr('Die Partitur enthält keine spielbaren Noten.'), { error: true }); }
    return sc;
  } catch (e) {
    console.warn(e);
    toast(tr`MusicXML konnte nicht ausgewertet werden: ${said(e)}`, { error: true });
    return null;
  }
}

/**
 * @param {{pdf?, xml?, xmlKeep?, pageMapDefault?, demo?, remote?}} p  Dateien als {name, bytes, kind};
 *   demo: welches Demostück (src/library.js), remote: Annotationsdokument vom Laptop (nur auf dem Tablet), Dateien bringen dann ihren Hash mit
 */
async function loadScore({ pdf, xml, xmlKeep = false, pageMapDefault = null, demo, remote = null, song = null, lesson = null }) {
  const token = (S.pending = {});
  body.classList.add('loading');
  stopListening();
  S.trouble = '';
  setLearn(false);
  const editable = !!xml && !pdf && !remote && !song && !lesson;
  try {
    let score = xmlKeep ? S.score : null, xmlText = xmlKeep ? S.xmlText : null, xmlFile = xmlKeep ? S.files.xml : null;
    if (xml) {
      xmlFile = { name: xml.name, hash: xml.hash || await hashBytes(xml.bytes) };
      // Auf der Seite „Noten bearbeiten“ geändert? Dann diese Fassung; die Datei selbst bleibt, wie sie ist
      const edited = editable && (await omrStore?.getEntry(xmlFile.hash))?.xml;
      xmlText = edited || await scoreTextFrom(xml);
      score = parseScore(xmlText, xml.name);
      if (edited && score && !xml.back) toast(tr('Geöffnet mit deinen Änderungen.'));
    }
    const pdfFile = pdf ? { name: pdf.name, hash: pdf.hash || await hashBytes(pdf.bytes) } : null;
    const libPath = (pdf || xml)?.libPath || null;
    if (!remote && !song && !lesson && (pdfFile || xml)) libMod?.rememberRecent({ name: (pdf || xml).name, hash: pdfFile?.hash, libPath: libPath || undefined, demo, kind: pdf ? 'pdf' : 'xml', doc: pdf ? undefined : xmlFile.hash });
    if (token !== S.pending) return;

    destroyView();
    S.score = score; S.xmlText = xmlText; S.song = song;
    S.source = editable ? { xml, demo } : null;
    lessons?.opened(lesson, score);
    S.files = { pdf: pdfFile, xml: xmlFile };
    S.offBars = [];
    S.libPath = pdf ? libPath : null;
    S.state = null; S.heardNote = false; S.lastClick = null; S.range = null; tabletView = null;
    hard.clear();

    let savedEntry = null;
    if (pdf) {
      const shown = (f) => (...a) => { if (S.view === view) f(...a); }; // schläft sie hinter „Gesetzt“, meldet sie nichts
      const view = new PdfView(stage, { findCut: (lay) => findRowCut(view, lay), onRendered: shown(onViewRendered), onDrawn: shown((page) => { chords.pageDrawn(page); fingers.pageDrawn(page); }), onPageChange: shown(onPageChanged), onUserTurn: shown(onUserTurn) });
      view.labelFor = (mi) => measureLabel(mi);
      view.heading = () => ({ title: S.score?.title, by: S.score?.composer });
      view.setLayout({ fit: settings.fit, spread: settings.spread, zoom: settings.fit === 'rows' ? settings.rowZoom || 1 : settings[pageZoom()] || 1 });
      S.view = S.pdf = view; S.kind = 'pdf';
      body.dataset.view = 'pdf';
      body.classList.add('has-pdf');
      pult.sync(); // Platz und Tasten stehen, bevor die Seiten gezeichnet werden
      await view.load(pdf.bytes);
      if (token !== S.pending) return;
      if (!remote) await fetchBackup(pdfFile.hash);
      if (token !== S.pending) return;
      S.doc = remote ? normalizeDoc(remote, pdfFile) : loadAnnotationDoc(pdfFile.hash, pdfFile.name);
      // In der Werkstatt erkannte und geprüfte Noten zu genau dieser PDF? Dann gleich verbinden.
      if (!remote && !score && omrStore?.getEntry) {
        const saved = await omrStore.getEntry(pdfFile.hash).catch(() => null);
        if (token !== S.pending) return;
        if (saved?.xml) {
          savedEntry = saved;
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
            toast(tr`Eingelesene Noten verbunden${open ? tr` (${open} Stellen noch ungeprüft)` : ''}.`, { ms: 4500 });
          }
        }
      }
      if (!validPageMap(S.doc.pageMap, view.pageCount)) {
        S.doc.pageMap = validPageMap(pageMapDefault, view.pageCount) ? pageMapDefault : evenPageMap(view.pageCount);
        S.doc.pageMapAuto = !validPageMap(pageMapDefault, view.pageCount);
      }
      view.setCrop(S.doc.crop);
      // Fürs Setzen wird die Seite kurz blockiert: Die Fotos stehen da schon. Scheitert es, bleiben sie eben stehen
      if (S.score && setPieces().includes(pdfFile.hash)) await openSet().catch((e) => console.warn('Gesetzt:', e));
      if (token !== S.pending) return;
    } else {
      const view = new XmlView(stage, { onRendered: onViewRendered, onPageChange: onPageChanged, onUserTurn, onLayout: onXmlLayout });
      view.labelFor = (mi) => measureLabel(mi);
      view.setTaktZoom({ zoom: settings.xmlZoom, measuresPerSystem: lesson ? 4 : settings.xmlMeasuresPerSystem }); // im Kurs groß genug, um vom Notenpult zu lesen
      view.barNumbers = !lesson;
      S.view = view; S.kind = 'xml';
      body.dataset.view = 'xml';
      pult.sync();
      if (!remote) await fetchBackup(xmlFile.hash);
      if (token !== S.pending) return;
      S.doc = remote ? normalizeDoc(remote, xmlFile) : loadAnnotationDoc(xmlFile.hash, xmlFile.name);
      view.hidden = voiceChoice().hidden;
      await view.load(xmlText, xml?.name?.replace(/\.[^.]+$/, ''));
      if (token !== S.pending) return;
      if (score && !remote && !song && !demo && !lesson && !/\.midi?$/i.test(xml?.name)) checkBars();
    }
    annots.setDoc(S.doc);
    setupFollower();
    initTempo();
    updateTitle();
    updatePageIndicator();
    updateViewUi();
    renderPageMap();
    if (S.pdf && S.view !== S.pdf) sheetChanged();
    if (S.pdf) resolveLayout(token, savedEntry);
    host?.publish();
    return true;
  } catch (e) {
    console.error(e);
    if (remote) throw e; // das Tablet meldet es selbst und versucht es später erneut
    toast(tr`Laden fehlgeschlagen: ${said(e)}`, { error: true, ms: 6000 });
    if (!S.view) showEmpty();
  } finally {
    if (token === S.pending) body.classList.remove('loading');
  }
}

// ---- Taktlängen: Takte, die nicht aufgehen, im Notensatz markieren ----

const BARS_KEY = 'leggio.taktlaengen', BARS_MAX = 500;
/** Hash der Noten → 'seen' (schon gemeldet) oder 'off' (nicht markieren) */
function barNotes() { try { return JSON.parse(localStorage.getItem(BARS_KEY)) || {}; } catch { return {}; } }
function setBarNote(value) {
  const { hash } = S.files.xml, { [hash]: _, ...rest } = barNotes();
  try { localStorage.setItem(BARS_KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest), [hash, value]].slice(-BARS_MAX)))); } catch { /* voll: gilt dann nur jetzt */ }
}
function checkBars() {
  try { S.offBars = offBars(S.xmlText); } catch (e) { console.warn('Taktlängen:', e.message); return; }
  const n = S.offBars.length;
  if (!n) return;
  const known = barNotes()[S.files.xml.hash];
  if (known !== 'off') S.view.setOffBars(S.offBars);
  if (known) return;
  setBarNote('seen');
  toast(n === 1 ? tr('Ein Takt geht nicht auf. Er ist im Blatt markiert, mehr dazu hinter dem Stücktitel.') : tr`${n} Takte gehen nicht auf. Sie sind im Blatt markiert, die Liste steht hinter dem Stücktitel.`, { ms: 8000 });
}
function renderOffBars() {
  const list = S.offBars || [];
  $('#barsPanel').hidden = !list.length;
  if (!list.length) return;
  $('#chkOffBars').checked = barNotes()[S.files.xml.hash] !== 'off';
  $('#offBars').replaceChildren(...list.map((m) => {
    const b = document.createElement('button');
    b.className = 'key mid';
    b.textContent = tr`Takt ${m.number}: ${m.mark}`;
    b.title = m.reason;
    b.onclick = () => { pult.close(); manualShow(S.view.pageOfMeasure(m.mi)); };
    return b;
  }));
}
$('#chkOffBars').onchange = (e) => {
  e.target.blur();
  setBarNote(e.target.checked ? 'seen' : 'off');
  S.view.setOffBars(e.target.checked ? S.offBars : []);
};

async function attachScoreToPdf(xml) {
  try {
    const text = await scoreTextFrom(xml);
    const score = parseScore(text, xml.name);
    if (!score) return;
    if (S.view !== S.pdf) closeSet(); // gesetzt wären noch die alten Noten
    S.score = score; S.xmlText = text; S.range = null; tabletView = null;
    hard.clear();
    S.files.xml = { name: xml.name, hash: await hashBytes(xml.bytes) };
    if (S.doc?.pageMapAuto || !validPageMap(S.doc.pageMap, S.pdf.pageCount)) {
      S.doc.pageMap = evenPageMap(S.pdf.pageCount);
      S.doc.pageMapAuto = true;
    }
    setupFollower();
    initTempo();
    updateTitle();
    renderPageMap();
    resolveLayout(S.pending, null);
    host?.publish();
    terms.refresh();
    toast(tr`Noten „${score.title || xml.name}“ mit der PDF verbunden.`);
  } catch (e) {
    toast(tr`MusicXML konnte nicht geladen werden: ${said(e)}`, { error: true });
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
    if (!withPdf) return loadScore({ xml, demo: 'xml' });
    const pdf = await fetchItem(DEMO.pdf);
    let pm = null;
    try { const r = await fetch(DEMO.pagemap); if (r.ok) { const j = await r.json(); pm = Array.isArray(j) ? j : j.pageMap; } } catch { /* optional */ }
    return loadScore({ pdf, xml, pageMapDefault: pm, demo: 'pdf' });
  } catch (e) {
    toast(tr`Demo konnte nicht geladen werden (${said(e)}). Läuft Leggio über start.bat?`, { error: true, ms: 6000 });
  }
}

function destroyView() {
  falling.close();
  flushSave(); // solange S.doc noch zu dieser Ansicht gehört
  zuschnitt.close();
  if (S.pdf && S.pdf !== S.view) S.pdf.destroy();
  S.pdf = null; body.classList.remove('has-pdf');
  if (S.view) { S.view.destroy(); S.view = null; chords.refresh(); fingers.refresh(); terms.reload(); }
  stage.textContent = '';
}

function showEmpty() {
  stopListening();
  destroyView();
  hidePassMenu();
  S.kind = 'empty'; lessons?.opened(null); S.offBars = []; S.song = null; S.source = null; S.score = null; S.doc = null; S.follower = null; S.turner = null;
  S.layout = null; S.layoutStatus = 'none'; S.layoutError = ''; S.layoutJob = null; S.tempo = null; S.lastClick = null;
  S.libPath = null; S.state = null; S.range = null; S.ask = -1; tabletView = null;
  hard.clear();
  updateVoices();
  updateFollowUi(true);
  updateTempoUi();
  updateRepeatsUi();
  body.dataset.view = 'empty';
  body.classList.remove('has-score', 'has-song');
  annots.setDoc(null);
  setTool('none');
  pult.close();
  pult.sync();
  document.title = 'Leggio';
  $('#empty').scrollTop = 0; // das eben geschlossene Stück steht vorn
  refreshLibrary();
  host?.publish();
}

// ---- Eingefügtes Lied (Text mit Akkorden) als Klaviernoten ----

/** Öffnen, oder nach einer Änderung neu setzen. Der Hash hängt nur am Lied, so bleiben Eintragungen auch in anderer Tonart. */
async function openSong(id, change = null) {
  const old = findSong(id);
  if (!old) { toast(tr('Dieses Lied ist nicht mehr gespeichert.'), { error: true }); return; }
  const song = { ...old, ...change }, bar = change ? firstBar() : 0;
  try {
    const { songToMusicXML } = await import('./chords/piano.js');
    const text = new TextEncoder();
    saveSong(song);
    const ok = await loadScore({ song, xml: { kind: 'xml', name: `${song.title}.musicxml`, bytes: text.encode(songToMusicXML(song)), hash: await hashBytes(text.encode(`leggio.lied:${id}`)) } });
    if (bar && S.song?.id === id) S.view.showPage(S.view.pageOfMeasure(bar), { animate: false });
    return ok;
  } catch (e) { toast(said(e), { error: true }); }
}
/** Erster Takt der Seite, die gerade zu sehen ist */
const firstBar = () => S.view?.pageMap?.()[S.view.page - 1]?.firstMeasureIndex || 0;
function updateSongUi() {
  body.classList.toggle('has-song', !!S.song);
  if (!S.song) return;
  const { key, keyText } = inKey(S.song.song, S.song), pattern = patternOf(S.song);
  $('#songKey').textContent = key.minor ? tr`${keyText}-Moll` : tr`${keyText}-Dur`;
  $$('[data-pattern]').forEach((b) => press(b, b.dataset.pattern === pattern));
  $('#chkCount').checked = countsIn(S.song);
}
const changeSong = (change) => openSong(S.song.id, change);
$('#btnKeyDown').onclick = () => changeSong({ semitones: turnKey(S.song.semitones, -1) });
$('#btnKeyUp').onclick = () => changeSong({ semitones: turnKey(S.song.semitones, 1) });
$$('[data-pattern]').forEach((b) => { b.onclick = () => changeSong({ pattern: b.dataset.pattern }); });
$('#chkCount').onchange = (e) => {
  S.song.count = e.target.checked; e.target.blur();
  try { saveSong({ ...findSong(S.song.id) || S.song, count: S.song.count }); } catch (err) { toast(said(err), { error: true }); }
  S.input?.sim?.setCount(S.song.count);
};
$('#btnSongText').onclick = () => { flushSave(); location.href = `akkorde.html?lied=${encodeURIComponent(S.song.id)}`; };

// ---- Regal (Startseite) ----

/**
 * Ein Stück aus dem Regal öffnen; jeder Weg vom Regal zu den Noten geht hier durch.
 * @param {{path?:string, score?:string, stored?:string, demo?:string, name:string}} p  aus dem Noten-Ordner, dem Browser oder die Demo
 * @param {string} [act]  womit es losgeht: play | practice
 * @param {boolean} [fresh]  nie mit dem verbinden, was gerade offen ist
 * @returns {Promise<boolean>}  ist es jetzt offen?
 */
async function openPiece(p, act, fresh = false) {
  let ok;
  try {
    if (p.path) {
      const files = [await libMod.fetchLibraryFile(p.path)];
      if (p.score) files.push(await libMod.fetchLibraryFile(p.score));
      ok = await openFiles(files, { libPath: p.path, fresh });
    } else if (p.notesFile) {
      const [pdf, xml] = await Promise.all([p.file, p.notesFile].map(fetchItem));
      ok = await loadScore({ pdf, xml, demo: p.demo });
    } else if (p.demo) ok = await loadDemo(p.demo === 'pdf');
    else {
      const e = await omrStore?.getEntry(p.stored);
      if (!e?.pdf) throw new Error(marked('nicht mehr gespeichert'));
      ok = await loadScore({ pdf: { kind: 'pdf', name: e.name, bytes: new Uint8Array(await e.pdf.arrayBuffer()) } });
    }
    if (act && S.score) setActivity(act);
  } catch (e) { toast(tr`Konnte „${p.name}“ nicht öffnen: ${said(e)}`, { error: true }); }
  return !!ok;
}
const studioUrl = (p) => `einlesen.html?${p.path ? `lib=${encodeURIComponent(p.path)}` : `stueck=${p.stored}`}`;
const annotCount = (hash) => loadAnnotationDoc(hash).items.length;
/** Alles vergessen, was der Browser zu einem Stück gespeichert hat (nach endgültigem Löschen). */
async function forgetPiece(hash) {
  await omrStore?.deleteEntry(hash);
  deleteAnnotationDoc(hash);
  await backup.forget(hash);
  localStorage.removeItem(`leggio.ws.switches.${hash}`);
  libMod.forgetRecent(hash);
}
// ---- Klavierkurs (src/ui/lessons.js) ----

const lessonKeys = { now: $('#btnLesson'), step: $('#lessonStep'), ask: $('#lessonAsk') };
const lessons = TABLET ? createLessons(lessonKeys, {
  listen: () => { if (!S.listening || S.remote?.play) toggleListening(); },
  play: () => { jumpToPerf(0); if (!S.remote?.play) togglePlay(); },
  again: () => { if (S.ear) jumpToPerf(0); else tablet.follow({ again: true }); },
  close: () => tabShelf.page('learn'),
}, {
  progress: () => tabShelf?.progress() || {}, open: (id) => tabShelf.openLesson(id), can: () => !!tabShelf?.canLearn, score: () => S.score, passed: (how) => tablet.follow({ passed: how }),
}) : createLessons(lessonKeys, {
  open: async (lesson, text) => {
    const ok = await loadScore({ xml: { kind: 'xml', name: `${tr(lesson.title)}.musicxml`, bytes: new TextEncoder().encode(text) }, lesson });
    if (ok) { setTool('none'); setActivity('practice'); }
    return ok;
  },
  listen: () => { stopListening(); startListening(); },
  play: () => { stopListening(); jumpToPerf(0); startListening('sim', true); },
  again: () => jumpToPerf(0), changed: () => host?.stateChanged(),
  close: () => { showEmpty(); shelf?.showCourse(); },
});

const shelf = TABLET || !libMod ? null : createShelf({
  host: $('#library'), aside: $('#asideBar'), box: $('#shelfHead'), scroll: $('#empty'), nav: $('#shelfNav'), navHome: $('#shelfNavHome'), search: $('#shelfSearch'),
  maps: $('#shelfMaps'), info: $('#shelfInfo'), bin: $('#btnBin'), binCount: $('#binCount'),
}, { open: openPiece, read: (p) => { location.href = studioUrl(p); }, store: omrStore, lessons, written: async (hash) => { await backup.sync(hash); return annotCount(hash); }, forget: forgetPiece, toast });
function refreshLibrary() {
  if (S.kind !== 'empty') return;
  const songs = TABLET ? [] : loadSongs().slice(0, 3);
  $('#songsRecent').replaceChildren(...songs.map((s) => Object.assign(document.createElement('a'), { href: `index.html?lied=${encodeURIComponent(s.id)}`, textContent: s.title, onclick: (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); openSong(s.id); } })));
  $('#songsHint').hidden = songs.length > 0;
  shelf?.refresh().catch((e) => console.warn(e));
}

/**
 * Von außen kommende Dateien (hineingezogen oder ausgewählt): in den Noten-Ordner legen, dann öffnen. Mehrere Stücke
 * bleiben im Regal stehen. Ohne Noten-Ordner, oder für Noten zu einer offenen PDF, wie bisher nur öffnen.
 */
async function takeIn(fileList) {
  const files = [...fileList];
  if (!files.length || TABLET) return;
  const lib = await libMod?.fetchLibrary();
  let items;
  try { items = await Promise.all(files.map(readFileItem)); } catch (e) { toast(tr`Datei konnte nicht gelesen werden: ${said(e)}`, { error: true }); return; }
  const good = items.filter((i) => i.kind);
  if (!lib || !good.length || (S.pdf && !good.some((i) => i.kind === 'pdf'))) { openFiles(files); return; }
  if (good.length < items.length) sayUnknown(items.filter((i) => !i.kind));
  if (localStorage.getItem('leggio.ablage') !== '1') {
    const answer = await askStore(lib.dir);
    if (answer === 'folder') { pult.topic('app', 'folder'); return; }
    if (answer === 'look') { openFiles(files); return; }
    if (answer !== 'store') return;
    localStorage.setItem('leggio.ablage', '1');
  }
  let pieces;
  try { pieces = await shelf.store(() => libMod.storeFiles(good, lib.files, hashBytes)); } catch (e) { toast(tr`Ins Regal legen ging nicht: ${said(e)}`, { error: true, ms: 6000 }); refreshLibrary(); return; }
  if (pieces.some((p) => p.kept)) toast(tr('Im Noten-Ordner liegen schon Noten zu dieser PDF. Sie bleiben unverändert.'), { ms: 6000 });
  if (pieces.length === 1) {
    toast(pieces[0].known ? tr`„${pieces[0].name}“ steht schon im Regal.` : tr`„${pieces[0].name}“ steht jetzt im Regal.`);
    await openPiece(pieces[0]);
    return;
  }
  for (const p of [...pieces].reverse()) libMod.rememberRecent({ name: p.path.split('/').pop(), libPath: p.path, hash: p.hash, kind: /\.pdf$/i.test(p.path) ? 'pdf' : 'xml' });
  if (S.kind !== 'empty') showEmpty();
  await shelf?.list();
  shelf?.showAll();
  toast(tr`${pieces.length} Stücke liegen im Regal.`);
  await shelf?.offerReading(pieces.map((p) => p.hash).filter(Boolean));
}

/** Noten ohne PDF Takt für Takt ändern: auf der Seite „Noten bearbeiten“ (src/edit/page.js). */
async function openEdit() {
  const { xml, demo } = S.source, { hash, name } = S.files.xml;
  flushSave();
  try {
    await omrStore.putEntry({ hash, name, original: await xmlTextFrom(xml), libPath: xml.libPath, demo });
    location.href = `bearbeiten.html?stueck=${hash}`;
  } catch (e) { toast(tr`„Noten bearbeiten“ konnte nicht geöffnet werden: ${said(e)}`, { error: true }); }
}
const canEdit = () => S.kind === 'xml' && !!S.source && !!S.score && !TABLET;

/** Noten zu dieser PDF einlesen oder prüfen: auf der Seite „Noten einlesen“, mit dem, was hier schon da ist. */
async function openStudio() {
  if (canEdit()) return openEdit();
  if (!S.pdf || TABLET) return;
  flushSave();
  const { hash, name } = S.files.pdf;
  // Im Noten-Ordner? Dann von dort, damit das Ergebnis wieder neben der PDF landet
  const path = S.libPath || libMod?.loadRecent().find((r) => r.hash === hash)?.libPath;
  if (path && (await libMod.fetchLibrary())?.files.some((f) => f.path === path)) { location.href = studioUrl({ path }); return; }
  try {
    const saved = await omrStore.getEntry(hash);
    if (!saved?.pdf) await omrStore.putEntry({ hash, name, pdf: new Blob([await S.pdf.doc.getData()], { type: 'application/pdf' }) });
    if (!saved?.xml && S.xmlText) sessionStorage.setItem('leggio.stueck.xml', JSON.stringify({ hash, name: S.files.xml.name, xml: S.xmlText }));
    location.href = studioUrl({ stored: hash });
  } catch (e) { toast(tr`„Noten einlesen“ konnte nicht geöffnet werden: ${said(e)}`, { error: true }); }
}

const pagesText = (n) => (n === 1 ? tr`${n} Seite` : tr`${n} Seiten`);
const barsText = (n) => (n === 1 ? tr`${n} Takt` : tr`${n} Takte`);

function updateTitle() {
  const t = S.score?.title || (S.files.pdf || S.files.xml)?.name?.replace(/\.[^.]+$/, '') || '–';
  $('#pieceTitle').textContent = $('#pieceName').textContent = t;
  document.title = `${t} – Leggio`;
  body.classList.toggle('has-score', !!S.score);
  $('#btnCheck').hidden = !S.pdf && !canEdit();
  $('#btnCheck').title = S.pdf ? tr('Erkannte Noten mit der PDF vergleichen und korrigieren') : tr('Noten Takt für Takt ansehen und ändern');
  updateAutoTurnUi();
  updateSongUi();
  renderOffBars();
  const n = S.score?.measures.length;
  $('#pieceInfo').textContent = [
    S.pdf ? `PDF, ${pagesText(S.pdf.pageCount)}` : S.song ? tr('Lied') : tr('Notensatz'),
    S.score ? barsText(n) : tr('noch nicht eingelesen'),
  ].join(', ');
  $('#btnListen').disabled = !S.follower;
  pult.sync();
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

/** Seitenanfänge als kleine Seiten: Kasten um den ersten Takt, darunter seine Nummer zum Ändern. */
let pmThumbs = { doc: null, canvas: new Map() };
let pmWatch = null;
function renderPageMap() {
  const box = $('#pmBody');
  pmWatch?.disconnect();
  if (S.kind !== 'pdf' || !S.doc || TABLET || !pult.more) { box.textContent = ''; return; }
  updateLayoutUi();
  const doc = S.view.doc;
  if (pmThumbs.doc !== doc) pmThumbs = { doc, canvas: new Map() };
  // Vorschauen erst zeichnen, wenn sie ins Bild kommen
  pmWatch = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { pmWatch.unobserve(e.target); drawPageThumb(doc, +e.target.dataset.page, e.target); }
  }, { root: box, rootMargin: '200px' });
  box.replaceChildren(...S.doc.pageMap.map((entry) => {
    const card = document.createElement('article');
    const size = S.view.pageSizes[entry.page - 1];
    const go = document.createElement('button');
    go.className = 'cover'; go.title = tr`Seite ${entry.page} zeigen`; go.dataset.page = entry.page;
    go.style.aspectRatio = `${size.w} / ${size.h}`;
    go.onclick = () => { pult.close(); manualShow(entry.page); };
    const r = S.score && S.layout ? measureRect(S.layout, entry.firstMeasureIndex) : null;
    if (r?.page === entry.page) {
      const frame = document.createElement('i');
      Object.assign(frame.style, { left: `${r.x0 * 100}%`, top: `${r.top * 100}%`, width: `${(r.x1 - r.x0) * 100}%`, height: `${(r.bottom - r.top) * 100}%` });
      go.append(frame);
    }
    const lab = document.createElement('label');
    const inp = document.createElement('input');
    inp.className = 'num'; inp.inputMode = 'numeric'; inp.autocomplete = 'off';
    inp.value = S.score ? measureLabel(entry.firstMeasureIndex) : '';
    inp.disabled = !S.score || entry.page === 1;
    inp.onfocus = () => inp.select();
    inp.onkeydown = (e) => { if (e.key === 'Enter') inp.blur(); };
    inp.onchange = () => {
      const mi = findMeasureByNumber(inp.value.trim());
      if (mi == null) { toast(tr`Takt „${inp.value}“ nicht gefunden`, { error: true }); inp.value = measureLabel(entry.firstMeasureIndex); return; }
      entry.firstMeasureIndex = mi;
      S.doc.pageMapAuto = false;
      pageMapChanged();
    };
    lab.append(tr`S. ${entry.page} ab Takt`, inp);
    card.append(go, lab);
    pmWatch.observe(go);
    return card;
  }));
}
async function drawPageThumb(doc, page, cover) {
  let c = pmThumbs.canvas.get(page);
  if (!c) {
    try {
      const bmp = await doc.render(page, 260 / doc.sizes[page - 1].w);
      c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
    } catch { return; } // Stück inzwischen geschlossen
    if (pmThumbs.doc === doc) pmThumbs.canvas.set(page, c);
  }
  cover.prepend(c);
}

function pageMapChanged() {
  // monoton halten
  const pm = S.doc.pageMap;
  for (let i = 1; i < pm.length; i++) if (pm[i].firstMeasureIndex < pm[i - 1].firstMeasureIndex) pm[i].firstMeasureIndex = pm[i - 1].firstMeasureIndex;
  scheduleSave();
  rebuildTurner(true);
  renderPageMap();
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
  press($('#btnPmLearn'), S.learn);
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
  toast(tr`Seite ${nextPage} beginnt bei Takt ${measureLabel(mi)}`, { ms: 1800 });
}

// ---------------------------------------------------------------------------
// Takt-Layout: wo stehen die Takte auf den PDF-Seiten?

/**
 * Layout finden: beim Einlesen gespeichert → im Annotationsdokument zwischengespeichert → neu
 * berechnen (Notenlinien und Taktstriche in der PDF suchen, Takte zuordnen). Läuft im Hintergrund.
 */
async function resolveLayout(token, saved) {
  // eigener Auftrag je Aufruf: eine neue Partitur zur selben PDF bricht die laufende Suche ab
  const job = (S.layoutJob = {});
  const stale = () => token !== S.pending || job !== S.layoutJob;
  S.layout = null; S.layoutStatus = 'none'; S.layoutError = ''; S.layoutProgress = 0;
  S.pdf?.setMeasureLayout(null);
  updateLayoutUi();
  if (!S.pdf?.doc || !S.score || !S.xmlText) return;
  const want = { measureCount: S.score.measures.length, pageCount: S.pdf.pageCount };
  if (TABLET) {
    // Der Laptop hat die Takte schon gesucht oder ist dabei; das Ergebnis kommt als Teil des Dokuments.
    // Ohne await davor: sonst käme eine Meldung „nicht gefunden“ vom Laptop zu früh und ginge verloren.
    if (validLayout(S.doc?.layout, want)) applyLayout(S.doc.layout);
    else { S.layoutStatus = 'searching'; updateLayoutUi(); }
    return;
  }
  const xmlText = S.xmlText;
  const key = await hashBytes(new TextEncoder().encode(xmlText));
  if (stale()) return;
  const usable = (l) => (l?.scoreKey === key && validLayout(l, want) ? l : null), edits = saved?.review?.boxEdits;
  let { layout: lay, stale: old } = pickLayout(usable(saved?.layout), usable(S.doc?.layout), !!(edits?.ignore?.length || edits?.merge?.length));
  if (lay && host && S.doc.layout?.scoreKey !== key) { S.doc.layout = lay; scheduleSave(); }
  if (lay && old) {
    applyLayout(lay); // damit geht es sofort los, ersetzt wird es nur durch ein sicheres
    const mod = await import('./view/pageanalysis.js');
    if (stale()) return;
    const next = await mod.analyzePdfLayout(S.pdf.doc, xmlText, { scoreKey: key, isCancelled: stale, beforePage: () => S.pdf?.whenIdle() }).catch((e) => { if (!stale()) console.warn('Takt-Layout erneuern:', e?.message, e); return null; });
    if (stale() || !next) return;
    const better = next.exact && validLayout(next, want);
    S.doc.layout = better ? next : { ...lay, bars: next.bars }; // sonst gilt das alte als geprüft
    scheduleSave();
    if (better) applyLayout(next);
    return;
  }
  if (!lay) {
    S.layoutStatus = 'searching'; S.layoutProgress = 0; updateLayoutUi();
    try {
      const mod = await import('./view/pageanalysis.js');
      lay = await mod.analyzePdfLayout(S.pdf.doc, xmlText, {
        scoreKey: key,
        isCancelled: stale,
        beforePage: () => S.pdf?.whenIdle(), // erst die sichtbaren Seiten zeichnen
        onProgress: (d, n) => { S.layoutProgress = d / n; updateLayoutUi(); },
      });
    } catch (e) {
      if (stale()) return; // Stück inzwischen geschlossen
      console.warn('Takt-Layout:', e?.message, e);
      S.layoutError = e.message || String(e);
      lay = null;
    }
    if (stale()) return;
    if (!lay || !validLayout(lay, want)) {
      S.layoutStatus = 'failed';
      host?.stateChanged();
      if (lay && !S.layoutError) S.layoutError = tr`Layout passt nicht (${lay.measures.length} Takte im Layout, ${want.measureCount} in der Partitur).`;
      updateLayoutUi();
      toast(tr('Die Takte wurden im Notenbild nicht gefunden. Markierung und „Hier bin ich“ sind deshalb nur grob (Taste D zeigt Details).'), { error: true, ms: 6000 });
      return;
    }
    S.doc.layout = lay;
    scheduleSave();
  }
  applyLayout(lay);
}

/** Ansicht „Zeilen“: wo die gedruckten Zeilenköpfe enden. Einmal je Stück, danach steht es im Layout. */
async function findRowCut(view, lay) {
  if (view.cutFor === lay || !S.xmlText) return;
  view.cutFor = lay;
  const stale = () => S.pdf !== view || S.layout !== lay;
  try {
    const mod = await import('./view/pageanalysis.js');
    const cut = await mod.analyzeRowCut(view.doc, S.xmlText, lay, { isCancelled: stale, beforePage: () => view.whenIdle() });
    if (!cut || stale()) return;
    lay.cut = cut;
    if (S.doc.layout === lay) scheduleSave();
    view.refreshCut();
  } catch (e) { console.warn('Zeilen schneiden:', e?.message, e); } // dann bleiben die alten Köpfe stehen
}

/** Wo die Schläge im Druck stehen, für die Markierung beim Spielen. Einmal je Stück, danach steht es im Layout. */
async function findBeatSpots(lay) {
  if (TABLET || lay.spots || !S.xmlText) return; // das Tablet bekommt sie vom Laptop
  const view = S.pdf, stale = () => S.pdf !== view || S.layout !== lay;
  try {
    const mod = await import('./view/pageanalysis.js');
    const spots = await mod.analyzeBeatSpots(view.doc, S.xmlText, lay, { isCancelled: stale, beforePage: () => view.whenIdle() });
    if (!spots || stale()) return;
    // „Gesetzt“ rechnet mit den Schlägen im Druck: Was dort schon eingetragen ist, bleibt an seiner Note und zieht im Druck nach
    const set = S.kind === 'xml' && S.view.print ? S.view : null;
    const fresh = set ? annots.items.filter((it) => !set.before.has(it.id)).map((it) => [it, set.placeOf(it.anchor)]) : [];
    lay.spots = spots;
    if (S.doc.layout === lay) scheduleSave();
    if (set) { annots.reanchor(fresh.flatMap(([it, at]) => { const anchor = at && set.anchorAt(at); return anchor ? [[it, anchor]] : []; })); annots.render(); }
    fingers.refresh();
    updateStatus();
  } catch (e) { if (!stale()) console.warn('Schläge im Druck suchen:', e?.message, e); } // dann läuft die Markierung gleichmäßig durch den Takt
}

function applyLayout(lay) {
  if (lay.spots && !validSpots(lay)) delete lay.spots;
  S.layout = lay; S.layoutStatus = 'ready'; S.layoutError = '';
  S.pdf.labelFor = (mi) => measureLabel(mi);
  S.pdf.setMeasureLayout(lay);
  updateVoices();
  if (S.view.continuous) { annots.render(); updatePageIndicator(); }
  const P = S.pdf.pageCount;
  if (S.doc.pageMapAuto || !validPageMap(S.doc.pageMap, P)) {
    S.doc.pageMap = pageMapFromLayout(lay, P);
    S.doc.pageMapAuto = true; // weiterhin automatisch: ein besseres Layout darf es ersetzen
    pageMapChanged();
  } else renderPageMap(); // Kästen um die ersten Takte
  const cov = layoutCoverage(lay);
  if (cov < 0.9) toast(tr`Nur ${Math.round(cov * 100)} % der Takte im Notenbild gefunden, die Markierung kann stellenweise fehlen.`, { ms: 5000 });
  updateLayoutUi();
  annots.render();
  chords.refresh();
  fingers.refresh();
  updateStatus();
  findBeatSpots(lay);
}

let pmDone = null; // alles gefunden: die Seiten stehen zugeklappt da, bis sie jemand sehen will
function updateLayoutUi() {
  let html = '', done = false;
  if (!S.pdf) html = '';
  else if (!S.score) html = tr('Welcher Takt auf welcher Seite beginnt, steht hier, sobald die Noten eingelesen sind.');
  else if (S.layoutStatus === 'searching') html = tr`Die Takte werden im Notenbild gesucht … ${Math.round((S.layoutProgress || 0) * 100)} %`;
  else if (S.layoutStatus === 'ready') {
    const auto = JSON.stringify(S.doc.pageMap) === JSON.stringify(pageMapFromLayout(S.layout, S.pdf.pageCount));
    const n = S.layout.measures.filter(Boolean).length;
    done = auto;
    html = tr`<b>${n} von ${S.layout.measures.length} Takten</b> im Notenbild gefunden${S.layout.source === 'einlesen' ? tr(' und beim Einlesen geprüft') : ''}. ${auto ? tr('Die Seitenanfänge kommen von dort, zu tun ist nichts.') : tr('Die Seitenanfänge sind von Hand geändert.')}`;
  } else if (S.layoutStatus === 'failed') html = tr('<b class="bad">Die Takte wurden im Notenbild nicht gefunden.</b> Trag die Seitenanfänge ein, oder lass sie Leggio beim Spielen lernen.');
  $('#pmStatus').innerHTML = html;
  if (pmDone !== done) { pmDone = done; $('#pmBox').open = !done; }
  $('#pmActions').hidden = !S.score;
  $('#btnPmLayout').disabled = $('#btnPmFrames').disabled = S.layoutStatus !== 'ready';
  press($('#btnPmFrames'), S.debug);
  if (S.debug) updateDebug();
}

/** Takt, in dem man `beats` Schläge nach der aktuellen Stelle sein wird (Wiederholungen beachtet). */
function measureAhead(st, beats) {
  const pm = S.score?.performanceMeasures;
  if (!pm?.length || st?.perfBeat == null) return st?.measureIndex ?? null;
  return pm[performedAt(pm, st.perfBeat + beats)].measureIndex;
}

/** Stelle in `pm` (Takte in Spielreihenfolge), die bei `beat` gespielt wird. */
function performedAt(pm, beat) {
  let lo = 0, hi = pm.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pm[mid].perfBeat <= beat + 1e-9) lo = mid; else hi = mid - 1; }
  return lo;
}

/** Der gespielte Takt und alle danach, in Spielreihenfolge (mit Wiederholungen). */
function* measuresFrom(st) {
  yield st.measureIndex;
  const pm = S.score?.performanceMeasures;
  if (!pm?.length || st.perfBeat == null) return;
  for (let k = performedAt(pm, st.perfBeat) + 1; k < pm.length; k++) yield pm[k].measureIndex;
}

// ---------------------------------------------------------------------------
// Fehlersuche: Taktrahmen über den Noten und eine kleine Infotafel

function setDebug(on) {
  S.debug = !!on;
  body.classList.toggle('debug', S.debug);
  S.pdf?.setDebug(S.debug);
  $('#debugPanel').hidden = !S.debug;
  $('#chkDebug').checked = S.debug;
  updateLayoutUi();
  updateDebug();
}

function updateDebug() {
  if (!S.debug) return;
  const v = S.view;
  const st = S.state;
  const rows = [];
  const add = (k, val) => rows.push(`<dt>${k}</dt><dd>${val}</dd>`);
  const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  add(tr('Ansicht'), v ? `${S.kind}${S.kind === 'pdf' ? tr` · ${v.continuous ? tr('Zeilen') : v.fit === 'width' ? tr('Breite') : tr('Höhe')} · ${pagesText(v.spreadCount || 1)} · Zoom ${(v.zoom || 1).toFixed(2)}` : ''}` : '–');
  if (S.kind === 'pdf') {
    add(tr('Takt-Layout'), esc(S.layoutStatus === 'ready' ? describeLayout(S.layout) : S.layoutStatus === 'searching' ? tr`wird gesucht … ${Math.round((S.layoutProgress || 0) * 100)} %` : S.layoutStatus === 'failed' ? tr`nicht gefunden ${said(S.layoutError)}` : tr('keins')));
    if (S.layout?.log?.length) add(tr('Zuordnung'), esc(S.layout.log.slice(0, 3).map(said).join(' · ')));
    add(tr('Seitenanfänge'), esc((S.doc?.pageMap || []).map((p) => `S.${p.page}:T.${measureLabel(p.firstMeasureIndex)}`).join(' ')));
  }
  add(tr('Sichtbar'), v ? esc(v.visiblePages().join(', ')) : '–');
  if (st) {
    const b = beatInMeasure(st);
    add(tr('Position'), tr`Takt ${esc(measureLabel(st.measureIndex))} (Index ${st.measureIndex}) · Schlag ${b != null ? b.toFixed(2) : '–'} · perf ${st.perfIndex}`);
    add(tr('Verfolgung'), `${Math.round((st.confidence ?? 0) * 100)} % · ${st.tempoBpm ? `♩ = ${Math.round(st.tempoBpm)}` : ''}${st.lines ? tr` · nur Notenzeile ${st.lines.map((l) => l.replace(/^\d+/, (p) => +p + 1)).join(', ')} (Stimme/Zeile)` : ''}${st.lost ? tr(' · verloren') : ''}`);
  }
  if (S.tempo) add(tr('Stücktempo'), `${unitGlyph(S.tempo.beatUnit, S.tempo.dots)} = ${S.tempo.bpm} (♩ = ${Math.round(quarterBpm(S.tempo))})`);
  const c = S.lastClick;
  if (c) {
    const r = S.layout ? measureRect(S.layout, c.measureIndex) : null;
    add(tr('Letzter Klick'), tr`Seite ${c.page} · x ${c.x.toFixed(3)} · y ${c.y.toFixed(3)} → Takt ${esc(measureLabel(c.measureIndex))}, Schlag ${c.beat.toFixed(2)}<br><small>${esc(c.how)}${r ? tr` · Kasten x ${r.x0.toFixed(3)}–${r.x1.toFixed(3)}, y ${r.top.toFixed(3)}–${r.bottom.toFixed(3)} auf S.${r.page}` : ''}</small>`);
  }
  add(tr('Eingabe'), esc(`${tr(INPUT_NAME[settings.input])}${settings.input === 'audio' ? tr` · ${settings.audioDeviceLabel || tr('Standard')} · Freigabe: ${micPermission}` : ''}`));
  $('#debugPanel').innerHTML = tr`<div class="dbg-head">Fehlersuche <span>Taste D schließt</span></div><dl>${rows.join('')}</dl>`;
}

// ---------------------------------------------------------------------------
// Stücktempo („♪. = 92“)

function initTempo() {
  if (!S.score) { S.tempo = null; updateTempoUi(); return; }
  if (S.tempoScore !== S.score) { S.tempoScore = S.score; S.scoreTempoBpm = S.score.tempoBpm; }
  S.tempo = songTempo() || normalizeTempo(S.doc?.tempo) || defaultTempo({ ...S.score, tempoBpm: S.scoreTempoBpm }, S.xmlText);
  applyTempo(false);
}

/** Bei einem Lied gilt das Tempo, das beim Lied steht; das Liedblatt ändert dasselbe. */
function songTempo() {
  if (!S.song) return null;
  const own = normalizeTempo(S.doc?.tempo);
  return own && Math.round(quarterBpm(own)) === S.song.bpm ? own : defaultTempo({ ...S.score, tempoBpm: S.song.bpm }, S.xmlText);
}

/** Stücktempo übernehmen: Follower erwartet es, Simulator spielt es. */
function applyTempo(save = true) {
  if (!S.score || !S.tempo) return;
  const q = quarterBpm(S.tempo);
  S.score.tempoBpm = q; // Follower, Simulator und Blätterer rechnen in Vierteln pro Minute
  // auch während des Hörens: eine bewusste Tempoänderung soll der Follower sofort erwarten
  if (S.follower) S.follower.tempo = q;
  S.input?.sim?.setTempo?.(q, !!S.doc?.steadyTempo, S.doc?.swing ?? null);
  if (save && S.doc) { S.doc.tempo = { ...S.tempo }; scheduleSave(); }
  if (save && S.song) { S.song.bpm = Math.round(q); try { saveSong({ ...findSong(S.song.id) || S.song, bpm: S.song.bpm, bpmSet: true }); } catch (e) { console.warn(e); } }
  updateTempoUi();
}

/** „Tempowechsel mitspielen“ steht im Dokument des Stücks, damit Laptop und Tablet dasselbe zeigen. */
function toggleSteadyTempo() {
  if (!S.score || !S.doc) return;
  if (S.doc.steadyTempo) delete S.doc.steadyTempo; else S.doc.steadyTempo = true;
  saveNow();
  applyTempo(false);
}

/** Spielweise des Stücks wählen; die gedruckte wird nicht eigens gespeichert, damit ein Wechsel mitten im Stück erhalten bleibt. */
function setSwing(style, ratio = S.doc?.swing?.ratio) {
  if (!S.score || !S.doc) return;
  const own = { ...(style !== (printedSwing(S.score)?.style || 'straight') && { style }), ...(ratio && { ratio }) };
  if (Object.keys(own).length) S.doc.swing = own; else delete S.doc.swing;
  saveNow();
  applyTempo(false);
}

/** Stärke zu einer der drei Tasten */
const ratioOf = (key) => Number(key.dataset.ratio) || SWING_RATIO.usual;

function updateSwingUi() {
  $('#tempoSwing').hidden = !S.score;
  if (!S.score) return;
  const { style, ratio } = swingInUse(S.score, S.doc?.swing), printed = printedSwing(S.score);
  for (const b of document.querySelectorAll('[data-swing]')) press(b, b.dataset.swing === style);
  $('[data-swing="eighth"]').disabled = !canSwingEighths(S.score);
  $('#swingRow').hidden = style === 'straight';
  for (const b of document.querySelectorAll('[data-ratio]')) press(b, Math.abs(ratioOf(b) - ratio) < 0.01);
  $('#swingHint').textContent = printed && printed.style !== 'straight' ? tr('In den Noten steht Swing. Leggio spielt ihn so vor.') : canSwingEighths(S.score) ? tr('Gilt, wenn Leggio vorspielt.') : tr('Achtel lassen sich hier nicht swingen: Sie sind schon der Grundschlag.');
}

function updateTempoUi() {
  updateSwingUi();
  $('#tempoChanges').hidden = !(S.score && tempoWarp(S.score));
  $('#chkTempoChanges').checked = !S.doc?.steadyTempo;
  if (!S.tempo) return;
  const { beatUnit, dots, bpm } = S.tempo;
  const text = num(bpm);
  $('#tempoGlyph').textContent = unitGlyph(beatUnit, dots);
  $('#tempoBpm').textContent = text;
  $('#btnTempo').title = tr`Tempo: ${unitName(beatUnit, dots)} = ${text}. Tippen zum Ändern.`;
  const box = $('#tempoUnits');
  if (!box.childElementCount) {
    for (const u of BEAT_UNITS) {
      const b = document.createElement('button');
      b.className = 'key mid'; b.textContent = unitGlyph(u.beatUnit, u.dots);
      // gleiche Geschwindigkeit, nur anders gezählt (♩ = 120 → ♪ = 240)
      b.onclick = () => { S.tempo = convertTempo(S.tempo, u.beatUnit, u.dots); applyTempo(true); };
      box.append(b);
    }
  }
  BEAT_UNITS.forEach((u, i) => {
    box.children[i].title = unitName(u.beatUnit, u.dots);
    press(box.children[i], unitKey(u.beatUnit, u.dots) === unitKey(beatUnit, dots));
  });
  const inp = $('#inpBpm');
  if (document.activeElement !== inp) inp.value = text;
  const orig = S.scoreTempoBpm ? Math.round(S.scoreTempoBpm / unitQuarters(beatUnit, dots)) : null;
  $('#tempoHint').textContent = tr`${unitName(beatUnit, dots)} pro Minute${orig ? tr`, in den Noten steht ${orig}` : ''}. Ungefähr dieses Tempo erwartet Leggio beim Zuhören.`;
  inp.title = $('#tempoHint').textContent; // auf niedrigen Bildschirmen fehlt der Platz für den Hinweis
}

/** Geschätztes Tempo in der gewählten Bezugsnote. */
function tempoStatText(st) {
  const q = st?.tempoBpm && S.heardNote ? st.tempoBpm : null;
  if (!q) return '–';
  if (!S.tempo) return `${Math.round(q)}`;
  return `${unitGlyph(S.tempo.beatUnit, S.tempo.dots)} ${Math.round(q / unitQuarters(S.tempo.beatUnit, S.tempo.dots))}`;
}

function setTempoBpm(v) {
  if (!S.tempo || !(v > 0)) { updateTempoUi(); return; }
  S.tempo = { ...S.tempo, bpm: Math.max(10, Math.min(400, roundBpm(v))) };
  applyTempo(true);
}
$('#inpBpm').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { setTempoBpm(parseFloat(e.target.value.replace(',', '.'))); e.target.blur(); }
  else if (e.key === 'Escape') { e.target.blur(); updateTempoUi(); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setTempoBpm(S.tempo.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1)); }
});
$('#inpBpm').addEventListener('change', (e) => setTempoBpm(parseFloat(e.target.value.replace(',', '.'))));
$('#inpBpm').addEventListener('focus', (e) => e.target.select());
$('#inpBpm').addEventListener('blur', () => updateTempoUi());
for (const b of $$('[data-bpm]')) b.onclick = () => setTempoBpm(S.tempo.bpm + +b.dataset.bpm);

// ---------------------------------------------------------------------------
// Follower & PageTurner

function setupFollower() {
  S.follower = null; S.turner = null; S.turnerKey = '';
  S.ask = -1; passShown = -1; setText($('#passText'), '');
  hidePassMenu();
  if (S.score) applyPlayOrder(S.score, { skipRepeats: S.doc?.skipRepeats });
  updateRepeatsUi();
  updateVoices();
  if (!S.score) { updateTitle(); updateStatus(); return; }
  const FollowerClass = followMod?.HandFollower;
  if (!FollowerClass) { toast(tr('Mitverfolgen nicht verfügbar (hands.js fehlt).'), { error: true }); updateTitle(); return; }
  try {
    // Verfolgt der Laptop, geht „Hier bin ich“ vom Tablet dorthin
    S.follower = remote() ? { state: null, jumpTo: (pi) => tablet.jump(pi, S.score.skipRepeats) } : new FollowerClass(S.score);
    S.follower.onPosition?.((st) => { onFollowerState(st); host?.positionChanged(); tellEar(); });
  } catch (e) {
    console.error(e);
    S.follower = null;
    toast(tr`Mitverfolgen konnte nicht gestartet werden: ${said(e)}`, { error: true });
  }
  S.follower?.setMode?.(followMode());
  if (S.range && !S.score.performance.some(inRange)) { // etwa eine 1. Klammer, die jetzt ausgelassen wird
    S.range = null;
    if (!TABLET) toast(tr('Übebereich aufgehoben: Er kommt in diesem Ablauf nicht vor.'), { ms: 3500 });
  }
  if (S.range) S.follower?.setRange?.(...S.range);
  if (!remote()) hard.ranged(S.range);
  if (S.listening && !playsAloud() && !remote()) countHard(); else hard.refresh();
  viewKey = '';
  rebuildTurner(true);
  updateTitle();
  updateStatus();
  updateFollowUi(true);
}

// ---- Mithören einstellen: Stufe, Übebereich, Nachfrage (Oberfläche: src/view/followpanel.js) ----

/** Liegt diese Stelle des Ablaufs im Übebereich (oder gibt es keinen)? */
const inRange = (p) => !S.range || (p.measureIndex >= S.range[0] && p.measureIndex <= S.range[1]);

/** Sichtbare notierte Takte [von, bis]; null, wenn sie sich nicht angeben lassen (Zeilen-Ansicht). */
function visibleMeasures() {
  if (!S.view || !S.score || S.view.continuous) return null;
  const pages = S.view.visiblePages();
  const pm = turnerPageMap();
  const k = pm.findIndex((e) => e.page === pages[0]);
  if (k < 0) return null;
  const next = pm.find((e) => e.page > pages[pages.length - 1]);
  const to = (next ? next.firstMeasureIndex : S.score.measures.length) - 1;
  return to >= pm[k].firstMeasureIndex ? [pm[k].firstMeasureIndex, to] : null;
}

/** Dem Follower sagen, was gerade zu sehen ist: man spielt, was man sieht. `byHand`: eben selbst geblättert. */
let viewKey = '';
function reportView(byHand) {
  const v = visibleMeasures();
  const key = String(v);
  if (!byHand && key === viewKey) return; // die Meldung nach dem Blättern soll „von Hand“ nicht wieder löschen
  viewKey = key;
  if (TABLET) { tablet?.view(v, byHand); if (S.ear) S.follower?.setView?.(v?.[0], v?.[1], byHand); }
  else { const w = tabletView || v; S.follower?.setView?.(w?.[0], w?.[1], byHand && !tabletView); }
}
let tabletView = null; // liest gerade jemand vom Tablet ab? Dann zählt, was dort zu sehen ist
function onTabletView(v, byHand) {
  tabletView = v;
  if (v) S.follower?.setView?.(v[0], v[1], byHand); else { viewKey = ''; reportView(false); }
}

// Das Tablet kann selbst zuhören (`S.ear`): Mikrofon, Erkennung und Verfolgung laufen dann dort, und der Laptop bekommt nur
// die Stelle gesagt. Sonst zeigt das Tablet, was der Laptop verfolgt.
const remote = () => TABLET && !S.ear;
let earTold = '';
/** Tablet: dem Laptop sagen, wo wir sind, einmal je Takt. */
function tellEar(force = false) {
  if (!S.ear) return;
  const st = S.heardNote ? S.follower?.state : null, key = `${S.listening}|${st?.measureIndex}`;
  if (!force && key === earTold) return;
  earTold = key;
  tablet.ear({ on: S.listening, perfIndex: st?.perfIndex ?? -1, skip: !!S.score?.skipRepeats });
}
/** Laptop: Ein Tablet hört selbst zu; die Stelle hier mitführen, damit man jederzeit am Laptop weitermachen kann. */
function onTabletEar(m) {
  if (m.on && body.classList.contains('loading')) return; // gehört noch zum vorigen Stück
  S.away = m.on;
  if (m.on && m.perfIndex >= 0 && !S.listening && S.follower && S.score.performance[m.perfIndex] && m.skip === !!S.score.skipRepeats) {
    S.follower.jumpTo(m.perfIndex);
    S.state = { ...S.follower.state };
    S.heardNote = true;
    showPosition(S.state.measureIndex);
  }
  updateStatus();
}

/** Was der Mensch gerade tut. Folgt aus Werkzeug und Mithör-Stufe, gilt also auf Laptop und Tablet gleich. */
const followMode = () => (TABLET ? S.followMode || 'ueben' : settings.followMode);
const activity = () => (WRITING.has(body.dataset.annotMode) ? 'write' : followMode() === 'hier' ? 'play' : 'practice');
function setActivity(a) {
  pult.show(null); // zurück zu den Noten, falls „Mehr“ offen ist
  if (a === 'write') { setTool(activity() === 'write' ? 'none' : lastTool); return; }
  setTool('none');
  if (a === 'play') {
    if (S.range) toast(tr('Übebereich aufgehoben, gespielt wird das ganze Stück.'), { ms: 2500 });
    if (followMode() !== 'hier') setFollowMode('hier');
  } else if (followMode() === 'hier') setFollowMode(settings.practiceMode === 'frei' ? 'frei' : 'ueben');
}
function updateActivity() {
  const a = activity();
  if (body.dataset.activity === a) return;
  body.dataset.activity = a;
  for (const b of $$('.act[data-activity]')) press(b, b.dataset.activity === a);
  showRest();
  pult.sync();
}
function showRest() { setText($('#nowRest'), followMode() === 'hier' ? tr('Spielen') : tr('Üben')); }
for (const b of $$('.act[data-activity]')) b.onclick = () => setActivity(b.dataset.activity);

function setFollowMode(mode) {
  if (mode !== 'hier') { settings.practiceMode = mode; persistSettings(); }
  if (TABLET && !tellFollow({ mode })) return;
  applyFollowMode(mode);
}
/** Beim Üben flinker mitspringen; gilt beim Spielen erst wieder, wenn geübt wird. */
const quick = () => (followMode() === 'hier' ? settings.practiceMode : followMode()) === 'frei';
function setQuick(on) {
  const mode = on ? 'frei' : 'ueben';
  if (followMode() !== 'hier') { setFollowMode(mode); return; }
  settings.practiceMode = mode; persistSettings();
}
function applyFollowMode(mode) {
  if (TABLET) S.followMode = mode; else { settings.followMode = mode; persistSettings(); }
  if (mode === 'hier' && S.range) applyRange(null); // Übebereich gibt es nur beim Üben
  S.follower?.setMode?.(mode);
  updateFollowUi();
  host?.stateChanged();
}

/** Tablet: Einstellung an den Laptop. Hört das Tablet selbst zu, gilt sie zusätzlich hier und auch ohne Verbindung. */
function tellFollow(m) {
  if (!tablet.follow(m) && !S.ear) toast(tr('Keine Verbindung zum Laptop.'), { error: true });
  return S.ear;
}
function setPracticeRange(range) { if (!TABLET || tellFollow({ range })) applyRange(range); }
function applyRange(range) {
  if (!S.score || !S.follower) { toast(tr(NO_SCORE), { error: true }); return; }
  if (range && !S.score.performance.some((p) => p.measureIndex >= range[0] && p.measureIndex <= range[1])) { toast(tr('In diesem Bereich gibt es nichts zu spielen.'), { error: true }); return; }
  if (range && followMode() === 'hier') applyFollowMode(settings.practiceMode);
  S.range = range;
  const before = S.follower.state?.perfIndex;
  S.follower.setRange?.(...(range || []));
  S.turner?.setRange?.(range);
  hard.ranged(range);
  const pi = S.follower.state?.perfIndex;
  if (range && pi !== before) jumpToPerf(pi); // stand außerhalb: zum Anfang des Bereichs
  playSim(S.follower.state?.perfIndex ?? 0);
  updateFollowUi();
  host?.stateChanged();
}

function answerJump(perfIndex, yes) {
  if (yes) jumpToPerf(perfIndex);
  else if (remote()) tablet.follow({ refuse: true });
  else { S.follower?.refuseSuggestion?.(); updateFollowUi(); host?.stateChanged(); }
}

// ---- Schwere Stellen: beim Üben zählen, was hakt, und es wiederholen (src/ui/hardplaces.js) ----

const hard = createHardPlaces({ list: $('#hardList'), say: $('#hardSay'), text: $$('.hard-text'), reset: $('#btnHardReset'), now: $('#drillNow'), ask: $('#drillAsk') }, {
  score: () => S.score, doc: shownDoc, label: (mi) => measureLabel(mi),
  show: (places) => S.view?.setHard(places),
  onStart: (place) => {
    pult.show(null);
    toast(tr('Wiederhol die Stelle, bis sie dreimal ohne Stocken geht.'), { ms: 4500 });
    if (!TABLET || tellFollow({ drill: place })) startDrill(place);
  },
  onEnd: () => setPracticeRange(null),
  onReset: () => { if (!TABLET || tellFollow({ recount: true })) recountHard(); },
  onBar: (mi, what, trial) => lessons?.bar(mi, what, trial),
  onCount: () => { countTimer ||= setTimeout(flushSave, 15000); },
  onDrill: () => host?.stateChanged(),
});
/** Mitzählen, wo es hakt; nur dort, wo der Follower läuft. Was der Simulator spielt, wird nicht gespeichert. */
const countHard = () => hard.listen(S.score, S.range, S.input?.kind === 'sim');
function startDrill(place) {
  if (!S.score || !S.follower) return;
  const range = hard.rangeOf(place);
  applyRange(range);
  if (String(S.range) !== String(range)) return; // dort gibt es nichts zu spielen
  if (S.follower.state?.perfIndex !== firstPerf()) jumpToPerf(firstPerf());
  hard.start(place, range);
  host?.stateChanged();
}
function recountHard() {
  hard.reset();
  saveNow();
}

// ---- Fallende Tasten: die Noten als Spiel (src/ui/falling.js) ----

const falling = createFalling($('#fall'), {
  settings, persist: persistSettings, synth: synthMod, label: (mi) => measureLabel(mi),
  piece: () => (S.score?.performance.length ? {
    score: S.score, key: (S.files.pdf || S.files.xml)?.hash, bpm: S.score.tempoBpm, range: S.range, from: S.state?.perfIndex ?? 0,
    steady: !!S.doc?.steadyTempo, swing: S.doc?.swing, song: !!S.song,
    german: S.song ? !!S.song.german : settings.chordGerman || lang() === 'de', hidden: voiceChoice().hidden, lesson: !!$('#btnLesson') && !$('#btnLesson').hidden, ...fromText(),
  } : null),
  inputs: () => [{ kind: 'audio', can: canHear() }, ...(TABLET ? [] : [{ kind: 'midi', can: !!midiMod?.isMidiSupported() }]), { kind: 'screen', can: true }],
  async listen(kind, bus) {
    if (kind === 'audio') {
      stopMicTest();
      return openMicrophone(bus).catch((e) => { throw new Error(micErrorText(e)); });
    }
    const h = await midiMod.startMidi(bus, { inputId: settings.midiInputId || null }).catch((e) => { throw new Error(/NotAllowed|Security/.test(e?.name) ? tr('Leggio darf dein E-Piano nicht benutzen. Erlaube MIDI im Browser.') : inputErrorText(kind, e)); });
    if (h.inputs.some((i) => i.active)) return h;
    h.stop();
    throw new Error(tr('Kein MIDI-Gerät gefunden. Ist es angeschlossen und an?'));
  },
  async sound() {
    if (!synthMod) return;
    try {
      await synthMod.resumeSynth();
      synthMod.setVolume(settings.simVolume);
      if (settings.audioOutputId) await synthMod.setOutput(settings.audioOutputId);
    } catch (e) { console.warn('Klang:', e?.message); } // auch ohne Ton lässt sich spielen
  },
  onOpen(on) {
    for (const el of [$('#pult'), stage, $('#rest')]) el.inert = on;
    keepAwake(on, 'falling');
    if (on) return;
    synthMod?.allOff();
    if ($('#btnFalling').offsetParent) $('#btnFalling').focus({ preventScroll: true });
  },
  /** Im Klavierkurs ist der Schritt damit gespielt */
  played(smooth, trial) { for (const mi of new Set(S.score.performance.map((p) => p.measureIndex).sort((a, b) => a - b))) lessons?.bar(mi, smooth ? 0 : 1, trial); },
});
/** Was nur in der MusicXML steht: gedruckte Akkordnamen, die Schreibweise der Töne (Dis oder Es) und der Text eingefügter Lieder */
function fromText() {
  try {
    const notes = extractNotes(S.xmlText), all = notes.measures.flatMap((m) => m.notes.map((n) => [m.index, n]));
    return {
      chords: printedChords(notes), spelled: new Map(all.filter(([, n]) => !n.rest).map(([mi, n]) => [`${mi}|${n.midi}`, { step: n.step, alter: n.alter }])),
      sung: S.song ? all.filter(([, n]) => n.lyric).map(([measureIndex, n]) => ({ measureIndex, beat: n.onset, text: n.lyric })) : [],
    };
  } catch (e) { console.warn('Fallende Tasten:', e?.message); return {}; }
}
function openFalling() {
  if (!S.score) { toast(tr(NO_SCORE), { error: true }); return; }
  if (!remote()) stopListening();
  pult.close();
  hidePassMenu();
  setTool('none');
  annots.select(null);
  falling.open();
}
$('#btnFalling').onclick = openFalling;
annots.blocked = () => falling.shown;

const followPanel = createFollowPanel({
  ask: $('#jumpAsk'), button: $('#btnRange'), from: $('#rangeFrom'), to: $('#rangeTo'), quick: $('#chkQuick'), now: $('#whereNow'), map: $('#whereMap'),
}, {
  onQuick: setQuick, onRange: setPracticeRange, onAnswer: answerJump, toast,
  label: (mi) => measureLabel(mi), find: (t) => findMeasureByNumber(t), visible: visibleMeasures,
  pageOf: (mi) => pageOfMeasure(mi), pageStarts: () => turnerPageMap().map((e) => e.firstMeasureIndex),
  distribution: () => S.follower?.distribution?.() || null,
});
const pageOfMeasure = (mi) => (S.kind === 'xml' ? S.view.pageOfMeasure(mi) : pdfPageOfMeasure(mi));

function updateFollowUi(force = false) {
  if (!S.listening) S.ask = -1;
  else if (!remote()) S.ask = S.follower?.suggestion ?? -1;
  updateActivity();
  $('#btnRangeOff').hidden = !S.range;
  S.view?.setRange?.(rangeFrom == null ? S.range : [rangeFrom, rangeFrom], force);
  followPanel.update({
    quick: quick(), range: S.range, ask: S.ask, measure: S.state?.measureIndex ?? 0, force,
    askMeasure: S.ask >= 0 ? S.score?.performance[S.ask]?.measureIndex ?? 0 : 0,
  });
}

/** „Ohne Wiederholungen“ steht im Dokument des Stücks; hier Ablauf, Follower und Simulator nachziehen. */
function playOrderChanged() {
  if (!S.score || !!S.score.skipRepeats === !!S.doc?.skipRepeats) return;
  const st = S.state, beat = st ? beatInMeasure(st) || 0 : 0;
  setupFollower();
  if (st && S.follower) {
    // Position halten: derselbe notierte Takt, im neuen Ablauf der nächstgelegene Durchgang
    const pi = nearestPass(passesFor(st.measureIndex, beat), st.perfIndex)?.perfIndex ?? 0;
    const pe = S.score.performance[pi];
    if (!remote()) { S.follower.jumpTo(pi); playSim(pi); }
    S.state = { ...st, ...(S.follower.state || {}), perfIndex: pi, eventId: pe.eventId, measureIndex: pe.measureIndex, perfBeat: pe.perfBeat };
  }
  updateStatus();
  host?.stateChanged();
}
function toggleSkipRepeats() {
  if (!S.score || !S.doc) return;
  if (S.doc.skipRepeats) delete S.doc.skipRepeats; else S.doc.skipRepeats = true;
  saveNow(); // sofort: das andere Gerät muss den Ablauf kennen, bevor die nächste Position kommt
  playOrderChanged();
  toast(S.doc.skipRepeats ? tr('Wiederholungen werden ausgelassen, von Klammern gilt die letzte.') : tr('Wiederholungen werden gespielt.'));
}
function updateRepeatsUi() {
  $('#repeatsGroup').hidden = $('#skipHere').hidden = !hasRepeats(S.score);
  $('#chkSkipRepeats').checked = $('#chkSkipHere').checked = !!S.score?.skipRepeats;
}

// ---- Einzelne Stimmen lauter, leiser, stumm, hervorgehoben oder ausgeblendet (score/voices.js); steht im Dokument des Stücks ----

const voicePanel = createVoicePanel({ list: $('#voiceList'), mine: $('#voiceMine'), reset: $('#btnVoicesReset'), hiding: $('#voiceHiding'), say: $('#voiceSay') }, (choice) => {
  if (!S.score || !S.doc) return;
  if (choice) S.doc.voices = choice; else delete S.doc.voices;
  saveNow();
  updateVoices();
});
/** Hände oder Instrumente des Stücks und was für sie gilt; `some`: Es gibt etwas zu wählen */
function voiceChoice() {
  const all = voicesOf(S.score), some = all.length > 1 && all.length <= MOST_VOICES, choice = some ? fitVoices(all, S.doc?.voices) : null;
  return { all, some, choice, hidden: S.kind === 'xml' ? hiddenLines(all, choice) : [] }; // eine PDF ist ein festes Bild
}
/** Reiter, Notenblatt und laufendes Vorspielen auf die Wahl des Stücks bringen. */
function updateVoices() {
  const { all, some, choice, hidden } = voiceChoice();
  body.classList.toggle('has-voices', some);
  if (!some && pult.drawer === 'voices') pult.openDrawer(null);
  const staves = [...new Set(all.map((v) => v.staff))], seen = staves.filter((l) => !hidden.includes(l));
  const on = seen.flatMap((l, i) => (all.some((v) => v.staff === l && choice?.front.includes(v.line)) ? [i] : []));
  S.view?.setHidden?.(hidden);
  S.view?.setFront(on.length && on.length < seen.length ? { on, of: seen.length } : null);
  const systems = S.kind === 'pdf' && on.length ? S.layout?.systems || [] : [], odd = systems.filter((s) => s.staves?.length !== staves.length).length;
  voicePanel(some ? all : [], choice, S.kind === 'xml', odd ? tr`In ${odd} von ${systems.length} Notensystemen findet Leggio nicht alle Stimmen im Druck. Dort bleibt alles gleich kräftig.` : '');
  updateSoundUi();
  S.input?.sim?.setVoices(choice);
}

function rebuildTurner(force = false) {
  reportView(false); // andere Seitenzahl, Ansicht oder Zuordnung: auch andere Takte zu sehen
  if (!S.score || !S.view) { S.turner = null; return; }
  const pm = turnerPageMap();
  const spread = S.view.spreadCount || (S.view.isDouble ? 2 : 1);
  const key = JSON.stringify([pm, settings.leadBeats, spread]);
  if (!force && key === S.turnerKey && S.turner) return;
  S.turnerKey = key;
  const TurnerClass = turnMod?.PageTurner || turnMod?.default;
  if (!TurnerClass || !pm.length) { S.turner = null; return; }
  try {
    S.turner = new TurnerClass(S.score, pm, {
      leadBeats: settings.leadBeats, minConfidence: 0.6, spread, currentPage: S.view.visiblePages()[0] || 1, range: S.range,
    });
  } catch (e) {
    console.error(e);
    S.turner = null;
  }
}

/** Manuelles Blättern dem PageTurner melden (Sperrzeit für automatisches Blättern). */
function notifyTurnerManual(page) {
  reportView(true);
  const t = S.turner;
  if (!t) return;
  const now = S.state?.timeMs > 0 ? Math.max(S.state.timeMs, performance.now()) : performance.now();
  try { (t.notifyManualTurn || t.manualTurn)?.call(t, page, now); } catch (e) { console.warn(e); }
}

function onFollowerState(st) {
  if (!st) return;
  S.state = { ...st };
  // Automatisch umblättern
  const handsOn = S.view.busy || gestures.busy; // gerade wischt oder schreibt jemand
  if (S.turner && settings.autoTurn && S.listening && !S.learn && !S.view.continuous && !handsOn) {
    let r = null;
    try { r = S.turner.update(S.state); } catch (e) { console.warn(e); }
    if (r && r.page && !S.view.visiblePages().includes(r.page)) S.view.showPage(r.page);
  }
  // Mitscrollen (Zeilen, Breite, Zoom): aktueller Takt und ein paar Schläge voraus sollen sichtbar sein
  if (S.kind === 'pdf' && S.layout && settings.autoTurn && S.listening && !S.learn && S.heardNote && !st.lost && !handsOn) {
    S.view.followMeasure?.(st.measureIndex, measureAhead(st, Math.max(2, settings.leadBeats + 2)), measuresFrom(st));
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
  if (remote() && !tablet?.connected) return 'offline';
  if (!S.listening) return S.away ? 'away' : 'idle';
  if (playsAloud()) return 'play';
  if (!st || !S.heardNote) return 'wait';
  if (st.lost) return 'lost';
  if (st.waiting) return 'wait'; // Pause: Die Stelle bleibt gemerkt
  if ((st.confidence ?? 0) < 0.6) return 'unsure';
  return 'follow';
}
const NO_SCORE = marked('Dafür müssen die Noten eingelesen sein.');
const STATE_TEXT = marked({ idle: 'bereit', play: 'spielt vor', wait: 'wartet …', follow: 'folgt', unsure: 'unsicher', lost: 'verloren', offline: 'getrennt', away: 'Tablet hört zu' });

/** Text nur schreiben, wenn er sich ändert: beim Spielen läuft das bis zu 60-mal pro Sekunde. */
function setText(el, t) { if (el._text !== t) { el._text = t; el.textContent = t; } }

/** Die große Zahl: der Takt, ohne eingelesene Noten die Seite. */
function showNumber() {
  const page = S.view?.visiblePages()[0];
  const t = S.score ? (S.state?.measureIndex != null ? measureLabel(S.state.measureIndex) : '–') : String(page || '–');
  const b = $('#nowNumber');
  setText(b, t);
  b.dataset.len = Math.min(4, t.length);
  setText($('#nowLabel'), S.score ? tr('Takt') : tr('Seite'));
}
let passShown = -1;

let loud = null; // { score, dynamics, signs, accents }: Lautstärkezeichen des offenen Stücks
function loudness() {
  if (loud?.score !== S.score) loud = { score: S.score, dynamics: S.score && dynamicsOf(S.score), ...loudnessOf(S.score) };
  return loud;
}
/** Welches Zeichen gilt an dieser Stelle? Nur für Stücke, in denen welche stehen. */
function showLoudness() {
  const { dynamics, signs, accents } = loudness(), box = $('#loudNow'), shown = signs.length + accents > 0;
  if (box.hidden === shown) box.hidden = !shown;
  if (!shown) return;
  const pe = S.score.performance[S.state?.perfIndex ?? 0], ev = pe && eventById(pe.eventId), now = ev ? dynamics.signs(ev) : [], way = now.find((s) => s.way)?.way || 0, since = now.find((s) => s.name)?.since;
  setText($('#loudName'), [...new Set(now.map((s) => s.name).filter(Boolean))].join(' / '));
  box.dataset.way = way;
  setText($('#loudHit'), ev ? dynamics.accents(ev).join(' ') : '');
  setText($('#loudText'), way ? (way > 0 ? tr('wird lauter') : tr('wird leiser')) : since == null ? tr('gleich laut') : tr`seit Takt ${measureLabel(since)}`);
}
/** Alle Zeichen des Stücks unter „Klang“, damit nachzulesen ist, wonach Leggio vorspielt. */
const MOST_SIGNS = 12;
function listLoudness() {
  const { signs, accents } = loudness(), rest = signs.length - MOST_SIGNS;
  const parts = signs.slice(0, MOST_SIGNS).map((s) => tr`${s.name} Takt ${measureLabel(s.measureIndex)}`);
  if (rest > 0) parts.push(tr`${rest} weitere`);
  if (accents) parts.push(accents === 1 ? tr('1 Akzent') : tr`${accents} Akzente`);
  setText($('#loudList'), parts.length ? tr`In diesem Stück: ${parts.join(', ')}.` : tr('Dieses Stück hat keine Lautstärkezeichen, es klingt durchgehend gleich laut.'));
}

function updateStatus() {
  const st = S.state;
  const fs = followState(st);
  if (body.dataset.follow !== fs) body.dataset.follow = fs;
  setText($('#stateText'), tr(STATE_TEXT[fs]));
  setText($('#nowState'), tr(STATE_TEXT[fs]));
  showNumber();
  if (S.score) { showLoudness(); listLoudness(); }
  if (S.score && st && st.perfIndex !== passShown) {
    passShown = st.perfIndex;
    const passes = passesOf(S.score, st.measureIndex);
    setText($('#passText'), passes.length > 1 ? passes.findLast((p) => p.perfIndex <= st.perfIndex)?.label || '' : '');
  } else if (!st || !S.score) { passShown = -1; setText($('#passText'), ''); }
  updateFollowUi();
  $('#stateMore').hidden = !(S.listening && S.heardNote) || fs === 'play';
  setText($('#statConf'), `${Math.round((st?.confidence ?? 0) * 100)} %`);
  setText($('#statTempo'), tempoStatText(st));
  if (S.debug) updateDebug();
  // Markierung (nur MusicXML-Modus kennt Taktpositionen)
  if (aim && S.view) markPlace(aim.measureIndex, aim.beat); // gerade zeigt jemand auf eine andere Stelle
  else if (S.view && st && S.heardNote && settings.showHighlight) {
    const at = placeAt(S.score, st);
    markPlace(at?.measureIndex ?? st.measureIndex, at?.beat, S.listening && fs !== 'follow' && fs !== 'play');
  } else S.view?.setHighlight(null);
}
function markPlace(mi, beat, uncertain = false) {
  if (S.kind === 'xml') S.view.setHighlight({ measureIndex: mi, beat, uncertain });
  else S.view.setHighlight({ page: pdfPageOfMeasure(mi), measureIndex: S.layout ? mi : null, beat, beats: S.score?.measures?.[mi]?.beats, uncertain });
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

/** Spielt Leggio gerade vor, statt zuzuhören? */
const playsAloud = () => (remote() ? !!S.remote?.play : !!S.input?.aloud);

/** Anzeige „hört zu“ auf dem Tablet; ein- und ausgeschaltet wird am Laptop. */
function showRemoteListening(on) {
  if (S.listening === on) return;
  S.listening = on;
  body.classList.toggle('listening', on);
  updateListenLabel();
  if (on) armAutoHide(); else showChrome();
}
function updateListenLabel() {
  const r = S.remote;
  $('#btnListen .label').textContent = S.listening ? tr('Stopp') : r?.starting === 'hear' ? tr('Startet …') : tr('Zuhören');
  const plays = TABLET ? r?.play : S.input?.aloud, tries = !!S.input?.sim && !S.input.aloud;
  $('#playText').textContent = plays ? tr('Stopp') : r?.starting === 'play' ? tr('Startet …') : tr('Vorspielen');
  press($('#btnPlay'), !!plays);
  $('#playIcon').setAttribute('href', plays ? '#i-stop' : '#i-play');
  $('#trialText').textContent = tries ? tr('Probelauf beenden') : tr('Probelauf starten');
  press($('#btnTrial'), tries);
  if (!TABLET) return;
  const say = $('#remoteSay');
  say.textContent = r?.trouble || (r?.starting === 'ask' ? tr('Am Laptop fragt der Browser nach dem Mikrofon. Erlaube es dort.') : '');
  say.hidden = !say.textContent;
  say.classList.toggle('bad', !!r?.trouble);
}

/** Vorspielen oder Zuhören am Laptop starten (nur Tablet), oder stoppen, was dort läuft. */
let askTimer = 0;
function askLaptop(on, play = false) {
  if (!tablet.listen(on, play)) { toast(tr('Keine Verbindung zum Laptop.'), { error: true }); return; }
  clearTimeout(askTimer);
  if (!on) return;
  S.remote = { ...S.remote, starting: play ? 'play' : 'hear', trouble: '' };
  updateListenLabel();
  askTimer = setTimeout(() => {
    S.remote = { ...S.remote, starting: '' };
    updateListenLabel();
    toast(tr('Der Laptop antwortet nicht.'), { error: true });
  }, 6000);
}

/** Zustand vom Laptop (nur Tablet): läuft durch dieselbe Blätter- und Markierungslogik wie dort. */
function onRemoteState(m, jumped, late) {
  const now = { play: !!m.play, starting: m.starting || '', input: m.input, trouble: m.trouble || '' };
  if (now.starting || now.trouble || m.listening) clearTimeout(askTimer); // der Laptop hat sich gemeldet
  if (JSON.stringify(now) !== JSON.stringify(S.remote)) { S.remote = now; updateListenLabel(); renderInputPanel(); }
  if (S.ear) {
    const started = m.listening && !laptopListens;
    laptopListens = m.listening;
    if (!started) { followLaptop(m); return; }
    stopListening(); // am Laptop hat jemand Zuhören oder Vorspielen gestartet: Das zuletzt Gestartete gilt
  }
  laptopListens = m.listening;
  followTold = JSON.stringify([m.mode, m.range]);
  showRemoteListening(m.listening);
  $('#chkTabletSound').checked = !!m.sound; updateSoundUi();
  if (!!m.skip !== !!S.score?.skipRepeats) return; // anderer Ablauf: Stellen nicht vergleichbar, gleich kommt der passende
  S.heardNote = m.heard;
  S.followMode = m.mode; S.ask = m.ask ?? -1;
  lessons.state = m.lesson;
  if (String(m.range) !== String(S.range)) { S.range = m.range || null; S.turner?.setRange?.(S.range); }
  hard.drill = m.drill;
  if (m.layout === 'failed' && S.layoutStatus === 'searching') { S.layoutStatus = 'failed'; updateLayoutUi(); }
  // Uhrzeit des Tablets eintragen: die Blättersperre rechnet mit der eigenen Uhr
  const st = m.st ? { ...m.st, timeMs: performance.now() } : null;
  if (!st) { S.state = null; updateStatus(); return; }
  // Nach einer Pause (Bildschirm aus, WLAN weg) kann das Stück Seiten weiter sein: hinspringen statt weiterblättern
  const behind = late && m.listening && m.heard && !st.lost && settings.autoTurn && !S.view?.busy;
  if (jumped || behind) { S.state = st; showPosition(st.measureIndex); updateStatus(); } else onFollowerState(st);
}

let laptopListens = false; // laut letzter Meldung
let followTold = '';       // … Stufe und Übebereich
/** Das Tablet hört selbst zu: vom Laptop nur übernehmen, was dort jemand umgestellt hat. */
function followLaptop(m) {
  $('#chkTabletSound').checked = !!m.sound; updateSoundUi();
  if (m.layout === 'failed' && S.layoutStatus === 'searching') { S.layoutStatus = 'failed'; updateLayoutUi(); }
  lessons.state = m.lesson;
  const told = JSON.stringify([m.mode, m.range]);
  if (told === followTold) return;
  followTold = told;
  if (m.mode && m.mode !== followMode()) applyFollowMode(m.mode);
  if (String(m.range) !== String(S.range)) applyRange(m.range || null);
}

/** Zuhören mit dem Mikrofon dieses Tablets. */
async function startEar() {
  if (starting || !S.follower) return;
  if (!canHear()) { toast(tr('Das Mikrofon dieses Tablets ist noch gesperrt. So schaltest du es frei:'), { ms: 5000 }); pult.openDrawer('mic'); return; }
  if (S.listening) tablet.listen(false); // nicht beide
  showRemoteListening(false);
  const at = S.state?.perfIndex;
  setEar(true);
  if (at > 0) S.follower.jumpTo(at);
  await startListening('audio');
  if (S.listening) tellEar(true); else if (!starting) setEar(false);
  showEarSetup();
}
function setEar(on) {
  S.ear = on; earTold = '';
  setupFollower();
}

let starting = null; // { aloud, slow }: Eingabe geht gerade an; verhindert zwei bei schnellem Doppelklick
async function startListening(kind = settings.input, aloud = false) {
  if (S.listening || starting || !S.follower) return;
  hidePassMenu();
  S.heardNote = false;
  S.expectedFor = -1;
  S.trouble = '';
  const mine = (starting = { aloud, slow: false });
  // Dauert das Mikrofon länger, wartet meist die Frage des Browsers auf jemanden am Laptop
  const slow = kind === 'audio' ? setTimeout(() => { mine.slow = true; host?.stateChanged(); }, 2500) : 0;
  host?.stateChanged();
  let input;
  try {
    input = await createInput(kind, aloud);
  } catch (e) {
    if (starting !== mine) return;
    starting = null;
    console.warn('Eingabe konnte nicht gestartet werden:', e?.message || e);
    toast(inputErrorText(kind, e), { error: true, ms: 6000 });
    S.trouble = kind === 'audio' ? tr(MIC_TROUBLE[e?.name] || MIC_TROUBLE.other) : tr`Laptop: ${inputErrorText(kind, e)}`;
    host?.stateChanged();
    return;
  } finally {
    clearTimeout(slow);
  }
  if (starting !== mine) { input?.stop(); return; } // inzwischen gestoppt oder ein anderes Stück
  starting = null;
  S.input = input;
  S.listening = true;
  keepAwake(true, 'listen'); // sonst schläft das Gerät ein, während niemand es berührt
  body.classList.add('listening');
  updateListenLabel();
  if (!aloud) countHard();
  unsubNotes = S.bus.subscribe((ev) => {
    if (ev.type === 'on') {
      if (!S.heardNote) { S.heardNote = true; tellEar(); }
      if (S.input?.kind !== 'audio') pulseMeter(ev.velocity / 127);
    }
    if (S.input?.aloud) { // beim Vorspielen steht fest, welcher Anschlag klingt
      if (ev.type === 'on' && ev.perfIndex !== undefined) S.follower.playAt(ev.perfIndex, ev.time);
      return;
    }
    if (deaf()) return; // das spielt Leggio selbst
    try { S.follower.onNote(ev); hard.note(ev, S.follower.state); } catch (e) { console.warn(e); }
  });
  const offs = [];
  if (S.bus.on) {
    offs.push(S.bus.on('level', (v) => setMeter(typeof v === 'number' ? v : (v?.meter ?? v?.level ?? 0))));
    offs.push(S.bus.on('audio-ended', () => { toast(tr('Das Mikrofon wurde getrennt.'), { error: true }); S.trouble = tr('Das Mikrofon am Laptop wurde getrennt. Steck es wieder an und tippe auf „Zuhören“.'); stopListening(); }));
    offs.push(S.bus.on('midi-devices', (list) => refreshDevices(list)));
  }
  unsubLevel = () => offs.forEach((f) => typeof f === 'function' && f());
  tickTimer = setInterval(() => {
    const now = performance.now();
    try { S.follower.tick?.(now); if (!deaf()) hard.tick(now); } catch (e) { console.warn(e); }
    if (S.input?.kind !== 'audio') decayMeter();
  }, 50);
  armAutoHide();
  updateStatus();
  host?.stateChanged();
}

/** Kurz fürs Pult am Tablet; was am Laptop zu tun ist, sagt micErrorText. */
const MIC_TROUBLE = marked({
  NotAllowedError: 'Der Browser am Laptop lässt das Mikrofon nicht zu.',
  NotFoundError: 'Am Laptop ist kein Mikrofon angeschlossen.',
  NotReadableError: 'Das Mikrofon am Laptop ist belegt.',
  other: 'Das Mikrofon am Laptop geht gerade nicht.',
});
function inputErrorText(kind, e) {
  if (kind === 'audio') return micErrorText(e);
  if (kind === 'midi') return tr`MIDI nicht verfügbar: ${said(e)}`;
  return tr`Eingabe konnte nicht gestartet werden: ${said(e)}`;
}

function stopListening() {
  if (starting) { starting = null; host?.stateChanged(); }
  if (!S.listening) return;
  if (remote()) { showRemoteListening(false); updateStatus(); return; }
  S.listening = false;
  keepAwake(false, 'listen');
  clearInterval(tickTimer);
  unsubNotes?.(); unsubNotes = null;
  unsubLevel?.(); unsubLevel = null;
  try { S.input?.stop(); } catch (e) { console.warn(e); }
  S.input = null;
  hard.stop();
  flushSave();
  body.classList.remove('listening');
  updateListenLabel();
  showChrome();
  setMeter(0);
  if (S.ear) { tellEar(true); setEar(false); }
  updateStatus();
  host?.stateChanged();
}

function toggleListening() {
  const asks = S.remote?.starting === 'ask'; // am Laptop wartet noch die Frage nach dem Mikrofon: dann stoppen
  if (TABLET && !S.listening && settings.tabletMic && !asks) { startEar(); return; }
  if (remote()) { askLaptop(!S.listening && !asks); return; }
  if (S.listening) stopListening(); else startListening();
}

/** Vorspielen (P). Am Tablet spielt der Laptop. */
function togglePlay() {
  if (TABLET) { askLaptop(!S.remote?.play, true); return; }
  const on = S.input?.aloud;
  stopListening();
  if (!on) startListening('sim', true);
}
/** Probelauf: Der Simulator spielt mit Fehlern statt eines Menschen, Leggio folgt ihm. */
function toggleTrial() {
  const on = S.input?.sim && !S.input.aloud;
  stopListening();
  if (!on) startListening('sim');
}

/** Begleitung aus den Akkordnamen der Noten, oder null: abgeschaltet, keine Namen, schon ausgeschrieben. */
let namedChords = {}; // { xmlText, list } der zuletzt gelesenen Fassung
function simBacking() {
  if (settings.simChords === 'off' || !S.score || !S.xmlText) return null;
  try {
    if (namedChords.xmlText !== S.xmlText) {
      namedChords = { xmlText: S.xmlText, list: null };
      namedChords.list = printedChords(extractNotes(S.xmlText));
    }
    return backingOf(S.score, namedChords.list, settings.simChords);
  } catch (e) { console.warn('Begleitung:', e); return null; }
}

/** Wie gespielt wird, beim Vorspielen und beim kurzen Anhören */
const playStyle = () => ({
  tempoBpm: S.tempo ? quarterBpm(S.tempo) : (S.score.tempoBpm || 100),
  steady: !!S.doc?.steadyTempo,
  swing: S.doc?.swing,
  flat: !settings.simDynamics,
  voices: voiceChoice().choice,
  lively: settings.simVoicing,
  ownVelocity: !!S.song,
});

/** Laufenden Simulator ab `from` spielen lassen, im Übebereich nur bis zu dessen Ende. */
let simTimer = 0; // Pause am Ende, bevor die Stelle von vorn beginnt oder das Zuhören endet
function playSim(from, sim = S.input?.sim) {
  if (!sim) return;
  clearTimeout(simTimer);
  const end = S.score.performance.findIndex((p, i) => i > from && !inRange(p));
  sim.stop();
  sim.opts.startPerfIndex = from;
  sim.opts.endPerfIndex = end < 0 ? undefined : end;
  sim.opts.backing = simBacking(); // jedes Mal neu: Der Ablauf kann sich geändert haben
  sim.start(soundAway() ? 400 : undefined); // Vorlauf, damit auch der erste Ton rechtzeitig am Tablet ist
}

/** Kommt der Ton gerade aus dem Tablet? Ohne verbundenes Tablet klingt der Laptop. */
const soundAway = () => settings.tabletSound && host?.tablets > 0;

/** Schalter oder Verbindung haben sich geändert: laufendes Spiel am anderen Gerät weiterklingen lassen. */
function moveSound() {
  const feed = S.input?.feed;
  if (!feed) return;
  if (soundAway()) { synthMod?.allOff(); feed.join(); } else feed.stop();
}
function setTabletSound(on) {
  if (settings.tabletSound !== on) { settings.tabletSound = on; persistSettings(); moveSound(); }
  $('#chkTabletSound').checked = on;
  updateSoundUi();
  host?.stateChanged();
}

/** Es spielt, aber der Browser gibt nichts aus: Firefox macht das ohne Lautsprecher so. */
function tellSilent() {
  if (!S.input?.sim || !(settings.simSound || S.input.aloud) || synthMod.canSound() || soundAway()) return;
  const text = tr('Dieser Rechner gibt keinen Ton aus. Ist ein Lautsprecher oder Kopfhörer angeschlossen?');
  toast(text, { error: true, ms: 8000 });
  host?.note(text);
}

/** Was der Simulator falsch macht, je nach Einstellung */
function simMistakes() {
  const e = settings.simErrors || 0;
  return { wrongNoteRate: e, dropRate: e / 2, extraNoteRate: e / 2, rhythmErrorRate: settings.simRhythm || 0, readPauseRate: settings.simPauses ? 0.12 : 0 };
}
/** Geänderte Fehler gelten sofort, auch mitten im Spiel; Vorspielen bleibt fehlerfrei. */
function applySimMistakes() { if (S.input?.sim && !S.input.aloud) S.input.sim.setMistakes(simMistakes()); }

/** Erzeugt die gewählte Eingabe; gibt { kind, stop() } zurück. aloud: Vorspielen, der Simulator klingt auf jeden Fall und ohne Fehler. */
async function createInput(kind, aloud = false) {
  const bus = S.bus;
  if (kind === 'sim') {
    const Sim = simMod?.ScoreSimulator;
    if (!Sim) throw new Error(marked('Vorspielen ist nicht verfügbar'));
    let startPerfIndex = S.state?.perfIndex ?? S.follower?.state?.perfIndex ?? 0;
    if (aloud && startPerfIndex >= S.score.performance.length - 1) jumpToPerf(startPerfIndex = firstPerf()); // zu Ende gespielt: von vorn
    // Klang: muss in der Klick-Geste gestartet werden, sonst bleibt Chrome stumm
    // Klang immer verbinden; ob er erklingt, entscheidet der Ton-Knopf (ohne Neustart des Simulators)
    let unsubSound = null, onBacking = null, feed = null;
    const audible = () => settings.simSound || aloud;
    if (synthMod) {
      try {
        if (soundAway()) synthMod.prepareSynth(); // falls das Tablet mitten im Stück verschwindet
        else if (audible()) {
          await synthMod.resumeSynth();
          if (!synthMod.canSound()) {
            if (navigator.userActivation?.hasBeenActive) setTimeout(tellSilent, 3000); // manche Ausgabe braucht einen Moment
            else { // vom Tablet aus gestartet, am Laptop hat noch niemand geklickt
              toast(tr('Einmal in dieses Fenster klicken, dann ist der Laptop zu hören.'), { ms: 8000 });
              host?.note(tr('Der Laptop ist erst zu hören, wenn dort einmal jemand klickt. Oder du nimmst unter „Klang“ den Ton aus dem Tablet.'));
            }
          }
        }
        synthMod.setVolume(settings.simVolume);
        if (settings.audioOutputId) await synthMod.setOutput(settings.audioOutputId).catch(() => {});
        const sound = (ev, share = 1) => {
          if (ev.mute) return;
          if (ev.type !== 'off' && (soundAway() || !audible())) return;
          if (ev.type === 'on') synthMod.noteOn(ev.pitch, Math.max(1, ev.velocity * share));
          else if (ev.type === 'off') synthMod.noteOff(ev.pitch);
          else synthMod.click(ev.strong);
        };
        unsubSound = bus.subscribe((ev) => sound(ev));
        // Die Begleitung ist nur zu hören: Follower und Anzeige bekommen sie nicht
        onBacking = (ev) => sound(ev, settings.simChordVolume);
      } catch (e) { toast(tr`Kein Ton: ${said(e)}`, { error: true }); }
    }
    const sim = new Sim(S.score, bus, {
      ...playStyle(),
      ...(aloud ? {} : simMistakes()),
      onBacking,
      onPlan: () => { if (soundAway()) feed.begin(); },
      count: !!S.song && countsIn(S.song),
      tempoDrift: 0.01,
      seed: (Date.now() & 0xffff) + 1,
      onEnd: () => {
        simTimer = setTimeout(() => {
          if (S.range) playSim(S.score.performance.findIndex(inRange)); // Stelle noch einmal
          else { stopListening(); toast(tr('Ende des Stücks')); }
        }, S.range ? 700 : 1500);
      },
    });
    feed = new SoundFeed(sim, {
      send: (m) => host?.notes(m),
      velocity: (ev) => (!audible() || ev.mute ? 0 : ev.type === 'click' ? 1 : Math.max(1, ev.velocity * (ev.backing ? settings.simChordVolume : 1))),
      voice: () => ({ tone: settings.sound, volume: settings.simVolume }),
    });
    playSim(startPerfIndex, sim);
    return { kind, sim, feed, aloud, stop: () => { feed.stop(); clearTimeout(simTimer); sim.stop(); unsubSound?.(); synthMod?.allOff(); } };
  }
  if (kind === 'audio') {
    stopMicTest();
    const h = await openMicrophone(bus);
    refreshDevices();
    if (h?.deviceLabel) toast(tr`Mikrofon: ${said(h.deviceLabel)}`, { ms: 2000 });
    return { kind, obj: h, stop: () => h?.stop?.() };
  }
  if (kind === 'midi') {
    if (!midiMod?.startMidi) throw new Error(marked('MIDI-Eingabe (midi.js) nicht verfügbar'));
    const h = await midiMod.startMidi(bus, { inputId: settings.midiInputId || null });
    const n = h?.inputs?.length ?? 0;
    toast(n ? `MIDI: ${h.inputs.map((i) => i.name).join(', ')}` : tr('Kein MIDI-Gerät gefunden. Ist es angeschlossen und an?'), { ms: 3000, error: !n });
    refreshDevices(h?.inputs);
    return { kind, obj: h, stop: () => h?.stop?.() };
  }
  throw new Error(tr`Unbekannte Eingabe ${kind}`);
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

// ---------------------------------------------------------------------------
// Eingabe wählen und testen (Schublade „Zuhören“)

const INPUT_NAME = marked({ audio: 'Mikrofon', midi: 'E-Piano (MIDI)' });
let micDevices = [];      // [{deviceId,label}]
let micPermission = 'unknown'; // 'granted' | 'prompt' | 'denied' | 'unknown'
let midiInputs = null;    // null = noch nicht gesucht
let micTest = null;       // laufender Test { h, notes[] }
let micTestError = '';    // Fehler des letzten Testversuchs (bleibt sichtbar, bis man es erneut versucht)

/** Texte für Mikrofonfehler – so konkret wie möglich, mit dem, was man tun kann. */
function micErrorText(e) {
  const n = e?.name || '';
  if (TABLET) {
    if (n === 'NotAllowedError' || n === 'SecurityError') return tr('Kein Zugriff auf das Mikrofon. Tippe links neben der Adresse auf das Symbol, dann auf „Berechtigungen“, und erlaube das Mikrofon. Fragt Android danach, erlaube es auch für Chrome.');
    if (n === 'NotFoundError' || n === 'NotReadableError' || n === 'AbortError') return tr('Das Mikrofon des Tablets ist nicht zu bekommen. Schließ andere Apps, die es benutzen, und versuch es noch einmal.');
    return tr`Mikrofon konnte nicht gestartet werden: ${said(e)}`;
  }
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return tr('Das Mikrofon geht nur, wenn Leggio über http://localhost läuft (start.bat), nicht als Datei oder über eine Netzwerkadresse.');
  }
  if (n === 'NotAllowedError' || n === 'SecurityError') return tr('Kein Zugriff auf das Mikrofon. Erlaub es im Browser (Schloss-Symbol links in der Adresszeile, Mikrofon, Zulassen) und schalte in Windows unter Einstellungen, Datenschutz, Mikrofon den Zugriff für Desktop-Apps ein.');
  if (n === 'NotFoundError') return tr('Kein Mikrofon gefunden. Ist eines angeschlossen und in Windows aktiviert (Sound-Einstellungen, Eingabe)?');
  if (n === 'NotReadableError' || n === 'AbortError') return tr('Das Mikrofon ist belegt oder gesperrt: ein anderes Programm nutzt es (Teams, Zoom, Discord, OBS) oder Windows blockiert es. Schließ das Programm und versuch es noch einmal.');
  if (n === 'OverconstrainedError') return tr('Das gewählte Mikrofon ist nicht mehr da. Wähl ein anderes.');
  return tr`Mikrofon konnte nicht gestartet werden: ${said(e)}`;
}

async function queryMicPermission() {
  try {
    const st = await navigator.permissions?.query?.({ name: 'microphone' });
    if (st) {
      micPermission = st.state;
      if (!queryMicPermission.watching) { queryMicPermission.watching = true; st.onchange = () => { micPermission = st.state; refreshDevices(); }; }
      return micPermission;
    }
  } catch { /* Firefox kennt 'microphone' nicht */ }
  return micPermission;
}

/** Gespeichertes Gerät wiederfinden: erst über die ID, dann über den Namen (IDs ändern sich nach Rechte-Reset). */
function resolveMicId() {
  const id = settings.audioDeviceId || '';
  if (!id) return '';
  if (micDevices.some((d) => d.deviceId === id)) return id;
  const byLabel = settings.audioDeviceLabel && micDevices.find((d) => d.label === settings.audioDeviceLabel);
  if (byLabel) { settings.audioDeviceId = byLabel.deviceId; persistSettings(); return byLabel.deviceId; }
  return micDevices.length && micPermission === 'granted' ? null : id; // null = nicht mehr vorhanden
}

/** Mikrofon öffnen; fällt auf das Standardgerät zurück, wenn das gespeicherte fehlt. */
async function openMicrophone(bus, extra = {}) {
  const start = audioMod?.startMicrophone || audioMod?.startAudio;
  if (!start) throw new Error(marked('Audioeingabe (audio.js) nicht verfügbar'));
  await loadMicDevices();
  let id = resolveMicId();
  if (id === null) {
    toast(tr`Mikrofon „${settings.audioDeviceLabel || tr('gespeichert')}“ nicht gefunden, es gilt das Standard-Mikrofon.`, { ms: 4500 });
    id = '';
  }
  const opts = { sensitivity: settings.sensitivity, ...extra };
  try {
    return await start(bus, { ...opts, deviceId: id || undefined });
  } catch (e) {
    if (id && (e?.name === 'OverconstrainedError' || e?.name === 'NotFoundError' || e?.name === 'NotReadableError')) {
      toast(tr`Das gewählte Mikrofon ist nicht verfügbar (${e.name}), Leggio versucht das Standard-Mikrofon.`, { ms: 4500 });
      return start(bus, { ...opts });
    }
    throw e;
  } finally {
    loadMicDevices().then(renderInputPanel); // nach der Freigabe kennt der Browser die Namen
  }
}

async function loadMicDevices() {
  await queryMicPermission();
  try { micDevices = audioMod?.listAudioInputs ? await audioMod.listAudioInputs() : []; } catch { micDevices = []; }
  // ohne Freigabe liefert der Browser keine Namen/IDs – dann zählt nur „Standard“
  micDevices = micDevices.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  // Namen gibt es nur mit Freigabe – das ist verlässlicher als die Permissions-API
  if (micDevices.some((d) => !/^Mikrofon \d+$/.test(d.label))) micPermission = 'granted';
  else if (micDevices.length && micPermission === 'granted') micPermission = 'prompt';
  return micDevices;
}

function renderInputPanel() {
  if (TABLET) showEarSetup();
  const kind = settings.input;
  $$('#inputKindRow [data-input]').forEach((b) => press(b, b.dataset.input === kind));
  $$('#listenPanel .input').forEach((sec) => { sec.hidden = sec.dataset.for !== kind; });
  const id = settings.audioDeviceId;
  $('#micTitle').textContent = !TABLET && kind === 'midi' ? tr('E-Piano') : tr('Mikrofon');
  $('#listenText').textContent = TABLET ? (settings.tabletMic ? tr('am Tablet') : tr('am Laptop'))
    : kind === 'midi' ? 'MIDI' : id ? shortLabel(said(micDevices.find((d) => d.deviceId === id)?.label || settings.audioDeviceLabel || '')) : tr('Standard');
  if (!pult.drawer) return;

  if (kind === 'audio') {
    const status = $('#micStatus');
    const needAllow = micPermission !== 'granted';
    $('#btnMicAllow').hidden = !needAllow || micPermission === 'denied';
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) status.textContent = micErrorText(null);
    else if (micPermission === 'denied') status.innerHTML = tr('<b>Das Mikrofon ist im Browser gesperrt.</b> Klick auf das Schloss-Symbol links in der Adresszeile, erlaub das Mikrofon und lade die Seite neu.');
    else if (needAllow) status.textContent = tr('Der Browser zeigt die Mikrofone erst, wenn du es einmal erlaubt hast. Dann erscheinen alle Geräte mit Namen.');
    else status.textContent = micDevices.length ? tr('Drück „Testen“ und spiel ein paar Töne.') : tr('Kein Mikrofon gefunden. Ist eines angeschlossen und in Windows aktiviert?');
    if (micTestError) status.textContent = micTestError;
    const cur = settings.audioDeviceId || '';
    const opts = [['', tr('Standard (Windows)')], ...micDevices.map((d) => [d.deviceId, said(d.label)])];
    if (cur && !opts.some(([v]) => v === cur)) opts.push([cur, tr`${settings.audioDeviceLabel || tr('Gespeichertes Mikrofon')} (nicht gefunden)`]);
    fillSelect($('#selMic'), opts, cur);
    $('#btnMicTest').textContent = micTest ? tr('Test beenden') : tr('Testen');
    $('#btnMicTest').disabled = S.listening && S.input?.kind === 'audio';
  } else if (kind === 'midi') {
    const st = $('#midiStatus');
    if (!navigator.requestMIDIAccess) st.textContent = tr('Dieser Browser kann kein MIDI. Nimm Chrome oder Edge.');
    else if (midiInputs === null) st.textContent = tr('Noch nicht gesucht.');
    else st.textContent = midiInputs.length ? (midiInputs.length === 1 ? tr('Ein MIDI-Eingang gefunden.') : tr`${midiInputs.length} MIDI-Eingänge gefunden.`) : tr('Kein MIDI-Gerät gefunden. Prüf Kabel und Gerät und such dann noch einmal.');
    fillSelect($('#selMidi'), [['', tr('Alle MIDI-Eingänge')], ...(midiInputs || []).map((i) => [i.id, said(i.name || i.id)])], settings.midiInputId || '');
  }
}

function shortLabel(t) {
  const s = String(t).replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '');
  return s.length > 28 ? `${s.slice(0, 26)}…` : s;
}

/** Auswahl füllen; bleibt sie gleich, klappt eine offene Liste nicht zu. */
function fillSelect(sel, opts, value) {
  const now = JSON.stringify(opts);
  if (sel.dataset.opts !== now) { sel.dataset.opts = now; sel.replaceChildren(...opts.map(([v, t]) => new Option(t, v))); }
  sel.value = value;
}
for (const [id, group] of [['#selMic', 'mic'], ['#selMidi', 'midi']]) $(id).onchange = (e) => { e.target.blur(); selectDevice(group, e.target.value, e.target.selectedOptions[0].text); };

function selectDevice(group, value, text) {
  if (group === 'mic') {
    settings.audioDeviceId = value;
    settings.audioDeviceLabel = value ? text : '';
  } else settings.midiInputId = value;
  persistSettings();
  const testing = !!micTest;
  if (testing) { stopMicTest(); startMicTest(); }
  renderInputPanel();
  if (S.listening && ((group === 'mic' && S.input?.kind === 'audio') || (group === 'midi' && S.input?.kind === 'midi'))) { stopListening(); startListening(); }
}

async function refreshDevices(midiList) {
  if (midiList) midiInputs = midiList;
  if (settings.input === 'audio') await loadMicDevices();
  if (settings.input === 'midi' && midiInputs === null && refreshDevices.userAction && midiMod?.listMidiInputs) {
    try { midiInputs = await midiMod.listMidiInputs(); } catch { midiInputs = []; }
  }
  renderInputPanel();
}

async function startMicTest() {
  if (micTest) return;
  const notes = [];
  const bus = new FallbackBus();
  micTest = { h: null, notes };
  micTestError = '';
  const NAMES = lang() === 'de' ? ['C', 'Cis', 'D', 'Es', 'E', 'F', 'Fis', 'G', 'As', 'A', 'B', 'H'] : ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  bus.subscribe((ev) => {
    if (ev.type !== 'on' || !micTest) return;
    notes.push(`${NAMES[ev.pitch % 12]}${Math.floor(ev.pitch / 12) - 1}`);
    if (notes.length > 10) notes.shift();
    $('#micTestNotes').textContent = notes.join(' · ');
  });
  bus.on('level', (v) => { $('#micTestFill').style.transform = `scaleX(${Math.max(0, Math.min(1, v?.meter ?? 0)).toFixed(3)})`; });
  $('#micTestNotes').textContent = tr('Spiel ein paar Töne …');
  renderInputPanel();
  try {
    const h = await openMicrophone(bus);
    if (!micTest) { h.stop(); return; }
    micTest.h = h;
    $('#micTestNotes').textContent = tr`Hört zu: ${said(h.deviceLabel)}. Spiel ein paar Töne …`;
  } catch (e) {
    micTest = null; // zuerst: sonst zeigt der Knopf weiter „Test beenden“
    micTestError = micErrorText(e);
    $('#micTestNotes').textContent = '';
    renderInputPanel();
    return;
  }
  renderInputPanel();
}

function stopMicTest() {
  const t = micTest;
  micTest = null;
  try { t?.h?.stop(); } catch { /* egal */ }
  $('#micTestFill').style.transform = 'scaleX(0)';
  renderInputPanel();
}

$$('#inputKindRow [data-input]').forEach((b) => b.addEventListener('click', () => {
  const kind = b.dataset.input;
  if (kind === settings.input) return;
  const was = S.listening;
  stopListening();
  stopMicTest();
  settings.input = kind; persistSettings();
  refreshDevices.userAction = true;
  refreshDevices();
  if (was) startListening();
}));
$('#btnMicAllow').onclick = async () => {
  // Freigabe holen: kurz öffnen und gleich wieder schließen; danach kennt der Browser die Gerätenamen
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    st.getTracks().forEach((t) => t.stop());
    micPermission = 'granted';
  } catch (e) { $('#micStatus').textContent = micErrorText(e); return; }
  await loadMicDevices();
  renderInputPanel();
};
$('#btnMicTest').onclick = () => (micTest ? stopMicTest() : startMicTest());
$('#btnMidiScan').onclick = async () => {
  try { midiInputs = midiMod?.listMidiInputs ? await midiMod.listMidiInputs() : []; } catch (e) { midiInputs = []; toast(tr`MIDI nicht verfügbar: ${said(e)}`, { error: true }); }
  renderInputPanel();
};

// ---------------------------------------------------------------------------
// Blättern

function manualTurn(dir) {
  if (!S.view) return;
  // Bei „Breite einpassen“ und Zoom zuerst innerhalb der Seite scrollen
  if (S.kind === 'pdf' && !S.view.continuous && S.view.scrollStep(dir)) return;
  const from = S.view.visiblePages();
  const ok = dir > 0 ? S.view.next() : S.view.prev();
  if (ok) {
    notifyTurnerManual(S.view.visiblePages()[0]);
    if (dir > 0) learnOnTurn(from);
  }
}

/** Mit dem Finger geblättert (schon geschehen): wie Blättern per Taste melden. */
function onUserTurn(from, to) {
  notifyTurnerManual(to[0]);
  if (to[0] > from[0]) learnOnTurn(from);
  if (body.dataset.annotMode === 'none' && !ruhe.touch) hideChrome(); // Finger: Wischen blättert nur, weg geht das Pult durch Tippen
}

function manualShow(page) {
  if (S.view?.showPage(page)) notifyTurnerManual(page);
}

function onPageChanged() {
  reportView(false);
  annots.select(null);
  chords.moved();
  terms.refresh();
  updatePageIndicator();
}

function onViewRendered() {
  annots.render();
  if (S.kind === 'xml' || S.layout) chords.refresh();
  fingers.refresh();
  terms.refresh();
  rebuildTurner();
  updateStatus();
  updateViewUi(); // nach dem Drehen passen mehr oder weniger Seiten nebeneinander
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
  showNumber();
}

// ---------------------------------------------------------------------------
// "Hier bin ich"

/** Durchgänge eines Takts; wird er nicht gespielt (übersprungene Klammer), die des nächsten gespielten. */
function passesFor(measureIndex, beat = 0) {
  const sc = S.score;
  if (!sc) return [];
  const here = passesOf(sc, measureIndex, beat);
  if (here.length) return here;
  const next = sc.performance.find((pe) => pe.measureIndex > measureIndex);
  return next ? passesOf(sc, next.measureIndex, 0) : [];
}

/**
 * @param {{x:number, y:number}|null} at  Bildschirmstelle für die Frage nach dem Durchgang; ohne sie gilt der nächstgelegene
 * @param {boolean} [hear]  dort auch kurzes Anhören anbieten
 */
function jumpToMeasure(measureIndex, beat = 0, at = null, hear = false) {
  if (!S.follower) { toast(tr(NO_SCORE), { error: true }); return; }
  const passes = passesFor(measureIndex, beat);
  if (!passes.length) return;
  const near = nearestPass(passes, S.state?.perfIndex ?? 0);
  if (passes.length > 1 && at) { showPass(at, near.perfIndex, { passes, near, hear }); return; }
  const card = hear && canHearHere();
  jumpToPerf(near.perfIndex, undefined, card);
  if (card) showPass(at, near.perfIndex, { hear });
}

const PASS_MS = 5000; // so lange steht „Anhören“ da, wenn niemand hintippt
let passTimer = 0;
/**
 * Kleine Karte direkt an der angetippten Stelle: der Takt; kommt er mehrfach vor, die Durchgänge zur Wahl; dazu „Anhören“.
 * @param {number} pi  Anschlag, ab dem „Anhören“ spielt
 */
function showPass({ x, y }, pi, { passes = [], near = null, hear = false } = {}) {
  const m = $('#passMenu');
  hidePassMenu();
  $('#passTitle').textContent = tr`Takt ${measureLabel(S.score.performance[pi].measureIndex)}`;
  const row = $('#passRow');
  row.textContent = '';
  row.hidden = !passes.length;
  const button = $('#passHear');
  button.hidden = !hear || !canHearHere();
  const leave = () => { if (!passes.length) passTimer = setTimeout(hidePassMenu, PASS_MS); }; // die Frage nach dem Durchgang bleibt stehen
  button.onclick = () => { if (hearing) { stopHearing(); leave(); } else hearFrom(pi, leave); };
  updateHearing();
  if (!button.hidden) leave();
  for (const p of passes) {
    const b = document.createElement('button');
    b.className = 'key mid' + (p === near ? ' near' : '');
    b.textContent = p.label;
    b.onclick = () => { hidePassMenu(); jumpToPerf(p.perfIndex); };
    row.appendChild(b);
  }
  m.hidden = false;
  // Über dem markierten Takt, damit seine Noten frei bleiben, sonst darunter; ohne Markierung über dem Finger
  const bar = $('.hl-layer.on :is(.hl-pdf, .hl-measure)')?.getBoundingClientRect(), on = hear || aim ? bar : null, fits = on && y > on.top - 40 && y < on.bottom + 40;
  const over = fits ? Math.min(y, on.top) : y, under = fits ? Math.max(y, on.bottom) : y;
  const r = m.getBoundingClientRect(), gap = fits ? 6 : 14, edge = 8;
  const top = over - r.height - gap >= edge ? over - r.height - gap : under + gap;
  m.style.left = `${Math.max(edge, Math.min(window.innerWidth - r.width - edge, x - r.width / 2))}px`;
  m.style.top = `${Math.max(edge, Math.min(window.innerHeight - r.height - edge, top))}px`;
  row.children[passes.indexOf(near)]?.focus({ preventScroll: true });
}
/** @returns {boolean}  Hat es eine offene Frage geschlossen? */
function hidePassMenu() {
  const m = $('#passMenu');
  clearTimeout(passTimer);
  stopHearing();
  if (m.hidden) return false;
  m.hidden = true;
  return !$('#passRow').hidden;
}

// ---- Ein paar Töne ab einer Stelle anhören. Es klingt an dem Gerät, das man berührt ----

let hearing = null; // { stop, timer }
let deafUntil = 0;  // so lange gilt, was das Mikrofon hört, nicht als Klavierspiel
const deaf = () => S.input?.kind === 'audio' && performance.now() < deafUntil;
/** Beim Vorspielen und im Probelauf klingt die Stelle ohnehin; hört das andere Gerät zu, weiß es hiervon nichts. */
const canHearHere = () => !!synthMod && !playsAloud() && !S.input?.sim && !S.away;
/** Das Mikrofon dieses Geräts oder des Laptops `ms` lang nicht beachten */
function hush(ms) {
  deafUntil = performance.now() + ms;
  if (S.input?.kind === 'audio') hard.cut();
  if (remote() && S.listening) tablet.hush(Math.round(ms));
}
const HUSH_MS = 500; // Nachklang und Weg durch die Erkennung
function updateHearing() {
  $('#passHearText').textContent = hearing ? tr('Stopp') : tr('Anhören');
  $('#passHear use').setAttribute('href', hearing ? '#i-stop' : '#i-play');
}
function stopHearing() {
  if (!hearing) return;
  clearTimeout(hearing.timer);
  hearing.stop?.();
  hush(HUSH_MS);
  hearing = null;
  updateHearing();
}
async function hearFrom(pi, onEnd) {
  clearTimeout(passTimer);
  const mine = hearing = {};
  updateHearing();
  hush(4000); // bis der Klang geladen ist
  try {
    await synthMod.resumeSynth();
    if (hearing !== mine) return; // inzwischen gestoppt
    synthMod.setVolume(settings.simVolume);
    if (settings.audioOutputId) await synthMod.setOutput(settings.audioOutputId).catch(() => {});
    if (hearing !== mine) return;
    const { notes, length } = snippetOf(S.score, pi, { ...playStyle(), backing: simBacking(), backingVolume: settings.simChordVolume });
    hush(length * 1000 + HUSH_MS);
    mine.stop = synthMod.playNotes(notes);
    mine.timer = setTimeout(() => {
      hearing = null; // ausklingen lassen, nicht abschneiden
      updateHearing();
      onEnd();
    }, length * 1000 + 100);
  } catch (e) { stopHearing(); toast(tr`Kein Ton: ${said(e)}`, { error: true }); }
}

// ---- Finger, Stift oder Maus liegen lassen: auf eine Stelle zeigen, loslassen springt hin (gestures.js) ----

let aim = null; // { measureIndex, beat }
function aimAt(phase, x, y) {
  if (phase === 'start' && (!S.view || !S.follower || askingBar)) return false;
  if (phase === 'start' || phase === 'move') {
    const hit = placeUnder(x, y);
    if (!hit) return aim ? undefined : false; // neben den Noten: Die letzte Stelle gilt weiter
    if (phase === 'start' && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(12);
    aim = hit;
    const pi = nearestPass(passesFor(hit.measureIndex, hit.beat), S.state?.perfIndex ?? 0)?.perfIndex;
    markPlace(hit.measureIndex, hit.beat);
    if (pi !== undefined) showPass({ x, y }, pi);
    return true;
  }
  const hit = aim;
  aim = null;
  hidePassMenu();
  if (phase === 'end') {
    if (body.dataset.annotMode === 'position') endPosition();
    jumpToMeasure(hit.measureIndex, hit.beat, { x, y }, true);
  }
  updateStatus();
  return true;
}
/** Takt unter dem Finger und darin der nächstgelegene Anschlag: So genau wie auf eine Note trifft man keine Zählzeit. */
function placeUnder(x, y) {
  const hit = measureUnder({ clientX: x, clientY: y }, true);
  if (!hit) return null;
  const mi = hit.measureIndex, beats = S.score.events.filter((e) => e.measureIndex === mi).map((e) => e.beatInMeasure);
  const spot = S.kind === 'xml' ? { x: hit.x, at: (b) => S.view.beatX(hit.m, b) }
    : S.layout ? { x: S.view.pagePointAt(x, y).x, at: (b) => beatX(S.layout, mi, b, S.score.measures[mi].beats) } : null;
  return { measureIndex: mi, beat: (spot && nearestBeat(beats, spot.x, spot.at)) ?? hit.beat };
}
let passDismissed = false; // dieses Antippen hat nur die Frage geschlossen
window.addEventListener('pointerdown', (e) => { passDismissed = !e.target.closest?.('#passMenu') && hidePassMenu(); }, true);
$('#passMenu').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); // gehören hier dem Knopf, nicht Zuhören/Blättern
});

/** Anfang des Stücks oder des Übebereichs */
const firstPerf = () => Math.max(0, S.score.performance.findIndex(inRange));
/** @param {boolean} [skip]  Ablauf, für den `pi` gilt (vom Tablet); passt er nicht zum hiesigen, nichts tun */
function jumpToPerf(pi, skip = !!S.score?.skipRepeats, quiet = false) {
  if (!S.follower || !S.score?.performance[pi] || !!skip !== !!S.score.skipRepeats) return;
  const goal = S.score.performance[pi].measureIndex;
  if (!remote() && S.range && (goal < S.range[0] || goal > S.range[1])) { // „Hier bin ich“ außerhalb: der Mensch hat recht
    setPracticeRange(null);
    toast(tr('Übebereich aufgehoben.'), { ms: 2500 });
  }
  try {
    S.follower.jumpTo(pi);
    hard.cut();
    playSim(pi);
  } catch (e) { console.warn(e); }
  const pe = S.score.performance[pi];
  const st = S.follower.state ? { ...S.follower.state } : null;
  S.state = st && st.perfIndex === pi ? st : { ...(st || {}), perfIndex: pi, eventId: pe.eventId, measureIndex: pe.measureIndex, perfBeat: pe.perfBeat, confidence: st?.confidence ?? 1, lost: false };
  S.heardNote = true;
  showPosition(pe.measureIndex);
  updateStatus();
  host?.jumped();
  const passes = passesOf(S.score, pe.measureIndex);
  const pass = passes.length > 1 ? passes.findLast((p) => p.perfIndex <= pi) : null;
  if (!quiet) toast(tr`Du bist in Takt ${measureLabel(pe.measureIndex)}${pass ? `, ${pass.label}` : ''}.`, { ms: 1500 });
}

/** Ansicht nach einem Sprung zum Takt nachziehen. */
function showPosition(mi) {
  if (S.kind === 'xml') { const p = S.view.pageOfMeasure(mi); if (!S.view.visiblePages().includes(p)) manualShow(p); }
  else if (S.layout && S.view.revealMeasure?.(mi)) { /* Ansicht folgt dem Takt */ }
  else { const p = pdfPageOfMeasure(mi); if (!S.view.visiblePages().includes(p)) manualShow(p); }
  notifyTurnerManual(S.view.visiblePages()[0]);
}

/** Welcher Takt liegt an dieser Bildschirmstelle? null, wenn dort keine Noten sind. quiet: ohne Hinweise, wie genau es ist */
function measureUnder({ clientX, clientY }, quiet = false) {
  if (S.kind === 'xml') return S.view.measureAt(clientX, clientY);
  const pt = S.view.pagePointAt(clientX, clientY);
  if (!pt || !S.score) { if (!S.score) toast(tr(NO_SCORE), { error: true }); return null; }
  let mi = null, beat = 0, how = '';
  // 1. Taktkästen im Notenbild (genau)
  if (S.layout) {
    const h = hitMeasure(S.layout, pt.page, pt.x, pt.y);
    if (h) {
      mi = h.measureIndex;
      beat = h.frac * (S.score.measures[mi]?.beats || 0);
      how = h.exact ? tr('Taktkasten') : tr('nächster Taktkasten');
    }
  }
  // 2. Ohne Layout: aus Seitenzuordnung und Höhe schätzen (ungenau)
  if (mi == null) {
    const pm = S.doc.pageMap;
    const e = pm.find((p) => p.page === pt.page);
    const next = pm.find((p) => p.page === pt.page + 1);
    const first = e?.firstMeasureIndex ?? 0;
    const last = Math.max(first, (next ? next.firstMeasureIndex : S.score.measures.length) - 1);
    const f = Math.max(0, Math.min(0.999, (pt.y - 0.08) / 0.86));
    mi = Math.round(first + f * (last - first));
    how = tr('geschätzt aus der Höhe (Takte im Notenbild noch nicht gefunden)');
    if (quiet) { /* gleich noch einmal */ } else if (S.layoutStatus === 'searching') toast(tr('Die Takte werden im Notenbild noch gesucht, die Stelle ist nur geschätzt.'), { ms: 3000 });
    else if (S.layoutStatus !== 'ready') toast(tr('Die Takte wurden im Notenbild nicht gefunden, die Stelle ist nur geschätzt.'), { ms: 4000 });
  }
  S.lastClick = { page: pt.page, x: pt.x, y: pt.y, measureIndex: mi, beat, how };
  return { measureIndex: mi, beat };
}

function handlePositionClick(ev) {
  const hit = measureUnder(ev);
  if (!hit) return;
  endPosition(); // einmal gesagt genügt
  jumpToMeasure(hit.measureIndex, hit.beat, { x: ev.clientX, y: ev.clientY }, true);
}

/** Taktnummer aus dem Tastenfeld „Wo bist du?“; ohne eingelesene Noten ist es die Seite. */
function jumpToTyped(text) {
  if (!S.score) {
    if (!(+text >= 1 && +text <= S.view.pageCount)) { toast(tr`Es gibt ${pagesText(S.view.pageCount)}.`, { error: true }); return; }
    pult.show(null);
    manualShow(+text);
    return;
  }
  const mi = findMeasureByNumber(text);
  if (mi == null) { toast(tr`Takt ${text} gibt es nicht.`, { error: true }); return; }
  const r = $('#jumpValue').getBoundingClientRect();
  pult.show(null);
  jumpToMeasure(mi, 0, { x: r.left + r.width / 2, y: r.top });
}

// ---- Übebereich: ersten und letzten Takt antippen oder eingeben (die Felder liest followpanel.js) ----

let rangeFrom = null; // schon angetippter erster Takt
function handleRangeClick(ev) {
  const hit = measureUnder(ev);
  if (!hit) return;
  if (rangeFrom == null) { rangeFrom = hit.measureIndex; updateRangeHint(); updateFollowUi(); return; }
  const a = Math.min(rangeFrom, hit.measureIndex), b = Math.max(rangeFrom, hit.measureIndex);
  setTool('none');
  setPracticeRange([a, b]);
}
function updateRangeHint() {
  $('#rangeHint').textContent = rangeFrom == null ? tr('Tippe in den Noten den ersten Takt an, dann den letzten.') : tr`Ab Takt ${measureLabel(rangeFrom)}. Tippe jetzt den letzten Takt an.`;
  $('#btnRangePage').disabled = !visibleMeasures();
}
$('#btnRange').onclick = () => toggleTool('range');
$('#btnRangeOff').onclick = $('#btnRangeAll').onclick = () => { setTool('none'); setPracticeRange(null); };
$('#btnRangePage').onclick = () => { const v = visibleMeasures(); setTool('none'); if (v) setPracticeRange(v); };

// ---------------------------------------------------------------------------
// Werkzeuge, Bedienung

const HELPERS = new Set(['erase', 'select']); // gehören zum Werkzeug, von dem aus man sie einschaltet
let toolBefore = 'finger'; // dorthin kehrt der Radierer zurück
let lastTool = 'finger';   // damit beginnt „Eintragen“
let heldTool = '';         // Werkzeug, das „Wo bist du?“ unterbrochen hat
function showTool(tool = body.dataset.annotMode) {
  const { group } = $('#stampPalette').dataset; // Dynamik, Pedal, Zeichen und Text sind ein Werkzeug mit vier Tasten
  $$('.tools [data-tool]').forEach((b) => press(b, b.dataset.tool === tool && (!b.dataset.group || b.dataset.group === group)));
  press($('#btnErase'), tool === 'erase');
  press($('#btnSelect'), tool === 'select');
}

function setTool(tool) {
  const from = body.dataset.annotMode;
  if (HELPERS.has(tool) && !HELPERS.has(from)) toolBefore = WRITING.has(from) ? from : lastTool;
  if (WRITING.has(tool) && !HELPERS.has(tool)) lastTool = tool;
  if (tool === 'position' && from !== 'position') heldTool = WRITING.has(from) ? from : '';
  showTool(tool);
  body.dataset.palette = WRITING.has(tool) ? tool : 'none';
  body.dataset.annotMode = tool;
  annots.setMode(WRITING.has(tool) ? tool : 'none');
  if (rangeFrom != null) { rangeFrom = null; updateFollowUi(); }
  updateActivity();
  fingers.refresh();
  if (tool === 'position') pult.show('jump');
  else if (tool === 'range') { updateRangeHint(); pult.show('range'); }
  else if (tool !== 'none') { pult.openDrawer(null); pult.show(null); }
  else if (pult.deck === 'jump' || pult.deck === 'range') pult.show(null);
  showChrome();
}
/** Die Stelle ist gesagt oder abgebrochen: zurück zum Eintragen, wenn man von dort kam. */
const endPosition = () => setTool(heldTool || 'none');
const toggleTool = (tool) => setTool(body.dataset.annotMode === tool ? 'none' : tool);

// ---- Stift ----

const ink = { tool: 'pen', color: 'red', pen: 1, marker: 1, ...settings.ink };
if (!INK_COLORS.includes(ink.color)) ink.color = 'red';
function inkStyle() { return { tool: ink.tool, color: ink.color, size: INK_SIZES[ink.tool][ink[ink.tool]] }; }
function updateInkUi() {
  settings.ink = { ...ink }; persistSettings();
  $$('#inkPalette [data-ink-tool]').forEach((b) => press(b, b.dataset.inkTool === ink.tool));
  $$('#inkPalette [data-color]').forEach((b) => press(b, b.dataset.color === ink.color));
  $$('#inkPalette [data-size]').forEach((b) => press(b, +b.dataset.size === ink[ink.tool]));
  const f = $('#btnFingerDraws');
  f.hidden = !settings.penSeen;
  $('#fingerDrawsText').textContent = settings.fingerDraws ? tr('Stift und Finger') : tr('nur der Stift');
}
$('#inkPalette').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.inkTool) ink.tool = b.dataset.inkTool;
  else if (b.dataset.color) ink.color = b.dataset.color;
  else if (b.dataset.size) ink[ink.tool] = +b.dataset.size;
  else if (b.id === 'btnFingerDraws') settings.fingerDraws = !settings.fingerDraws;
  if (HELPERS.has(body.dataset.annotMode)) setTool('ink');
  updateInkUi();
});
function updateUndoUi() {
  $('#btnUndo').disabled = !annots.history.canUndo;
  $('#btnRedo').disabled = !annots.history.canRedo;
}
$('#btnUndo').onclick = () => annots.undo();
$('#btnRedo').onclick = () => annots.redo();
const toggleHelper = (tool) => setTool(body.dataset.annotMode === tool ? toolBefore : tool);
$('#btnErase').onclick = () => toggleHelper('erase');
$('#btnSelect').onclick = () => toggleHelper('select');

function rememberZoom(z) {
  if (S.kind === 'xml') settings.xmlZoom = z; else if (S.view.continuous) settings.rowZoom = z; else settings[pageZoom()] = z;
  persistSettings();
  updateViewUi();
}

const gestures = new Gestures(stage, {
  getView: () => S.view,
  getMode: () => body.dataset.annotMode,
  penOnly: () => !!settings.penSeen && !settings.fingerDraws,
  getStyle: inkStyle,
  ink: inkLayer,
  annots,
  onPen: () => { if (!settings.penSeen) { settings.penSeen = true; updateInkUi(); } },
  onInkStart: () => setTool('ink'),
  onTap: (e) => tapStage(e),
  onAim: aimAt,
  onZoom: rememberZoom,
  onSwipe: (dir) => manualTurn(dir),
});

function setDigit(d) {
  settings.fingerDigit = String(d);
  persistSettings();
  annots.digit = String(d);
  $$('#fingerPalette .digit').forEach((b) => press(b, b.dataset.digit === String(d)));
}

// Der Stift kommt über onTap (oben); sein click wäre dasselbe Antippen ein zweites Mal
stage.addEventListener('click', (ev) => { if (ev.button === 0 && ev.pointerType !== 'pen') tapStage(ev); });
function tapStage(ev) {
  if (!S.view) return;
  if (askingBar) { const hit = measureUnder(ev); if (hit) { askBar(false); kamera.open(hit.measureIndex); } return; }
  const tool = body.dataset.annotMode;
  if (tool !== 'position' && /jump|tempo|view|turning|setup/.test(pult.deck)) pult.show(null);
  if (passDismissed && tool === 'none') return;
  if (tool === 'none' && (terms.tap(ev) || chords.tap(ev))) return;
  if (tool === 'finger' && fingers.tap(ev)) return;
  if (tool === 'finger' || tool === 'text') { annots.handleScoreClick(ev); return; }
  if (tool === 'select') { annots.select(null); return; } // daneben getippt
  if (tool === 'position') { handlePositionClick(ev); return; }
  if (tool === 'range') { handleRangeClick(ev); return; }
  if (tool !== 'none') return; // Stift und Radierer: siehe gestures.js
  const type = ev.pointerType || 'mouse';
  if (type === 'mouse' && ev.target.closest('.annot')) return;
  tapScore(ev.clientX, type);
}
/** Antippen beim Ansehen. Maus: linke/rechte Hälfte blättert. Finger/Stift: Ein sichtbares Pult tritt zurück, der Rand blättert dabei; ist es weg, holt es die Mitte. */
function tapScore(x, type) {
  const r = stage.getBoundingClientRect();
  const f = (x - r.left) / r.width;
  if (type === 'mouse') { manualTurn(f < 0.5 ? -1 : 1); return; }
  if (f > 0.3 && f < 0.7) { if (ruhe.hidden) showChrome(); else hideChrome(); return; }
  hideChrome();
  manualTurn(f < 0.5 ? -1 : 1);
}
stage.addEventListener('contextmenu', (ev) => { if (!ev.target.closest('.annot')) ev.preventDefault(); });

$$('.tools [data-tool]').forEach((b) => b.addEventListener('click', () => { if (b.dataset.group) showStamps(b.dataset.group); setTool(b.dataset.tool); }));
$('#btnDone').onclick = () => setTool('none');
$('#btnImprove').onclick = () => $('#btnCheck').click();
$('#btnTrialHere').onclick = () => pult.openDrawer('trial');
$$('#fingerPalette .digit').forEach((b) => b.addEventListener('click', () => annots.setDigit(b.dataset.digit) ?? setDigit(b.dataset.digit)));
// Dynamik, Pedal, Zeichen, Text: was als Nächstes gesetzt wird. Jede Gruppe merkt sich, was zuletzt gewählt war
const lastStamp = {};
const stampValue = (btn) => (btn.dataset.kind === 'hand' ? btn.querySelector('b').textContent : btn.dataset.value); // r.H. heißt auf Englisch R.H.
function setStamp(btn) {
  const group = btn.closest('[data-stamps]').dataset.stamps;
  lastStamp[group] = btn;
  annots.stamp = { kind: btn.dataset.kind, value: stampValue(btn) };
  settings.stamp = { ...annots.stamp }; persistSettings();
  $$('#stampPalette .stamp').forEach((b) => press(b, b === btn));
  $('#stampPalette').dataset.group = group;
  showTool();
}
const showStamps = (group) => setStamp(lastStamp[group] || $(`#stampPalette [data-stamps="${group}"] .stamp`));
$$('#stampPalette .stamp').forEach((b) => b.addEventListener('click', () => { setStamp(b); if (body.dataset.annotMode !== 'text') setTool('text'); }));
function pickStamp() {
  const st = settings.stamp;
  const btn = st && $$('#stampPalette .stamp').find((b) => b.dataset.kind === st.kind && stampValue(b).toLowerCase() === st.value.toLowerCase());
  if (btn) setStamp(btn); else showStamps('dyn');
}
pickStamp();

$('#btnOpenEmpty').onclick = () => openDialog();
$('#btnPrev').onclick = () => manualTurn(-1);
$('#btnNext').onclick = () => manualTurn(1);
$('#btnListen').onclick = () => toggleListening();
$('#btnPlay').onclick = () => togglePlay();
$('#btnTrial').onclick = () => toggleTrial();
const fromStart = () => jumpToPerf(firstPerf());
$('#btnFromStart').onclick = fromStart;
$('#btnRead').onclick = $('#btnCheck').onclick = () => openStudio();
$('#btnReveal').onclick = () => libMod?.revealLibrary().catch((e) => toast(said(e), { error: true }));
$('#btnClose').onclick = () => showEmpty();
$('#btnAttach').onclick = () => openDialog(true);
$('#rest').onclick = () => showChrome();

let attachNext = false;
$('#tabletChip').onclick = () => pult.openMore('tablet');
$('#btnTabletEmpty').onclick = () => { host?.share(); pult.openMore('tablet'); }; // bewusst gedrückt: gleich mit QR-Code
function openDialog(attach = false) { attachNext = attach; $('#fileInput').value = ''; $('#fileInput').click(); }
$('#fileInput').addEventListener('change', (e) => { const a = attachNext; attachNext = false; if (a) openFiles(e.target.files, { attachXml: true }); else takeIn(e.target.files); });

// Mit der Maus geklickte Knöpfe nicht fokussiert lassen: sonst löst die Leertaste (Pedal) sie erneut aus
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && e.detail > 0) b.blur();
});

// Ansicht
const PER_LINE = [0, 1, 2, 3, 4, 5, 6, 8]; // Takte pro Zeile im Notensatz, 0 = automatisch
function updateViewUi() {
  body.classList.toggle('as-rows', settings.fit === 'rows');
  const sheet = S.kind === 'xml' ? 'set' : settings.fit === 'rows' ? 'rows' : 'page';
  $$('[data-sheet]').forEach((b) => press(b, b.dataset.sheet === sheet));
  $$('[data-spread]').forEach((b) => press(b, b.dataset.spread === settings.spread));
  $$('[data-fit]').forEach((b) => press(b, b.dataset.fit === settings.fit));
  const m = settings.xmlMeasuresPerSystem, xml = S.kind === 'xml';
  $('#perLine').textContent = m || tr('automatisch');
  $('#btnFewer').disabled = !m; $('#btnMore').disabled = m === PER_LINE.at(-1);
  const zoom = xml ? settings.xmlZoom : S.view?.continuous ? settings.rowZoom : settings[pageZoom()];
  $('#zoomText').textContent = `${Math.round((zoom || 1) * 100)} %`;
  const n = S.view?.spreadCount || 1;
  if (S.score) $('#viewText').textContent = settings.chords ? tr('Akkorde an') : tr('Akkorde aus'); // was nebeneinander liegt, sieht man; dass die Akkorde hier sind, nicht
  else $('#viewText').textContent = xml ? (m ? tr`${barsText(m)} pro Zeile` : tr('automatisch'))
    : settings.fit === 'rows' ? tr('Zeilen') : (n === 1 ? tr('eine Seite') : pagesText(n)) + (settings.fit === 'width' ? tr(', ganze Breite') : '');
}
// Hochkant und quer merken sich ihren Zoom getrennt: Was hochkant nur den Rand wegnimmt, schneidet quer die unterste Zeile ab
const tall = matchMedia('(max-aspect-ratio: 1/1)');
function pageZoom() { return tall.matches ? 'pdfZoomTall' : 'pdfZoom'; }
tall.addEventListener('change', () => {
  if (S.kind !== 'pdf' || settings.fit === 'rows') return;
  S.view.zoom = settings[pageZoom()] || 1; // neu gesetzt wird das Blatt gleich, weil sich seine Fläche ändert (PdfView._onResize)
  updateViewUi();
});
function setPdfLayout(p) {
  Object.assign(settings, p);
  if (settings.fit !== 'rows') settings[pageZoom()] = 1; // „Höhe“ heißt: die ganze Seite, auch wenn vorher vergrößert war
  persistSettings();
  if (settings.fit === 'rows' && !S.layout) toast(S.layoutStatus === 'searching' ? tr('Die Takte werden noch gesucht, die Zeilen erscheinen gleich.') : tr('Für Zeilen muss Leggio die Takte kennen. Dafür müssen die Noten eingelesen sein.'), { ms: 4500 });
  S.view.setLayout({ ...p, zoom: settings.fit === 'rows' ? settings.rowZoom || 1 : 1 });
  rebuildTurner(true);
  updatePageIndicator();
  updateViewUi();
}
$$('[data-spread]').forEach((b) => b.addEventListener('click', () => setPdfLayout({ spread: b.dataset.spread, ...(settings.fit === 'rows' ? { fit: 'height' } : {}) })));
$$('[data-fit]').forEach((b) => b.addEventListener('click', () => setPdfLayout({ fit: b.dataset.fit, pageFit: b.dataset.fit })));
$$('[data-sheet]').forEach((b) => b.addEventListener('click', () => showSheet(b.dataset.sheet)));

// ---- „Blatt“: Seite, Zeilen oder Gesetzt, bei Stücken mit PDF ----
// Gesetzt zeigt die gelesenen Noten als eigenen Notensatz. Die Seiten schlafen dann hinter ihm, S.view und S.kind meinen immer,
// was zu sehen ist, S.pdf die Seiten. Eintragungen bleiben im Druck verankert (src/score/printanchor.js).

const SET_KEY = 'leggio.gesetzt', EMPTY_KEY = 'leggio.leerzeile', SET_MAX = 300;
const storedList = (key) => { try { const l = JSON.parse(localStorage.getItem(key)); return Array.isArray(l) ? l : []; } catch { return []; } };
const seenEmpty = () => storedList(EMPTY_KEY);
/** Stücke (Hash der PDF), die auf diesem Gerät gesetzt zu sehen sein sollen */
const setPieces = () => storedList(SET_KEY);
function rememberSet(on) {
  const { hash } = S.files.pdf, rest = setPieces().filter((h) => h !== hash);
  try { localStorage.setItem(SET_KEY, JSON.stringify((on ? [...rest, hash] : rest).slice(-SET_MAX))); } catch { /* voll: gilt dann nur jetzt */ }
}
/** Der Takt, bei dem man gerade ist: der gespielte, wenn er zu sehen ist, sonst der erste auf dem Blatt */
function barInSight() {
  if (S.view.continuous) return S.view._firstVisibleMeasure() ?? 0;
  const [from, to] = visibleMeasures() || [0, 0], now = S.heardNote ? S.state?.measureIndex : null;
  return now >= from && now <= to ? now : from;
}
/** Eigener Notensatz über die Seiten legen. Gibt false zurück, wenn inzwischen ein anderes Stück offen ist. */
async function openSet() {
  const { pdf, xmlText, score } = S, shown = (f) => (...a) => { if (S.view === view) f(...a); };
  const view = new XmlView(stage, { onRendered: shown(onViewRendered), onPageChange: shown(onPageChanged), onUserTurn: shown(onUserTurn), onLayout: shown(onXmlLayout),
    onNoPlace: () => toast(S.layout ? tr('Diesen Takt findet Leggio im Druck nicht. Trag es in „Seite“ ein.') : tr('Eintragen geht hier, sobald die Takte im Druck gefunden sind.'), { ms: 4000 }) });
  view.viewport.style.visibility = 'hidden'; // liegt noch über den Seiten
  view.labelFor = (mi) => measureLabel(mi);
  view.before = new Set(S.doc?.items.map((it) => it.id)); // was schon da war, siehe findBeatSpots
  view.print = () => ({ layout: S.layout, beats: (mi) => score.measures[mi]?.beats || 4, ratio: (p) => { const s = pdf.pageSizes[p - 1]; return s.h / s.w; } });
  view.setTaktZoom({ zoom: settings.xmlZoom, measuresPerSystem: settings.xmlMeasuresPerSystem });
  try {
    view.hidden = hiddenLines(voicesOf(score), S.doc?.voices ? fitVoices(voicesOf(score), S.doc.voices) : null);
    await view.load(xmlText, S.score.title);
  } catch (e) { view.destroy(); throw e; }
  if (S.pdf !== pdf || S.xmlText !== xmlText) { view.destroy(); return false; }
  view.viewport.style.visibility = '';
  pdf.setAsleep(true);
  S.view = view; S.kind = 'xml'; body.dataset.view = 'xml';
  return true;
}
function closeSet() {
  const old = S.view;
  S.view = S.pdf; S.kind = 'pdf'; body.dataset.view = 'pdf';
  old.destroy();
  S.pdf.setAsleep(false);
}
let sheetJob = null;
async function showSheet(to) {
  if (!S.pdf || sheetJob) return;
  if (to === 'set' && !S.score) { toast(tr('Dafür müssen die Noten eingelesen sein.')); return; }
  const set = S.kind === 'xml', mi = S.score ? barInSight() : null;
  if (to === 'set') {
    if (set) return;
    setLearn(false);
    sheetJob = {};
    body.classList.add('loading');
    hideEmptyLine();
    try { if (!await openSet()) return; } catch (e) { console.warn('Gesetzt:', e); toast(tr`Die Noten ließen sich nicht setzen: ${said(e)}`, { error: true }); return; } finally { sheetJob = null; body.classList.remove('loading'); }
    rememberSet(true);
  } else if (set) { closeSet(); rememberSet(false); }
  if (to !== 'set') setPdfLayout({ fit: to === 'rows' ? 'rows' : settings.pageFit === 'width' ? 'width' : 'height' });
  sheetChanged();
  if (mi && S.score) {
    if (S.kind === 'xml') S.view.showPage(S.view.pageOfMeasure(mi), { animate: false });
    else if (S.view.continuous) S.view._scrollToMeasure(mi, { smooth: false });
    else S.view.showPage(pdfPageOfMeasure(mi), { animate: false });
  }
}
/** Leseprogramme erfinden manchmal eine Stimme mit ein paar Tönen: Ihre leere Zeile stünde dann im ganzen Stück. Einmal je Stück ausblenden, danach gilt, was unter „Stimmen“ gewählt ist. */
function hideEmptyLine() {
  const all = voicesOf(S.score), staves = [...new Set(all.map((v) => v.staff))], bars = new Map(staves.map((l) => [l, new Set()]));
  if (S.doc.voices || staves.length < 2 || staves.length > MOST_VOICES || seenEmpty().includes(S.files.pdf.hash)) return;
  for (const ev of S.score.events) for (const l of ev.lines || []) bars.get(l.replace(/\.[12]$/, ''))?.add(ev.measureIndex);
  const thin = staves.filter((l) => bars.get(l).size < 0.1 * S.score.measures.length);
  if (!thin.length || thin.length === staves.length) return;
  try { localStorage.setItem(EMPTY_KEY, JSON.stringify([...seenEmpty(), S.files.pdf.hash].slice(-SET_MAX))); } catch { /* voll: fragt dann wieder */ }
  S.doc.voices = { mute: [], front: [], hide: thin, level: {} };
  saveNow();
  const at = [...new Set(thin.flatMap((l) => [...bars.get(l)]))].sort((a, b) => a - b);
  toast(at.length ? tr`Eine fast leere Notenzeile ist ausgeblendet. Sie hat nur in Takt ${measureLabel(at[0])} bis ${measureLabel(at.at(-1))} Töne. Unter „Klang“, „Stimmen“ holst du sie zurück.`
    : tr('Eine leere Notenzeile ist ausgeblendet. Unter „Klang“, „Stimmen“ holst du sie zurück.'), { ms: 9000 });
}
/** Alles, was an der Ansicht hängt, auf die eben gewechselte bringen. */
function sheetChanged() {
  pult.sync();
  annots.render();
  updateVoices();
  hard.refresh();
  updateFollowUi(true); // Übebereich
  rebuildTurner(true);
  renderPageMap();
  updatePageIndicator();
  updateViewUi();
  chords.refresh(); fingers.refresh(); terms.reload();
  updateStatus();
}

// ---- Seiten zuschneiden (src/ui/zuschnitt.js) ----

const zuschnitt = createZuschnitt({
  piece: () => (S.pdf && S.doc ? { doc: S.pdf.doc, sizes: S.pdf.pageSizes, crop: S.doc.crop, layout: S.layout, page: S.view === S.pdf ? S.pdf.visiblePages()[0] : 1 } : null),
  save(crop) {
    if (crop) S.doc.crop = crop; else delete S.doc.crop;
    saveNow();
    cropChanged();
  },
});
function cropChanged() {
  S.pdf?.setCrop(S.doc.crop);
  if (S.kind !== 'pdf') return;
  annots.render();
  rebuildTurner(true);
  updatePageIndicator();
  updateViewUi();
}
$('#btnCrop').onclick = () => { pult.close(); zuschnitt.open(); };
function stepPerLine(d) {
  const i = Math.max(0, PER_LINE.indexOf(settings.xmlMeasuresPerSystem));
  settings.xmlMeasuresPerSystem = PER_LINE[Math.max(0, Math.min(PER_LINE.length - 1, i + d))];
  persistSettings();
  if (S.kind === 'xml') S.view.setTaktZoom({ measuresPerSystem: settings.xmlMeasuresPerSystem });
  updateViewUi();
}
$('#btnFewer').onclick = () => stepPerLine(-1);
$('#btnMore').onclick = () => stepPerLine(1);
function zoomBy(f) { applyZoom(f); updateViewUi(); }
function applyZoom(f) {
  if (S.kind === 'pdf') {
    if (S.view.continuous) {
      settings.rowZoom = Math.max(0.5, Math.min(3, Math.round((settings.rowZoom || 1) * f * 100) / 100));
      if (Math.abs(settings.rowZoom - 1) < 0.03) settings.rowZoom = 1;
      persistSettings();
      S.view.setLayout({ zoom: settings.rowZoom });
      return;
    }
    const key = pageZoom(), from = settings[key] || 1;
    settings[key] = snapZoom(Math.max(1, Math.min(4, Math.round(from * f * 100) / 100)), from);
    persistSettings();
    S.view.setLayout({ zoom: settings[key] });
    return;
  }
  if (S.kind !== 'xml') return;
  settings.xmlZoom = Math.max(0.4, Math.min(3, Math.round(settings.xmlZoom * f * 100) / 100));
  persistSettings();
  S.view.setTaktZoom({ zoom: settings.xmlZoom });
}
$('#btnZoomIn').onclick = () => zoomBy(1.15);
$('#btnZoomOut').onclick = () => zoomBy(1 / 1.15);

// ---- Pult: was gerade zu sehen ist (src/ui/pult.js) ----

const updateJumpTitle = () => { $('#jumpTitle').textContent = S.score ? tr('Wo bist du?') : tr('Zu Seite'); };
const pult = createPult({
  onDeck(name, before) {
    if (name) showChrome();
    updateJumpTitle();
    if (name === 'jump' && S.score && body.dataset.annotMode !== 'position') setTool('position'); // Zahl eingeben oder Takt antippen
    if (before === 'jump' && body.dataset.annotMode === 'position') endPosition();
    if (before === 'range' && body.dataset.annotMode === 'range') setTool('none');
    terms.show(name === 'terms');
  },
  onDrawer(tab) {
    showChrome();
    if (TABLET && tab) showEarSetup();
    if (tab !== 'mic') { stopMicTest(); return; }
    refreshDevices.userAction = true;
    if (!TABLET) refreshDevices();
    updateFollowUi(true);
  },
  onMore(part) {
    showChrome();
    if (!part) { stopFound(); return; }
    if (WRITING.has(body.dataset.annotMode)) setTool('none');
    $('#clearAsk').hidden = true;
    renderPageMap();
    where.render();
    host?.openPanel();
    if (part === 'where' && canHover.matches) $('#whereSearch').focus();
  },
  onJump: jumpToTyped,
});
const stopFound = () => $$('#more .found').forEach((e) => e.classList.remove('found'));

const where = createWhere({ list: $('#whereList'), search: $('#whereSearch') }, {
  is: (x) => ({ piece: !!S.view, pdf: S.kind === 'pdf', paper: !!S.pdf, score: !!S.score, host: !TABLET, tablet: TABLET, mayopen: body.classList.contains('may-open'), mayadd: body.classList.contains('may-add'), server: body.classList.contains('has-tablet'), song: !!S.song, voices: body.classList.contains('has-voices') })[x],
  go(action) {
    const [what, a, b] = action.split(':');
    if (what === 'topic') { pult.topic(a, b); return; }
    if (what === 'fullscreen') { toggleFullscreen(); return; }
    pult.close(); // die Noten zeigen
    ({
      listen: toggleListening, play: togglePlay, start: fromStart, pieces: () => tabShelf.toggle(), range: () => setTool('range'), falling: openFalling, hard: () => pult.show('hard'), tool: () => { if (b) showStamps(b); setTool(a); },
      jump: () => pult.show('jump'), tempo: () => pult.show('tempo'), view: () => pult.show('view'), turning: () => pult.show('turning'), drawer: () => pult.openDrawer(a),
      open: () => openDialog(), close: showEmpty, read: openStudio, chords: () => { location.href = 'akkorde.html'; }, harmony: () => pult.show('chords'), terms: () => pult.show('terms'), song: () => pult.show('song'), search: () => { if (TABLET) { tabShelf.focusSearch(); return; } if (S.kind !== 'empty') showEmpty(); shelf?.focusSearch(); },
      photo: () => kamera.open(), barscan: () => $('#btnBarScan').click(),
      course: () => { if (TABLET) { tabShelf.page('learn'); return; } if (S.kind !== 'empty') showEmpty(); shelf?.showCourse(); }, hardall: () => tabShelf.page('hard'), free: () => { if (TABLET) { tabShelf.page('free'); return; } if (S.kind !== 'empty') showEmpty(); shelf?.showFree(); },
    })[what]();
  },
});

const chords = createChords({
  state: () => S, settings, persist: persistSettings, saveDoc: scheduleSave, labelFor: (mi) => measureLabel(mi), toast, tablet: TABLET,
  reveal: (mi) => { if (!S.view.visiblePages().includes(S.kind === 'xml' ? S.view.pageOfMeasure(mi) : S.layout?.systems[S.layout.measures[mi]?.system]?.page) || S.view.continuous) showPosition(mi); },
});

const fingers = createFingers({
  state: () => S, annots, active: () => body.dataset.annotMode === 'finger', stage: () => stage.getBoundingClientRect(), toast,
});

const terms = createTerms({ list: $('#termList'), search: $('#termSearch'), say: $('#termSay') }, {
  state: () => S, saveDoc: scheduleSave, labelFor: (mi) => measureLabel(mi), listening: () => !!S.listening, toast, showBar: showPosition, showPage: manualShow,
});

// Sprache: Was im HTML steht, übersetzt i18n.js; hier kommt alles neu, was app.js selbst schreibt.
$('#langRow').append(...Object.entries(LANGS).map(([id, name]) => {
  const b = document.createElement('button');
  b.className = 'key mid'; b.textContent = name; b.lang = id;
  b.onclick = () => setLang(id);
  return b;
}));
const updateLangUi = () => $$('#langRow button').forEach((b) => press(b, b.lang === lang()));
updateLangUi();
onLang(() => {
  updateLangUi();
  if (S.offBars?.length) S.offBars = offBars(S.xmlText);
  if (S.view) updateTitle();
  passShown = -1;
  showRest();
  updateStatus();
  updateTempoUi();
  updateListenLabel();
  updateJumpTitle();
  updateViewUi();
  chords.refresh();
  fingers.updateUi();
  terms.changed();
  updateInkUi();
  updateAutoTurnUi();
  updateVoices();
  pickStamp();
  $('#clearAsk').hidden = true;
  renderPageMap();
  renderInputPanel();
  updateLayoutUi();
  pult.sync();
  where.render();
  annots.render();
  hard.refresh();
  lessons?.refresh();
  updateFollowUi(true);
  refreshLibrary();
});

for (const b of document.querySelectorAll('[data-swing]')) b.onclick = () => setSwing(b.dataset.swing);
for (const b of document.querySelectorAll('[data-ratio]')) b.onclick = () => setSwing(swingInUse(S.score, S.doc?.swing).style, ratioOf(b));
$('#chkTempoChanges').onchange = (e) => { e.target.blur(); toggleSteadyTempo(); };
for (const c of [$('#chkSkipRepeats'), $('#chkSkipHere')]) c.onchange = () => { c.blur(); toggleSkipRepeats(); };
$('#btnSwingHere').onclick = () => pult.show('tempo');
$('#chkDebug').onchange = (e) => { e.target.blur(); setDebug(e.target.checked); };
$('#chkFull').onchange = (e) => { e.target.blur(); toggleFullscreen(); };
document.addEventListener('fullscreenchange', () => { $('#chkFull').checked = !!document.fullscreenElement; });
$('#btnExport').onclick = () => exportAnnotations();
$('#btnImport').onclick = () => { $('#importInput').value = ''; $('#importInput').click(); };
$('#btnClear').onclick = () => {
  const n = S.doc?.items.length;
  if (!n) { toast(tr('Hier ist noch nichts eingetragen.')); return; }
  $('#clearText').textContent = n === 1 ? tr('Den einen Eintrag löschen?') : tr`Alle ${n} Einträge löschen?`;
  $('#clearAsk').hidden = false;
};
$('#btnClearYes').onclick = () => { $('#clearAsk').hidden = true; annots.clearAll(); toast(tr('Gelöscht. Unter „Eintragen“ lässt es sich rückgängig machen.')); };
$('#btnEraseAll').onclick = () => { if (S.doc?.items.length) pult.topic('piece', 'written'); $('#btnClear').click(); };
$('#btnClearNo').onclick = () => { $('#clearAsk').hidden = true; };
$('#btnPmLayout').onclick = () => {
  if (S.kind !== 'pdf' || !S.layout) return;
  S.doc.pageMap = pageMapFromLayout(S.layout, S.view.pageCount); S.doc.pageMapAuto = true;
  pageMapChanged();
  toast(tr('Seitenanfänge aus dem Notenbild übernommen.'));
};
$('#btnPmFrames').onclick = () => setDebug(!S.debug);
$('#btnPmEven').onclick = () => {
  if (S.kind !== 'pdf') return;
  S.doc.pageMap = evenPageMap(S.view.pageCount); S.doc.pageMapAuto = true;
  pageMapChanged();
};
$('#btnPmLearn').onclick = () => {
  setLearn(!S.learn);
};

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

// Export / Import
function exportAnnotations() {
  if (!S.doc) return;
  const base = (S.doc.file.name || tr('noten')).replace(/\.[^.]+$/, '');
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
      !confirm(tr('Das gehört zu einer anderen Notendatei. Trotzdem übernehmen?'))) return;
    const doc = normalizeDoc(json, S.doc.file);
    if (!validPageMap(doc.pageMap, S.pdf ? S.pdf.pageCount : -1)) doc.pageMap = S.doc.pageMap;
    S.doc = doc;
    annots.setDoc(doc);
    cropChanged();
    saveNow();
    playOrderChanged();
    rebuildTurner(true);
    renderPageMap();
    toast(doc.items.length === 1 ? tr('Ein Eintrag übernommen.') : tr`${doc.items.length} Einträge übernommen.`);
  } catch (err) {
    toast(tr`Import fehlgeschlagen: ${said(err)}`, { error: true });
  }
});

// Einstellungen
function applyTheme() {
  body.dataset.theme = settings.theme;
  body.classList.toggle('papered', !!settings.paper);
  $('#chkPaper').checked = !!settings.paper;
  $$('#themeRow [data-theme]').forEach((b) => press(b, b.dataset.theme === settings.theme));
}
$('#chkPaper').addEventListener('change', (e) => { settings.paper = e.target.checked; persistSettings(); applyTheme(); });
$$('#themeRow [data-theme]').forEach((b) => b.addEventListener('click', () => { settings.theme = b.dataset.theme; persistSettings(); applyTheme(); }));
function bindRange(id, valId, key, fmt, after) {
  const el = $(id), val = $(valId);
  el.value = settings[key];
  const show = () => { val.textContent = fmt(settings[key]); };
  show();
  onLang(show);
  el.addEventListener('input', () => { settings[key] = +el.value; show(); persistSettings(); after?.(); });
  // Fokus zurückgeben, damit Pfeiltasten/Pedal wieder blättern
  el.addEventListener('change', () => el.blur());
}
bindRange('#rngSens', '#valSens', 'sensitivity', (v) => `${Math.round(v * 100)} %`, () => {
  S.input?.obj?.setSensitivity?.(settings.sensitivity);
  micTest?.h?.setSensitivity?.(settings.sensitivity);
});
// Tablet: Wer hört zu? Ohne die Chrome-Einstellung gibt der Browser das Mikrofon im Heimnetz nicht her.
function canHear() { return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia; }
function showEarSetup() {
  for (const b of $$('#earRow [data-ear]')) press(b, (b.dataset.ear === 'tablet') === settings.tabletMic);
  const camera = pult.drawer === 'camera'; // auch die Kamera braucht die Chrome-Einstellung; die Schritte stehen dort, wo man gerade ist
  $(camera ? '#camSection' : '#earSection').append($('#earSetup'));
  $('#earSetup').hidden = canHear() || !(camera ? faceCam?.blocked : settings.tabletMic);
  $('#earReady').hidden = !settings.tabletMic || !canHear();
  $('#inpEarAddr').value = location.origin;
  const got = S.ear && S.input?.obj?.stream?.getAudioTracks()[0]?.getSettings?.();
  setText($('#earFilter'), got && (got.echoCancellation || got.noiseSuppression || got.autoGainControl) ? tr('Android filtert den Ton dieses Mikrofons für Gespräche. Leise und lang klingende Töne können dabei verloren gehen.') : '');
}
for (const b of $$('#earRow [data-ear]')) b.onclick = () => {
  settings.tabletMic = b.dataset.ear === 'tablet'; persistSettings();
  if (S.listening) toggleListening(); // läuft noch am anderen Gerät
  renderInputPanel();
};
for (const b of $$('#earSetup [data-copy]')) b.onclick = () => {
  const inp = $(b.dataset.copy);
  inp.focus(); inp.select();
  const ok = document.execCommand('copy'); // navigator.clipboard gibt es ohne sichere Verbindung nicht
  inp.blur();
  toast(ok ? tr('Kopiert.') : tr('Kopieren ging nicht. Halte den Finger auf das Feld und wähle „Kopieren“.'), { ms: 2500 });
};
let faceCam = null;
faceCam = createFaceCam({
  settings, persist: persistSettings, tablet: TABLET, toast,
  turn: (dir) => { if (!pult.more) manualTurn(dir); },
  awake: (on) => keepAwake(on, 'camera'),
  open: () => pult.openDrawer('camera'),
  changed: () => { if (TABLET) showEarSetup(); updateAutoTurnUi(); },
});
bindRange('#rngCam', '#valCam', 'cameraSensitivity', (v) => `${Math.round(v * 100)} %`, () => faceCam.apply());
bindRange('#rngEarSens', '#valEarSens', 'sensitivity', (v) => `${Math.round(v * 100)} %`, () => S.input?.obj?.setSensitivity?.(settings.sensitivity));
bindRange('#rngSimVol', '#valSimVol', 'simVolume', (v) => `${Math.round(v * 100)} %`, () => synthMod?.setVolume(settings.simVolume));
$('#chkSimSound').checked = settings.simSound;
$('#chkSimSound').onchange = (e) => {
  settings.simSound = e.target.checked; persistSettings(); e.target.blur();
  if (soundAway()) S.input?.feed?.join();
  if (!settings.simSound) synthMod?.allOff();
  else synthMod?.resumeSynth().catch(() => {}); // Klick = Nutzergeste: Audio darf jetzt starten
};
$('#chkTabletSound').checked = !TABLET && settings.tabletSound;
$('#chkTabletSound').onchange = (e) => {
  const on = e.target.checked;
  e.target.blur();
  if (!TABLET) { setTabletSound(on); return; }
  if (!tablet.sound(on)) { e.target.checked = !on; toast(tr('Keine Verbindung zum Laptop.'), { error: true }); }
};
$('#chkSimDynamics').checked = settings.simDynamics;
$('#chkSimDynamics').onchange = (e) => { settings.simDynamics = e.target.checked; persistSettings(); e.target.blur(); S.input?.sim?.setStyle({ flat: !settings.simDynamics }); };
$('#chkSimLively').checked = settings.simVoicing;
$('#chkSimLively').onchange = (e) => { settings.simVoicing = e.target.checked; persistSettings(); e.target.blur(); S.input?.sim?.setStyle({ lively: settings.simVoicing }); };
for (const b of $$('[data-backing]')) b.onclick = () => { settings.simChords = b.dataset.backing; persistSettings(); updateSoundUi(); S.input?.sim?.setBacking(simBacking()); };
bindRange('#rngSimChordVol', '#valSimChordVol', 'simChordVolume', (v) => `${Math.round(v * 100)} %`);
synthMod?.setSound(settings.sound);
for (const b of $$('[data-sound]')) b.onclick = () => { settings.sound = b.dataset.sound; persistSettings(); updateSoundUi(); synthMod?.setSound(settings.sound); };
const SOUND_NAME = marked({ grand: 'Flügel', epiano: 'E-Piano', plain: 'Einfach' });
function updateSoundUi() {
  for (const b of $$('[data-sound]')) press(b, b.dataset.sound === settings.sound);
  for (const b of $$('[data-backing]')) press(b, b.dataset.backing === settings.simChords);
  $('#soundText').textContent = (TABLET ? $('#chkTabletSound').checked : soundAway()) ? tr('am Tablet') : TABLET ? tr('am Laptop') : tr(SOUND_NAME[settings.sound] || '');
  const quiet = voiceChoice().choice?.mute.length; // sonst wundert man sich später, was fehlt
  if (quiet) $('#soundText').textContent = tr`${quiet} stumm`;
}
updateSoundUi();
async function refreshOutputs() {
  const sel = $('#selOutput');
  if (!synthMod?.canChooseOutput()) {
    sel.disabled = true;
    $('#outputHint').textContent = tr('Dieser Browser kann das Ausgabegerät nicht wählen, es gilt das Standardgerät von Windows.');
    return;
  }
  let outs = [];
  try { outs = await synthMod.listOutputs(); } catch { /* egal */ }
  sel.textContent = '';
  sel.appendChild(new Option(tr('Standard (Windows)'), ''));
  for (const o of outs) if (o.id && o.id !== 'default' && o.id !== 'communications') sel.appendChild(new Option(said(o.label), o.id));
  sel.value = [...sel.options].some((o) => o.value === settings.audioOutputId) ? settings.audioOutputId : '';
  $('#outputHint').textContent = outs.some((o) => o.label.startsWith('Ausgabe '))
    ? tr('Die Namen zeigt der Browser erst, wenn du einmal das Mikrofon erlaubt hast.') : '';
}
$('#selOutput').onchange = async (e) => {
  settings.audioOutputId = e.target.value; persistSettings(); e.target.blur();
  try { await synthMod?.setOutput(settings.audioOutputId); } catch (err) { toast(tr`Ausgabegerät: ${said(err)}`, { error: true }); }
};
refreshOutputs();
onLang(refreshOutputs);
navigator.mediaDevices?.addEventListener?.('devicechange', refreshOutputs);
for (const el of [$('#rngSimErr'), $('#rngSimRhythm')]) { // beim Ziehen rasten die Regler ein, mit den Pfeiltasten geht jeder Wert
  let dragging = false;
  el.addEventListener('pointerdown', () => { dragging = true; });
  for (const end of ['pointerup', 'pointercancel', 'blur']) el.addEventListener(end, () => { dragging = false; });
  el.addEventListener('input', () => { const snap = dragging && [0.42, 0.69].find((v) => Math.abs(el.value - v) < 0.035); if (snap) el.value = snap; });
  el.addEventListener('change', applySimMistakes);
}
bindRange('#rngSimErr', '#valSimErr', 'simErrors', (v) => `${Math.round(v * 100)} %`);
bindRange('#rngSimRhythm', '#valSimRhythm', 'simRhythm', (v) => `${Math.round(v * 100)} %`);
$('#chkSimPauses').checked = settings.simPauses;
$('#chkSimPauses').onchange = (e) => { settings.simPauses = e.target.checked; persistSettings(); e.target.blur(); applySimMistakes(); };
function setAutoTurn(on) {
  settings.autoTurn = on; persistSettings();
  updateAutoTurnUi();
}
function updateAutoTurnUi() {
  $('#chkAutoTurn').checked = settings.autoTurn;
  const camera = !!faceCam && faceCam.state !== 'off';
  $('#autoText').textContent = S.score && settings.autoTurn ? tr('von selbst') : camera ? tr('per Kamera') : tr('von Hand');
  $('#leadRow').hidden = !settings.autoTurn;
  $('#valLead').textContent = settings.leadBeats === 1 ? tr`${num(settings.leadBeats)} Schlag` : tr`${num(settings.leadBeats)} Schläge`;
  $('#btnLeadLess').disabled = settings.leadBeats <= 0; $('#btnLeadMore').disabled = settings.leadBeats >= 8;
}
function stepLead(d) {
  settings.leadBeats = Math.max(0, Math.min(8, settings.leadBeats + d)); persistSettings();
  updateAutoTurnUi();
  rebuildTurner(true);
}
$('#btnLeadLess').onclick = () => stepLead(-0.5);
$('#btnLeadMore').onclick = () => stepLead(0.5);
updateAutoTurnUi();
$('#chkAutoTurn').onchange = (e) => { setAutoTurn(e.target.checked); e.target.blur(); };
$('#chkHighlight').checked = settings.showHighlight;
$('#chkHighlight').onchange = (e) => { e.target.blur(); settings.showHighlight = e.target.checked; persistSettings(); body.classList.toggle('no-highlight', !settings.showHighlight); updateStatus(); };
body.classList.toggle('no-highlight', !settings.showHighlight);

// ---------------------------------------------------------------------------
// Tastatur (inkl. Bluetooth-Pedale: senden Pfeil-/Bild-Tasten)

// Strg + Mausrad zoomt die Noten statt der ganzen Seite (sonst wächst nur das Pult)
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
  if (falling.key(e)) return;
  const k = e.key;
  const has = !!S.view;
  if (!$('#passMenu').hidden && /^[1-9]$/.test(k)) { $('#passRow').children[k - 1]?.click(); return; }
  if (pult.jumpKey(k) || terms.key(k) || chords.key(k)) { e.preventDefault(); return; }
  if (pult.more && /^(Arrow|Page|Home|End|Enter| |p$)/i.test(k)) return; // blättert und scrollt auf der Seite „Mehr“
  if (/^(ArrowRight|ArrowDown|PageDown| )$/.test(k)) {
    if (!has) return;
    e.preventDefault();
    if (S.kind === 'pdf' && k !== 'ArrowRight' && S.view.scrollStep?.(1)) return;
    if (!e.repeat) manualTurn(1); return;
  }
  if (/^(ArrowLeft|ArrowUp|PageUp)$/.test(k)) {
    if (!has) return;
    e.preventDefault();
    if (S.kind === 'pdf' && k !== 'ArrowLeft' && S.view.scrollStep?.(-1)) return;
    if (!e.repeat) manualTurn(-1); return;
  }
  if (k === 'Home' && has) { e.preventDefault(); manualShow(1); return; }
  if (k === 'End' && has) { e.preventDefault(); manualShow(S.view.pageCount); return; }
  if (k === 'Escape') { if (!hidePassMenu() && !pult.close()) setTool('none'); return; }
  if (k === '?' || k === 'F1') { e.preventDefault(); if (pult.more === 'where') pult.close(); else pult.openMore('where'); return; }
  if (k === 'Enter' && has) { e.preventDefault(); toggleListening(); return; }
  const lower = k.toLowerCase();
  if (lower === 'o') { if (!TABLET) openDialog(); return; }
  if (lower === 'v') { toggleFullscreen(); return; }
  if (lower === 'e') { if (pult.more === 'app') pult.close(); else pult.openMore('app'); return; }
  if (!has) return;
  if (lower === 't') { pult.show(pult.deck === 'jump' ? null : 'jump'); return; }
  if (lower === 'w') { pult.show(pult.deck === 'terms' ? null : 'terms'); return; }
  if (lower === 'p' && S.score) { togglePlay(); return; }
  if (lower === 'b' && S.score) { toggleTool('range'); return; }
  if (lower === 'f') { openFalling(); return; }
  if (lower === 'g') toggleTool('finger');
  else if (lower === 'n') toggleTool('text');
  else if (lower === 's') toggleTool('ink');
  else if (lower === 'r') toggleHelper('erase');
  else if (lower === 'a') toggleHelper('select');
  else if (lower === 'h' && S.score) toggleTool('position');
  else if (lower === 'c' && S.score) chords.toggle();
  else if (lower === 'd') setDebug(!S.debug);
  else if (k === '+' || k === '=') zoomBy(1.15);
  else if (k === '-') zoomBy(1 / 1.15);
  else if (/^[1-5]$/.test(k)) { setDigit(k); if (body.dataset.annotMode !== 'finger') setTool('finger'); }
});

// ---------------------------------------------------------------------------
// Ruhe: beim Spielen bleibt vom Pult nur die Stelle stehen. Sein Platz bleibt frei, die Noten rücken nicht.

const busyAtPult = () => !!tabShelf?.shown || !!kamera?.shown || zuschnitt.shown || askingBar || WRITING.has(body.dataset.annotMode) || !!pult.deck || !!pult.drawer || !!pult.more || !$('#passMenu').hidden;
const canHover = matchMedia('(hover: hover)');
const ruhe = createRuhe({
  body, touch: TABLET || !canHover.matches,
  listening: () => S.listening, busy: busyAtPult, ready: () => !!S.view,
  onRest: () => document.activeElement?.blur?.(),
});
const showChrome = () => ruhe.show(), hideChrome = () => ruhe.hide(), armAutoHide = () => ruhe.arm();
for (const type of ['pointerdown', 'pointermove']) {
  window.addEventListener(type, (e) => ruhe.pointer(e, !!e.target.closest?.('#pult, #rest')), { passive: true, capture: true });
}
document.documentElement.addEventListener('pointerleave', () => ruhe.left());

// ---------------------------------------------------------------------------
// Drag & Drop

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropText').textContent = S.kind === 'empty' ? tr('Loslassen: kommt ins Regal') : tr('Loslassen zum Öffnen'); $('#dropOverlay').hidden = TABLET; });
window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropOverlay').hidden = true; });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
  takeIn(e.dataTransfer.files);
});

// Im Regal eingefügt: kopierte Dateien und MusicXML kommen ins Regal, ein Lied mit Akkorden geht weiter auf der Seite „Akkorde“
window.addEventListener('paste', async (e) => {
  if (TABLET || S.kind !== 'empty' || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.clipboardData.files.length) { e.preventDefault(); takeIn(e.clipboardData.files); return; }
  const texts = clipTexts(e.clipboardData);
  if (!texts.length) return;
  const score = pastedScore(texts);
  if (score?.cut) { toast(tr('Die MusicXML ist nicht vollständig, das Ende fehlt. Kopiere sie noch einmal ganz oder lade sie als Datei herunter.'), { error: true, ms: 7000 }); return; }
  if (score) { takeIn([new File([score.xml], `${score.title || tr('Eingefügte Noten')}.musicxml`)]); return; }
  const { bestOf, countChords } = await import('./chords/sheet.js');
  const best = bestOf(texts);
  if (!best || countChords(best.song) < 2) { toast(tr('In dem eingefügten Text sind keine Akkorde zu finden.'), { error: true }); return; }
  // Ist nichts zu klären, gleich die Klaviernoten zeigen
  if (!best.doubts.length && !best.song.guessed) {
    const entry = newEntry(best);
    entry.title ||= tr('Ohne Titel');
    try { saveSong(entry); await openSong(entry.id); return; } catch { /* Speicher voll: die Seite „Akkorde“ sagt es */ }
  }
  try { handPaste(texts); } catch { /* zu groß: dann dort noch einmal einfügen */ }
  location.href = 'akkorde.html';
});

// ---------------------------------------------------------------------------
// Start

applyTheme();
updateInkUi();
updateUndoUi();
setDigit(settings.fingerDigit || '1');
updateViewUi();
if (TABLET) startTablet(); else startHost();
$('#awakeChip').onclick = () => pult.topic('app', 'screen');
createScreenUi({ tablet: TABLET, toast, tellTablet: (text) => host?.note(text, true), listening: () => S.listening });
renderInputPanel();
if (!TABLET) refreshDevices();
updateStatus();
if (!TABLET) navigator.mediaDevices?.addEventListener?.('devicechange', () => refreshDevices());
// PDF-Demo anbieten, wenn vorhanden (HEAD-Anfrage, still)

// Aus der Werkstatt kommend: PDF + geprüfte Noten aus IndexedDB öffnen
{
  const wsHash = new URLSearchParams(location.search).get('werkstatt');
  if (wsHash && omrStore?.getEntry) {
    omrStore.getEntry(wsHash).then(async (e) => {
      history.replaceState(null, '', location.pathname);
      if (!e?.pdf) { toast(tr('Eingelesene Noten nicht gefunden.'), { error: true }); return; }
      const bytes = new Uint8Array(await e.pdf.arrayBuffer());
      await loadScore({ pdf: { kind: 'pdf', name: e.name, bytes } });
    }).catch((err) => toast(tr`Eingelesene Noten konnten nicht geladen werden: ${said(err)}`, { error: true }));
  }
}

// Von der Seite „Noten bearbeiten“ zurück
{
  const hash = !TABLET && new URLSearchParams(location.search).get('noten');
  if (hash) {
    history.replaceState(null, '', location.pathname);
    omrStore?.getEntry(hash).then((e) => {
      if (!e?.original) { toast(tr('Diese Noten sind hier nicht mehr gespeichert.'), { error: true }); return; }
      return loadScore({ xml: { kind: 'xml', name: e.name, bytes: new TextEncoder().encode(e.original), hash, libPath: e.libPath, back: true }, demo: e.demo });
    }).catch((e) => console.warn(e));
  }
}

// Von der Seite „Akkorde“ kommend: ein Lied als Klaviernoten
{
  const id = !TABLET && new URLSearchParams(location.search).get('lied');
  if (id) { history.replaceState(null, '', location.pathname); openSong(id); }
}

// Stücke nebenbei einlesen: nie, während Leggio zuhört oder vorspielt. Was das Fenster länger anhält, wartet, bis kein
// Stück mehr zu sehen ist: Auch wer ohne Mithören spielt, will umblättern können. Außer jemand steht mit dem Tablet da und wartet
// auf die Noten, die er eben fotografiert hat
if (shelf) runQueue({ idle: (long) => !S.listening && !falling.shown && (!long || S.kind === 'empty' || document.hidden || !!host?.awaited), onChange: shelf.queueChanged, onDone: queueDone });
/** Ein Stück ist gelesen oder gescheitert. Was vom Tablet kam, hat hier niemand gesucht: länger zeigen, mit dem Weg dorthin. */
function queueDone(item) {
  const scanned = item.path && libMod.loadScanned()[item.key];
  toast(doneText(item), { error: item.state !== 'done', ms: scanned ? 20e3 : 6000, ...(scanned ? { go: { text: tr('Öffnen'), fn: async () => { const p = (await shelf.list()).find((x) => x.hash === item.key); if (p) openPiece(p); } } } : {}) });
}

refreshLibrary();
backup?.syncAll();
window.addEventListener('focus', refreshLibrary);
// Leggio neben einem anderen Fenster: Was dort in den Noten-Ordner gespeichert wird, steht gleich im Regal
if (shelf) setInterval(() => { if (S.kind === 'empty' && !document.hidden) shelf.poll().catch((e) => console.warn(e)); }, 3000);
// Noten-Ordner in den Einstellungen (nur mit Node-Server)
if (!TABLET) fetch('/api/status', { headers: { 'X-Leggio': '1' } }).then((r) => (r.ok ? r.json() : null)).then((st) => {
  chords.setClaude(!!st?.claude?.configured);
  if (!st?.library) { $('#libSettings').hidden = true; return; }
  $('#inpLibDir').value = st.library.dir;
}).catch(() => { $('#libSettings').hidden = true; });
$('#btnLibDir').onclick = async () => {
  try { await libMod.setLibraryDir($('#inpLibDir').value); toast(tr('Noten-Ordner gespeichert.')); refreshLibrary(); backup.reset(); backup.syncAll(); }
  catch (e) { toast(said(e), { error: true }); }
}; // neue Dateien im Ordner nach Rückkehr ins Fenster zeigen

// ---------------------------------------------------------------------------
// Tablet im Heimnetz

/** Fremde Änderungen am Dokument (Annotationen, Tempo, Layout, Seitenzuordnung) anzeigen. */
function onDocChanged({ items, fields }) {
  if (items) { annots.render(); fingers.changed(); terms.changed(); }
  if (['tempo', 'steadyTempo', 'swing'].some((f) => fields.includes(f))) initTempo();
  if (fields.includes('skipRepeats')) playOrderChanged();
  if (fields.includes('voices')) updateVoices();
  if (fields.includes('chords')) chords.refresh();
  if (fields.includes('practice')) hard.refresh();
  if (fields.includes('crop')) cropChanged();
  if (TABLET && fields.includes('layout')) resolveLayout(S.pending, null);
  if (TABLET && (fields.includes('pageMap') || fields.includes('pageMapAuto'))) { rebuildTurner(true); updateStatus(); }
  // Auf dem Laptop sofort speichern: das Tablet hält die Änderung schon für angekommen
  if (!TABLET) { saveAnnotationDoc(S.doc); backup.soon(S.doc.file.hash); }
}

/** Eintragung vom Tablet, die erst ankam, als hier schon ein anderes Stück geladen wurde: in ihr eigenes Stück speichern. */
function onOtherDoc(hash, patch) {
  const doc = loadAnnotationDoc(hash);
  const ch = applyPatch(doc, patch);
  if (ch.items || ch.fields.length) { saveAnnotationDoc(doc); backup.soon(hash); }
}

function listenForTablet(on, play) {
  if (!on) { S.trouble = ''; stopListening(); host.stateChanged(); return; }
  if (starting ? starting.aloud === play : S.listening && (S.input.kind === 'sim') === play) { host.stateChanged(); return; }
  stopListening();
  falling.close();
  startListening(play ? 'sim' : settings.input, play);
}

/** Was das Tablet von einem Stück erfährt, siehe host.js. */
async function piecesForTablet() {
  const pieces = await shelf?.list() || [], recent = libMod?.loadRecent() || [], done = lessons.progress(), scanned = libMod?.loadScanned() || {}; // eben Fotografiertes steht unter den letzten
  const free = FREE.map((f) => ({ ...(pieces.find((p) => p.demo === freePiece(f).demo) || { ...freePiece(f), at: 0 }), ref: f.id }));
  return [
    ...[...pieces.filter((p) => !p.notesFile), ...free].map((p) => ({
      key: p.key, piece: p, name: p.name, folder: p.folder, kind: p.notesFile ? 'free' : p.demo ? `demo-${p.demo}` : p.notes ? 'score' : 'image', at: Math.max(p.at || 0, scanned[p.hash] || 0), ref: p.ref,
      hard: p.at && p.notes ? hardOf(recent.find((r) => (p.path ? r.libPath === p.path : p.demo && r.demo === p.demo))?.doc || p.hash || recent.find((r) => p.demo && r.demo === p.demo)?.hash) : [],
    })),
    ...LESSONS.map((l) => ({ key: `kurs:${l.id}`, piece: { lesson: l.id }, name: tr(l.title), folder: '', kind: 'lesson', at: 0, ref: l.id, done: done[l.id] })),
    ...loadSongs().map((s) => ({ key: `lied:${s.id}`, piece: { song: s.id }, name: s.title, folder: '', kind: 'song', at: s.at })),
  ];
}
/** Was an einem Stück beim Üben zuletzt hakte, ohne es zu öffnen. */
function hardOf(hash) {
  const { bars, names = {} } = (hash && loadAnnotationDoc(hash).practice) || {};
  return bars ? hardPlaces(bars).map((h) => ({ ...h, a: names[h.from], b: names[h.to] })) : [];
}
async function coverForTablet(p) {
  if (p.song || p.lesson) return null;
  const c = await drawCover(p, 720, omrStore);
  return new Promise((done) => { c.toBlob(done, 'image/jpeg', 0.8); });
}
/** @returns {Promise<boolean>} ist es jetzt offen? */
async function openForTablet(p, name, { act, place } = {}) {
  setTool('none');
  pult.close();
  const ok = await (p.lesson ? lessons.open(LESSONS.find((l) => l.id === p.lesson), true) : p.song ? openSong(p.song) : openPiece(p, act, true));
  if (ok && p.song && act) setActivity(act);
  if (ok && place && S.score && place[1] < S.score.measures.length) startDrill(place);
  if (ok) toast(tr`Vom Tablet geöffnet: „${name}“.`);
  return !!ok;
}

// ---- Fotos vom Tablet, siehe src/remote/scans.js ----

/** Fotografierte Seiten als neues Stück ins Regal, gelesen werden sie nebenbei. */
async function storeScan(name, bytes, single) {
  const lib = await libMod.fetchLibrary();
  if (!lib || !shelf) throw new Error(marked('Der Noten-Ordner ist nicht erreichbar.'));
  const clean = name.replace(/\.pdf$/i, '').trim() || tr('Fotografierte Noten');
  const [piece] = await shelf.store(() => libMod.storeFiles([{ kind: 'pdf', name: `${clean}.pdf`, bytes }], lib.files, hashBytes));
  libMod.markScanned(piece.hash);
  shelf.setComing('');
  enqueue([{ key: piece.hash, name: piece.path.split('/').pop(), path: piece.path, single }]);
  shelf.queueChanged();
  await shelf.list();
  toast(tr`Vom Tablet: „${piece.name}“ steht oben im Regal und wird eingelesen.`, { ms: 8000 });
  return piece;
}
let comingTimer = 0;
/** Seiten kommen gerade an. Bricht das Tablet ab, verschwindet die Zeile von selbst. */
function scanComing({ n, of }) {
  clearTimeout(comingTimer);
  shelf?.setComing(n ? tr`Seite ${n} von ${of} ist angekommen …` : '');
  if (n) comingTimer = setTimeout(() => shelf?.setComing(''), 60e3);
}
/** Gespeicherter Stand aus „Noten einlesen“, wenn er das ist, was gerade offen ist */
async function ownEntry() {
  const e = S.pdf && await omrStore?.getEntry(S.files.pdf.hash);
  if (!e?.xml) return null;
  let text = e.xml;
  try { text = dropHiddenRows(text); } catch { /* wie beim Laden */ }
  return S.xmlText === e.xml || S.xmlText === text ? e : null;
}
function notesForScan() {
  if (!S.pdf || !S.score || !S.xmlText) return null;
  const { doc } = S.pdf;
  return {
    layout: S.layout, xmlText: S.xmlText, hash: S.files.pdf.hash, path: S.libPath, own: async () => !!await ownEntry(),
    page: async (num) => grayOf(await doc.render(num, 1800 / doc.sizes[num - 1].w)), // Breite wie beim Einlesen
  };
}
async function putScannedBar(mi, reading, xmlText) {
  const entry = await ownEntry();
  if (!entry || S.xmlText !== xmlText) throw new Error(marked('Das Stück hat sich inzwischen geändert. Bitte noch einmal scannen.'));
  const { putBar } = await import('./scan/refine.js'), { libPath } = S;
  // Takt-Layout, wie es hier zu sehen ist; wo die Schläge stehen, muss danach neu gesucht werden
  const { spots, ...layout } = S.layout, next = await putBar({ ...entry, layout }, mi, reading, (text) => hashBytes(new TextEncoder().encode(text)));
  await omrStore.putEntry(next);
  if (libPath) await libMod.saveScoreBeside(libPath, next.xml);
  const { page } = S.pdf, bytes = await S.pdf.doc.getData(), label = measureLabel(mi);
  await loadScore({ pdf: { ...S.files.pdf, kind: 'pdf', bytes, libPath } });
  if (S.pdf === S.view) S.pdf.showPage(page, { animate: false }); else showPosition(mi);
  toast(tr`Takt ${label} ist vom Tablet neu gescannt.`);
}

function startHost() {
  host = createHost({
    settings, saveSettings: persistSettings,
    scans: { store: storeScan, coming: scanComing, open: (p, name) => openForTablet({ ...p, score: undefined }, name), notes: notesForScan, putBar: putScannedBar, entry: (hash) => omrStore?.getEntry(hash) },
    getPiece: () => (shownDoc() ? {
      kind: S.pdf ? 'pdf' : S.kind, title: S.score?.title || '', files: S.files, doc: S.doc, xmlText: S.xmlText, pdf: () => S.pdf.doc.getData(),
    } : null),
    getState: () => {
      const st = S.state;
      return {
        listening: S.listening, play: !!S.input && S.input.kind === 'sim', input: settings.input, trouble: S.trouble,
        starting: !starting ? '' : starting.slow ? 'ask' : starting.aloud ? 'play' : 'hear',
        heard: S.heardNote, skip: !!S.score?.skipRepeats, layout: S.layoutStatus,
        mode: settings.followMode, range: S.range, drill: hard.drill, lesson: lessons.state, sound: settings.tabletSound,
        ask: S.listening ? S.follower?.suggestion ?? -1 : -1, // S.ask zieht erst mit dem nächsten Bild nach
        st: st ? { perfIndex: st.perfIndex, eventId: st.eventId, measureIndex: st.measureIndex, perfBeat: st.perfBeat, confidence: st.confidence, tempoBpm: st.tempoBpm, lost: st.lost, waiting: st.waiting } : null,
      };
    },
    onDocChanged,
    onOtherDoc,
    onListen: listenForTablet,
    listPieces: piecesForTablet,
    openPiece: openForTablet,
    cover: coverForTablet,
    onJump: (pi, skip) => jumpToPerf(pi, skip),
    onHush: hush,
    onFollow: (m) => { if (m.mode) setFollowMode(m.mode); if (m.range !== undefined) setPracticeRange(m.range); if (m.refuse) answerJump(-1, false); if (m.drill) startDrill(m.drill); if (m.recount) recountHard(); if (m.again) lessons.again(); if (m.passed) lessons.passed(m.passed); },
    onTabletView,
    onEar: onTabletEar,
    onSound: setTabletSound,
    onTablets: (n) => { body.classList.toggle('tablet-there', n > 0); moveSound(); updateSoundUi(); },
    toast,
  });
}

let askingBar = false; // Tablet: der nächste angetippte Takt soll neu gescannt werden
function askBar(on) { askingBar = on; $('#barAsk').hidden = !on; }

/** Der Takt bisher und so, wie das Foto ihn zeigt, beide gesetzt. */
async function barPictures({ mi, reading }) {
  const xml = S.xmlText, [{ compareBar }, { proofPictures }] = await Promise.all([import('./scan/refine.js'), import('./omr/proofview.js')]);
  return proofPictures({ xml, extracted: extractNotes(xml), mi, reading, diff: compareBar(xml, mi, reading).diff });
}

function startTablet() {
  body.classList.add('tablet');
  kamera = createKamera({ connected: () => tablet.connected, send: (m) => tablet.scan(m), labelFor: (mi) => measureLabel(mi), pictures: barPictures, pieceId: () => tablet.pieceId, toast });
  $$('[data-photo]').forEach((b) => { b.onclick = () => { pult.close(); kamera.open(); }; });
  $('#btnBarScan').onclick = () => { pult.close(); setTool('none'); askBar(true); };
  $('#btnBarAskNo').onclick = () => askBar(false);
  tabShelf = createTabletShelf({ list: () => tablet.list(), open: (id, o) => tablet.openPiece(id, o), cover: (id) => tablet.cover(id), lessons, toast });
  tablet = createTablet({
    openPiece: async (p, load) => {
      const has = { pdf: p.kind === 'pdf', xml: !!p.files.xml };
      const page = has.pdf && S.files.pdf?.hash === p.files.pdf.hash ? S.pdf?.page : 0; // nach einem neu gescannten Takt wieder dorthin
      askBar(false);
      const [pdf, xml] = await Promise.all([has.pdf ? load('pdf') : null, has.xml ? load('xml') : null]);
      await loadScore({
        pdf: pdf && { kind: 'pdf', bytes: pdf, ...p.files.pdf },
        xml: xml && { kind: 'xml', bytes: xml, ...p.files.xml },
        remote: p.doc,
      });
      if (page > 1 && S.pdf === S.view) S.view.showPage(page, { animate: false });
      tabShelf.opened(); kamera.opened();
    },
    closePiece: () => { askBar(false); showEmpty(); tabShelf.closed(); },
    onAdding: (on, keep) => { kamera.allow(on, keep); if (!on) askBar(false); },
    onScan: (m) => kamera.answer(m),
    onShelf: (on) => tabShelf.allow(on),
    onPieces: (list) => tabShelf.show(list),
    onOpenFailed: (id) => tabShelf.failed(id),
    onCover: (id) => tabShelf.covered(id),
    getDoc: () => S.doc,
    onDocChanged,
    onState: onRemoteState,
    synth: synthMod,
    onConnection: (on) => { body.classList.toggle('offline', !on); tabShelf.online(on); updateStatus(); if (on) { viewKey = ''; reportView(false); tellEar(true); } },
    toast,
  });
}

// Für automatisierte Tests
window.leggioApi = {
  get remote() { return (host || tablet)?.debug; }, openFiles, loadDemo, jumpToMeasure, manualTurn, setTool, setFollowMode, setPracticeRange, startDrill, falling, startListening, stopListening, get state() { return S; } };
