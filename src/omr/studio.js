// Leggio – Werkstatt: PDF → Noten erkennen → Overlay + Pixelprüfung → KI-Prüfung → korrigieren → übernehmen.

import { hashBytes } from '../annot/storage.js';
import { extractMxl, parseMusicXML } from '../score/musicxml.js';
import { checkRhythm } from '../score/rhythmcheck.js';
import { buildSkeleton } from '../score/skeleton.js';
import { isMidi } from '../score/midifile.js';
import { midiToMusicXML } from '../score/writer.js';
import { analyzePage, toGray } from './staffdetect.js';
import { extractNotes, measureToText, noteLabel } from './notes.js';
import { assignMeasures, layoutNotes, refineAssignment } from './geometry.js';
import { assessMeasures } from './suspicion.js';
import { drawOverlay, hitTest } from './overlay.js';
import { applyEdits, shiftStep } from './edit.js';
import { transcriptionToMusicXML } from './transcription.js';
import { getEntry, putEntry } from './store.js';
import { buildMeasureLayout } from '../score/layout.js';
import { fetchLibraryFile, saveScoreBeside, rememberRecent } from '../library.js';
import { pickPages, planBands, limitBands, effectiveSwitches } from './prescan.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const ANALYSIS_WIDTH = 1800;   // Pixelbreite, in der jede Seite analysiert und gezeigt wird
const PRICES = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] }; // $ pro 1 Mio. Token (Ein-/Ausgabe)

const S = {
  status: null,
  pdf: null,            // { name, hash, bytes, doc }
  pages: [],            // { num, canvas, gray, analysis }
  page: 1,
  zoom: 1,
  xmlText: null, source: null, sourceName: '',
  extracted: null, assignment: null, placed: [],
  rhythm: null,         // checkRhythm: Taktlängen je Takt
  suspicion: [],        // assessMeasures: Fehlerverdacht je Takt
  skeleton: null,       // buildSkeleton: Taktgerüst (Takte, Taktart, Tonart, Wiederholungen, Systeme)
  skeletonConfirmed: null, // { signature, at } – von Hand bestätigtes Gerüst
  issues: [],           // siehe makeIssue
  issueState: new Map(),// key → 'open' | 'done' | 'ignored'
  claudeIssues: [],
  edited: new Set(),
  reviewed: new Set(),  // Takt-Indizes, die von Hand als passend markiert wurden
  kiReviewed: new Set(), // Takt-Indizes, die die KI-Prüfung ohne Befund gesehen hat (schließt keine Regel-Befunde)
  skeletonError: '',    // Fehlertext, falls das Taktgerüst nicht bestimmt werden konnte
  skSystemsOpen: false, // „Takte je System“ aufgeklappt
  boxEdits: { ignore: new Set(), merge: new Set() },
  undo: [],
  selected: null,       // { noteId?, measureIndex }
  selIssue: null,
  filter: 'open',
  usage: { in: 0, out: 0, cost: 0 },
  busy: false,
  prescan: { state: 'idle', result: null, suggested: null, overrides: {}, error: '' }, // Vorabscan → Audiveris-Schalter
};
window.leggioWerkstatt = S;

// ---------------------------------------------------------------------------------------------
// Hilfen

function toast(msg, { error = false, ms = 3600 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  const opts = { method, headers: { 'X-Leggio': '1', ...headers } };
  if (json !== undefined) { opts.body = JSON.stringify(json); opts.headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) { opts.body = body; opts.headers['Content-Type'] = 'application/octet-stream'; }
  let res;
  try { res = await fetch(path, opts); } catch { throw new Error('Der lokale Leggio-Server antwortet nicht. Mit start.bat (Node.js) starten.'); }
  let data = null;
  try { data = await res.json(); } catch { /* kein JSON */ }
  if (!res.ok) {
    if (res.status === 404 && !data) throw new Error('„Noten einlesen“ braucht den Node-Server (start.bat mit Node.js), nicht den Python-Notbehelf.');
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

function setStep(n, state) { $(`#step${n}`).dataset.state = state; }
function stem(name) { return String(name || 'Noten').replace(/\.[^.]+$/, ''); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function euro(usd) { return usd < 0.01 ? '< 1 ct' : usd < 1 ? `≈ ${Math.round(usd * 100)} ct` : `≈ ${usd.toFixed(2)} $`; }

// ---------------------------------------------------------------------------------------------
// Status & Einstellungen

async function refreshStatus() {
  try {
    S.status = await api('/api/status');
  } catch (e) {
    S.status = null;
    $('#pillAudiveris').className = 'pill off'; $('#pillAudiveris').textContent = 'Server fehlt';
    $('#pillClaude').className = 'pill off'; $('#pillClaude').textContent = 'Server fehlt';
    $('#pillAudiveris').title = e.message;
    fillSelects();
    updateButtons();
    return;
  }
  const st = S.status;
  $('#pillAudiveris').className = 'pill ' + (st.audiveris.found ? 'on' : 'off');
  $('#pillAudiveris').textContent = st.audiveris.found ? 'Audiveris bereit' : 'Audiveris fehlt';
  $('#pillAudiveris').title = st.audiveris.path || 'Nicht gefunden – Pfad in den Einstellungen eintragen';
  $('#pillClaude').className = 'pill ' + (st.claude.configured && st.claude.sdk ? 'on' : 'off');
  $('#pillClaude').textContent = !st.claude.sdk ? 'Claude: npm install fehlt' : st.claude.configured ? 'Claude bereit' : 'Claude: Schlüssel fehlt';
  $('#pillClaude').title = st.claude.source ? `Zugang über ${st.claude.source}` : 'API-Schlüssel in den Einstellungen eintragen';
  $('#audiverisHint').textContent = st.audiveris.found ? `Gefunden: ${st.audiveris.path}` : 'Nicht gefunden. Audiveris 5.x installieren (github.com/Audiveris/audiveris/releases) oder den Pfad zur Audiveris.exe eintragen.';
  fillSelects();
  updateButtons();
}

function fillSelects() {
  const styles = S.status?.styles || { engraved: 'Gestochener Notensatz', scan: 'Älterer Scan', jazz: 'Real-Book-/Handschrift-Stil' };
  const models = S.status?.models || { 'claude-sonnet-5-5': 'Sonnet 5.5' };
  const ss = $('#selStyle'), sm = $('#selModel');
  const keepS = ss.value || localStorage.getItem('leggio.ws.style') || 'engraved';
  const keepM = sm.value || localStorage.getItem('leggio.ws.model') || S.status?.claude.model || 'claude-sonnet-5-5';
  ss.innerHTML = Object.entries(styles).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
  sm.innerHTML = Object.entries(models).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
  ss.value = Object.hasOwn(styles, keepS) ? keepS : 'engraved';
  sm.value = Object.hasOwn(models, keepM) ? keepM : Object.keys(models)[0];
  const sp = $('#selPrescanModel');
  const keepP = sp.value || localStorage.getItem('leggio.ws.prescanModel') || S.status?.claude.prescanModel || 'claude-haiku-5-5';
  sp.innerHTML = Object.entries(models).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
  sp.value = Object.hasOwn(models, keepP) ? keepP : Object.keys(models)[0];
  $('#chkAutoPrescan').checked = localStorage.getItem('leggio.ws.autoPrescan') !== '0';
  renderSwitches();
}

$('#selStyle').addEventListener('change', (e) => { localStorage.setItem('leggio.ws.style', e.target.value); updateButtons(); });
$('#selModel').addEventListener('change', (e) => localStorage.setItem('leggio.ws.model', e.target.value));
$('#selPrescanModel').addEventListener('change', (e) => localStorage.setItem('leggio.ws.prescanModel', e.target.value));
$('#chkAutoPrescan').addEventListener('change', (e) => localStorage.setItem('leggio.ws.autoPrescan', e.target.checked ? '1' : '0'));
$('#btnSettings').onclick = () => {
  $('#inpAudiveris').value = S.status?.audiveris.configured || '';
  $('#btnClearKey').hidden = S.status?.claude.source !== 'Einstellungen';
  $('#dlgSettings').hidden = false; $('#inpKey').focus();
};
$('#btnClearKey').onclick = async () => {
  try {
    await api('/api/config', { method: 'POST', json: { clearApiKey: true } });
    toast('Gespeicherter API-Schlüssel entfernt.');
    $('#dlgSettings').hidden = true;
    refreshStatus();
  } catch (e) { toast(e.message, { error: true }); }
};
$$('[data-close]').forEach((b) => (b.onclick = () => (b.closest('.modal').hidden = true)));
$('#dlgSettings').addEventListener('click', (e) => { if (e.target.id === 'dlgSettings') e.target.hidden = true; });
$('#btnSaveSettings').onclick = async () => {
  const body = {};
  // nur Geändertes schicken, damit nichts versehentlich gelöscht wird
  if ($('#inpAudiveris').value.trim() !== (S.status?.audiveris.configured || '')) body.audiverisPath = $('#inpAudiveris').value.trim();
  if ($('#inpKey').value.trim()) body.apiKey = $('#inpKey').value.trim();
  if (!Object.keys(body).length) { $('#dlgSettings').hidden = true; return; }
  try {
    await api('/api/config', { method: 'POST', json: body });
    $('#inpKey').value = '';
    $('#dlgSettings').hidden = true;
    toast('Gespeichert.');
    refreshStatus();
  } catch (e) { toast(e.message, { error: true }); }
};

function updateButtons() {
  const hasPdf = !!S.pages.length;
  const hasXml = !!S.extracted;
  const busy = S.busy;
  $('#btnOmr').disabled = !hasPdf || busy || !S.status?.audiveris.found;
  $('#omrMissing').hidden = !S.status || !!S.status.audiveris.found;
  $('#btnOmr').title = !S.status?.audiveris.found ? 'Audiveris nicht gefunden (siehe Einstellungen)' : 'PDF mit Audiveris in MusicXML umwandeln';
  $('#btnLoadXml').disabled = !hasPdf || busy;
  const claudeOk = !!(S.status?.claude.sdk);
  $('#btnTranscribe').disabled = !hasPdf || busy || !claudeOk;
  $('#btnPrescan').disabled = !hasPdf || busy || !claudeOk || S.prescan.state === 'running';
  $('#btnCheckPage').disabled = !hasXml || busy || !claudeOk;
  $('#btnCheckAll').disabled = !hasXml || busy || !claudeOk;
  for (const id of ['#btnOpenLeggio', '#btnDownload', '#btnReport']) $(id).disabled = !hasXml || busy;
  // Für Handschrift ist die KI-Abschrift der empfohlene Weg
  const jazz = $('#selStyle').value === 'jazz';
  $('#btnTranscribe').classList.toggle('primary', jazz);
  $('#btnOmr').classList.toggle('primary', !jazz);
  if (jazz || !S.status?.audiveris.found) $('#altSrc').open = true;
}

// ---------------------------------------------------------------------------------------------
// Erkennungs-Schalter: Vorabscan mit Claude, sichtbar und von Hand überschreibbar

const PRESCAN_PAGES = 4, PRESCAN_BANDS = 12;
const SW_MAIN = ['smallHeads', 'smallBeams', 'fingerings', 'tremolos', 'chordNames', 'lyrics'];
const prescanKey = () => S.pdf && `leggio.ws.switches.${S.pdf.hash}`;

function savePrescan() {
  const k = prescanKey();
  if (!k) return;
  const { result, suggested, overrides } = S.prescan;
  try { localStorage.setItem(k, JSON.stringify({ result, suggested, overrides, at: Date.now() })); } catch { /* voll */ }
}

/** Gespeicherten Vorabscan zu genau dieser PDF laden. @returns {boolean} gefunden */
function loadPrescan() {
  const k = prescanKey();
  S.prescan = { state: 'idle', result: null, suggested: null, overrides: {}, error: '' };
  try {
    const v = k && JSON.parse(localStorage.getItem(k) || 'null');
    if (v && typeof v === 'object') {
      Object.assign(S.prescan, { result: v.result || null, suggested: v.suggested || null, overrides: v.overrides || {}, state: v.result ? 'done' : 'idle', at: v.at });
      return !!v.result;
    }
  } catch { /* kaputt → ignorieren */ }
  return false;
}

function currentSwitches() {
  const eff = effectiveSwitches(S.status?.switches, S.prescan.suggested, S.prescan.overrides);
  return Object.fromEntries(Object.entries(eff).map(([k, v]) => [k, v.value]));
}

function renderSwitches() {
  const catalog = S.status?.switches;
  const list = $('#swList');
  if (!catalog) { list.innerHTML = '<li class="hint">Schalterliste kommt vom Leggio-Server (start.bat).</li>'; $('#swSum').textContent = ''; return; }
  const eff = effectiveSwitches(catalog, S.prescan.suggested, S.prescan.overrides);
  const reasons = S.prescan.result?.reasons || {};
  const item = ([k, c]) => {
    const e = eff[k];
    const tag = e.source === 'hand' ? 'von Hand' : e.source === 'claude' ? 'Claude' : (c.audiveris ? 'Standard an' : 'Standard aus');
    const why = e.source === 'hand' ? (S.prescan.suggested ? `Claude-Vorschlag: ${S.prescan.suggested[k] ? 'an' : 'aus'}` : '') : (reasons[k] || '');
    return `<li data-source="${e.source}"><label><input type="checkbox" data-sw="${esc(k)}"${e.value ? ' checked' : ''}> ${esc(c.label)} <span class="tag">${esc(tag)}</span></label>${why ? `<span class="why">${esc(why)}</span>` : ''}</li>`;
  };
  // Für Klaviernoten Wichtiges oben; Tabulatur, Schlagzeug usw. nur, wenn abweichend, sonst unter „Weitere“
  const main = Object.entries(catalog).filter(([k]) => SW_MAIN.includes(k) || eff[k].source !== 'standard');
  const more = Object.entries(catalog).filter(([k]) => !SW_MAIN.includes(k) && eff[k].source === 'standard');
  const wasOpen = list.querySelector('details')?.open;
  list.innerHTML = main.map(item).join('') + (more.length ? `<li class="sw-more"><details${wasOpen ? ' open' : ''}><summary>Weitere (${more.length})</summary><ul class="sw-list">${more.map(item).join('')}</ul></details></li>` : '');
  const on = Object.entries(eff).filter(([k, v]) => v.value !== catalog[k].audiveris).map(([k]) => catalog[k].label.replace(/ \(.*\)$/, ''));
  $('#swSum').textContent = on.length ? `· ${on.length} abweichend vom Standard` : '· Audiveris-Standard';
  $('#swSum').title = on.join(', ');
  $('#btnSwReset').hidden = !Object.keys(S.prescan.overrides).length;
  const st = $('#swStatus');
  const p = S.prescan;
  if (p.state === 'running') st.textContent = 'Claude schaut auf die Seiten …';
  else if (p.state === 'error') st.innerHTML = `<span class="bad">${esc(p.error)}</span>`;
  else if (p.result) {
    const found = Object.entries(p.result.features || {}).filter(([, f]) => f.present).length;
    st.textContent = `Geprüft mit ${p.result.model || '?'} (${p.result.images} Ausschnitte, ${p.result.cost != null ? euro(p.result.cost) : '?'}): ${found ? `${found} Merkmal${found === 1 ? '' : 'e'} gefunden` : 'nichts Besonderes gefunden'}.${p.result.notes ? ' ' + p.result.notes : ''}`;
  } else st.textContent = S.status?.claude?.sdk ? 'Noch nicht geprüft.' : 'Ohne Claude-Zugang gelten die Audiveris-Standardwerte (von Hand änderbar).';
}

$('#swList').addEventListener('change', (e) => {
  const k = e.target.dataset?.sw;
  if (!k) return;
  const ov = { ...S.prescan.overrides };
  const fromScan = effectiveSwitches(S.status?.switches, S.prescan.suggested, {})[k].value;
  if (e.target.checked === fromScan) delete ov[k]; else ov[k] = e.target.checked;
  S.prescan.overrides = ov;
  savePrescan();
  renderSwitches();
});
$('#btnSwReset').onclick = () => { S.prescan.overrides = {}; savePrescan(); renderSwitches(); };

/** Ausschnitte (Streifen in voller Analyse-Auflösung) als JPEG für den Vorabscan. */
function prescanImages() {
  // Nur Seiten mit Notensystemen: Titel- und Leerseiten würden sonst Streifen verbrauchen
  const withMusic = S.pages.filter((p) => p.analysis.systems.length).map((p) => p.num);
  const pages = (withMusic.length ? pickPages(withMusic.length, PRESCAN_PAGES).map((i) => withMusic[i - 1]) : pickPages(S.pages.length, PRESCAN_PAGES));
  const perPage = pages.map((n) => { const pg = S.pages[n - 1]; return { page: n, bands: planBands(pg.height, pg.analysis.systems) }; });
  return limitBands(perPage, PRESCAN_BANDS).map((b) => {
    const pg = S.pages[b.page - 1];
    const c = document.createElement('canvas');
    c.width = pg.width; c.height = b.y1 - b.y0;
    const ctx = c.getContext('2d');
    ctx.drawImage(pageCanvas(pg), 0, b.y0, pg.width, c.height, 0, 0, pg.width, c.height);
    // JPEG 0.85: Notenbilder bleiben scharf genug, die Anfrage bleibt klein
    return c.toDataURL('image/jpeg', 0.85);
  });
}

async function runPrescan({ auto = false } = {}) {
  if (!S.pages.length || S.prescan.state === 'running') return;
  if (!S.status?.claude?.sdk || (auto && !S.status?.claude?.configured)) return;
  const model = $('#selPrescanModel').value;
  const hash = S.pdf.hash; // Antwort verwerfen, falls inzwischen eine andere PDF offen ist
  const stale = () => S.pdf?.hash !== hash;
  S.prescan.state = 'running'; S.prescan.error = '';
  renderSwitches(); updateButtons();
  try {
    const images = prescanImages();
    const r = await api('/api/prescan', { method: 'POST', json: { images, model } });
    if (stale()) return;
    addUsage({ usage: r.usage, model: r.model || model });
    const [pi, po] = price(r.model || model);
    const cost = ((r.usage?.input_tokens || 0) * pi + (r.usage?.output_tokens || 0) * po) / 1e6;
    S.prescan.result = { features: r.data.features, notes: r.data.notes, reasons: r.reasons, model: r.model || model, images: images.length, cost, usage: r.usage };
    S.prescan.suggested = r.switches;
    S.prescan.state = 'done';
    savePrescan();
    const changed = Object.entries(r.switches).filter(([k, v]) => S.status.switches[k] && v !== S.status.switches[k].audiveris);
    if (changed.length) $('#swBox').open = true;
  } catch (e) {
    if (stale()) return;
    S.prescan.state = 'error'; S.prescan.error = `Vorabscan fehlgeschlagen: ${e.message}`;
  } finally {
    if (!stale()) { renderSwitches(); updateButtons(); }
  }
}
$('#btnPrescan').onclick = () => runPrescan();

// ---------------------------------------------------------------------------------------------
// PDF laden und analysieren

let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import(new URL('../../vendor/pdfjs/pdf.min.mjs', import.meta.url).href);
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

async function openPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50)) { toast('Das ist keine PDF-Datei.', { error: true }); return; }
  resetScore();
  S.busy = true; updateButtons();
  try {
    const lib = await loadPdfjs();
    const task = lib.getDocument({ data: bytes.slice(), isEvalSupported: false });
    const doc = await task.promise;
    S.pdf = { name: file.name, hash: await hashBytes(bytes), bytes, doc };
    S.prescan = { state: 'idle', result: null, suggested: null, overrides: {}, error: '' }; // Schalter der vorigen PDF nicht stehen lassen
    renderSwitches();
    S.pages = [];
    $('#wsFile').textContent = file.name;
    document.body.dataset.stage = 'pdf';
    const meta = $('#pdfMeta');
    meta.innerHTML = '<div class="progress"><i></i></div>';
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = ANALYSIS_WIDTH / vp1.width;
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      await page.render({ canvas, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
      const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const gray = { data: toGray(id.data, canvas.width, canvas.height), width: canvas.width, height: canvas.height };
      const analysis = analyzePage(gray);
      // Nur das Graubild behalten (1 Byte/Pixel); die Anzeige wird bei Bedarf daraus gezeichnet.
      S.pages.push({ num: p, width: canvas.width, height: canvas.height, gray, analysis });
      canvas.width = canvas.height = 0;
      page.cleanup();
      meta.querySelector('i').style.width = `${(100 * p) / doc.numPages}%`;
      if (p === 1) showPage(1);
    }
    task.destroy(); // alles Nötige steckt jetzt in S.pages
    const sys = S.pages.reduce((a, p) => a + p.analysis.systems.length, 0);
    const meas = S.pages.reduce((a, p) => a + p.analysis.systems.reduce((b, s) => b + s.measures.length, 0), 0);
    meta.innerHTML = `<b>${S.pages.length}</b> Seiten, <b>${sys}</b> Systeme, <b>${meas}</b> Taktkästen gefunden.` + (sys === 0 ? '<br><span class="bad">Keine Notenlinien gefunden – ist das ein Notenblatt? Sehr schiefe Scans erst begradigen.</span>' : '');
    setStep(1, 'done'); setStep(2, 'active');
    showPage(1);
    // Erkennungs-Schalter: gespeicherten Stand nehmen, sonst (falls gewünscht) Claude vorab schauen lassen
    if (!loadPrescan() && $('#chkAutoPrescan').checked && sys > 0) runPrescan({ auto: true });
    renderSwitches();
    // Gibt es schon einen geprüften Stand zu genau dieser PDF?
    const saved = await getEntry(S.pdf.hash);
    if (saved?.xml) {
      S.reviewed = new Set(saved.review?.reviewed || []);
      S.edited = new Set(saved.review?.edited || []);
      S.boxEdits = { ignore: new Set(saved.review?.boxEdits?.ignore || []), merge: new Set(saved.review?.boxEdits?.merge || []) };
      S.claudeIssues = saved.review?.claudeIssues || [];
      S.skeletonConfirmed = saved.review?.skeleton || null;
      S.kiReviewed = new Set(saved.review?.kiReviewed || []);
      for (const [k, v] of saved.review?.issueState || []) S.issueState.set(k, v);
      setXml(saved.xml, saved.source || 'gespeichert', saved.sourceName || '', { keepReview: true });
      toast(`Gespeicherter Stand vom ${new Date(saved.updated).toLocaleString('de-DE')} geladen.`, { ms: 5000 });
    }
  } catch (e) {
    console.error(e);
    toast(`PDF konnte nicht geladen werden: ${e.message}`, { error: true });
  } finally {
    S.busy = false; updateButtons();
  }
}

function resetScore() {
  S.xmlText = null; S.extracted = null; S.assignment = null; S.placed = [];
  S.rhythm = null; S.skeleton = null; S.skeletonConfirmed = null; S.skeletonError = ''; S.kiReviewed = new Set();
  S.issues = []; S.claudeIssues = []; S.issueState = new Map(); S.edited = new Set(); S.reviewed = new Set();
  S.boxEdits = { ignore: new Set(), merge: new Set() }; S.undo = []; S.selected = null; S.selIssue = null;
  S.usage = { in: 0, out: 0, cost: 0 };
  for (const id of ['#srcMeta', '#alignMeta', '#checkMeta', '#skeleton']) $(id).innerHTML = '';
  delete $('#skeleton').dataset.html;
  $('#omrLog').hidden = true;
  [2, 3, 4, 5].forEach((n) => setStep(n, 'todo'));
  renderIssues();
}

// ---------------------------------------------------------------------------------------------
// Noten beschaffen

$('#btnPdf').onclick = () => {
  if (S.busy) { toast('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.'); return; }
  $('#filePdf').value = ''; $('#filePdf').click();
};
$('#filePdf').onchange = (e) => e.target.files[0] && openPdf(e.target.files[0]);
$('#btnLoadXml').onclick = () => { $('#fileXml').value = ''; $('#fileXml').click(); };
$('#fileXml').onchange = (e) => e.target.files[0] && openScoreFile(e.target.files[0]);

async function openScoreFile(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text, source;
    if (isMidi(bytes)) { text = midiToMusicXML(bytes, { title: stem(file.name) }); source = 'midi'; }
    else if (bytes[0] === 0x50 && bytes[1] === 0x4b) { text = await extractMxl(bytes); source = 'datei'; }
    else { text = new TextDecoder().decode(bytes); source = 'datei'; }
    setXml(text, source, file.name);
    if (source === 'midi') toast('MIDI umgewandelt (quantisiert). Rhythmen und Schreibweise sind geschätzt – die Tonhöhen-Prüfung ist aussagekräftig, die Rhythmen weniger.', { ms: 7000 });
    warnIfMismatch(source);
  } catch (e) {
    toast(`Datei konnte nicht gelesen werden: ${e.message}`, { error: true });
  }
}

/** Passt die dazugelegte Datei überhaupt zur PDF? Viele Meldungen oder ganz andere Taktzahl → deutlich sagen. */
function warnIfMismatch(source) {
  const M = S.extracted?.measures?.length || 0;
  const boxes = S.pages.reduce((a, p) => a + p.analysis.systems.reduce((b, s) => b + s.measures.length, 0), 0);
  const flagged = new Set(S.issues.filter((i) => i.measureIndex != null).map((i) => i.measureIndex)).size;
  const what = source === 'midi' ? 'Diese MIDI' : 'Diese Datei';
  if (M && boxes && Math.abs(M - boxes) > Math.max(3, 0.15 * boxes)) {
    toast(`${what} hat ${M} Takte, in der PDF wurden ${boxes} Taktkästen gefunden. Vermutlich eine andere Fassung (z. B. Wiederholungen ausgeschrieben). Besser „Noten erkennen (Audiveris)“ nutzen.`, { error: true, ms: 12000 });
  } else if (M && flagged > 0.4 * M) {
    toast(`${what} passt in ${flagged} von ${M} Takten nicht zur PDF. Vermutlich eine andere Ausgabe – besser „Noten erkennen (Audiveris)“ nutzen.`, { error: true, ms: 12000 });
  }
}

$('#btnOmr').onclick = async () => {
  if (!S.pdf) return;
  S.busy = true; updateButtons();
  const log = $('#omrLog');
  log.hidden = false; log.textContent = 'Starte Audiveris …';
  $('#srcMeta').innerHTML = 'Audiveris läuft (ca. 10–60 s pro Seite) …';
  try {
    const style = $('#selStyle').value;
    if (S.prescan.state === 'running') {
      $('#srcMeta').textContent = 'Warte auf den Vorabscan …';
      while (S.prescan.state === 'running') await sleep(300);
    }
    const switches = S.status?.switches ? currentSwitches() : null;
    const q = `name=${encodeURIComponent(S.pdf.name)}&style=${encodeURIComponent(style)}` + (switches ? `&switches=${encodeURIComponent(JSON.stringify(switches))}` : '');
    const { job } = await api(`/api/omr?${q}`, { method: 'POST', body: S.pdf.bytes });
    const cancel = $('#btnOmrCancel');
    cancel.hidden = false;
    cancel.onclick = () => { cancel.disabled = true; api(`/api/omr/${job}`, { method: 'DELETE' }).catch(() => {}); };
    for (;;) {
      await sleep(1500);
      const st = await api(`/api/omr/${job}`);
      log.textContent = st.log.join('\n');
      log.scrollTop = log.scrollHeight;
      $('#srcMeta').textContent = `Audiveris läuft … ${Number(st.seconds) || 0} s${st.sheet ? `, Seite ${st.sheet} von ${S.pages.length}` : ''}`;
      if (st.state === 'done') { setXml(st.results[0].musicxml, 'audiveris', st.results[0].name); break; }
      if (st.state === 'error') throw new Error(st.error);
    }
  } catch (e) {
    $('#srcMeta').innerHTML = `<span class="bad">${esc(e.message)}</span>`;
    toast(e.message, { error: true, ms: 7000 });
  } finally {
    $('#btnOmrCancel').hidden = true; $('#btnOmrCancel').disabled = false;
    S.busy = false; updateButtons();
  }
};

$('#btnTranscribe').onclick = async () => {
  if (!S.pages.length) return;
  const systems = [];
  S.pages.forEach((p, pi) => p.analysis.systems.forEach((sys, si) => systems.push({ page: pi + 1, si, sys })));
  if (!systems.length) { toast('Keine Systeme gefunden – nichts zum Abschreiben.', { error: true }); return; }
  const model = $('#selModel').value;
  const est = systems.length * (1800 * price(model)[0] + 2500 * price(model)[1]) / 1e6;
  if (!confirmCost(`KI-Abschrift von ${systems.length} Systemen mit ${model}: geschätzt ${euro(est)}. Fortfahren?`)) return;
  S.busy = true; updateButtons();
  const results = [];
  let hints = {};
  try {
    for (let k = 0; k < systems.length; k++) {
      const { page, sys } = systems[k];
      $('#srcMeta').innerHTML = `KI schreibt ab … System ${k + 1} von ${systems.length}`;
      const crop = cropSystem(S.pages[page - 1], sys, { overlay: false });
      const r = await api('/api/transcribe', { method: 'POST', json: { image: crop.dataUrl, style: $('#selStyle').value, model, hints } });
      addUsage(r);
      results.push(r.data);
      hints = { clefs: r.data.clefs, keyFifths: r.data.keyFifths, time: `${r.data.timeNum}/${r.data.timeDen}` };
    }
    const out = transcriptionToMusicXML(results, { title: stem(S.pdf.name) });
    setXml(out.xml, 'ki', 'KI-Abschrift');
    S.claudeIssues = out.uncertain.map((u, i) => ({ key: `ki:${i}`, source: 'claude', kind: 'unsicher', severity: 'medium', title: 'KI unsicher', description: u, page: null, measureIndex: null }));
    rebuildIssues();
    toast(`Abgeschrieben: ${out.measureCount} Takte. Bitte mit dem Overlay prüfen – die KI irrt sich vor allem bei Rhythmen.`, { ms: 6000 });
  } catch (e) {
    $('#srcMeta').innerHTML = `<span class="bad">${esc(e.message)}</span>`;
    toast(e.message, { error: true, ms: 7000 });
  } finally {
    S.busy = false; updateButtons();
  }
};

function confirmCost(text) { return window.confirm(text); }

// ---------------------------------------------------------------------------------------------
// MusicXML übernehmen → abgleichen

function setXml(text, source, name = '', { keepReview = false } = {}) {
  try {
    extractNotes(text); // früh scheitern, bevor der alte Stand verloren geht
  } catch (e) {
    toast(`MusicXML unbrauchbar: ${e.message}`, { error: true });
    return;
  }
  S.xmlText = text; S.source = source; S.sourceName = name;
  if (!keepReview) {
    S.undo = []; S.edited = new Set(); S.reviewed = new Set(); S.issueState = new Map();
    S.kiReviewed = new Set(); S.skeletonConfirmed = null;
    if (source !== 'ki') S.claudeIssues = [];
  }
  const label = { audiveris: 'Audiveris', midi: 'MIDI-Import', datei: 'MusicXML-Datei', ki: 'KI-Abschrift', gespeichert: 'gespeicherter Stand' }[source] || source;
  $('#srcMeta').innerHTML = `Quelle: <b>${esc(label)}</b>${name ? ` (${esc(name)})` : ''}`;
  setStep(2, 'done'); setStep(3, 'done'); setStep(4, 'active'); setStep(5, 'active');
  recompute();
  updateButtons();
}

/** Kasten-Korrekturen (ignorieren/verbinden) auf eine Kopie der Seitenanalyse anwenden. */
function adjustedPages() {
  return S.pages.map((p, pi) => {
    const a = p.analysis;
    return {
      ...a,
      systems: a.systems.map((sys, si) => {
        const ms = [];
        sys.measures.forEach((m, mi) => {
          const key = `${pi + 1}:${si}:${mi}`;
          if (S.boxEdits.ignore.has(key)) return;
          const prev = ms[ms.length - 1];
          if (prev && prev.mergeNext) { prev.x1 = m.x1; prev.mergeNext = S.boxEdits.merge.has(key); prev.keys.push(key); return; }
          ms.push({ ...m, mergeNext: S.boxEdits.merge.has(key), keys: [key] });
        });
        return { ...sys, measures: ms };
      }),
    };
  });
}

function recompute() {
  if (!S.xmlText) return;
  const t0 = performance.now();
  S.extracted = extractNotes(S.xmlText);
  S.adjPages = adjustedPages();
  const images = S.pages.map((p) => p.gray);
  S.assignment = refineAssignment(S.extracted, S.adjPages, images, assignMeasures(S.adjPages, S.extracted));
  S.placed = layoutNotes(S.extracted, S.adjPages, images, S.assignment);
  try { S.rhythm = checkRhythm(S.xmlText); } catch (e) { S.rhythm = null; console.warn('Taktlängen-Prüfung:', e); }
  try { S.suspicion = assessMeasures(S.extracted, S.rhythm, S.adjPages, images, S.placed); } catch (e) { S.suspicion = []; console.warn('Fehlerverdacht:', e); }
  try { S.skeleton = buildSkeleton(parseMusicXML(S.xmlText), S.extracted, S.assignment, { rhythm: S.rhythm }); S.skeletonError = ''; } catch (e) { S.skeleton = null; S.skeletonError = e.message || String(e); console.warn('Taktgerüst:', e); }
  const counts = { ok: 0, weak: 0, suspect: 0, missing: 0 };
  let notesOk = 0, notesAll = 0;
  for (const pm of S.placed) {
    counts[pm.status === 'staves' ? 'suspect' : pm.status] = (counts[pm.status === 'staves' ? 'suspect' : pm.status] || 0) + 1;
    for (const n of pm.notes) if (!n.rest) { notesAll++; if (n.check === 'ok') notesOk++; }
  }
  const M = S.extracted.measures.length;
  $('#alignMeta').innerHTML = [
    `<b>${M}</b> Takte, <b>${notesAll}</b> Noten in der Partitur.`,
    `Pixelprüfung: <b>${notesAll ? Math.round((100 * notesOk) / notesAll) : 0} %</b> der Köpfe gefunden; ${counts.suspect || 0} Takte verdächtig, ${counts.weak || 0} unsicher${counts.missing ? `, <span class="bad">${counts.missing} ohne Platz auf der Seite</span>` : ''}.`,
    rhythmLine(),
    `Fehlerverdacht: <b>${S.suspicion.filter((m) => m.level).length}</b> von ${M} Takten, davon ${S.suspicion.filter((m) => m.level === 'high').length} dringend.`,
    ...S.assignment.log.map((l) => `<span class="warn">${esc(l)}</span>`),
    `Seitenzuordnung: ${esc(S.assignment.pageMap.map((p) => `S.${p.page} ab T.${S.extracted.measures[p.firstMeasureIndex]?.number ?? p.firstMeasureIndex + 1}`).join(', '))}`,
  ].join('<br>');
  rebuildIssues();
  renderSkeleton();
  draw();
  console.debug(`Abgleich in ${Math.round(performance.now() - t0)} ms`);
}

function rhythmLine() {
  if (!S.rhythm) return '<span class="warn">Taktlängen konnten nicht geprüft werden.</span>';
  const { over, short, voice, explained } = S.rhythm.summary;
  const bad = over + short + voice;
  const parts = [];
  if (over) parts.push(`${over} zu lang`);
  if (short) parts.push(`${short} zu kurz`);
  if (voice) parts.push(`${voice} mit zu kurzer Stimme`);
  const txt = bad ? parts.join(', ') : 'alle Takte gehen auf';
  return `Taktlängen: ${bad ? `<span class="bad">${txt}</span>` : `<b>${txt}</b>`}${explained ? ` (${explained} Teiltakt${explained > 1 ? 'e' : ''} erklärt: Auftakt, Wiederholung, Schluss)` : ''}.`;
}

// ---------------------------------------------------------------------------------------------
// Taktgerüst: Eckdaten zuerst bestätigen (Takte, Taktart, Tonart, Wiederholungen, Systeme)

function renderSkeleton() {
  const el = $('#skeleton');
  const sk = S.skeleton;
  if (!sk) {
    if (!S.xmlText) { setHtml(el, ''); return; }
    setStep(3, 'active');
    setHtml(el, `<div class="sk-head"><b>Taktgerüst</b> <span class="sk-stale">nicht bestimmbar</span></div><p class="hint bad">${esc(S.skeletonError || 'Unbekannter Fehler')}</p>`);
    return;
  }
  const conf = S.skeletonConfirmed;
  const state = !conf ? 'open' : conf.signature === sk.signature ? 'ok' : 'stale';
  // Schritt 3 bleibt offen, bis das Gerüst bestätigt ist
  setStep(3, state === 'ok' ? 'done' : 'active');
  const li = (t) => `<li>${t}</li>`;
  const rows = [];
  rows.push(li(`<b>${sk.measures}</b> Takte${sk.pickup ? ', mit Auftakt' : ''}${sk.unplaced ? ` – <span class="bad">${sk.unplaced} ohne Platz im PDF</span>` : ''}`));
  rows.push(li(`Taktart: ${sk.timeSigs.map((t, k) => esc(k ? `${t.label} ab T. ${t.number}` : t.label)).join(', ')}`));
  if (sk.keys.length) rows.push(li(`Tonart: ${sk.keys.map((t, k) => esc(k ? `${t.label} ab T. ${t.number}` : t.label)).join(', ')}`));
  rows.push(li(sk.marks.length ? `Wiederholungen/Sprünge:<ul>${sk.marks.map((m) => `<li><a href="#" data-mi="${m.measureIndex}">${esc(m.text)}</a></li>`).join('')}</ul>` : 'Keine Wiederholungen oder Sprünge. <span class="muted">Stimmt das mit dem Druck überein?</span>'));
  rows.push(li(`Spielreihenfolge (${sk.order.performed} Takte): <span class="sk-order">${esc(sk.order.text)}</span>`));
  if (sk.systems) {
    rows.push(li(`<details class="sk-sys"${S.skSystemsOpen ? ' open' : ''}><summary>Takte je System (${sk.systems.length} Systeme)</summary><ul class="sk-systems">${sk.systems.map((s) => `<li><a href="#" data-mi="${s.firstIndex}">S. ${s.page}, System ${s.system + 1}</a>: T. ${esc(s.from)}${s.to !== s.from ? `–${esc(s.to)}` : ''} <span class="muted">(${s.count})</span></li>`).join('')}</ul></details>`));
  }
  if (sk.gaps.length) rows.push(li(`<span class="bad">Ohne Platz im PDF: ${sk.gaps.map((g) => `<a href="#" data-mi="${g.firstIndex}">T. ${esc(g.from)}${g.to !== g.from ? `–${esc(g.to)}` : ''}</a>`).join(', ')}</span>`));
  setHtml(el, `<div class="sk-head"><b>Taktgerüst</b> ${state === 'ok' ? `<span class="sk-ok">bestätigt</span>` : state === 'stale' ? '<span class="sk-stale">geändert – neu prüfen</span>' : '<span class="sk-open">noch nicht bestätigt</span>'}</div>
    <ul class="sk-list">${rows.join('')}</ul>
    ${state === 'ok'
    ? '<button class="btn quiet" data-sk="reset">Bestätigung zurücknehmen</button>'
    : '<p class="hint">Mit dem Druck vergleichen: Taktzahl je System, Wiederholungszeichen, Volten, D.C./D.S. Davon hängt ab, wohin Leggio blättert.</p><button class="btn" data-sk="confirm">Stimmt mit dem Druck überein</button>'}`);
}

/** innerHTML nur ersetzen, wenn sich etwas ändert (Fokus und Scrollstand bleiben sonst erhalten). */
function setHtml(el, html) { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } }

$('#skeleton').addEventListener('toggle', (e) => { if (e.target.matches?.('details.sk-sys')) S.skSystemsOpen = e.target.open; }, true);

$('#skeleton').addEventListener('click', (e) => {
  const a = e.target.closest('[data-mi]');
  if (a) {
    e.preventDefault();
    const mi = Number(a.dataset.mi);
    const pm = S.placed.find((p) => p.measureIndex === mi);
    focusIssue({ key: null, page: pm?.page ?? null, measureIndex: mi });
    return;
  }
  const act = e.target.closest('[data-sk]')?.dataset.sk;
  if (act === 'confirm' && S.skeleton) S.skeletonConfirmed = { signature: S.skeleton.signature, at: new Date().toISOString() };
  if (act === 'reset') S.skeletonConfirmed = null;
  if (act) renderSkeleton();
});

// ---------------------------------------------------------------------------------------------
// Prüfliste

function makeIssue(o) { return { severity: 'medium', state: 'open', ...o }; }

/**
 * Tonhöhe in wissenschaftlicher Schreibweise („F#5“, „Bb3“, „C4“) lesen. Großbuchstabe, keine
 * Buchstaben davor, keine Ziffer danach – so werden Wörter wie „Zeile 1“ oder „Note 3“ nicht gelesen.
 * explicit: Fehlendes Vorzeichen heißt „ohne“ (so liefert Claude); sonst gilt die Tonart.
 */
export function pitchObj(str, fifths = 0, { explicit = false } = {}) {
  const m = /(?<![A-Za-zÄÖÜäöüß])([A-G])(##|#|♯|bb|b|♭|n|♮)?(-?\d)(?!\d)/.exec(String(str || ''));
  if (!m) return null;
  const alter = { '#': 1, '♯': 1, '##': 2, b: -1, '♭': -1, bb: -2, n: 0, '♮': 0 }[m[2] || ''];
  const step = m[1];
  return { step, octave: Number(m[3]), alter: alter ?? (explicit ? 0 : shiftStep({ step, octave: 4 }, 0, fifths).alter) };
}

function rebuildIssues() {
  const list = [];
  if (S.extracted && S.assignment) {
    const fifthsOf = (mi) => S.extracted.measures[mi]?.keyFifths || 0;
    for (const pm of S.placed) {
      if (pm.status === 'missing') {
        list.push(makeIssue({ key: `align:${pm.measureIndex}`, source: 'abgleich', kind: 'Zuordnung', severity: 'high', measureIndex: pm.measureIndex, number: S.extracted.measures[pm.measureIndex].number, page: null, title: `Takt ${S.extracted.measures[pm.measureIndex].number}: kein Platz auf der Seite`, description: 'Für diesen Takt wurde kein Taktkasten gefunden (mehr Takte in der Partitur als auf den Seiten erkannt). Überzählige Kästen ignorieren oder getrennte verbinden.' }));
        continue;
      }
      if (pm.status === 'staves') {
        list.push(makeIssue({ key: `staves:${pm.measureIndex}`, source: 'abgleich', kind: 'Systeme', severity: 'medium', measureIndex: pm.measureIndex, number: pm.number, page: pm.page, title: `Takt ${pm.number}: Zahl der Notenzeilen passt nicht`, description: `Partitur hat ${S.extracted.staffCount} Notenzeilen, im Bild wurden ${pm.staves.length} gefunden. Höhen können daneben liegen.` }));
      }
      for (const n of pm.notes) {
        if (n.check !== 'offstep' && n.check !== 'nohead') continue;
        const sug = n.suggest ? pitchObj(n.suggest, fifthsOf(pm.measureIndex)) : null;
        const sugNote = sug ? { ...n.note, ...sug } : null;
        list.push(makeIssue({
          key: `px:${n.id}:${n.note.step}${n.note.alter}${n.note.octave}`, source: 'pixel', kind: n.check === 'offstep' ? 'Tonhöhe' : 'Kein Kopf',
          severity: n.check === 'offstep' ? 'high' : 'medium', measureIndex: pm.measureIndex, number: pm.number, page: pm.page, noteId: n.id, x: n.x, y: n.y,
          title: `Takt ${pm.number}, Zeile ${n.staff + 1}: ${noteLabel(n.note)}`,
          description: n.check === 'offstep' ? `Der gedruckte Kopf sitzt eher eine Stufe ${sug && sug.octave * 7 + 'CDEFGAB'.indexOf(sug.step) > n.note.octave * 7 + 'CDEFGAB'.indexOf(n.note.step) ? 'höher' : 'tiefer'}.` : 'An der erwarteten Stelle ist kein Notenkopf zu sehen (falsche Tonhöhe, Oktave oder Stelle?).',
          fix: sugNote ? `Vorschlag: ${noteLabel(sugNote)}` : '', suggest: sug,
        }));
      }
    }
  }
  // Gegenprobe: übersehene Köpfe, unpassende Vorzeichen, halbe Haltebögen – nur in insgesamt verdächtigen Takten
  S.suspicion.forEach((m, mi) => {
    const pm = S.placed[mi];
    if (!m.level || !pm?.page) return;
    m.hints.forEach((h, k) => {
      const o = h.noteId ? pm.notes.find((n) => n.id === h.noteId) : null;
      const sug = o && h.printed !== null ? { step: o.note.step, octave: o.note.octave, alter: h.printed } : null;
      list.push(makeIssue({
        key: o ? `acc:${o.id}:${o.note.step}${o.note.alter}${o.note.octave}` : h.code === 'unclaimed' ? `head:${mi}:${h.staff}:${Math.round(h.x)}:${Math.round(h.y)}` : `${h.code}:${mi}:${k}`,
        source: 'pixel', kind: { unclaimed: 'Note fehlt?', accidental: 'Vorzeichen', tie: 'Haltebogen', clash: 'Vorzeichen' }[h.code],
        severity: m.level, measureIndex: mi, number: pm.number, page: pm.page, noteId: h.noteId, x: h.x, y: h.y,
        title: `Takt ${pm.number}${h.staff !== undefined ? `, Zeile ${h.staff + 1}` : ''}${o ? `: ${noteLabel(o.note)}` : ''}`,
        description: h.text, fix: sug ? `Vorschlag: ${noteLabel({ ...o.note, ...sug })}` : '', suggest: sug,
      }));
    });
  });
  // Regelprüfung: Taktlängen (sieht, was die Pixelprüfung nicht sieht: Notenwerte, Punkte, Triolen)
  if (S.rhythm) {
    const pageOf = (mi) => S.placed.find((p) => p.measureIndex === mi)?.page ?? null;
    for (const r of S.rhythm.issues) {
      list.push(makeIssue({ key: `rh:${r.measureIndex}:${r.code}`, source: 'regel', kind: r.kind, severity: r.severity, measureIndex: r.measureIndex, number: r.number, page: pageOf(r.measureIndex), title: r.title, description: r.description }));
    }
  }
  // Verdächtig, aber keine Prüfung nennt eine Stelle: der Takt soll trotzdem in der Liste stehen
  const named = new Set(list.map((i) => i.measureIndex));
  S.suspicion.forEach((m, mi) => {
    if (!m.level || named.has(mi)) return;
    const pm = S.placed[mi];
    list.push(makeIssue({
      key: `sus:${mi}`, source: 'pixel', kind: 'Takt auffällig', severity: m.level, measureIndex: mi, number: pm?.number ?? mi + 1, page: pm?.page ?? null,
      title: `Takt ${pm?.number ?? mi + 1}`, description: 'Mehrere schwache Hinweise zusammen, keine einzelne Stelle. Bitte mit dem Druck vergleichen.',
    }));
  });
  // KI-Meldungen zur selben Note wie eine Pixel-Meldung zusammenführen (zwei Quellen, ein Eintrag)
  for (const ci of S.claudeIssues) {
    const twin = ci.noteId && list.find((i) => i.source === 'pixel' && i.noteId === ci.noteId);
    if (twin) {
      twin.confirmed = true;
      twin.description = `${twin.description} KI bestätigt: ${ci.description}`;
      if (!twin.suggest && ci.suggest) { twin.suggest = ci.suggest; twin.fix = ci.fix; }
      continue;
    }
    list.push(makeIssue({ ...ci }));
  }
  for (const it of list) {
    // ausdrücklich gesetzter Zustand (auch „wieder öffnen“) geht vor; sonst schließt „Takt passt“ alle
    // Befunde des Takts, eine befundlose KI-Prüfung aber nur Pixel-Befunde, keine Regel-Befunde
    const hasMi = it.measureIndex !== null && it.measureIndex !== undefined;
    if (S.issueState.has(it.key)) it.state = S.issueState.get(it.key);
    else if (hasMi && (S.reviewed.has(it.measureIndex) || (S.kiReviewed.has(it.measureIndex) && it.source === 'pixel'))) it.state = 'done';
  }
  list.sort((a, b) => (a.page ?? 999) - (b.page ?? 999) || (a.measureIndex ?? 0) - (b.measureIndex ?? 0) || (a.x ?? 0) - (b.x ?? 0));
  S.issues = list;
  renderIssues();
}

function renderIssues() {
  const ul = $('#issueList');
  const open = S.issues.filter((i) => i.state === 'open');
  $('#cntOpen').textContent = open.length;
  $('#cntAll').textContent = S.issues.length;
  const shown = S.filter === 'open' ? open : S.issues;
  $('#issuesEmpty').hidden = shown.length > 0;
  $('#issuesEmpty').textContent = !S.extracted ? 'Noch nichts zu prüfen.' : S.issues.length ? 'Alles erledigt.' : 'Keine Auffälligkeiten. Trotzdem stichprobenartig mit „Blinken“ vergleichen – Pixel- und Taktlängen-Prüfung sehen z. B. keine vertauschten Notenwerte, die sich im Takt ausgleichen.';
  let lastPage = undefined;
  const html = [];
  for (const it of shown) {
    if (it.page !== lastPage) { html.push(`<li class="issue-group">${it.page ? `Seite ${esc(it.page)}` : 'Allgemein'}</li>`); lastPage = it.page; }
    const cls = esc(['issue', it.severity, `src-${it.source}`, `state-${it.state}`, S.selIssue === it.key ? 'sel' : ''].join(' '));
    const srcLabel = it.confirmed ? 'Pixel + KI' : { pixel: 'Pixel', claude: 'KI', abgleich: 'Abgleich', regel: 'Regel' }[it.source] || it.source;
    const canApply = it.suggest && it.noteId && it.state === 'open';
    html.push(`<li class="${cls}" data-key="${esc(it.key)}">
      <div class="ihead"><b>${esc(it.title)}</b><span class="src">${esc(srcLabel)} · ${esc(it.kind)}</span></div>
      ${it.description ? `<p class="idesc">${esc(it.description)}</p>` : ''}
      ${it.fix ? `<div class="ifix">${esc(it.fix)}</div>` : ''}
      ${it.state === 'open' ? `<div class="iact">${canApply ? '<button class="btn" data-act="apply">Übernehmen</button>' : ''}<button class="btn" data-act="done">Erledigt</button><button class="btn" data-act="ignore">Kein Fehler</button></div>` : `<div class="iact"><button class="btn" data-act="reopen">wieder öffnen</button></div>`}
    </li>`);
  }
  ul.innerHTML = html.join('');
}

$('#issueList').addEventListener('click', (e) => {
  const li = e.target.closest('.issue');
  if (!li) return;
  const it = S.issues.find((i) => i.key === li.dataset.key);
  if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'done' || act === 'ignore' || act === 'reopen') {
    pushUndo();
    S.issueState.set(it.key, act === 'reopen' ? 'open' : act === 'done' ? 'done' : 'ignored');
    rebuildIssues(); draw();
    return;
  }
  if (act === 'apply') {
    applyPitch(it.noteId, it.suggest);
    S.issueState.set(it.key, 'done');
    rebuildIssues();
    return;
  }
  focusIssue(it);
});

function focusIssue(it) {
  S.selIssue = it.key;
  if (it.page) showPage(it.page);
  S.selected = it.measureIndex !== null && it.measureIndex !== undefined ? { measureIndex: it.measureIndex, noteId: it.noteId || null } : null;
  renderIssues();
  updateInspector();
  draw();
  scrollToMeasure(it);
}

$$('[data-filter]').forEach((b) => (b.onclick = () => {
  S.filter = b.dataset.filter;
  $$('[data-filter]').forEach((x) => x.classList.toggle('active', x === b));
  renderIssues();
}));

// ---------------------------------------------------------------------------------------------
// Anzeige

/** Anzeige-Canvas einer Seite aus dem Graubild; die letzten zwei werden zwischengespeichert. */
const canvasCache = [];
function pageCanvas(pg) {
  const hit = canvasCache.find((c) => c.pg === pg);
  if (hit) return hit.canvas;
  const canvas = document.createElement('canvas');
  canvas.width = pg.width; canvas.height = pg.height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(pg.width, pg.height);
  const g = pg.gray.data, d = img.data;
  for (let i = 0, j = 0; i < g.length; i++, j += 4) { d[j] = d[j + 1] = d[j + 2] = g[i]; d[j + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  canvasCache.unshift({ pg, canvas });
  if (canvasCache.length > 2) canvasCache.pop();
  return canvas;
}

function showPage(n) {
  if (!S.pages.length) return;
  S.page = Math.max(1, Math.min(S.pages.length, n));
  const pg = S.pages[S.page - 1];
  const cv = $('#cvPage'), ov = $('#cvOverlay');
  cv.width = ov.width = pg.width;
  cv.height = ov.height = pg.height;
  cv.getContext('2d').drawImage(pageCanvas(pg), 0, 0);
  $('#pageInfo').textContent = `Seite ${S.page} / ${S.pages.length}`;
  layoutPage();
  draw();
}

/** Breite der eingepassten Seite (ganze Seite sichtbar) bzw. der Spaltenbreite in Pixeln. */
function fitWidths() {
  const pg = S.pages[S.page - 1];
  const wrap = $('#canvasWrap');
  const availW = Math.max(100, wrap.clientWidth - 28), availH = Math.max(100, wrap.clientHeight - 28);
  const aspect = pg.width / pg.height;
  return { page: Math.min(availW, availH * aspect), width: availW, aspect };
}

/**
 * Zoom: S.zoom = 1 heißt „ganze Seite“ (eingepasst), S.zoom = 'width' heißt „Seitenbreite“,
 * sonst ein Faktor relativ zur ganzen Seite. Der Container scrollt; ein Ankerpunkt
 * (Bildschirmkoordinate im Container) bleibt beim Zoomen an seinem Platz.
 */
function layoutPage(anchor = null) {
  const pg = S.pages[S.page - 1];
  if (!pg) return;
  const wrap = $('#canvasWrap'), box = $('#pageBox');
  const f = fitWidths();
  const oldW = box.clientWidth || 0;
  let w = S.zoom === 'width' ? f.width : f.page * S.zoom;
  w = Math.max(200, Math.min(w, f.width * 6));
  // relativer Punkt unter dem Anker vor dem Zoomen
  let rel = null;
  if (anchor && oldW) {
    const r = box.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
    rel = { fx: (wr.left + anchor.x - r.left) / r.width, fy: (wr.top + anchor.y - r.top) / r.height };
  }
  box.style.width = `${Math.round(w)}px`;
  box.style.height = `${Math.round(w / f.aspect)}px`;
  $('#btnZoomFit').classList.toggle('active', S.zoom === 1);
  $('#btnZoomWidth').classList.toggle('active', S.zoom === 'width');
  $('#zoomInfo').textContent = `${Math.round((w / f.page) * 100)} %`; // 100 % = ganze Seite
  if (rel) {
    wrap.scrollLeft = box.offsetLeft + rel.fx * w - anchor.x;
    wrap.scrollTop = box.offsetTop + rel.fy * (w / f.aspect) - anchor.y;
  }
}

/** Aktueller Zoomfaktor relativ zur ganzen Seite (auch im Modus „Breite“). */
function zoomFactor() {
  if (S.zoom !== 'width' || !S.pages.length) return S.zoom === 'width' ? 1 : S.zoom;
  const f = fitWidths();
  return f.width / f.page;
}
function setZoom(z, anchor = null) {
  if (z !== 'width') z = Math.max(1, Math.min(8, z));
  if (z !== 'width' && Math.abs(z - 1) < 0.02) z = 1;
  const wasFit = S.zoom === 1;
  S.zoom = z;
  if (!S.pages.length) return; // noch keine PDF: Zoom merken, später anwenden
  // Ohne Mauszeiger: aus „ganze Seite“ heraus oben anfangen, sonst um die Mitte zoomen
  if (!anchor) { const wrap = $('#canvasWrap'); anchor = { x: wrap.clientWidth / 2, y: wasFit ? 0 : wrap.clientHeight / 2 }; }
  layoutPage(anchor);
}
const zoomIn = (a) => setZoom(zoomFactor() * 1.25, a);
const zoomOut = (a) => setZoom(zoomFactor() / 1.25, a);

/** Bild-↓/Leertaste: erst innerhalb der Seite weiterscrollen, am Seitenende umblättern. */
function pageStep(dir) {
  const wrap = $('#canvasWrap');
  const max = wrap.scrollHeight - wrap.clientHeight;
  const step = wrap.clientHeight * 0.85;
  if (dir > 0 && wrap.scrollTop < max - 4) { wrap.scrollBy({ top: step, behavior: 'smooth' }); return; }
  if (dir < 0 && wrap.scrollTop > 4) { wrap.scrollBy({ top: -step, behavior: 'smooth' }); return; }
  const before = S.page;
  showPage(S.page + dir);
  if (S.page !== before) wrap.scrollTop = dir > 0 ? 0 : wrap.scrollHeight;
}

new ResizeObserver(() => layoutPage()).observe($('#canvasWrap'));

function draw() {
  const ov = $('#cvOverlay');
  const ctx = ov.getContext('2d');
  ctx.clearRect(0, 0, ov.width, ov.height);
  if (!S.placed.length) return;
  const flagged = new Map();
  for (const it of S.issues) if (it.state === 'open' && it.measureIndex !== null && it.measureIndex !== undefined) {
    // Vorrang: KI > Regel (hoch) > Pixel
    const kind = it.source === 'claude' ? 'claude' : it.source === 'regel' && it.severity === 'high' ? 'regel' : 'pixel';
    const rank = { pixel: 0, regel: 1, claude: 2 };
    if (!flagged.has(it.measureIndex) || rank[kind] > rank[flagged.get(it.measureIndex)]) flagged.set(it.measureIndex, kind);
  }
  for (const mi of S.reviewed) flagged.delete(mi);
  drawOverlay(ctx, S.placed.filter((p) => p.page === S.page), {
    opacity: +$('#rngOpacity').value / 100,
    labels: $('#chkLabels').checked,
    boxes: $('#chkBoxes').checked,
    selected: S.selected?.noteId || null,
    focusMeasure: S.selected?.measureIndex ?? null,
    flagged,
    edited: S.edited,
  });
  // Von der KI gemeldete Stellen markieren
  for (const it of S.issues) {
    if (it.source !== 'claude' || it.page !== S.page || it.state !== 'open' || it.x === undefined) continue;
    ctx.save();
    ctx.strokeStyle = 'rgba(150,60,190,0.9)'; ctx.lineWidth = 4; ctx.setLineDash([10, 6]);
    ctx.beginPath(); ctx.arc(it.x, it.y, 34, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
}

/** Bringt den Takt (ganzes System, mit etwas Rand) in den sichtbaren Bereich – bei jedem Zoom. */
function scrollToMeasure(it) {
  const pm = S.placed.find((p) => p.measureIndex === it.measureIndex && p.page === S.page);
  if (!pm?.box) return;
  const box = $('#pageBox'), wrap = $('#canvasWrap');
  const k = box.clientWidth / $('#cvOverlay').width;
  const pad = (pm.box.bottom - pm.box.top) * 0.25; // Takt samt Hilfslinien und etwas Rand
  const top = (pm.box.top - pad) * k, bottom = (pm.box.bottom + pad) * k;
  const x0 = pm.box.x0 * k, x1 = pm.box.x1 * k;
  const vTop = wrap.scrollTop - box.offsetTop, vH = wrap.clientHeight;
  const vLeft = wrap.scrollLeft - box.offsetLeft, vW = wrap.clientWidth;
  let tTop = vTop, tLeft = vLeft;
  if (top < vTop || bottom > vTop + vH) tTop = bottom - top > vH ? top : (top + bottom) / 2 - vH / 2;
  if (x0 < vLeft || x1 > vLeft + vW) tLeft = x1 - x0 > vW ? x0 - 40 : (x0 + x1) / 2 - vW / 2;
  wrap.scrollTo({ top: tTop + box.offsetTop, left: tLeft + box.offsetLeft, behavior: 'smooth' });
}

['#rngOpacity', '#chkLabels', '#chkBoxes'].forEach((id) => $(id).addEventListener('input', draw));
$('#btnPrev').onclick = () => showPage(S.page - 1);
$('#btnNext').onclick = () => showPage(S.page + 1);
$('#btnZoomFit').onclick = () => setZoom(1);
$('#btnZoomWidth').onclick = () => setZoom('width');
$('#btnZoomIn').onclick = () => zoomIn();
$('#btnZoomOut').onclick = () => zoomOut();
// Strg + Mausrad (oder Zwei-Finger-Zoom am Touchpad) zoomt um den Mauszeiger
$('#canvasWrap').addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !S.pages.length) return;
  e.preventDefault();
  const r = $('#canvasWrap').getBoundingClientRect();
  const a = { x: e.clientX - r.left, y: e.clientY - r.top };
  setZoom(zoomFactor() * Math.exp(-e.deltaY * 0.0025), a);
}, { passive: false });
let blinkTimer = null;
$('#btnBlink').onclick = () => toggleBlink();
function toggleBlink() {
  if (blinkTimer) { clearInterval(blinkTimer); blinkTimer = null; document.body.classList.remove('blink-orig', 'blink-xml'); $('#btnBlink').classList.remove('active'); return; }
  $('#btnBlink').classList.add('active');
  let k = 0;
  blinkTimer = setInterval(() => { k ^= 1; document.body.classList.toggle('blink-orig', k === 0); document.body.classList.toggle('blink-xml', k === 1); }, 650);
}

// ---------------------------------------------------------------------------------------------
// Auswahl, Inspektor, Korrekturen

$('#cvOverlay').addEventListener('click', (e) => {
  if (!S.placed.length) return;
  const r = e.target.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * e.target.width;
  const y = ((e.clientY - r.top) / r.height) * e.target.height;
  const hit = hitTest(S.placed.filter((p) => p.page === S.page), x, y);
  S.selected = hit ? { measureIndex: hit.measure.measureIndex, noteId: hit.note?.id || null } : null;
  S.selIssue = null;
  updateInspector();
  renderIssues();
  draw();
});

function selectedNote() {
  if (!S.selected?.noteId) return null;
  const pm = S.placed.find((p) => p.measureIndex === S.selected.measureIndex);
  return pm?.notes.find((n) => n.id === S.selected.noteId) || null;
}

function updateInspector() {
  const insp = $('#inspector');
  if (!S.selected || !S.extracted) { insp.hidden = true; return; }
  insp.hidden = false;
  const m = S.extracted.measures[S.selected.measureIndex];
  const n = selectedNote();
  const pm = S.placed.find((p) => p.measureIndex === S.selected.measureIndex);
  $('#inspTitle').textContent = n ? `${noteLabel(n.note)} (${n.note.step}${n.note.alter > 0 ? '♯'.repeat(n.note.alter) : '♭'.repeat(-n.note.alter || 0)}${n.note.octave})` : `Takt ${m?.number}`;
  const checkTxt = { ok: 'Kopf gefunden', weak: 'unsicher', offstep: 'eine Stufe daneben?', nohead: 'kein Kopf gefunden' }[n?.check] || '';
  $('#inspInfo').textContent = n ? `Takt ${m.number}, Zeile ${n.staff + 1}, ${n.note.type || ''}${checkTxt ? ' · ' + checkTxt : ''}` : `${measureToText(m)}${S.reviewed.has(S.selected.measureIndex) ? ' · geprüft' : ''}`;
  for (const b of $$('[data-edit]')) b.disabled = b.dataset.edit !== 'ok' && !n;
  for (const b of $$('[data-box]')) b.disabled = !pm?.box;
  $('#btnUndo').disabled = !S.undo.length;
}

function pushUndo() {
  S.undo.push({
    xml: S.xmlText, edited: new Set(S.edited), reviewed: new Set(S.reviewed), issueState: new Map(S.issueState),
    claudeIssues: S.claudeIssues.map((i) => ({ ...i })), boxEdits: { ignore: new Set(S.boxEdits.ignore), merge: new Set(S.boxEdits.merge) },
  });
  if (S.undo.length > 100) S.undo.shift();
}

/**
 * Nach dem Entfernen eines Notenelements rücken die IDs („Takt:Stimme:Nr“) der folgenden Noten im
 * selben Takt um eins nach vorn. Alle gespeicherten Bezüge mitziehen, sonst trifft „Übernehmen“
 * später die falsche Note.
 */
function shiftIdsAfterDelete(id) {
  const [mi, pi, seq] = id.split(':').map(Number);
  const map = (x) => {
    if (!x) return x;
    const [a, b, c] = x.split(':').map(Number);
    if (a !== mi || b !== pi) return x;
    if (c === seq) return null;
    return c > seq ? `${a}:${b}:${c - 1}` : x;
  };
  S.edited = new Set([...S.edited].map(map).filter(Boolean));
  for (const ci of S.claudeIssues) ci.noteId = map(ci.noteId);
  const st = new Map();
  for (const [k, v] of S.issueState) {
    const m = /^px:(\d+:\d+:\d+):(.*)$/.exec(k);
    if (!m) { st.set(k, v); continue; }
    const nid = map(m[1]);
    if (nid) st.set(`px:${nid}:${m[2]}`, v);
  }
  S.issueState = st;
}

/** Wird das Notenelement entfernt (Akkordton) oder nur zur Pause (Einzelnote)? Wie in edit.js. */
function removesNoteElement(n) {
  if (n.note.chord) return true;
  const [mi, pi, seq] = n.id.split(':').map(Number);
  const next = S.extracted.measures[mi]?.notes.find((x) => x.id === `${mi}:${pi}:${seq + 1}`);
  return !!next?.chord;
}

function applyPitch(noteId, p) {
  try {
    pushUndo();
    S.xmlText = applyEdits(S.xmlText, [{ id: noteId, op: 'pitch', step: p.step, alter: p.alter, octave: p.octave }]);
    S.edited.add(noteId);
    recompute(); updateInspector();
  } catch (e) { toast(e.message, { error: true }); }
}

function editSelected(kind) {
  const n = selectedNote();
  const mi = S.selected?.measureIndex;
  if (kind === 'ok') {
    if (mi === undefined) return;
    pushUndo();
    if (S.reviewed.has(mi)) S.reviewed.delete(mi);
    else {
      S.reviewed.add(mi);
      // „Takt passt“ schließt auch Befunde, die vorher ausdrücklich wieder geöffnet wurden
      for (const it of S.issues) if (it.measureIndex === mi && S.issueState.get(it.key) === 'open') S.issueState.delete(it.key);
    }
    rebuildIssues(); draw(); updateInspector();
    return;
  }
  if (!n) return;
  const fifths = S.extracted.measures[mi]?.keyFifths || 0;
  const cur = n.note;
  if (kind === 'up' || kind === 'down') applyPitch(n.id, shiftStep(cur, kind === 'up' ? 1 : -1, fifths));
  else if (kind === 'sharp' || kind === 'flat') {
    const alter = Math.max(-2, Math.min(2, (cur.alter || 0) + (kind === 'sharp' ? 1 : -1)));
    applyPitch(n.id, { step: cur.step, octave: cur.octave, alter });
  } else if (kind === 'delete') {
    pushUndo();
    const removesElement = removesNoteElement(n);
    S.xmlText = applyEdits(S.xmlText, [{ id: n.id, op: 'delete' }]);
    if (removesElement) shiftIdsAfterDelete(n.id);
    S.selected = { measureIndex: mi, noteId: null };
    recompute(); updateInspector();
  }
}

$$('[data-edit]').forEach((b) => (b.onclick = () => editSelected(b.dataset.edit)));
$$('[data-box]').forEach((b) => (b.onclick = () => {
  const pm = S.placed.find((p) => p.measureIndex === S.selected?.measureIndex);
  if (!pm?.box) return;
  const sys = S.adjPages[pm.page - 1].systems[pm.system];
  // Ein Takt kann mehrere Kästen umfassen (überzählige Striche wurden übergangen)
  const parts = sys.measures.filter((m) => m.x0 >= pm.box.x0 - 2 && m.x1 <= pm.box.x1 + 2);
  if (!parts.length) return;
  const box = { keys: parts.flatMap((m) => m.keys) };
  pushUndo();
  if (b.dataset.box === 'ignore') for (const k of box.keys) S.boxEdits.ignore.add(k);
  else S.boxEdits.merge.add(box.keys[box.keys.length - 1]);
  recompute(); updateInspector();
  toast(b.dataset.box === 'ignore' ? 'Kasten wird übersprungen – Takte rücken nach.' : 'Kästen verbunden.');
}));
$('#btnUndo').onclick = undo;
function undo() {
  const u = S.undo.pop();
  if (!u) return;
  S.xmlText = u.xml; S.edited = u.edited; S.reviewed = u.reviewed; S.boxEdits = u.boxEdits;
  S.issueState = u.issueState; S.claudeIssues = u.claudeIssues;
  recompute(); updateInspector();
}

window.addEventListener('keydown', (e) => {
  if (!$('#dlgSettings').hidden) { if (e.key === 'Escape') $('#dlgSettings').hidden = true; return; }
  if (e.target.matches('input, select, textarea')) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return; // Browser-Kürzel nicht abfangen
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('button, a, summary, details, [role="button"], [tabindex]')) return; // Enter/Leertaste gehören dem Element
  const n = selectedNote();
  switch (e.key) {
    case 'ArrowUp': if (n) { e.preventDefault(); editSelected(e.shiftKey ? 'sharp' : 'up'); } break;
    case 'ArrowDown': if (n) { e.preventDefault(); editSelected(e.shiftKey ? 'flat' : 'down'); } break;
    case 'ArrowLeft': e.preventDefault(); showPage(S.page - 1); $('#canvasWrap').scrollTop = 0; break;
    case 'ArrowRight': e.preventDefault(); showPage(S.page + 1); $('#canvasWrap').scrollTop = 0; break;
    case 'PageUp': e.preventDefault(); pageStep(-1); break;
    case 'PageDown': case ' ': e.preventDefault(); pageStep(e.shiftKey ? -1 : 1); break;
    case 'Home': e.preventDefault(); $('#canvasWrap').scrollTop = 0; break;
    case 'End': e.preventDefault(); $('#canvasWrap').scrollTop = $('#canvasWrap').scrollHeight; break;
    case 'w': case 'W': setZoom('width'); break;
    case 'Delete': case 'Backspace': if (n) { e.preventDefault(); editSelected('delete'); } break;
    case 'Enter': if (S.selected) editSelected('ok'); break;
    case 'Escape': S.selected = null; S.selIssue = null; updateInspector(); renderIssues(); draw(); break;
    case 'b': case 'B': toggleBlink(); break;
    case 'l': case 'L': $('#chkLabels').checked = !$('#chkLabels').checked; draw(); break;
    case '0': setZoom(1); break;
    case '+': case '=': zoomIn(); break;
    case '-': zoomOut(); break;
    case 'n': case 'N': { // nächste offene Stelle
      const open = S.issues.filter((i) => i.state === 'open');
      if (!open.length) break;
      const k = open.findIndex((i) => i.key === S.selIssue);
      focusIssue(open[(k + 1) % open.length]);
      break;
    }
    default: break;
  }
});

// ---------------------------------------------------------------------------------------------
// KI-Prüfung

/** Ausschnitt eines Systems als PNG (optional mit Overlay). */
function cropSystem(pg, sys, { overlay = false, placed = [] } = {}) {
  const s = sys.spacing;
  const x0 = Math.max(0, Math.round(sys.x0 - 2 * s)), x1 = Math.min(pg.width, Math.round(sys.x1 + 1.5 * s));
  const y0 = Math.max(0, Math.round(sys.top - 4.5 * s)), y1 = Math.min(pg.height, Math.round(sys.bottom + 4 * s));
  const w = x1 - x0, h = y1 - y0;
  const scale = Math.min(1, 1500 / w);
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(pageCanvas(pg), x0, y0, w, h, 0, 0, c.width, c.height);
  if (overlay) {
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-x0, -y0);
    drawOverlay(ctx, placed, { opacity: 0.8, labels: false, boxes: true });
    ctx.restore();
  }
  return { dataUrl: c.toDataURL('image/png'), x0, y0, w, h };
}

function price(model) { return Object.hasOwn(PRICES, model) ? PRICES[model] : PRICES['claude-sonnet-5-5']; }

function addUsage(r) {
  const u = r.usage || {};
  const [pi, po] = price(r.model);
  S.usage.in += u.input_tokens || 0;
  S.usage.out += u.output_tokens || 0;
  S.usage.cost += ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6;
  $('#checkMeta').innerHTML = `Bisher: ${S.usage.in.toLocaleString('de-DE')} Token rein, ${S.usage.out.toLocaleString('de-DE')} raus, ${euro(S.usage.cost)}.`;
}

$('#btnCheckPage').onclick = () => runCheck([S.page]);
$('#btnCheckAll').onclick = () => runCheck(S.pages.map((p) => p.num));

async function runCheck(pageNums) {
  if (!S.extracted) return;
  const onlySuspect = $('#chkOnlySuspect').checked;
  const jobs = [];
  for (const pn of pageNums) {
    const pg = S.pages[pn - 1];
    S.adjPages[pn - 1].systems.forEach((sys, si) => {
      const placed = S.placed.filter((p) => p.page === pn && p.system === si);
      if (!placed.length) return;
      const ruleOpen = (mi) => S.issues.some((i) => i.source === 'regel' && i.state === 'open' && i.measureIndex === mi);
      if (onlySuspect && !placed.some((p) => p.status !== 'ok' || S.suspicion[p.measureIndex]?.level || ruleOpen(p.measureIndex))) return;
      jobs.push({ pn, pg, sys, si, placed });
    });
  }
  if (!jobs.length) { toast('Nichts zu prüfen.'); return; }
  const model = $('#selModel').value;
  const est = jobs.length * (2600 * price(model)[0] + 900 * price(model)[1]) / 1e6;
  if (jobs.length > 3 && !confirmCost(`${jobs.length} Systeme mit ${model} prüfen: geschätzt ${euro(est)}. Fortfahren?`)) return;
  S.busy = true; updateButtons();
  const total = jobs.length;
  const progress = document.createElement('div');
  $('#checkMeta').append(progress);
  const staffNames = Array.from({ length: S.extracted.staffCount }, (_, k) => `Zeile ${k + 1}`);
  let done = 0, failed = 0;
  // vorhandene KI-Meldungen dieser Systeme ersetzen
  const sysKey = (j) => `${j.pn}:${j.si}`;
  const keys = new Set(jobs.map(sysKey));
  S.claudeIssues = S.claudeIssues.filter((i) => !keys.has(i.sysKey));
  const worker = async () => {
    while (jobs.length) {
      const j = jobs.shift();
      const orig = cropSystem(j.pg, j.sys);
      const over = cropSystem(j.pg, j.sys, { overlay: true, placed: j.placed });
      const text = j.placed.map((p) => measureToText(S.extracted.measures[p.measureIndex], staffNames)).join('\n');
      try {
        const r = await api('/api/validate', { method: 'POST', json: { image: orig.dataUrl, overlay: over.dataUrl, text, style: $('#selStyle').value, model, pageInfo: `page ${j.pn}, system ${j.si + 1}` } });
        addUsage(r);
        ingestClaude(j, orig, r.data);
      } catch (e) {
        failed++;
        toast(`Seite ${j.pn}, System ${j.si + 1}: ${e.message}`, { error: true, ms: 6000 });
        if (/Schlüssel|Zugang|401/.test(e.message)) { jobs.length = 0; }
      }
      done++;
      progress.textContent = `Geprüft: ${done} von ${total}${failed ? `, ${failed} fehlgeschlagen` : ''}`;
      rebuildIssues(); draw();
    }
  };
  try { await Promise.all([worker(), worker()]); } finally {
    S.busy = false; updateButtons();
    addUsage({ usage: {}, model });
    const fin = document.createElement('div');
    fin.textContent = `Fertig: ${done} Systeme geprüft${failed ? `, ${failed} fehlgeschlagen` : ''}.`;
    $('#checkMeta').append(fin);
  }
}

function ingestClaude(job, crop, data) {
  const byNumber = new Map(job.placed.map((p) => [String(p.number), p]));
  const base = `${job.pn}:${job.si}`;
  (data.issues || []).forEach((iss, k) => {
    const pm = byNumber.get(String(iss.measure)) || null;
    const x = typeof iss.position === 'number' && iss.position >= 0 && iss.position <= 1 ? crop.x0 + iss.position * crop.w : pm ? (pm.box.x0 + pm.box.x1) / 2 : crop.x0 + crop.w / 2;
    const staff = pm?.staves[Math.max(0, (iss.staff || 1) - 1)] || pm?.staves[0];
    const y = staff ? (staff.top + staff.bottom) / 2 : crop.y0 + crop.h / 2;
    // passende Note suchen (für „Übernehmen“): gleiche Zeile, erkannte Tonhöhe passt zu „found“, nächstgelegen
    let noteId = null, suggest = null;
    if (pm && ['pitch', 'accidental', 'octave'].includes(iss.kind)) {
      const found = pitchObj(iss.found, 0, { explicit: true });
      const cands = pm.notes.filter((n) => !n.rest && (!iss.staff || n.staff === iss.staff - 1));
      const match = cands.filter((n) => found && n.note.step === found.step && n.note.octave === found.octave);
      const pool = match.length ? match : cands;
      const best = pool.sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
      if (best) noteId = best.id;
      const exp = pitchObj(iss.expected, 0, { explicit: true }); // Claude schreibt das klingende Vorzeichen aus
      if (exp && noteId) suggest = exp;
    }
    const kindDe = { pitch: 'Tonhöhe', accidental: 'Vorzeichen', octave: 'Oktave', rhythm: 'Rhythmus', missing_note: 'fehlt', extra_note: 'zu viel', rest: 'Pause', tie: 'Bindung', clef: 'Schlüssel', key: 'Tonart', time: 'Taktart', barline: 'Taktstrich', measure_alignment: 'Zuordnung', chord_symbol: 'Akkord', other: 'Sonstiges' }[iss.kind] || iss.kind;
    S.claudeIssues.push({
      key: `ai:${base}:${iss.measure}:${iss.kind}:${k}:${iss.found}`, sysKey: base, source: 'claude', kind: kindDe,
      measureIndex: pm ? pm.measureIndex : null, number: iss.measure, page: job.pn, x, y, noteId, suggest,
      severity: ['low', 'medium', 'high'].includes(iss.severity) ? iss.severity : 'medium',
      title: `Takt ${iss.measure}${iss.staff ? `, Zeile ${iss.staff}` : ''}`,
      description: iss.description,
      fix: [iss.found && `erkannt: ${iss.found}`, iss.expected && `im Bild: ${iss.expected}`].filter(Boolean).join(' · '),
    });
  });
  if ((!data.issues || !data.issues.length) && data.overall === 'ok') {
    for (const p of job.placed) S.kiReviewed.add(p.measureIndex);
  }
}

// ---------------------------------------------------------------------------------------------
// Übernehmen

/** Schlüssel, an dem die Spielansicht erkennt, ob ein gespeichertes Layout zur MusicXML passt. */
async function layoutKey(text) {
  return hashBytes(new TextEncoder().encode(text || ''));
}

async function save() {
  const entry = {
    hash: S.pdf.hash, name: S.pdf.name, pdf: new Blob([S.pdf.bytes], { type: 'application/pdf' }),
    xml: S.xmlText, source: S.source, sourceName: S.sourceName,
    pageMap: S.assignment.pageMap,
    // Wo jeder Takt auf den Seiten steht (inkl. Korrekturen an den Taktkästen): für Markierung,
    // „Hier bin ich“, Mitscrollen und die Zeilen-Ansicht im Spielmodus
    layout: buildMeasureLayout(S.adjPages, S.assignment, S.extracted, { source: 'einlesen', scoreKey: await layoutKey(S.xmlText) }),
    review: {
      reviewed: [...S.reviewed], edited: [...S.edited], issueState: [...S.issueState],
      boxEdits: { ignore: [...S.boxEdits.ignore], merge: [...S.boxEdits.merge] }, claudeIssues: S.claudeIssues,
      open: S.issues.filter((i) => i.state === 'open').length,
      skeleton: S.skeletonConfirmed,
      kiReviewed: [...S.kiReviewed],
      rhythm: S.rhythm ? S.rhythm.summary : null,
    },
  };
  try {
    await putEntry(entry);
  } catch (e) {
    if (e?.name === 'QuotaExceededError') throw new Error('Browser-Speicher voll. Ältere eingelesene Stände löschen (Browser-Einstellungen → Websitedaten für localhost) oder die MusicXML herunterladen.');
    throw e;
  }
  rememberRecent({ name: S.pdf.name, hash: S.pdf.hash, libPath: S.pdf.libPath || undefined, kind: 'pdf' });
  // PDF stammt aus dem Noten-Ordner: MusicXML daneben ablegen, damit alles an einem Ort liegt
  if (S.pdf.libPath) {
    try { const p = await saveScoreBeside(S.pdf.libPath, S.xmlText); toast(`Gespeichert, auch als ${p} im Noten-Ordner.`, { ms: 4000 }); }
    catch (e) { toast(`Im Browser gespeichert, aber nicht im Noten-Ordner: ${e.message}`, { error: true }); }
  }
}

$('#btnOpenLeggio').onclick = async () => {
  try {
    await save();
    location.href = `index.html?werkstatt=${encodeURIComponent(S.pdf.hash)}`;
  } catch (e) { toast(`Speichern fehlgeschlagen: ${e.message}`, { error: true }); }
};
$('#btnDownload').onclick = async () => {
  try { await save(); } catch { /* Download geht trotzdem */ }
  download(new Blob([S.xmlText], { type: 'application/vnd.recordare.musicxml+xml' }), `${stem(S.pdf.name)}.musicxml`);
};
$('#btnReport').onclick = () => {
  const rep = {
    pdf: S.pdf.name, source: S.source, created: new Date().toISOString(), pageMap: S.assignment.pageMap,
    measures: S.extracted.measures.length, alignment: S.assignment.log, usage: S.usage,
    skeleton: S.skeleton ? { facts: S.skeleton.facts, marks: S.skeleton.marks.map((m) => m.text), order: S.skeleton.order, systems: S.skeleton.systems, confirmed: S.skeletonConfirmed && S.skeletonConfirmed.signature === S.skeleton.signature ? S.skeletonConfirmed.at : null } : null,
    rhythm: S.rhythm ? { summary: S.rhythm.summary, measures: S.rhythm.measures.filter((m) => m.status !== 'ok').map((m) => ({ measure: m.number, status: m.status, reason: m.reason })) } : null,
    issues: S.issues.map(({ key, source, kind, severity, number, page, title, description, fix, state }) => ({ key, source, kind, severity, measure: number, page, title, description, fix, state })),
  };
  download(new Blob([JSON.stringify(rep, null, 2)], { type: 'application/json' }), `${stem(S.pdf.name)}.pruefbericht.json`);
};
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------------------------------------
// Drag & Drop

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropOverlay').hidden = false; });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropOverlay').hidden = true; });
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true;
  if (S.busy) { toast('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.'); return; }
  const files = [...e.dataTransfer.files];
  const pdf = files.find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const other = files.find((f) => f !== pdf);
  if (pdf) await openPdf(pdf);
  if (other && S.pages.length) await openScoreFile(other);
});

refreshStatus();
updateButtons();

// Von der Startseite: einlesen.html?lib=<Pfad im Noten-Ordner>
{
  const libPath = new URLSearchParams(location.search).get('lib');
  if (libPath) {
    fetchLibraryFile(libPath)
      .then(async (file) => {
        await openPdf(file);
        if (!S.pdf) return;
        S.pdf.libPath = libPath;
        // Kein gespeicherter Stand im Browser, aber eine MusicXML daneben im Ordner? Dann die laden (nachbessern).
        if (!S.xmlText) {
          const beside = await fetchLibraryFile(libPath.replace(/\.pdf$/i, '.musicxml')).catch(() => null);
          if (beside) await openScoreFile(beside);
        }
      })
      .catch((e) => toast(`Konnte „${libPath}“ nicht laden: ${e.message}`, { error: true }));
  }
}
