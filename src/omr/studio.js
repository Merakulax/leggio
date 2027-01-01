// Leggio – „Noten einlesen“: PDF → Noten erkennen → Overlay + Pixelprüfung → KI-Prüfung → korrigieren → übernehmen.
// Welcher Schritt und welche Haupttaste dran sind, steht in steps.js; hier stehen Texte und Wirkung.

import { lang, locale, marked, said, tr, translatePage } from '../i18n.js';
import { hashBytes, loadSettings, loadAnnotationDoc, saveAnnotationDoc } from '../annot/storage.js';
import { capxToMusicXML } from '../score/capella.js';
import { extractMxl, parseMusicXML, unfoldMeasureOrder } from '../score/musicxml.js';
import { checkRhythm, lengthMark } from '../score/rhythmcheck.js';
import { buildSkeleton, changesText, runText } from '../score/skeleton.js';
import { BEAT_UNITS, defaultTempo, metronomeFromXml, parseUnitKey, quarterBpm, tempoFromText, unitGlyph, unitKey, unitName } from '../score/tempo.js';
import { isMidi } from '../score/midifile.js';
import { midiToMusicXML } from '../score/writer.js';
import { pageColor, paintPage } from './pagecolor.js';
import { analyzePage, toGray, withoutColor } from './staffdetect.js';
import { extractNotes, measureToText, noteLabel, noteSign } from './notes.js';
import { assignMeasures, layoutNotes, refineAssignment } from './geometry.js';
import { assessMeasures } from './suspicion.js';
import { drawChords, drawOverlay, drawSigns, hitTest } from './overlay.js';
import { applyEdits, shiftStep } from './edit.js';
import { createEditor } from './editor.js';
import { idsOf, lengths, tag } from './readingedit.js';
import { createListener, tonesOf } from './listen.js';
import * as synth from '../input/synth.js';
import { compareBows, describeSlurs, slursOf, writeSlurs } from './bows.js';
import { gatherFacts, readMarks } from './editfacts.js';
import { writeClefs } from './clefmarks.js';
import { JUMPS, looseSigns, printedEndings, printedJumps, signsOf, takePrinted, writeSigns, writeTempo } from './signs.js';
import { proposalsHtml } from './proposalexport.js';
import { rhythmStrip } from './rhythmstrip.js';
import { questionsFor, signsSeen } from './askabout.js';
import { headMisfits, keyDoubts, signDoubts, tieDoubts } from './proof.js';
import { proofPictures } from './proofview.js';
import { applyCorrection, assess, changedNoteIds, findNote, completeTuplets, currentReading, describeChanges, describeDiff, diffReadings, fingerprint, onsets, quarters, trust, VALUE_NAME } from './correct.js';
import { readingToText, validateReading } from '../score/takt.js';
import { transcriptionToMusicXML } from './transcription.js';
import { getEntry, listEntries, putEntry } from './store.js';
import { buildMeasureLayout } from '../score/layout.js';
import { fetchLibraryFile, saveNewFile, saveScoreBeside, rememberRecent } from '../library.js';
import { loadPdfjs, openPdfDocument } from '../view/pdfjs.js';
import { pageTexts, readPageGlyphs } from './pdfglyphs.js';
import { createPicker } from './picker.js';
import { describePage, suggestStarts } from './pieces.js';
import { barsFromPrint, dropPictures } from './printbars.js';
import { chordMarks, chordsIn, countChords, describeChords, readChordSigns, writeChords } from './chordsigns.js';
import { applyPrint, comparePrint, dropProven, systemGlyphs } from './printcheck.js';
import { placeClefs, readHeads, writeHeads } from './printhead.js';
import { inkText, readPrint } from './printread.js';
import { placesDiffer, readPlaces, writePlaces } from './places.js';
import { restoreTriplets } from './scanfix.js';
import { restoreMarks } from './scanmarks.js';
import { applyPrintReadings, comparePrintReadings } from './printapply.js';
import { pageFromPrint } from './printstaves.js';
import { addSigns, partialBars, readAlone } from './printengine.js';
import { borrowMeasures, rateReading, isWeak, isBetter } from './secondreader.js';
import { joinMovements } from './movements.js';
import { countGaps, uncovered } from './printcover.js';
import { alignMeasures, evenParts, matchMeasures, moveReview } from './printmeasures.js';
import { pickPages, planBands, limitBands, effectiveSwitches } from './prescan.js';
import { finished, mainAction, reachable } from './steps.js';
import { runQueue } from './queue.js';
import { doneText } from '../ui/nebenbei.js';

translatePage();

/** Läuft diese Seite unsichtbar, um ein Stück nebenbei zu lesen? Dann { item, free, done } aus queue.js. */
const ASIDE = window.frameElement?.aside || null;
if (ASIDE) {
  // pdf.js zeichnet im Takt des Bildschirms, und der steht still, wenn das Fenster verdeckt ist
  const { port1, port2 } = new MessageChannel(), due = [];
  port1.onmessage = () => due.shift()?.(performance.now());
  window.requestAnimationFrame = (fn) => { due.push(fn); port2.postMessage(0); return 0; };
}

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const ANALYSIS_WIDTH = 1800;   // Pixelbreite, in der jede Seite analysiert und gezeigt wird
const DEFAULT_MODEL = 'claude-sonnet-5-6';
const DEFAULT_FIX_MODEL = 'claude-sonnet-5-6';
const PRICES = { 'claude-opus-5-6': [4, 20], 'claude-sonnet-5-6': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10] }; // $ pro 1 Mio. Token (Ein-/Ausgabe)

const S = {
  status: null,
  pdf: null,            // { name, hash, bytes, doc }
  starts: [],           // vermutete Stückanfänge (pieces.js); mehrere heißt: vielleicht nur eins davon einlesen
  pages: [],            // { num, width, height, gray, color, analysis, glyphs, texts }
  page: 1,
  step: 1,              // jetziger Schritt (steps.js)
  side: '',             // rechts aufgeklappt; '' heißt: beim Prüfen die Prüfliste, sonst nichts
  savedXml: null,       // zuletzt gespeicherte Noten: Haken am letzten Schritt
  zoom: 1,              // 1 = ganze Seite, 'width' = Seitenbreite, sonst Faktor
  zoomed: false,        // von Hand gezoomt? Dann ändert Leggio den Zoom nicht mehr selbst
  xmlText: null, source: null, sourceName: '',
  extracted: null, assignment: null, placed: [],
  print: null,          // comparePrint: Abgleich mit den Notenzeichen der PDF (null bei Scans)
  chords: [],           // readChordSigns: gedruckte Akkordsymbole mit Lage
  cover: [],            // uncovered: gedruckte Zeichen je Takt, die beim Lesen übrig blieben
  reads: [],            // readPrint: vollständige Lesung je Takt aus der PDF, ohne KI
  heads: null,          // readHeads: Taktart, Tonart, Schlüssel, die in der PDF anders stehen
  readDiff: [],         // comparePrintReadings: je Takt { same, lines } oder null (nicht lesbar)
  rhythm: null,         // checkRhythm: Taktlängen je Takt
  suspicion: [],        // assessMeasures: Fehlerverdacht je Takt
  score: null,          // parseMusicXML: Takte mit Wiederholungen und Sprüngen, Spielreihenfolge
  tempoText: '',        // Text der ersten Notenseite, für eine gedruckte Metronomangabe (pages[].texts: Textstücke mit Lage)
  skeleton: null,       // buildSkeleton: Taktgerüst (Takte, Taktart, Tonart, Wiederholungen, Systeme)
  orderTaken: false, // Klammern und Sprünge sind aus der PDF übernommen oder von Hand gesetzt
  skeletonConfirmed: null, // { signature, at } – von Hand bestätigtes Gerüst
  issues: [],           // siehe makeIssue
  issueState: new Map(),// key → 'open' | 'done' | 'ignored'
  claudeIssues: [],
  fixFailed: 0, // Takte, deren Anfrage im letzten Durchlauf scheiterte
  proposals: new Map(), // Takt-Index → Korrekturvorschlag von Claude (siehe requestProposal)
  fixNotes: new Map(),  // Takt-Index → Hinweis, wenn Claude nichts zu ändern fand oder der Vorschlag nicht passte
  corrections: [],      // Protokoll: übernommene und abgelehnte Vorschläge, eigene Änderungen (Takt, Einstufung, vorher/nachher)
  edited: new Set(),
  reviewed: new Set(),  // Takt-Indizes, die von Hand als passend markiert wurden
  autoOff: false,       // selbsttätige Korrektur nach der PDF zurückgenommen: nicht noch einmal anwenden
  scanDone: false,      // dieses Stück ist schon am Bild berichtigt (fixScan)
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
  // lang: Claude antwortet in der Sprache der Oberfläche
  if (json !== undefined) { opts.body = JSON.stringify({ lang: lang(), ...json }); opts.headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) { opts.body = body; opts.headers['Content-Type'] = 'application/octet-stream'; }
  let res;
  try { res = await fetch(path, opts); } catch {
    serverLost();
    throw Object.assign(new Error(tr('Der lokale Leggio-Server antwortet nicht. Mit start.bat (Node.js) starten.')), { offline: true });
  }
  let data = null;
  try { data = await res.json(); } catch { /* kein JSON */ }
  if (!res.ok) {
    if (res.status === 404 && !data) throw new Error(tr('„Noten einlesen“ braucht den Node-Server (start.bat mit Node.js), nicht den Python-Notbehelf.'));
    throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status });
  }
  return data;
}

// ---------------------------------------------------------------------------------------------
// Schritte, Haupttaste und was rechts steht

const STEP_NAME = marked({ 1: 'PDF', 2: 'Erkennen', 3: 'Prüfen', 4: 'Übernehmen' });
const orderOk = () => !!S.skeleton && S.skeletonConfirmed?.signature === S.skeleton.signature;
const stand = () => ({ step: S.step, picking: picking(), pdf: !!S.pages.length, score: !!S.extracted, open: openIssues().length, order: orderOk(), saved: !!S.xmlText && S.savedXml === S.xmlText });
const picking = () => document.body.dataset.stage === 'pick'; // wählt gerade ein Stück aus einer großen PDF
const openIssues = () => S.issues.filter((i) => i.state === 'open');

function goStep(n) {
  if (!reachable(n, stand())) return;
  const from = S.step;
  S.step = n; S.side = '';
  document.body.dataset.step = n;
  $('.p-body').scrollTop = 0;
  // Zum Prüfen müssen die Köpfe zu erkennen sein: Seitenbreite, solange niemand selbst gezoomt hat
  if (n === 3 && from !== 3 && !S.zoomed && S.zoom === 1) S.zoom = 'width';
  stopSpots(); listener.stop();
  if (n !== 3) { stopBlink(); S.selected = null; S.selIssue = null; }
  // Übernehmen: Zur Frage nach der Reihenfolge gehört die Seite, auf der das erste Zeichen steht
  if (n === 4 && from !== 4) {
    takePrintedTempo();
    takeTempoSigns();
    renderTempo();
    const first = S.placed.find((p) => p.measureIndex === S.skeleton?.marks[0]?.measureIndex);
    if (first?.page && first.page !== S.page) showPage(first.page);
    if (first) requestAnimationFrame(() => scrollToMeasure(first));
  }
  renderSteps(); renderIssues(); updateInspector(); layoutPage(); draw();
}

/** Rechts etwas aufklappen oder (noch einmal gedrückt, Esc, Kreuz) wieder zu. */
function openSide(name) {
  const was = S.side;
  S.side = S.side === name ? '' : name;
  if (S.side) learned(`side.${S.side}`);
  if (S.side === 'order') openOrder(); else if (was === 'order') S.selected = null;
  renderSteps();
  if (S.step === 4) draw();
}

/** Erklärungen stehen nur da, bis man etwas einmal benutzt hat; danach sind sie beim nächsten Öffnen weg. */
const stored = (k, other) => { try { return JSON.parse(localStorage.getItem(k)) ?? other; } catch { return other; } };
const knownBefore = new Set(stored('leggio.ws.seen', []));
const isNew = (key) => stored('leggio.ws.teach', false) || !knownBefore.has(key);
function learned(key) {
  const all = new Set(stored('leggio.ws.seen', []));
  if (!all.has(key)) localStorage.setItem('leggio.ws.seen', JSON.stringify([...all, key]));
}

/** Takte, die sich ohne KI nach der PDF korrigieren lassen. */
const printBars = () => (S.extracted ? new Set([...(S.heads?.measures || []), ...printFixes().map((d) => d.measureIndex), ...readFixes()]).size : 0);

/** Was „Noten erkennen“ tut oder warum es gerade nicht geht. */
const omrTitle = () => ({ pdf: tr('Leggio liest die Noten direkt aus der PDF'), homr: tr('PDF mit homr in MusicXML umwandeln'), audiveris: tr('PDF mit Audiveris in MusicXML umwandeln') }[reader()] || (S.status ? tr('Audiveris nicht gefunden (siehe Einstellungen)') : tr('Der Leggio-Server antwortet nicht.')));

/** Notenzeilen, Taktstriche und Noten stehen auf jeder Seite als Linien und Zeichen in der PDF: Dann braucht es kein Leseprogramm (printengine.js). */
const readsAlone = () => hasPrintedNotes() && S.pages.every((p) => p.analysis.systems.every((sys) => sys.exact));
const hasReader = (by) => (by === 'homr' ? !!S.status?.homr?.found : !!S.status?.audiveris.found);

/**
 * Wer die Noten liest. Von selbst liest Leggio exportierte PDFs selbst. Sonst nimmt es für PDFs ohne lesbare Notenzeichen,
 * also Scans, homr; bei den übrigen berichtigt es die Lesung von Audiveris nach der PDF. Fehlt der eine Leser, liest der andere.
 * @param {{alone?:boolean}} [options]  alone: false, wenn nur ein Leseprogramm infrage kommt
 * @returns {'pdf'|'homr'|'audiveris'|null}
 */
function reader({ alone = true } = {}) {
  const chosen = $('#selReader').value;
  if (alone && (!chosen || chosen === 'pdf') && readsAlone()) return 'pdf';
  const want = ['homr', 'audiveris'].includes(chosen) ? chosen : S.pages.length && !hasPrintedNotes() && $('#selStyle').value !== 'jazz' ? 'homr' : 'audiveris';
  return hasReader(want) ? want : hasReader('audiveris') ? 'audiveris' : hasReader('homr') ? 'homr' : null;
}

/** Beschriftung und Wirkung der Haupttaste. Welche dran ist, entscheidet mainAction. */
const MAIN = {
  openPdf: () => [tr('PDF öffnen …'), pickPdf],
  takePiece: () => [picker.taken() ? tr('Geholtes Stück öffnen') : tr('Dieses Stück einlesen'), takePiece, tr('Leggio legt das Stück als eigene PDF an. Die große PDF bleibt, wie sie ist.'), !picker.ready()],
  toRecognize: () => [tr('Weiter: Erkennen'), () => goStep(2)],
  recognize: () => [tr('Noten erkennen'), recognize, omrTitle(), !reader()],
  transcribe: () => [tr('Von Claude abschreiben lassen'), transcribe, tr('Claude liest jedes System als Bild. Vorher siehst du, was es ungefähr kostet.'), !S.status?.claude.sdk],
  toCheck: () => [tr('Weiter: Prüfen'), () => goStep(3)],
  printFix: (n) => [n === 1 ? tr('1 Takt nach der PDF korrigieren') : tr`${n} Takte nach der PDF korrigieren`, acceptPrint, tr('Noten, Notenwerte, Vorzeichen, Haltebögen und 8va stehen als Zeichen in der PDF. Alle eindeutigen Abweichungen auf einmal übernehmen, ohne KI. Strg+Z nimmt es zurück.')],
  overview: (n) => [tr`Alle ${n} Vorschläge ansehen`, openOverview],
  nextIssue: () => [tr('Nächste Stelle'), nextIssue, tr('Zur nächsten offenen Stelle springen'), false, 'N'],
  toApply: () => [tr('Weiter: Übernehmen'), () => goStep(4)],
  finish: () => [tr('In Leggio öffnen'), finish, tr('Speichern und in Leggio öffnen')],
};
let runMain = null, mainKey = '';

function renderSteps() {
  const st = stand(), bars = printBars(), proposals = openProposals().length;
  const side = S.side || (S.step === 3 ? 'issues' : st.picking ? 'pieces' : '');
  document.body.dataset.side = side;
  for (const b of $$('[data-open]')) b.setAttribute('aria-expanded', b.dataset.open === side);
  const note = { 1: st.pdf ? (S.pages.length === 1 ? tr('1 Seite') : tr`${S.pages.length} Seiten`) : '', 3: st.score && st.open ? tr`${st.open} offen` : '' };
  for (const b of $$('.go')) {
    const n = +b.dataset.step;
    b.disabled = !reachable(n, st);
    b.dataset.done = finished(n, st) ? '1' : '';
    if (n === S.step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    b.setAttribute('aria-label', tr`Schritt ${n}: ${tr(STEP_NAME[n])}`);
    b.querySelector('small').textContent = note[n] || '';
  }
  // Haupttaste
  const act = mainAction({ ...st, handwriting: $('#selStyle').value === 'jazz' && !readsAlone(), printBars: bars, proposals });
  const [text, run, title = '', off = false, key = ''] = MAIN[act](act === 'printFix' ? bars : proposals);
  runMain = run; mainKey = act;
  $('#mainText').textContent = text; $('#mainKbd').textContent = key;
  $('#btnMain').title = title;
  $('#btnMain').disabled = S.busy || off;
  // Was die Haupttaste gerade nicht anbietet, steht als stille Taste im Schritt
  $('#btnPdf').hidden = !st.pdf && !st.picking;
  $('#pdfSay').hidden = st.pdf || st.picking;
  const from = S.pdf?.origin; // aus einer großen PDF geholt: zurück zu ihr, falls Leggio sie noch erreicht
  $('#btnPiece').hidden = !st.pdf || (from ? picker.band?.hash !== from.hash && !from.libPath : S.pages.length < 2 && S.starts.length < 2);
  $('#btnPiece').textContent = from ? tr`Noch ein Stück aus „${stem(from.name)}“ holen` : tr('Nur ein Stück daraus einlesen …');
  $('#many').hidden = st.score || S.recognizing || !!from || S.starts.length < 2;
  $('#manySay').textContent = tr`In dieser PDF stehen vermutlich ${S.starts.length} Stücke.`;
  $('#btnOmr').hidden = act === 'recognize';
  $('#btnOmr').textContent = st.score ? tr('Neu erkennen') : reader() === 'homr' ? tr('Trotzdem mit homr erkennen') : tr('Trotzdem mit Audiveris erkennen');
  $('#btnTranscribe').hidden = act === 'transcribe';
  $('#yourLook').hidden = act !== 'recognize' || S.recognizing || !lookHelps();
  $('#askScan').hidden = !claudeReady();
  $('#srcSay').textContent = st.score && S.status && !reader() ? tr('Audiveris nicht gefunden (siehe Einstellungen)') : st.score || S.recognizing || (act === 'recognize' && !isNew('recognize')) ? '' : act === 'transcribe' ? tr('An Handschrift scheitert Audiveris oft. Claude liest jedes System als Bild, das kostet je Seite einige Cent.') : reader() === 'pdf' ? tr('Die Noten stehen lesbar in dieser PDF. Leggio liest sie direkt daraus, meist in wenigen Sekunden.') : reader() === 'homr' ? tr('homr liest die Noten auf diesem Rechner. Das kostet nichts und dauert je Seite etwa eine halbe Minute.') : tr('Audiveris liest die Noten auf diesem Rechner. Das kostet nichts und dauert je Seite 10 bis 60 Sekunden.');
  $('#btnOverview').hidden = !proposals || act === 'overview';
  $('#btnOverview').textContent = proposals === 1 ? tr('Vorschlag in der Übersicht') : tr`Alle ${proposals} Vorschläge ansehen`;
  // Prüfen: wie viel noch offen ist und was jetzt hilft
  $('#todoNum').textContent = st.open;
  $('#todoText').textContent = st.open === 1 ? tr('Stelle offen') : tr('Stellen offen');
  const auto = new Set(S.corrections.filter((c) => c.how === 'von selbst').map((c) => c.measureIndex)).size;
  const byItself = !auto ? '' : `${auto === 1 ? tr('1 Takt ist schon nach der PDF berichtigt, ohne KI.') : tr`${auto} Takte sind schon nach der PDF berichtigt, ohne KI.`} `;
  const teach = (text) => (isNew(act) ? text : ''); // was Leggio getan hat, steht immer da, die Anleitung nur beim ersten Mal
  $('#todoSay').textContent = {
    printFix: teach(tr('Am besten zuerst: Leggio liest diese Takte direkt aus der PDF. Kostenlos, ohne KI. Was du von Hand geändert hast, bleibt.')),
    overview: teach(tr('Claude hat Korrekturen vorgeschlagen. Geändert wird erst, was du bestätigst.')),
    nextIssue: byItself + teach(tr('Geh sie einzeln durch. Rechts steht, was auffällt, im Blatt ist der Takt umrandet.')),
    toApply: byItself + tr('Nichts mehr offen. Du kannst übernehmen.'),
  }[act] || '';
  $('#todoSay').hidden = !$('#todoSay').textContent;
  for (const p of $$('[data-once]')) p.hidden = !isNew(`side.${p.dataset.once}`);
  // Übernehmen: offene Stellen halten niemanden auf, sollen aber nicht untergehen
  $('#stillOpen').hidden = !st.open;
  $('#stillOpen').innerHTML = `${st.open === 1 ? tr('1 Stelle ist noch offen.') : tr`${st.open} Stellen sind noch offen.`} <a href="#" data-go="3">${tr('Zurück zum Prüfen')}</a>`;
}

$('#btnMain').onclick = () => { learned(mainKey); runMain?.(); };
$$('.go').forEach((b) => (b.onclick = () => goStep(+b.dataset.step)));
$$('[data-open]').forEach((b) => (b.onclick = () => openSide(b.dataset.open)));
$$('[data-shut]').forEach((b) => (b.onclick = () => openSide('')));
$('#stillOpen').addEventListener('click', (e) => { if (e.target.closest('[data-go]')) { e.preventDefault(); goStep(3); } });

// ---------------------------------------------------------------------------------------------
// Laufanzeige: Was gerade läuft, steht groß oben in der Leiste. Die Uhr zählt selbst, sie hängt nicht an der Antwort vom Server.

let runTimer = null, runSince = 0;
function startRun(step, what) {
  document.body.dataset.run = step;
  $('#run').hidden = false;
  $('#runWhat').textContent = what;
  runPart('', 0, 1);
  runSince = performance.now();
  clearInterval(runTimer);
  const tick = () => { const s = Math.floor((performance.now() - runSince) / 1000); $('#runClock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  tick(); runTimer = setInterval(tick, 250);
  $('.p-body').scrollTop = 0;
}
/** Wie weit: Text, fertiger Anteil und der Anteil, der gerade in Arbeit ist (0 bis 1). */
function runPart(text, done, now = 0) {
  $('#runPart').textContent = text;
  $('#runDone').style.width = `${100 * done}%`;
  $('#runNow').style.width = `${100 * Math.min(now, 1 - done)}%`;
}
function endRun() {
  clearInterval(runTimer);
  $('#run').hidden = true;
  delete document.body.dataset.run;
}

function stem(name) { return String(name || tr('Noten')).replace(/\.[^.]+$/, ''); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function euro(usd) { return usd < 0.01 ? '< 1 ct' : usd < 1 ? `≈ ${Math.round(usd * 100)} ct` : `≈ ${usd.toFixed(2)} $`; }

// ---------------------------------------------------------------------------------------------
// Status & Einstellungen

/** Der Server ist weg: sagen, was zu tun ist, und nachfragen, bis er wieder da ist. */
let serverTimer = 0;
function serverLost(why = '') {
  clearTimeout(serverTimer);
  serverTimer = setTimeout(refreshStatus, 3000);
  if (!$('#serverMissing').hidden) return; // steht schon da
  S.status = null;
  for (const p of [$('#pillAudiveris'), $('#pillHomr'), $('#pillClaude')]) { p.className = 'pill off'; p.textContent = tr('Server fehlt'); p.title = why; }
  $('#serverMissing').hidden = false;
  fillSelects();
  updateButtons();
}
window.addEventListener('focus', () => { if (!$('#serverMissing').hidden) refreshStatus(); });

async function refreshStatus() {
  try {
    S.status = await api('/api/status');
  } catch (e) {
    serverLost(said(e));
    return;
  }
  clearTimeout(serverTimer);
  const st = S.status;
  $('#serverMissing').hidden = true;
  $('#pillAudiveris').className = 'pill ' + (st.audiveris.found ? 'on' : 'off');
  $('#pillAudiveris').textContent = st.audiveris.found ? tr('Audiveris bereit') : tr('Audiveris fehlt');
  $('#pillAudiveris').title = st.audiveris.path || tr('Nicht gefunden – Pfad in den Einstellungen eintragen');
  $('#pillHomr').className = 'pill ' + (st.homr?.found ? 'on' : 'off');
  $('#pillHomr').textContent = st.homr?.found ? tr('homr bereit') : tr('homr fehlt');
  $('#homrHint').hidden = !!st.homr?.found;
  $('#readerField').hidden = !(st.homr?.found || st.audiveris.found);
  $('#pillClaude').className = 'pill ' + (st.claude.configured && st.claude.sdk ? 'on' : 'off');
  $('#pillClaude').textContent = !st.claude.sdk ? tr('Claude: npm install fehlt') : st.claude.configured ? tr('Claude bereit') : tr('Claude: Schlüssel fehlt');
  $('#pillClaude').title = st.claude.source ? tr`Zugang über ${said(st.claude.source)}` : tr('API-Schlüssel in den Einstellungen eintragen');
  $('#claudeMissing').hidden = st.claude.sdk && st.claude.configured;
  $('#claudeWhy').textContent = $('#pillClaude').textContent + '.';
  $('#audiverisHint').textContent = st.audiveris.found ? tr`Gefunden: ${st.audiveris.path}` : tr('Nicht gefunden. Audiveris 5.x installieren (github.com/Audiveris/audiveris/releases) oder den Pfad zur Audiveris.exe eintragen.');
  fillSelects();
  updateButtons();
}

function fillSelects() {
  const styles = S.status?.styles || { engraved: 'Sauberer Druck', scan: 'Scan oder Kopie', jazz: 'Handschrift, Real Book' };
  const models = S.status?.models || { [DEFAULT_MODEL]: 'Sonnet 5.6' };
  const ss = $('#selStyle'), sm = $('#selModel');
  const keepS = ss.value || localStorage.getItem('leggio.ws.style') || 'engraved';
  const keepM = sm.value || localStorage.getItem('leggio.ws.model') || S.status?.claude.model || DEFAULT_MODEL;
  ss.innerHTML = Object.entries(styles).map(([k, v]) => `<option value="${esc(k)}">${esc(said(v))}</option>`).join('');
  sm.innerHTML = Object.entries(models).map(([k, v]) => `<option value="${esc(k)}">${esc(said(v))}</option>`).join('');
  ss.value = Object.hasOwn(styles, keepS) ? keepS : 'engraved';
  sm.value = Object.hasOwn(models, keepM) ? keepM : DEFAULT_MODEL;
  const sf = $('#selFixModel');
  const keepF = sf.value || localStorage.getItem('leggio.ws.fixModel') || S.status?.claude.correctModel || DEFAULT_FIX_MODEL;
  sf.innerHTML = sm.innerHTML;
  sf.value = Object.hasOwn(models, keepF) ? keepF : DEFAULT_FIX_MODEL;
  const se = $('#selEffort'), efforts = S.status?.efforts || { medium: 'mittel (Standard)' };
  const keepE = se.value || localStorage.getItem('leggio.ws.effort') || 'medium';
  se.innerHTML = Object.entries(efforts).map(([k, v]) => `<option value="${esc(k)}">${esc(said(v))}</option>`).join('');
  se.value = Object.hasOwn(efforts, keepE) ? keepE : 'medium';
  $('#chkAutoFix').checked = localStorage.getItem('leggio.ws.autoFix') !== '0';
  const sp = $('#selPrescanModel');
  const keepP = sp.value || localStorage.getItem('leggio.ws.prescanModel') || S.status?.claude.prescanModel || 'claude-haiku-5-5';
  sp.innerHTML = Object.entries(models).map(([k, v]) => `<option value="${esc(k)}">${esc(said(v))}</option>`).join('');
  sp.value = Object.hasOwn(models, keepP) ? keepP : Object.keys(models)[0];
  $('#chkAutoPrescan').checked = localStorage.getItem('leggio.ws.autoPrescan') !== '0';
  renderSwitches();
}

$('#selStyle').addEventListener('change', (e) => { localStorage.setItem('leggio.ws.style', e.target.value); renderSwitches(); updateButtons(); });
$('#selReader').addEventListener('change', () => { renderSwitches(); updateButtons(); });
$('#selModel').addEventListener('change', (e) => localStorage.setItem('leggio.ws.model', e.target.value));
$('#selFixModel').addEventListener('change', (e) => localStorage.setItem('leggio.ws.fixModel', e.target.value));
$('#selEffort').addEventListener('change', (e) => localStorage.setItem('leggio.ws.effort', e.target.value));
$('#chkAutoFix').addEventListener('change', (e) => localStorage.setItem('leggio.ws.autoFix', e.target.checked ? '1' : '0'));
$('#selPrescanModel').addEventListener('change', (e) => localStorage.setItem('leggio.ws.prescanModel', e.target.value));
$('#chkTeach').checked = stored('leggio.ws.teach', false);
$('#chkTeach').addEventListener('change', (e) => { localStorage.setItem('leggio.ws.teach', JSON.stringify(e.target.checked)); renderSteps(); });
$('#chkAutoPrescan').addEventListener('change', (e) => { localStorage.setItem('leggio.ws.autoPrescan', e.target.checked ? '1' : '0'); renderSteps(); });
$('#claudeSetup').onclick = (e) => { e.preventDefault(); $('#btnSettings').click(); };
$('#btnSettings').onclick = () => {
  $('#inpAudiveris').value = S.status?.audiveris.configured || '';
  $('#btnClearKey').hidden = S.status?.claude.source !== 'Einstellungen';
  $('#dlgSettings').hidden = false; $('#inpKey').focus();
};
$('#btnClearKey').onclick = async () => {
  try {
    await api('/api/config', { method: 'POST', json: { clearApiKey: true } });
    toast(tr('Gespeicherter API-Schlüssel entfernt.'));
    $('#dlgSettings').hidden = true;
    refreshStatus();
  } catch (e) { toast(said(e), { error: true }); }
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
    toast(tr('Gespeichert.'));
    refreshStatus();
  } catch (e) { toast(said(e), { error: true }); }
};

/** Arbeit beendet: Die Prüfliste wurde womöglich währenddessen gezeichnet, dann fehlen ihre Sammelknöpfe und „Übernehmen“ ist gesperrt. */
function idle() {
  S.busy = false;
  renderIssues(); updateButtons();
}

function updateButtons() {
  const hasPdf = !!S.pages.length;
  const hasXml = !!S.extracted;
  const busy = S.busy;
  const jazz = $('#selStyle').value === 'jazz'; // Handschrift: die KI-Abschrift ist der empfohlene Weg
  $('#btnPdf').disabled = busy;
  $('#btnOmr').disabled = !hasPdf || busy || !reader();
  $('#omrMissing').hidden = hasXml || jazz || !S.status || !!reader();
  $('#btnOmr').title = omrTitle();
  $('#btnLoadXml').disabled = !hasPdf || busy;
  const claudeOk = !!(S.status?.claude.sdk);
  $('#btnTranscribe').disabled = !hasPdf || busy || !claudeOk;
  $('#btnPrescan').disabled = !hasPdf || busy || !claudeOk || S.prescan.state === 'running';
  $('#btnCheckPage').disabled = !hasXml || busy || !claudeOk;
  $('#btnCheckAll').disabled = !hasXml || busy || !claudeOk;
  $('#btnFixAll').disabled = !hasXml || busy || !claudeOk || !fixableMeasures().length;
  for (const id of ['#btnDownload', '#btnReport']) $(id).disabled = !hasXml || busy;
  renderSteps();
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

/** Stehen die Noten als Zeichen in der PDF? Dann liest Leggio sie selbst, und der Vorabscan ist überflüssig. */
const hasPrintedNotes = () => S.pages.some((p) => p.glyphs?.some((g) => g.type === 'head'));

/**
 * Vorschläge des Vorabscans. Kleine Köpfe und Balken gelten nicht, wenn die PDF die Noten hergibt: Audiveris hält damit
 * auch Taktart-Ziffern für Vorschlagsnoten und verliert Schlüssel und Takte.
 */
function suggestedSwitches() {
  if (!S.prescan.suggested || !hasPrintedNotes()) return S.prescan.suggested;
  const { smallHeads, smallBeams, ...rest } = S.prescan.suggested;
  return rest;
}

function currentSwitches() {
  const eff = effectiveSwitches(S.status?.switches, suggestedSwitches(), S.prescan.overrides);
  return Object.fromEntries(Object.entries(eff).map(([k, v]) => [k, v.value]));
}

let scanFold = '';
function renderSwitches() {
  const catalog = S.status?.switches;
  const list = $('#swList');
  if (!catalog) { list.innerHTML = `<li class="hint">${tr('Schalterliste kommt vom Leggio-Server (start.bat).')}</li>`; $('#swSum').textContent = ''; return; }
  const suggested = suggestedSwitches();
  const eff = effectiveSwitches(catalog, suggested, S.prescan.overrides);
  const reasons = S.prescan.result?.reasons || {};
  const item = ([k, c]) => {
    const e = eff[k];
    const tag = e.source === 'hand' ? tr('von Hand') : e.source === 'claude' ? 'Claude' : (c.audiveris ? tr('Standard an') : tr('Standard aus'));
    const why = e.source === 'hand' ? (!suggested || !Object.hasOwn(suggested, k) ? '' : suggested[k] ? tr('Claude-Vorschlag: an') : tr('Claude-Vorschlag: aus')) : suggested && !Object.hasOwn(suggested, k) ? '' : said(reasons[k]);
    return `<li data-source="${e.source}"><label><input type="checkbox" data-sw="${esc(k)}"${e.value ? ' checked' : ''}> ${esc(said(c.label))} <span class="tag">${esc(tag)}</span></label>${why ? `<span class="why">${esc(why)}</span>` : ''}</li>`;
  };
  // Für Klaviernoten Wichtiges oben; Tabulatur, Schlagzeug usw. nur, wenn abweichend, sonst unter „Weitere“
  const main = Object.entries(catalog).filter(([k]) => SW_MAIN.includes(k) || eff[k].source !== 'standard');
  const more = Object.entries(catalog).filter(([k]) => !SW_MAIN.includes(k) && eff[k].source === 'standard');
  const wasOpen = list.querySelector('details')?.open;
  list.innerHTML = main.map(item).join('') + (more.length ? `<li class="sw-more"><details${wasOpen ? ' open' : ''}><summary>${tr`Weitere (${more.length})`}</summary><ul class="sw-list">${more.map(item).join('')}</ul></details></li>` : '');
  const on = Object.entries(eff).filter(([k, v]) => v.value !== catalog[k].audiveris).map(([k]) => said(catalog[k].label).replace(/ \(.*\)$/, ''));
  for (const box of $$('[data-look]')) box.checked = box.dataset.look.split(' ').every((k) => eff[k]?.value);
  $('#homrSwitches').hidden = !['homr', 'pdf'].includes(reader());
  $('#homrSwitches').textContent = reader() === 'pdf' ? tr('Leggio liest diese PDF selbst. Die Liste unten gilt nur, wenn Audiveris liest.') : tr('homr liest ohne Häkchen. Die Liste unten gilt nur für Audiveris.');
  $('#selReader option[value="pdf"]').disabled = !readsAlone();
  for (const by of ['homr', 'audiveris']) $(`#selReader option[value="${by}"]`).disabled = !hasReader(by);
  $('#swSum').textContent = reader() === 'homr' ? 'homr' : reader() === 'pdf' ? tr('direkt aus der PDF') : on.length ? tr`${on.length} abweichend vom Standard` : tr('Audiveris-Standard');
  $('#swSum').title = on.join(', ');
  $('#btnSwReset').hidden = !Object.keys(S.prescan.overrides).length;
  const st = $('#swStatus');
  const p = S.prescan;
  // Hat Claude schon geschaut, stehen die Vorschläge oben an den Häkchen; dann ist hier nichts mehr zu tun
  if (scanFold !== p.state) { scanFold = p.state; $('#swScan').open = p.state !== 'done'; }
  $('#btnPrescan').textContent = p.result ? tr('Noch einmal schauen lassen') : tr('Claude schauen lassen');
  if (p.state === 'running') st.textContent = $('#swSum').textContent = tr('Claude schaut auf die Seiten …');
  else if (p.state === 'error') st.innerHTML = `<span class="bad">${esc(p.error)}</span>`;
  else if (p.result) {
    const found = Object.entries(p.result.features || {}).filter(([, f]) => f.present).length;
    const result = !found ? tr('nichts Besonderes gefunden') : found === 1 ? tr('1 Merkmal gefunden') : tr`${found} Merkmale gefunden`;
    st.textContent = `${tr`Geprüft mit ${p.result.model || '?'} (${p.result.images} Ausschnitte, ${p.result.cost != null ? euro(p.result.cost) : '?'}): ${result}.`} ${p.result.notes || ''}`.trim();
  } else if (hasPrintedNotes()) st.textContent = tr('Nicht nötig: Die Noten stehen lesbar in der PDF.');
  else st.textContent = S.status?.claude?.sdk ? tr('Noch nicht geprüft.') : tr('Ohne Claude-Zugang gelten die Audiveris-Standardwerte (von Hand änderbar).');
}

/** Häkchen von Hand, rechts in der Liste oder im Kasten „Hier hilft dein Blick“ */
function setSwitches(keys, on) {
  const ov = { ...S.prescan.overrides };
  const fromScan = effectiveSwitches(S.status?.switches, suggestedSwitches(), {});
  for (const k of keys) if (on === fromScan[k].value) delete ov[k]; else ov[k] = on;
  S.prescan.overrides = ov;
  savePrescan();
  renderSwitches();
}
$('#swList').addEventListener('change', (e) => { if (e.target.dataset?.sw) setSwitches([e.target.dataset.sw], e.target.checked); });
$('#yourLook').addEventListener('change', (e) => setSwitches(e.target.dataset.look.split(' '), e.target.checked));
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

const claudeReady = () => !!(S.status?.claude?.sdk && S.status.claude.configured);
const isScan = () => S.pages.some((p) => p.analysis.systems.length) && !hasPrintedNotes();
/** Von selbst schaut Claude vor jedem Lesen mit Audiveris, wenn ein Zugang hinterlegt ist und man es nicht abgeschaltet hat. */
const scansByItself = () => claudeReady() && $('#chkAutoPrescan').checked && S.prescan.state === 'idle' && isScan();
/** Hat Claude nicht geschaut, fragt Schritt 2 den Menschen, was in den Noten vorkommt. homr hat keine Schalter. */
const lookHelps = () => !!S.status?.switches && reader() === 'audiveris' && isScan() && ['idle', 'error'].includes(S.prescan.state) && !scansByItself();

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
  } catch (e) {
    if (stale()) return;
    S.prescan.state = 'error'; S.prescan.error = tr`Vorabscan fehlgeschlagen: ${said(e)}`;
  } finally {
    if (!stale()) { renderSwitches(); updateButtons(); }
  }
}
$('#btnPrescan').onclick = () => runPrescan();
$('#btnAskScan').onclick = async () => { await runPrescan(); if (S.prescan.state === 'error') toast(S.prescan.error, { error: true }); };

// ---------------------------------------------------------------------------------------------
// PDF laden und analysieren

const PICK_FROM = 13; // so lange PDFs sind meist ein Band: erst fragen, welches Stück

/**
 * @param {File} file
 * @param {{whole?:boolean, libPath?:string, fromBand?:boolean}} [o]  whole: nicht nach dem Stück fragen; libPath: Pfad im
 *   Noten-Ordner; fromBand: Stück aus der offenen großen PDF, sie bleibt für das nächste Stück bereit
 */
async function openPdf(file, { whole = false, libPath, fromBand = false } = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50)) { toast(tr('Das ist keine PDF-Datei.'), { error: true }); return; }
  await saving; // eine eben bestätigte Korrektur erst fertig speichern
  resetScore();
  S.busy = true; updateButtons();
  try {
    const doc = await openPdfDocument(bytes, { fontExtraProperties: true }); // Schriftnamen für die Notenzeichen
    const hash = await hashBytes(bytes), saved = await getEntry(hash);
    if (!fromBand) picker.close();
    if (!whole && !saved?.xml && doc.numPages >= PICK_FROM) {
      doc.loadingTask.destroy();
      await pickFrom({ name: file.name, hash, bytes, libPath });
      return;
    }
    S.pdf = { name: file.name, hash, bytes, doc, libPath, origin: saved?.origin };
    S.prescan = { state: 'idle', result: null, suggested: null, overrides: {}, error: '' }; // Schalter der vorigen PDF nicht stehen lassen
    S.pages = []; S.starts = []; S.boxesByHand = false; $('#selReader').value = ''; // die Wahl gilt für ein Stück
    renderSwitches();
    S.tempoText = '';
    $('#wsFile').textContent = stem(file.name); $('#wsFile').title = file.name;
    goStep(1); $('#pdfSay').hidden = true;
    document.body.dataset.stage = 'pdf';
    const meta = $('#pdfMeta');
    meta.innerHTML = '<div class="progress"><i></i></div>';
    // Von Hand gerichtete Kästen zählen die Takte so, wie sie damals gefunden wurden
    const boxesByHand = !!(saved?.review?.boxEdits?.ignore?.length || saved?.review?.boxEdits?.merge?.length) && !saved.review.boxEdits.print;
    for (let p = 1; p <= doc.numPages; p++) {
      await ASIDE?.free();
      const page = await doc.getPage(p);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = ANALYSIS_WIDTH / vp1.width;
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      await page.render({ canvas, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
      const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const lum = toGray(id.data, canvas.width, canvas.height), color = pageColor(id.data, canvas.width, canvas.height, lum);
      // Farbige Eintragungen sehen für Leser und Pixelprüfung wie Noten aus: Gelesen wird ohne sie, gezeigt mit ihnen
      const gray = { data: color ? withoutColor(id.data, lum) : lum, width: canvas.width, height: canvas.height };
      let glyphs = [];
      try { glyphs = await readPageGlyphs(page, vp, (await loadPdfjs()).OPS); } catch (e) { console.warn('Notenzeichen aus der PDF:', e); }
      // Notenzeilen und Taktstriche stehen in exportierten PDFs als Linien; das Seitenbild sieht nur nach, wo sie fehlen
      const drawn = boxesByHand ? null : pageFromPrint(glyphs, canvas.width, canvas.height);
      if (drawn) barsFromPrint(drawn, glyphs);
      const lined = !!drawn?.systems.length && drawn.systems.every((sys) => sys.exact), analysis = lined ? drawn : analyzePage(gray);
      const texts = await pageTexts(page, vp);
      if (!S.tempoText && analysis.systems.length) S.tempoText = texts.map((t) => t.text + (t.eol ? '\n' : '')).join('') || ' ';
      // Nur Graubild (1 Byte/Pixel) und Farbanteile (halbes Byte, null ohne Farbe) behalten; gezeichnet wird bei Bedarf daraus.
      if (!boxesByHand && !lined) barsFromPrint(analysis, glyphs);
      S.pages.push({ num: p, width: canvas.width, height: canvas.height, gray, color, analysis, glyphs, texts });
      canvas.width = canvas.height = 0;
      page.cleanup();
      meta.querySelector('i').style.width = `${(100 * p) / doc.numPages}%`;
      if (p === 1) showPage(1);
    }
    if (!boxesByHand) dropPictures(S.pages.map((p) => p.analysis), S.pages.map((p) => p.glyphs));
    S.starts = suggestStarts(S.pages.map((p) => describePage(p.gray, p.analysis, p.texts)));
    doc.loadingTask.destroy(); // alles Nötige steckt jetzt in S.pages
    const sys = S.pages.reduce((a, p) => a + p.analysis.systems.length, 0);
    const meas = S.pages.reduce((a, p) => a + p.analysis.systems.reduce((b, s) => b + s.measures.length, 0), 0);
    meta.innerHTML = tr`<b>${S.pages.length}</b> Seiten, <b>${sys}</b> Systeme, <b>${meas}</b> Taktkästen gefunden.` + (sys === 0 ? `<br><span class="bad">${tr('Keine Notenlinien gefunden – ist das ein Notenblatt? Sehr schiefe Scans erst begradigen.')}</span>` : '');
    goStep(2);
    showPage(1);
    // Erkennungs-Schalter: gespeicherten Stand nehmen, sonst beim Scan Claude vorab schauen lassen. homr braucht keine
    if (!loadPrescan() && scansByItself() && reader() !== 'homr') runPrescan({ auto: true });
    renderSwitches();
    // Gibt es schon einen geprüften Stand zu genau dieser PDF?
    if (saved?.xml) {
      S.reviewed = new Set(saved.review?.reviewed || []);
      S.edited = new Set(saved.review?.edited || []);
      S.boxEdits = { ignore: new Set(saved.review?.boxEdits?.ignore || []), merge: new Set(saved.review?.boxEdits?.merge || []) };
      S.boxesByHand = boxesByHand;
      S.claudeIssues = saved.review?.claudeIssues || [];
      S.skeletonConfirmed = saved.review?.skeleton || null;
      S.kiReviewed = new Set(saved.review?.kiReviewed || []);
      S.proposals = new Map(saved.review?.proposals || []);
      S.corrections = saved.review?.corrections || [];
      for (const [k, v] of saved.review?.issueState || []) S.issueState.set(k, v);
      S.savedXml = saved.xml;
      S.autoOff = !!saved.review?.autoOff; S.orderTaken = !!saved.review?.orderTaken; S.scanDone = !!saved.review?.scanDone;
      if (!setXml(saved.xml, saved.source || 'gespeichert', saved.sourceName || '', { keepReview: true })) toast(tr`Gespeicherter Stand vom ${new Date(saved.updated).toLocaleString(locale())} geladen.`, { ms: 5000 });
      await fixScan((done) => { $('#srcMeta').textContent = tr`Leggio prüft den Rhythmus am Bild, ${Math.round(100 * done)} %`; });
      $('#srcMeta').innerHTML = sourceLine();
    }
  } catch (e) {
    console.error(e);
    toast(tr`PDF konnte nicht geladen werden: ${said(e)}`, { error: true });
  } finally {
    idle();
  }
}

// Ein Stück aus einer großen PDF

const picker = createPicker({ onChange: () => { if (picking()) renderSteps(); } });

/** Große PDF zeigen und fragen, welches Stück daraus. `band`: { name, hash, bytes, libPath? } */
async function pickFrom(band) {
  S.pdf = null; S.pages = []; S.starts = [];
  $('#wsFile').textContent = stem(band.name); $('#wsFile').title = band.name;
  $('#pdfMeta').innerHTML = '';
  document.body.dataset.stage = 'pick';
  goStep(1);
  await picker.open(band);
  picker.setTaken(await listEntries());
}

/** Das gewählte Stück als eigene PDF ablegen (Noten-Ordner und Browser) und öffnen. */
async function takePiece() {
  if (S.busy || !picker.ready()) return;
  S.busy = true; updateButtons();
  let file, libPath;
  try {
    const old = picker.taken(), entry = old && await getEntry(old.hash);
    if (entry?.pdf && (!entry.libPath || await fetchLibraryFile(entry.libPath).catch(() => null))) {
      file = new File([entry.pdf], entry.name); libPath = entry.libPath;
    } else {
      const { band } = picker, { bytes, origin } = await picker.cut();
      let name = `${picker.title()}.pdf`;
      try {
        libPath = await saveNewFile((band.libPath || band.name).replace(/\.[^./]+$/, ''), name, bytes);
        name = libPath.split('/').pop();
        toast(tr`Als „${libPath}“ im Noten-Ordner abgelegt.`, { ms: 5000 });
      } catch (e) { toast(tr`Nur im Browser gespeichert, nicht im Noten-Ordner: ${said(e)}`, { error: true, ms: 7000 }); }
      const hash = await hashBytes(bytes);
      file = new File([bytes], name);
      await putEntry({ hash, name, pdf: new Blob([bytes], { type: 'application/pdf' }), libPath, origin });
      rememberRecent({ name, hash, libPath, kind: 'pdf' });
    }
  } catch (e) {
    console.error(e);
    toast(tr`Das Stück ließ sich nicht herausholen: ${said(e)}`, { error: true, ms: 7000 });
    return;
  } finally { idle(); }
  await openPdf(file, { whole: true, libPath, fromBand: true });
}

$('#btnWhole').onclick = () => { const { band } = picker; if (band && !S.busy) openPdf(new File([band.bytes], band.name), { whole: true, libPath: band.libPath }); };
$('#btnPiece').onclick = $('#btnMany').onclick = async () => {
  if (S.busy || !S.pdf) return;
  await saving;
  const { origin, name, hash, bytes, libPath } = S.pdf;
  try {
    let band = { name, hash, bytes, libPath };
    if (origin && picker.band?.hash === origin.hash) band = picker.band;
    else if (origin) { const b = new Uint8Array(await (await fetchLibraryFile(origin.libPath)).arrayBuffer()); band = { name: origin.name, libPath: origin.libPath, hash: await hashBytes(b), bytes: b }; }
    resetScore();
    await pickFrom(band);
  } catch (e) { toast(tr`PDF konnte nicht geladen werden: ${said(e)}`, { error: true }); }
};

// ---------------------------------------------------------------------------------------------

function resetScore() {
  S.xmlText = null; S.extracted = null; S.assignment = null; S.placed = [];
  S.print = null; S.heads = null; S.reads = []; S.readDiff = []; S.rhythm = null; S.skeleton = null; S.skeletonConfirmed = null; S.skeletonError = ''; S.score = null; S.kiReviewed = new Set();
  S.proposals = new Map(); S.fixNotes = new Map(); S.corrections = []; S.fixFailed = 0; evalCache.clear();
  S.issues = []; S.claudeIssues = []; S.issueState = new Map(); S.edited = new Set(); S.reviewed = new Set();
  S.boxEdits = { ignore: new Set(), merge: new Set() }; S.undo = []; S.selected = null; S.selIssue = null;
  S.usage = { in: 0, out: 0, cost: 0 };
  for (const id of ['#srcMeta', '#alignMeta', '#checkMeta', '#fixMeta', '#saveMeta', '#skeleton']) $(id).innerHTML = '';
  delete $('#skeleton').dataset.html;
  $('#btnLog').hidden = true; $('#orderAsk').innerHTML = ''; delete $('#orderAsk').dataset.html;
  S.savedXml = null; S.zoomed = false; S.zoom = 1;
  renderIssues();
}

// ---------------------------------------------------------------------------------------------
// Noten beschaffen

function pickPdf() {
  if (S.busy) { toast(tr('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.')); return; }
  $('#filePdf').value = ''; $('#filePdf').click();
}
$('#btnPdf').onclick = $('#dropzone').onclick = pickPdf;
$('#filePdf').onchange = (e) => e.target.files[0] && openPdf(e.target.files[0]);
$('#btnLoadXml').onclick = () => { if (!mayReplace()) return; $('#fileXml').value = ''; $('#fileXml').click(); };
$('#fileXml').onchange = (e) => e.target.files[0] && openScoreFile(e.target.files[0]);

async function openScoreFile(file) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text, source;
    if (isMidi(bytes)) { text = midiToMusicXML(bytes, { title: stem(file.name) }); source = 'midi'; }
    else if (/\.capx$/i.test(file.name) && bytes[0] === 0x50) { text = await capxToMusicXML(bytes); source = 'datei'; }
    else if (bytes[0] === 0x50 && bytes[1] === 0x4b) { text = await extractMxl(bytes); source = 'datei'; }
    else { text = new TextDecoder().decode(bytes); source = 'datei'; }
    setXml(text, source, file.name);
    if (source === 'midi') toast(tr('MIDI umgewandelt (quantisiert). Rhythmen und Schreibweise sind geschätzt – die Tonhöhen-Prüfung ist aussagekräftig, die Rhythmen weniger.'), { ms: 7000 });
    warnIfMismatch(source);
  } catch (e) {
    toast(tr`Datei konnte nicht gelesen werden: ${said(e)}`, { error: true });
  }
}

/** Passt die dazugelegte Datei überhaupt zur PDF? Viele Meldungen oder ganz andere Taktzahl → deutlich sagen. */
function warnIfMismatch(source) {
  const M = S.extracted?.measures?.length || 0;
  const boxes = S.pages.reduce((a, p) => a + p.analysis.systems.reduce((b, s) => b + s.measures.length, 0), 0);
  const flagged = new Set(S.issues.filter((i) => i.measureIndex != null).map((i) => i.measureIndex)).size;
  const what = source === 'midi' ? tr('Diese MIDI') : tr('Diese Datei');
  if (M && boxes && Math.abs(M - boxes) > Math.max(3, 0.15 * boxes)) {
    toast(tr`${what} hat ${M} Takte, in der PDF wurden ${boxes} Taktkästen gefunden. Vermutlich eine andere Fassung (z. B. Wiederholungen ausgeschrieben). Besser „Neu erkennen“ nutzen.`, { error: true, ms: 12000 });
  } else if (M && !S.print && flagged > 0.4 * M) { // mit Notenzeichen aus der PDF ist die Zuordnung geprüft
    toast(tr`${what} passt in ${flagged} von ${M} Takten nicht zur PDF. Vermutlich eine andere Ausgabe – besser „Neu erkennen“ nutzen.`, { error: true, ms: 12000 });
  }
}

/** Seitenbilder für homr: je Seite 4 Byte Länge, dann das PNG. Gelesen wird dasselbe Graubild, das Leggio auswertet. */
async function pageImages() {
  const parts = [];
  for (const pg of S.pages) {
    const png = await new Promise((done) => pageCanvas(pg).toBlob(done, 'image/png'));
    if (!png) throw new Error(tr`Seite ${pg.num} lässt sich nicht als Bild übergeben.`);
    const size = new DataView(new ArrayBuffer(4));
    size.setUint32(0, png.size);
    parts.push(size.buffer, png);
  }
  return new Blob(parts);
}

$('#btnOmr').onclick = recognize;
/**
 * Dem Server den Auftrag geben, die offene PDF zu lesen.
 * @param {'homr'|'audiveris'} by
 * @param {string} [aside]  Kennung, wenn das Stück nebenbei gelesen wird (queue.js)
 * @returns {Promise<string>} Nummer des Auftrags
 */
async function orderReading(by, aside = '') {
  const style = $('#selStyle').value;
  if (by === 'audiveris' && scansByItself()) runPrescan({ auto: true }); // Audiveris erst nach dem Öffnen gewählt
  if (by === 'audiveris' && S.prescan.state === 'running') {
    runPart(tr('Vorher schaut Claude kurz auf die Seiten.'), 0, 1);
    while (S.prescan.state === 'running') await sleep(300);
  }
  const switches = S.status?.switches ? currentSwitches() : null;
  const q = `name=${encodeURIComponent(S.pdf.name)}` + (aside && `&auftrag=${encodeURIComponent(aside)}`);
  const blank = S.pages.filter((p) => !p.analysis.systems.length).map((p) => p.num);
  // Zeilen, in denen homr weniger Takte liest, als hier zu sehen sind, liest der Server einzeln nach (tools/reread.mjs)
  const lines = new Blob([JSON.stringify(S.pages.map((p) => p.analysis.systems.map(({ top, bottom, spacing, measures, staffIdx }) => ({ top, bottom, spacing, measures: measures.length, staves: staffIdx.length }))))]);
  const { job } = by === 'homr'
    ? await api(`/api/homr?${q}&seiten=${S.pages.map((p) => p.num)}&ohne=${blank}&zeilen=${lines.size}`, { method: 'POST', body: new Blob([await pageImages(), lines]) })
    : await api(`/api/omr?${q}&style=${encodeURIComponent(style)}` + (switches ? `&switches=${encodeURIComponent(JSON.stringify(switches))}` : ''), { method: 'POST', body: S.pdf.bytes });
  return job;
}

async function recognize() {
  if (!S.pdf || S.busy || !mayReplace()) return;
  let by = reader();
  if (!by) return;
  S.busy = S.recognizing = true; updateButtons();
  $('#btnLog').hidden = by === 'pdf'; $('#omrLog').textContent = '';
  $('#srcMeta').innerHTML = sourceLine();
  try {
    if (by === 'pdf') {
      startRun(2, tr('Leggio liest die Noten aus der PDF'));
      await sleep(30); // erst zeigen, dann rechnen
      if (takeAlone()) { await fillOpen(); return; }
      by = reader({ alone: false });
      if (!by) throw new Error(tr('Aus dieser PDF lassen sich die Noten nicht direkt lesen, und es ist kein Leseprogramm eingerichtet (siehe Einstellungen).'));
      $('#btnLog').hidden = false;
    }
    let first = null;
    try { first = await readWith(by); } catch (e) {
      // Scheitert Audiveris an der PDF, liest homr; wer selbst abgebrochen hat, will das nicht
      if (e.cancelled || e.offline || e.status || !secondReader(by)) throw e;
      console.warn('Audiveris:', e);
    }
    if (first) { takeReading(first); await fixReading(); }
    if (secondReader(by) && (!first || isWeak(rating()))) await readAgain(first);
  } catch (e) {
    showSourceError(e);
    toast(said(e), { error: true, ms: 7000 });
  } finally {
    S.recognizing = false; endRun(); idle();
  }
}

/** Nur aus der PDF lesen. false: So sicher stehen die Takte dort nicht. */
function takeAlone() {
  let r = null;
  try { r = readAlone(S.pages.map((p) => p.analysis), glyphs(), { texts: S.pages.map((p) => p.texts) }); } catch (e) { console.warn('Noten aus der PDF:', e); }
  if (!r) return false;
  takeReading({ text: r.xml, by: 'pdf', name: '' });
  return S.source === 'pdf';
}
/** Takte, die sich aus der PDF nicht lesen ließen. */
const openBars = () => S.extracted.measures.map((_, mi) => mi).filter((mi) => !S.readDiff[mi] && S.placed[mi]?.box);
/**
 * Welches Leseprogramm liest mit, wenn die PDF Takte offen lässt? Keines für einen einzigen von vielen Hundert: Das dauerte Minuten. homr nach Audiveris nur, wenn es danach immer noch schlecht
 * aussieht; und niemand, wenn der Leser von Hand gewählt ist.
 * @param {string} [after]  hat schon mitgelesen
 */
function helper(after = '') {
  if ($('#selReader').value) return null;
  if (after) return after === 'audiveris' && hasReader('homr') && isWeak(rating()) ? 'homr' : null;
  return S.source === 'pdf' && (openBars().length > 0.005 * S.extracted.measures.length || !S.print) ? reader({ alone: false }) : null;
}

/** Lässt die PDF Takte offen, liest auch ein Leseprogramm, und diese Takte kommen von dort. Sie bleiben in der Prüfliste. */
async function fillOpen() {
  for (let by = helper(); by; by = helper(by)) {
    const name = by === 'homr' ? 'homr' : 'Audiveris', n = openBars().length;
    goStep(2); $('#btnLog').hidden = false;
    try {
      const second = await readWith(by, n === 1 ? tr`1 Takt steht nicht eindeutig in der PDF, ${name} liest mit` : tr`${n} Takte stehen nicht eindeutig in der PDF, ${name} liest mit`);
      const { filled, whole } = joinReading(second);
      if (whole) toast(tr`${name} hat besser gelesen: Es gilt diese Lesung, berichtigt nach der PDF.`, { ms: 7000 });
      else if (filled) toast(filled === 1 ? tr`1 Takt ist von ${name}, die übrigen stehen so in der PDF.` : tr`${filled} Takte sind von ${name}, die übrigen stehen so in der PDF.`, { ms: 7000 });
    } catch (e) {
      console.warn('Offene Takte nachlesen:', e); // was die PDF hergibt, steht schon da
      if (e.cancelled) break;
    }
  }
  goStep(3);
}

/**
 * Aus einer weiteren Lesung holen, was noch leer ist. Passt sie insgesamt besser zum Druck, gilt sie ganz.
 * @returns {{filled:number, whole:boolean}}
 */
function joinReading(second) {
  const own = { xml: S.xmlText, extracted: S.extracted, boxes: S.assignment.boxes, by: S.source, name: S.sourceName }, before = rating();
  const empty = openBars().filter((mi) => !S.extracted.measures[mi].notes.some((n) => !n.rest));
  let filled = [], whole = false, text = own.xml;
  S.trial = true;
  try {
    takeReading(second);
    whole = S.source === second.by && isBetter(rating(), before);
    if (!whole && S.source === second.by) ({ xml: text, filled } = borrowMeasures(own, { xml: S.xmlText, extracted: S.extracted, boxes: S.assignment.boxes }, empty));
  } catch (e) { console.warn('Lesungen zusammenführen:', e); } finally { S.trial = false; }
  if (!whole) takeReading({ text, by: own.by, name: own.name });
  saveSoon({ beside: false });
  return { filled: filled.length, whole };
}

/** Ein Leseprogramm laufen lassen und dabei zeigen, wie weit es ist. @returns {Promise<{text, by, name}>} */
async function readWith(by, what = by === 'homr' ? tr('homr liest die Noten') : tr('Audiveris liest die Noten')) {
  const log = $('#omrLog'), cancel = $('#btnOmrCancel'), before = log.textContent;
  const say = (text) => { log.textContent = before ? `${before}\n\n${text}` : text; };
  say(by === 'homr' ? tr('Starte homr …') : tr('Starte Audiveris …'));
  startRun(2, what);
  try {
    const job = await orderReading(by);
    cancel.hidden = false;
    runPart(tr('Startet …'), 0, 1);
    cancel.onclick = () => { cancel.disabled = true; api(`/api/omr/${job}`, { method: 'DELETE' }).catch(() => {}); };
    for (;;) {
      await sleep(1500);
      let st;
      try { st = await api(`/api/omr/${job}`); } catch (e) {
        // Verbindung weg: Audiveris läuft vielleicht weiter, also dranbleiben, bis der Server antwortet oder jemand abbricht
        if (e.offline && !cancel.disabled) { $('#runPart').textContent = tr('Keine Verbindung zum Leggio-Server. Die Erkennung läuft vielleicht noch, diese Seite fragt weiter nach.'); continue; }
        if (e.status === 404) throw Object.assign(new Error(S.extracted ? tr('Leggio wurde neu gestartet, die Erkennung ist dabei abgebrochen. Bitte noch einmal erkennen. Dein bisheriger Stand ist noch da.') : tr('Leggio wurde neu gestartet, die Erkennung ist dabei abgebrochen. Bitte noch einmal erkennen.')), { cancelled: true });
        throw e.offline ? new Error(tr('Abgebrochen')) : e;
      }
      say(st.log.map(said).join('\n'));
      log.scrollTop = log.scrollHeight;
      const n = Math.max(S.pages.length, st.sheet || 1);
      if (st.sheet) runPart(tr`Seite ${st.sheet} von ${n}`, (st.sheet - 1) / n, 1 / n);
      if (st.state === 'done') return readingOf(st, by);
      if (st.state === 'error') throw new Error(st.error);
    }
  } catch (e) {
    if (cancel.disabled) e.cancelled = true;
    throw e;
  } finally { cancel.hidden = true; cancel.disabled = false; }
}
const readingOf = (st, by) => ({ text: joinMovements(st.results.map((r) => r.musicxml)), by, name: by === 'homr' || st.results.length > 1 ? '' : st.results[0].name });
/** Was homr in Scans verschluckt, am Bild ergänzen. */
const fixReading = () => fixScan((done) => runPart(tr('Leggio prüft den Rhythmus am Bild'), 0.5 * done, 0.5));
const takeReading = ({ text, by, name }) => setXml(text, by, name);

/** Wie gut die Lesung zur PDF passt (secondreader.js). */
const rating = () => rateReading(S.readDiff, S.extracted?.measures.length || 0, S.adjPages.reduce((n, p) => n + p.systems.reduce((k, sys) => k + sys.measures.length, 0), 0));
/** Darf nach Audiveris auch homr lesen? Nur wo die PDF entscheiden kann, wer recht hat, und niemand den Leser selbst gewählt hat. */
const secondReader = (by) => by === 'audiveris' && !$('#selReader').value && $('#selStyle').value !== 'jazz' && !!S.status?.homr?.found && hasPrintedNotes();

/** Audiveris kam mit der PDF nicht zurecht: homr lesen lassen und behalten, was besser zu ihr passt. */
async function readAgain(first) {
  if (!first) { takeReading(await readWith('homr', tr('Audiveris ist gescheitert, jetzt liest homr'))); await fixReading(); return; }
  const before = rating();
  goStep(2);
  let second = null;
  try { second = await readWith('homr', tr('Audiveris hat hier schlecht gelesen, homr versucht es auch')); } catch (e) {
    console.warn('homr als zweiter Leser:', e); // die erste Lesung steht schon da
  }
  if (!second) { goStep(3); return; }
  if (tryReading(second, before)) toast(tr`homr hat besser gelesen als Audiveris: ${rating().proven} statt ${before.proven} von ${before.printed} Takten stehen genau so in der PDF.`, { ms: 8000 });
  else takeReading(first);
}

/** Eine zweite Lesung ansetzen und nur speichern, wenn sie besser ist als `before`. */
function tryReading(second, before) {
  S.trial = true;
  try { takeReading(second); } finally { S.trial = false; }
  if (S.source !== second.by || !isBetter(rating(), before)) return false;
  saveSoon({ beside: false });
  return true;
}

$('#btnTranscribe').onclick = transcribe;
async function transcribe() {
  if (!S.pages.length || S.busy || !mayReplace()) return;
  const systems = [];
  S.pages.forEach((p, pi) => p.analysis.systems.forEach((sys, si) => systems.push({ page: pi + 1, si, sys })));
  if (!systems.length) { toast(tr('Keine Systeme gefunden – nichts zum Abschreiben.'), { error: true }); return; }
  const model = $('#selModel').value;
  const est = systems.length * estimate(model, 1800, 2500);
  if (!confirmCost(tr`KI-Abschrift von ${systems.length} Systemen mit ${model}: geschätzt ${euro(est)}. Fortfahren?`)) return;
  S.busy = S.recognizing = true; updateButtons();
  const results = [];
  let hints = {};
  startRun(2, tr('Claude schreibt die Noten ab'));
  try {
    for (let k = 0; k < systems.length; k++) {
      const { page, sys } = systems[k];
      runPart(tr`System ${k + 1} von ${systems.length}`, k / systems.length, 1 / systems.length);
      const crop = cropSystem(S.pages[page - 1], sys, { overlay: false });
      const r = await api('/api/transcribe', { method: 'POST', json: { image: crop.dataUrl, style: $('#selStyle').value, model, effort: $('#selEffort').value, hints } });
      addUsage(r);
      results.push(r.data);
      hints = { clefs: r.data.clefs, keyFifths: r.data.keyFifths, time: `${r.data.timeNum}/${r.data.timeDen}` };
    }
    const out = transcriptionToMusicXML(results, { title: stem(S.pdf.name) });
    setXml(out.xml, 'ki', tr('KI-Abschrift'));
    S.claudeIssues = out.uncertain.map((u, i) => ({ key: `ki:${i}`, source: 'claude', kind: tr('unsicher'), severity: 'medium', title: tr('KI unsicher'), description: u, page: null, measureIndex: null }));
    rebuildIssues();
    toast(tr`Abgeschrieben: ${out.measureCount} Takte. Bitte mit dem Overlay prüfen – die KI irrt sich vor allem bei Rhythmen.`, { ms: 6000 });
  } catch (e) {
    showSourceError(e);
    toast(said(e), { error: true, ms: 7000 });
  } finally {
    S.recognizing = false; endRun(); idle();
  }
}

function confirmCost(text) { return window.confirm(text); }

/** Hinweis vor einem Lauf, wenn fast alles falsch aussieht: Dann ist meist die Erkennung misslungen, nicht der einzelne Takt. */
function costWarning() {
  const all = S.extracted.measures.length, bad = S.extracted.measures.filter((_, mi) => lengthBad(S.rhythm?.measures[mi]) || S.suspicion[mi]?.level === 'high').length;
  return all >= 8 && bad >= 0.6 * all ? `${tr`Achtung: ${bad} von ${all} Takten sehen falsch aus. Wahrscheinlich ist die Erkennung misslungen, zum Beispiel an Taktart oder Schlüssel. Das wird teuer und hilft wenig; besser zuerst neu erkennen.`}\n\n` : '';
}
/** Hat jemand an dem Stück schon selbst gearbeitet? */
function worked() {
  const own = [...S.edited].some((id) => lastChange(+id.split(':')[0])?.how !== 'von selbst'); // was Leggio selbst berichtigt hat, kommt beim Erkennen wieder
  return own || S.corrections.some((c) => c.how !== 'von selbst') || S.reviewed.size || S.issueState.size || S.boxEdits.ignore.size || S.boxEdits.merge.size || S.skeletonConfirmed;
}
/** Neue Noten ersetzen den ganzen Stand. Steckt schon Arbeit darin, vorher fragen. */
function mayReplace() {
  return !(S.extracted && worked()) || window.confirm(tr('Dieses Stück hast du schon geprüft oder korrigiert. Neue Noten ersetzen den alten Stand samt deinen Korrekturen, sobald sie fertig sind. Fortfahren?'));
}

// ---------------------------------------------------------------------------------------------
// MusicXML übernehmen → abgleichen

/** Quellen, die Leggio selbst gelesen hat; nur solche Noten ergänzt und berichtigt es ungefragt. */
const READ = ['pdf', 'audiveris', 'homr', 'ki'];

/** „Quelle: Audiveris (stück.mxl)“, leer ohne Noten. */
function sourceLine() {
  if (!S.xmlText) return '';
  const label = { pdf: tr('direkt aus der PDF gelesen'), audiveris: 'Audiveris', homr: 'homr', midi: tr('MIDI-Import'), datei: tr('MusicXML-Datei'), ki: tr('KI-Abschrift'), gespeichert: tr('gespeicherter Stand') }[S.source] || S.source;
  return tr`Quelle: <b>${esc(label)}</b>` + (S.sourceName ? ` (${esc(S.sourceName)})` : '');
}

/** Fehler unter die Quelle schreiben. Fehlt der Server, steht das schon oben in der Leiste. */
function showSourceError(e) {
  $('#srcMeta').innerHTML = [sourceLine(), e.offline ? '' : `<span class="bad">${esc(said(e))}</span>`].filter(Boolean).join('<br>');
}

function setXml(text, source, name = '', { keepReview = false } = {}) {
  try {
    if (READ.includes(source)) text = evenParts(text);
    extractNotes(text); // früh scheitern, bevor der alte Stand verloren geht
  } catch (e) {
    toast(tr`MusicXML unbrauchbar: ${said(e)}`, { error: true });
    return;
  }
  S.xmlText = text; S.source = source; S.sourceName = name;
  let fresh = false;
  if (!keepReview) {
    S.undo = []; S.edited = new Set(); S.reviewed = new Set(); S.issueState = new Map();
    S.kiReviewed = new Set(); S.skeletonConfirmed = null; S.autoOff = false; S.orderTaken = false; S.scanDone = false;
    S.proposals = new Map(); S.fixNotes = new Map(); S.corrections = []; S.fixFailed = 0; evalCache.clear();
    S.boxEdits = { ignore: new Set(), merge: new Set() };
    if (source !== 'ki') S.claudeIssues = [];
    // Erkanntes gleich sichern, sonst ist es nach dem Neuladen weg. Ebenso, was einen gespeicherten Stand ersetzt, sonst käme der alte zurück
    fresh = READ.includes(source) || !!S.savedXml;
  }
  $('#srcMeta').innerHTML = sourceLine();
  recompute();
  goStep(3);
  const had = countChords(extractNotes(text)), chords = countChords(S.extracted);
  if (chords && !had) toast(chords === 1 ? tr('1 Akkord aus der PDF übernommen.') : tr`${chords} Akkorde aus der PDF übernommen.`, { ms: 6000 });
  const corrected = correctByItself();
  takeOrder(corrected > 0);
  updateButtons();
  if (fresh && !corrected) saveSoon({ beside: false }); // die Datei im Noten-Ordner ändert erst eine Korrektur oder das Übernehmen
  return corrected;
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

/** Notenzeichen der PDF je Seite; bei Scans leer. */
const glyphs = () => S.pages.map((p) => p.glyphs);

function recompute() {
  if (!S.xmlText) return;
  const t0 = performance.now();
  S.extracted = extractNotes(S.xmlText);
  S.adjPages = adjustedPages();
  const images = S.pages.map((p) => p.gray);
  S.assignment = refineAssignment(S.extracted, S.adjPages, images, assignMeasures(S.adjPages, S.extracted));
  S.placed = layoutNotes(S.extracted, S.adjPages, images, S.assignment, glyphs());
  S.print = printOf(S.extracted, S.placed);
  S.heads = headsOf();
  takeChords();
  try { S.rhythm = checkRhythm(S.xmlText); } catch (e) { S.rhythm = null; console.warn('Taktlängen-Prüfung:', e); }
  readFromPrint();
  try { S.suspicion = assessMeasures(S.extracted, S.rhythm, S.adjPages, images, S.placed); } catch (e) { S.suspicion = []; console.warn('Fehlerverdacht:', e); }
  readSkeleton();
  const counts = { ok: 0, weak: 0, suspect: 0, missing: 0 };
  let notesOk = 0, notesAll = 0;
  for (const pm of S.placed) {
    counts[pm.status === 'staves' ? 'suspect' : pm.status] = (counts[pm.status === 'staves' ? 'suspect' : pm.status] || 0) + 1;
    for (const n of pm.notes) if (!n.rest) { notesAll++; if (n.check === 'ok' || n.check === 'repeat') notesOk++; }
  }
  const M = S.extracted.measures.length;
  $('#alignSum').textContent = tr`${notesAll ? Math.round((100 * notesOk) / notesAll) : 0} % der Köpfe gefunden`;
  $('#alignMeta').innerHTML = [
    tr`<b>${M}</b> Takte, <b>${notesAll}</b> Noten in der Partitur.`,
    `${tr`Pixelprüfung: <b>${notesAll ? Math.round((100 * notesOk) / notesAll) : 0} %</b> der Köpfe gefunden; ${counts.suspect || 0} Takte verdächtig, ${counts.weak || 0} unsicher`}${counts.missing ? `, <span class="bad">${tr`${counts.missing} ohne Platz auf der Seite`}</span>` : ''}.`,
    printLine(),
    ...coverLine(),
    rhythmLine(),
    ...(countChords(S.extracted) ? [tr`Akkordsymbole: <b>${countChords(S.extracted)}</b> in der Partitur, ${S.chords.length} in der PDF gelesen.`] : []),
    tr`Fehlerverdacht: <b>${S.suspicion.filter((m) => m.level).length}</b> von ${M} Takten, davon ${S.suspicion.filter((m) => m.level === 'high').length} dringend.`,
    ...S.assignment.log.map((l) => `<span class="warn">${esc(said(l))}</span>`),
    tr`Seitenzuordnung: ${esc(S.assignment.pageMap.map((p) => tr`S.${p.page} ab T.${S.extracted.measures[p.firstMeasureIndex]?.number ?? p.firstMeasureIndex + 1}`).join(', '))}`,
  ].map((l) => `<p>${l}</p>`).join('');
  rebuildIssues();
  renderSkeleton(); renderTempo();
  draw();
  console.debug(`Abgleich in ${Math.round(performance.now() - t0)} ms`);
}

function readSkeleton() {
  try { S.score = parseMusicXML(S.xmlText); S.skeleton = buildSkeleton(S.score, S.extracted, S.assignment, { rhythm: S.rhythm }); S.skeletonError = ''; } catch (e) { S.score = S.skeleton = null; S.skeletonError = said(e); console.warn('Taktgerüst:', e); }
}

/** Abgleich mit den Notenzeichen der PDF; null bei Scans, unbekannter Notenschrift oder unpassender Partitur. */
function printOf(extracted, placed) {
  try {
    const r = comparePrint(extracted, S.adjPages, placed, glyphs(), { own: S.source === 'pdf' && S.assignment.printed });
    return r?.ok ? r : null;
  } catch (e) { console.warn('Abgleich mit der PDF:', e); return null; }
}

/** Taktart, Tonart und Schlüssel, die in der PDF anders stehen; null, wenn alles stimmt oder nichts lesbar ist. */
function headsOf() {
  try { return readHeads(S.extracted, S.adjPages, S.placed, S.pages.map((p) => p.glyphs)); } catch (e) { console.warn('Taktart und Schlüssel aus der PDF:', e); return null; }
}

const readCache = new Map();
/** Takte vollständig aus der PDF lesen und mit der Partitur vergleichen. */
function readFromPrint() {
  S.reads = []; S.readDiff = []; S.cover = [];
  if (!S.print) return;
  try {
    // Hat die PDF selbst die Takte vorgegeben, steht ihre Länge erst mit den Noten fest
    const partial = S.source === 'pdf' && S.assignment.printed ? partialBars(S.adjPages, glyphs()) : null;
    S.reads = readPrint(S.extracted, S.adjPages, S.placed, S.pages.map((p) => p.glyphs), { partial });
    S.readDiff = comparePrintReadings(S.xmlText, S.extracted, S.reads, S.rhythm, readCache);
    S.cover = uncovered(S.extracted, S.adjPages, S.placed, S.pages.map((p) => p.glyphs), S.reads);
    S.print = dropProven(S.print, (mi) => S.readDiff[mi]?.same && covered(mi));
  } catch (e) { S.reads = []; S.readDiff = []; S.cover = []; console.warn('Takte aus der PDF lesen:', e); }
}

const readKey = (mi) => `pdf:${mi}:read`;
/** Zuletzt von Hand geändert? Einzelne Noten standen in älteren Ständen nur in S.edited. */
const lastChange = (mi) => S.corrections.findLast((c) => c.measureIndex === mi && c.how !== 'abgelehnt' && !c.only); // only: bloß Akkorde oder bloß die Lage im Bild, die Noten sind dieselben
const byHand = (mi) => {
  const last = lastChange(mi);
  return last ? last.source === 'hand' : [...S.edited].some((id) => +id.split(':')[0] === mi);
};
const noteChange = (mi, changes, source = 'hand') => S.corrections.push({ measureIndex: mi, measure: S.extracted.measures[mi].number, at: new Date().toISOString(), source, how: source === 'hand' ? 'von Hand' : 'einzeln', changes });
/** Der Takt steht in der PDF anders. Was von Hand geändert oder als richtig markiert ist, bleibt. */
const readDiffers = (mi) => !!S.readDiff[mi] && !S.readDiff[mi].same && !S.reviewed.has(mi) && !byHand(mi);
const readRejected = (mi) => ['done', 'ignored'].includes(S.issueState.get(readKey(mi)));
const readFixes = () => S.readDiff.map((_, mi) => mi).filter((mi) => readDiffers(mi) && !readRejected(mi));

function printLine() {
  if (!S.print) return S.pages.some((p) => p.glyphs?.some((g) => g.type === 'head')) ? tr('Die PDF enthält Notenzeichen, sie passen aber nicht zur Partitur.') : tr('Diese PDF enthält keine lesbaren Notenzeichen (z. B. Scan); geprüft wird am Bild.');
  const off = S.print.diffs.length;
  const result = !off ? `<b>${tr('keine Tonhöhe weicht ab')}</b>` : `<span class="bad">${off === 1 ? tr('1 Note weicht ab') : tr`${off} Noten weichen ab`}</span>`;
  return tr`Notenzeichen aus der PDF: <b>${S.print.matched}</b> von ${S.print.heads} Köpfen zugeordnet, ${result}.`;
}

/** Ein Takt gilt erst dann als gelesen, wenn jedes gedruckte Zeichen darin gebraucht wurde und die Noten so in der Partitur stehen. */
const covered = (mi) => !!S.readDiff[mi] && !S.cover[mi]?.length && !S.reads[mi]?.doubt;
/** Von Hand oder mit einem angenommenen Vorschlag gesetzt: Darüber hat ein Mensch entschieden. */
const decided = (mi) => S.reviewed.has(mi) || byHand(mi) || (!!lastChange(mi) && !['pdf', 'bild'].includes(lastChange(mi).source));

function coverLine() {
  if (!S.print) {
    const lost = S.suspicion.filter((m) => m.hints.some((h) => h.code === 'unclaimed')).length;
    return [`${tr('Vollständigkeit: Aus diesem Blatt lassen sich keine einzelnen Zeichen lesen, wie bei jedem Scan. Leggio kann deshalb nur nach Auffälligem suchen, nicht nachzählen.')}${lost ? ` ${lost === 1 ? tr('In 1 Takt steht ein Notenkopf, zu dem keine Note gelesen ist.') : tr`In ${lost} Takten steht ein Notenkopf, zu dem keine Note gelesen ist.`}` : ''}`];
  }
  const runs = S.reads.filter((r) => r?.run && !r.problems.length).length;
  const all = S.extracted.measures.length, done = S.extracted.measures.filter((_, mi) => covered(mi)).length, bows = S.reads.filter((r) => r?.reading && !r.problems.length && !r.slurs).length;
  return [tr`Vollständigkeit: In <b>${done}</b> von ${all} Takten ist jedes gedruckte Zeichen verstanden${done < all ? tr('; die übrigen stehen in der Prüfliste') : ''}.${bows ? ` ${bows === 1 ? tr('In 1 Takt ließ sich nicht jeder Bogen zuordnen.') : tr`In ${bows} Takten ließ sich nicht jeder Bogen zuordnen.`}` : ''}`,
    ...(runs ? [`${runs === 1 ? tr('In 1 Takt stehen Köpfe ohne Hals, ihre Notenwerte sind nicht gedruckt.') : tr`In ${runs} Takten stehen Köpfe ohne Hals, ihre Notenwerte sind nicht gedruckt.`} ${tr('Leggio liest sie als Sechzehntel. Ein solcher Takt darf länger oder kürzer sein als die Taktart.')}`] : [])];
}

function rhythmLine() {
  if (!S.rhythm) return `<span class="warn">${tr('Taktlängen konnten nicht geprüft werden.')}</span>`;
  const { over, short, voice, explained } = S.rhythm.summary;
  const bad = over + short + voice;
  const parts = [];
  if (over) parts.push(tr`${over} zu lang`);
  if (short) parts.push(tr`${short} zu kurz`);
  if (voice) parts.push(tr`${voice} mit zu kurzer Stimme`);
  const txt = bad ? parts.join(', ') : tr('alle Takte gehen auf');
  const why = explained > 1 ? tr`${explained} Teiltakte erklärt: Auftakt, Wiederholung, Schluss` : tr('1 Teiltakt erklärt: Auftakt, Wiederholung, Schluss');
  return `${tr('Taktlängen')}: ${bad ? `<span class="bad">${txt}</span>` : `<b>${txt}</b>`}${explained ? ` (${why})` : ''}.`;
}

// ---------------------------------------------------------------------------------------------
// Taktgerüst: Eckdaten zuerst bestätigen (Takte, Taktart, Tonart, Wiederholungen, Systeme)

function renderSkeleton() {
  const el = $('#skeleton');
  const sk = S.skeleton;
  if (!sk) {
    setHtml(el, S.xmlText ? `<p class="bad">${esc(S.skeletonError || tr('Unbekannter Fehler'))}</p>` : '');
    setHtml($('#orderAsk'), '');
    return;
  }
  const conf = S.skeletonConfirmed;
  const state = !conf ? 'open' : conf.signature === sk.signature ? 'ok' : 'stale';
  const li = (t) => `<li>${t}</li>`;
  const bars = (r) => tr`T. ${esc(r.from === r.to ? r.from : `${r.from}–${r.to}`)}`;
  const rows = [];
  rows.push(li(`${sk.pickup ? tr`<b>${sk.measures}</b> Takte, mit Auftakt` : tr`<b>${sk.measures}</b> Takte`}${sk.unplaced ? ` – <span class="bad">${tr`${sk.unplaced} ohne Platz im PDF`}</span>` : ''}`));
  rows.push(li(`${tr('Taktart')}: ${esc(changesText(sk.timeSigs))}`));
  if (sk.keys.length) rows.push(li(`${tr('Tonart')}: ${esc(changesText(sk.keys))}`));
  rows.push(li(sk.marks.length ? `${tr('Wiederholungen/Sprünge')}:<ul>${sk.marks.map((m) => `<li><a href="#" data-mi="${m.measureIndex}">${esc(m.text)}</a></li>`).join('')}</ul>` : `${tr('Keine Wiederholungen oder Sprünge.')} <span class="muted">${tr('Stimmt das mit dem Druck überein?')}</span>`));
  rows.push(li(`${tr`Spielreihenfolge (${sk.order.performed} Takte)`}: <span class="sk-order">${esc(sk.order.text)}</span>`));
  if (sk.systems) {
    rows.push(li(`<details class="sk-sys"${S.skSystemsOpen ? ' open' : ''}><summary>${tr`Takte je System (${sk.systems.length} Systeme)`}</summary><ul class="sk-systems">${sk.systems.map((s) => `<li><a href="#" data-mi="${s.firstIndex}">${tr`S. ${s.page}, System ${s.system + 1}`}</a>: ${bars(s)} <span class="muted">(${s.count})</span></li>`).join('')}</ul></details>`));
  }
  if (sk.gaps.length) rows.push(li(`<span class="bad">${tr('Ohne Platz im PDF')}: ${sk.gaps.map((g) => `<a href="#" data-mi="${g.firstIndex}">${bars(g)}</a>`).join(', ')}</span>`));
  const said3 = state === 'ok' ? `<span class="sk-ok">${icon('check')} ${tr('bestätigt')}</span>` : state === 'stale' ? `<span class="sk-stale">${tr('geändert – neu prüfen')}</span>` : '';
  setHtml(el, `<p class="say">${tr('Mit dem Druck vergleichen: Taktzahl je System, Wiederholungszeichen, Klammern, D.C./D.S. Davon hängt ab, wohin Leggio blättert.')}</p>
    <ul class="sk-list">${rows.join('')}</ul>
    ${said3 ? `<p>${said3}</p>` : ''}
    ${state === 'ok' ? `<button class="btn quiet" data-sk="reset">${tr('Bestätigung zurücknehmen')}</button>` : `<button class="btn" data-sk="confirm">${tr('Stimmt mit dem Druck überein')}</button>`}
    <button class="btn" data-sk="change">${tr('Wiederholungen ändern')}</button>`);
  // Übrig bleibt im Schritt eine Frage: Spielt Leggio in der richtigen Reihenfolge?
  $('#orderAsk').classList.toggle('open', state !== 'ok');
  const words = state === 'ok' ? [] : missingJumps();
  setHtml($('#orderAsk'), `<p class="ask">${tr('So wird gespielt')}</p>
    ${sk.order.runs.length === 1 ? `<p>${tr`Einmal durch, Takt ${sk.order.runs[0].a} bis ${sk.order.runs[0].b}. Eine Wiederholung hat Leggio nicht gefunden.`}</p>` : runsHtml(sk.order.runs, 4)}
    ${looseHtml()}
    ${state === 'ok' ? `<div class="line">${said3}<button class="btn quiet" data-sk="change">${tr('Ändern')}</button></div>`
    : words.length ? `<p>${tr('Im Druck steht auch:')} ${words.map((w) => `<a href="#" data-mi="${w.measureIndex}">${esc(tr`„${w.text}“ (Takt ${S.score.measures[w.measureIndex].number})`)}</a>`).join(', ')}. <b>${tr('Einbauen?')}</b></p>
    <div class="split"><button class="btn" data-sk="words">${tr('Ja, einbauen')}</button><button class="btn" data-sk="change">${tr('Nein, ändern')}</button></div>`
    : `<p class="ask">${tr('Stimmt das mit dem Druck?')}</p>
    <div class="split"><button class="btn" data-sk="confirm">${tr('Ja, stimmt')}</button><button class="btn" data-sk="change">${tr('Nein, ändern')}</button></div>`}`);
  if (S.side === 'order') renderOrder();
}

const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const glyph = (name) => `<svg class="n" aria-hidden="true"><use href="#n-${name}"/></svg>`;

/** Spielreihenfolge in Worten, ein Abschnitt je Zeile. Mehr als `most` Zeilen stehen nur auf der Seite „Reihenfolge ändern“. */
function runsHtml(runs, most = Infinity) {
  const shown = runs.length > most + 1 ? runs.slice(0, most) : runs, rest = runs.length - shown.length;
  return `<ol class="runs">${shown.map((r) => `<li><a href="#" data-mi="${r.from}">${esc(runText(r))}</a></li>`).join('')}</ol>${rest ? `<a href="#" class="more" data-sk="change">${tr`und ${rest} weitere Abschnitte`}</a>` : ''}`;
}

/** Sprünge, die als Wort im Druck stehen, in den Noten aber fehlen. Ändern sie an der Reihenfolge nichts, zählen sie nicht. */
function missingJumps() {
  if (!S.score) return [];
  const signs = signsOf(S.score), words = printedJumps(S.pages, S.placed).filter((w) => !signs[w.measureIndex][w.kind]);
  if (!words.length) return [];
  const trial = S.score.measures.map((m) => ({ ...m, jump: { ...m.jump } }));
  for (const w of words) trial[w.measureIndex].jump[w.kind] = true;
  return unfoldMeasureOrder(trial).join() === unfoldMeasureOrder(S.score.measures).join() ? [] : words;
}

/** Zeichen, denen das Gegenstück fehlt. */
function looseHtml() {
  if (!S.score) return '';
  const n = (i) => S.score.measures[i].number;
  const text = { noEnd: (i) => tr`Ab Takt ${n(i)} beginnt eine Wiederholung, ihr Ende fehlt noch.`, noEndingRepeat: (i) => tr`Zur Klammer in Takt ${n(i)} fehlt noch das Ende der Wiederholung.`, noSegno: () => tr('Für D.S. fehlt noch das Segno.'), noCoda: () => tr('Für „zur Coda“ fehlt noch die Coda.'), noReturn: () => tr('„Zur Coda“ gilt erst beim letzten Mal. Dafür fehlt noch eine Wiederholung, D.C. oder D.S.') };
  return looseSigns(signsOf(S.score)).map((l) => `<p class="warn">${esc(text[l.kind](l.measureIndex))}</p>`).join('');
}

/** innerHTML nur ersetzen, wenn sich etwas ändert (Fokus und Scrollstand bleiben sonst erhalten). */
function setHtml(el, html) { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } }

$('#skeleton').addEventListener('toggle', (e) => { if (e.target.matches?.('details.sk-sys')) S.skSystemsOpen = e.target.open; }, true);

for (const el of ['#skeleton', '#orderAsk', '.side[data-side="order"]']) $(el).addEventListener('click', (e) => {
  const a = e.target.closest('[data-mi]');
  if (a) {
    e.preventDefault();
    const mi = Number(a.dataset.mi);
    const pm = S.placed.find((p) => p.measureIndex === mi);
    showMeasure(mi, pm?.page);
    if (S.side === 'order') renderOrder();
    return;
  }
  const act = e.target.closest('[data-sk]')?.dataset.sk;
  if (act === 'change') { e.preventDefault(); if (S.side !== 'order') openSide('order'); return; }
  if (act === 'words') { const words = missingJumps(); changeSigns((signs) => { for (const w of words) signs[w.measureIndex][w.kind] = true; }); return; }
  if (act === 'confirm' && S.skeleton) { S.skeletonConfirmed = { signature: S.skeleton.signature, at: new Date().toISOString() }; if (S.side === 'order') openSide(''); }
  if (act === 'reset') S.skeletonConfirmed = null;
  if (act) { renderSkeleton(); renderSteps(); saveSoon(); }
});

// ---------------------------------------------------------------------------------------------
// Reihenfolge ändern: Takt wählen, Zeichen ein- oder ausschalten, das Ergebnis steht gleich darunter

const SIGN = marked({ start: 'Wiederholung beginnt hier', end: 'Wiederholung endet hier', segno: 'Segno', coda: 'Coda', tocoda: 'zur Coda', fine: 'Fine', dacapo: 'D.C.', dalsegno: 'D.S.' });
const SIGN_OF = { 'repeat-start': 'start', 'repeat-end': 'end' }; // Art im Taktgerüst → Feld in signs.js
let orderFrom = 0, moreSigns = false; // Länge von S.undo beim Öffnen: „Rückgängig“ geht hier nicht weiter zurück

function openOrder() {
  orderFrom = S.undo.length;
  // Gleich etwas Greifbares: der Takt mit dem ersten Zeichen, sonst der erste auf dieser Seite
  if (!S.selected) S.selected = { measureIndex: S.skeleton?.marks[0]?.measureIndex ?? S.placed.find((p) => p.page === S.page && p.box)?.measureIndex ?? 0, noteId: null };
  renderOrder();
}

function renderOrder() {
  if (!S.score) return;
  const mi = Math.min(S.selected?.measureIndex ?? 0, S.score.measures.length - 1), signs = signsOf(S.score), s = signs[mi];
  if (document.activeElement !== $('#inpBar')) $('#inpBar').value = S.score.measures[mi].number;
  $('#inpBar').style.width = `${Math.max(1, $('#inpBar').value.length)}ch`;
  $('[data-bar="-1"]').disabled = mi < 1; $('[data-bar="1"]').disabled = mi >= signs.length - 1;
  const key = (k, on, label, cls = '') => `<button class="btn ${cls}" data-sign="${k}" aria-pressed="${!!on}">${label}</button>`;
  const numbers = Array.from({ length: Math.max(3, ...signs.flatMap((x) => x.ending || [])) }, (_, k) => k + 1);
  moreSigns ||= JUMPS.some((k) => s[k]);
  setHtml($('#signPick'), `<div class="stack">
      ${key('start', s.start, `${glyph('repeat-start')}${tr(SIGN.start)}`, 'sign')}
      ${key('end', s.end, `${glyph('repeat-end')}${tr(SIGN.end)}`, 'sign')}
    </div>
    ${s.end && !s.ending ? `<div class="line"><span>${tr('Insgesamt gespielt')}</span><div class="split">${[2, 3, 4].map((n) => key(`times.${n}`, s.times === n, `${n}×`)).join('')}</div></div>` : ''}
    <div class="line"><span>${tr('Klammer')}</span><div class="split">${numbers.map((n) => key(`ending.${n}`, s.ending?.includes(n), `${n}.`)).join('')}</div></div>
    <details class="fold" id="signMore"${moreSigns ? ' open' : ''}><summary>${tr('Segno, Coda, D.C., D.S., Fine')}</summary><div class="six">${JUMPS.map((k) => key(k, s[k], tr(SIGN[k]))).join('')}</div></details>`);
  setHtml($('#orderNew'), S.skeleton ? runsHtml(S.skeleton.order.runs) + looseHtml() : '');
  const marks = S.skeleton?.marks || [];
  setHtml($('#signList'), marks.length ? `<ul class="signs">${marks.map((m, k) => `<li><a href="#" data-mi="${m.measureIndex}">${esc(m.text)}</a><button class="btn icon quiet" data-drop="${k}" title="${tr('Dieses Zeichen entfernen')}" aria-label="${esc(tr`Entfernen: ${m.text}`)}">${icon('close')}</button></li>`).join('')}</ul>` : `<p class="say">${tr('Noch keine.')}</p>`);
  $('#btnSignUndo').disabled = S.undo.length <= orderFrom;
}

/** Zeichen ändern. Die Noten bleiben, wie sie sind, neu gerechnet wird nur, was von der Reihenfolge abhängt. */
function changeSigns(edit) {
  if (S.busy) { toast(tr('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.')); return; }
  const signs = signsOf(S.score);
  edit(signs);
  let xml;
  try { xml = writeSigns(S.xmlText, signs); } catch (e) { toast(said(e), { error: true }); return; }
  pushUndo();
  S.orderTaken = true;
  setSigns(xml);
  saveSoon();
}

function setSigns(xml) {
  S.xmlText = xml;
  try { S.rhythm = checkRhythm(xml); } catch (e) { S.rhythm = null; console.warn('Taktlängen-Prüfung:', e); }
  readSkeleton();
  rebuildIssues(); renderSkeleton(); draw();
}

/**
 * Klammern, Segno, Coda und D.S. aus der PDF übernehmen, einmal je Stück: Was man danach von Hand ändert oder zurücknimmt, bleibt.
 * @param {boolean} sameStep  gehört zum Schritt davor, Strg+Z nimmt beides zurück
 */
function takeOrder(sameStep) {
  if (S.orderTaken || S.autoOff || !S.score || !ownReading()) return;
  try {
    const signs = signsOf(S.score);
    if (!takePrinted(signs, printedJumps(S.pages, S.placed), printedEndings(S.pages, S.placed))) return;
    const xml = writeSigns(S.xmlText, signs);
    if (!sameStep) pushUndo();
    S.orderTaken = true;
    setSigns(xml);
    saveSoon({ beside: false });
    toast(tr('Klammern und Sprünge aus der PDF übernommen. Schritt 4 zeigt, in welcher Reihenfolge gespielt wird.'), { ms: 7000 });
  } catch (e) { console.warn('Klammern und Sprünge aus der PDF:', e); }
}

$('#signPick').addEventListener('toggle', (e) => { if (e.target.id === 'signMore') moreSigns = e.target.open; }, true);
$('#signPick').addEventListener('click', (e) => {
  const key = e.target.closest('[data-sign]')?.dataset.sign;
  if (!key) return;
  const mi = S.selected?.measureIndex ?? 0, [k, n] = key.split('.');
  changeSigns((signs) => {
    const s = signs[mi];
    if (k === 'times') s.times = +n;
    else if (k === 'ending') {
      const set = new Set(s.ending || []);
      if (!set.delete(+n)) set.add(+n);
      s.ending = set.size ? [...set].sort((a, b) => a - b) : null;
    } else s[k] = !s[k];
  });
  $(`[data-sign="${key}"]`)?.focus({ preventScroll: true });
});
$('#signList').addEventListener('click', (e) => {
  const m = S.skeleton?.marks[e.target.closest('[data-drop]')?.dataset.drop];
  if (!m) return;
  changeSigns((signs) => { if (m.kind === 'ending') for (let i = m.measureIndex; i <= m.last; i++) signs[i].ending = null; else signs[m.measureIndex][SIGN_OF[m.kind] || m.kind] = false; });
});
/** Takt wählen; er wird im Blatt umrandet und, wenn nötig, hergeholt. */
function pickBar(mi) {
  if (!S.score?.measures[mi]) return;
  showMeasure(mi, S.placed.find((p) => p.measureIndex === mi)?.page);
  renderOrder();
}
$$('[data-bar]').forEach((b) => (b.onclick = () => pickBar((S.selected?.measureIndex ?? 0) + Number(b.dataset.bar))));
$('#inpBar').addEventListener('input', (e) => { const mi = S.score?.measures.findIndex((m) => String(m.number) === e.target.value.trim()) ?? -1; if (mi >= 0) pickBar(mi); });
$('#inpBar').addEventListener('focus', (e) => e.target.select());
$('#inpBar').addEventListener('blur', () => renderOrder());
$('#inpBar').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('#btnSignUndo').onclick = undo;

/** Die Zeichen dieser Seite als Schilder für das Blatt. */
function signTags() {
  const at = new Map(S.placed.filter((p) => p.page === S.page && p.box).map((p) => [p.measureIndex, p])), runs = S.skeleton.order.runs;
  const text = {
    'repeat-start': () => tr('Wiederholung ab hier'),
    'repeat-end': (m) => { const k = runs.findIndex((r, i) => r.to === m.measureIndex && runs[i + 1]?.how === 'again'); return k < 0 ? tr('Wiederholung bis hier') : tr`zurück zu Takt ${runs[k + 1].a}`; },
    ending: (m) => tr`${m.detail.split(':')[0].replaceAll(',', './')}. Klammer`,
  };
  return S.skeleton.marks.filter((m) => at.has(m.measureIndex)).map((m) => {
    const pm = at.get(m.measureIndex);
    let last = pm;
    for (let i = m.measureIndex + 1; i <= (m.last ?? 0) && at.get(i)?.system === pm.system; i++) last = at.get(i);
    return { pm, last, side: m.kind === 'ending' ? 'span' : ['repeat-end', 'fine', 'tocoda', 'dacapo', 'dalsegno'].includes(m.kind) ? 'end' : 'start', text: (text[m.kind] || (() => tr(SIGN[m.kind])))(m) };
  });
}

// ---------------------------------------------------------------------------------------------
// Tempo: steht es im Druck, übernimmt Leggio es, sonst trägt man es hier ein

$('#selTempoUnit').innerHTML = BEAT_UNITS.map((u) => `<option value="${unitKey(u.beatUnit, u.dots)}">${esc(unitName(u.beatUnit, u.dots))}</option>`).join('');

/** Stücktempo und woher es kommt, in der Reihenfolge der Spielansicht: selbst eingestellt, Noten, sonst geschätzt. */
function pieceTempo() {
  const own = loadAnnotationDoc(S.pdf.hash).tempo;
  if (own) return { ...own, from: 'hand' };
  const score = metronomeFromXml(S.xmlText);
  if (score) return { ...score, from: 'score' };
  const printed = tempoFromText(S.tempoText, S.score?.measures[0]?.timeSig);
  if (printed) return { ...printed, from: 'pdf' };
  return { ...defaultTempo(S.score, S.xmlText), from: /<sound\b[^>]*\btempo=/.test(S.xmlText) ? 'score' : 'guess' };
}

/** Audiveris liest die Metronomangabe oft nicht mit. Steht sie als Text in der PDF, kommt sie mit in die Noten. */
function takePrintedTempo() {
  if (!S.xmlText || S.busy) return;
  const t = pieceTempo();
  if (t.from !== 'pdf') return;
  try { S.xmlText = writeTempo(S.xmlText, t); saveSoon({ beside: false }); } catch (e) { console.warn('Tempo:', e); }
}

/** Hat Leggio diese Noten selbst gelesen? */
const ownReading = () => READ.includes(S.source) || /<software>[^<]*(audiveris|homr)/i.test(S.xmlText);

/**
 * Gedruckte Akkordsymbole eintragen. Läuft bei jedem Abgleich mit, denn mit den Taktkästen ändert sich auch, wohin sie gehören.
 * Takte, deren Akkorde von Hand gesetzt sind, bleiben.
 */
function takeChords() {
  S.chords = [];
  try {
    const { chords, sure } = readChordSigns(S.extracted, S.pages, S.placed);
    S.chords = chords;
    if (!sure.size || !ownReading()) return;
    const own = new Set(S.corrections.filter((c) => c.chords).map((c) => c.measureIndex));
    const bars = new Map([...sure].filter((mi) => !own.has(mi)).map((mi) => [mi, chords.filter((c) => c.measureIndex === mi)]));
    const { xml, changed } = writeChords(S.xmlText, bars, S.extracted);
    if (!changed.length) return;
    S.xmlText = xml; S.extracted = extractNotes(xml);
    saveSoon({ beside: false });
  } catch (e) { console.warn('Akkorde aus der PDF:', e); }
}

/** Tempowörter, spätere Metronomangaben, Fermaten, Arpeggios, Lautstärke und Pedal aus der PDF ergänzen. MusicXML, die Leggio nicht selbst gelesen hat, ändert Leggio nicht ungefragt. */
function takeTempoSigns({ busy = S.busy } = {}) {
  if (!S.xmlText || busy || !ownReading()) return;
  try {
    const xml = addSigns(S.xmlText, S.extracted, S.pages, S.placed);
    if (xml !== S.xmlText) { S.xmlText = xml; saveSoon({ beside: false }); }
  } catch (e) { console.warn('Zeichen aus der PDF:', e); }
}

function renderTempo() {
  if (!S.xmlText) return;
  const t = pieceTempo();
  $('#selTempoUnit').value = unitKey(t.beatUnit, t.dots);
  $('#tempoUnit').textContent = unitGlyph(t.beatUnit, t.dots);
  if (document.activeElement !== $('#inpTempo')) $('#inpTempo').value = t.bpm;
  $('#tempoFrom').textContent = { hand: tr('von dir'), score: tr('aus den Noten'), pdf: tr('aus der PDF'), guess: tr('nur geschätzt') }[t.from];
  $('#tempoFrom').title = t.from === 'guess' ? tr('In den Noten steht keine Metronomangabe. Trag das Tempo hier ein.') : '';
  $('#tempoFrom').classList.toggle('warn', t.from === 'guess');
}

function setTempo() {
  const bpm = Number($('#inpTempo').value);
  if (!S.xmlText || S.busy || !(bpm >= 10 && bpm <= 400)) { renderTempo(); return; }
  const t = { bpm: Math.round(bpm * 10) / 10, ...parseUnitKey($('#selTempoUnit').value) };
  try { S.xmlText = writeTempo(S.xmlText, t); } catch (e) { toast(said(e), { error: true }); return; }
  // In der Spielansicht gewinnt das am Stück gemerkte Tempo; beide sollen dasselbe sagen
  const doc = loadAnnotationDoc(S.pdf.hash, S.pdf.name);
  doc.tempo = t;
  saveAnnotationDoc(doc);
  renderTempo(); renderSteps(); saveSoon();
}
$('#selTempoUnit').onchange = $('#inpTempo').onchange = setTempo;
$('#inpTempo').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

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
        list.push(makeIssue({ key: `align:${pm.measureIndex}`, source: 'abgleich', kind: tr('Zuordnung'), severity: 'high', measureIndex: pm.measureIndex, number: S.extracted.measures[pm.measureIndex].number, page: null, title: tr`Takt ${S.extracted.measures[pm.measureIndex].number}: kein Platz auf der Seite`, description: tr('Für diesen Takt wurde kein Taktkasten gefunden (mehr Takte in der Partitur als auf den Seiten erkannt). Überzählige Kästen ignorieren oder getrennte verbinden.') }));
        continue;
      }
      if (pm.status === 'staves') {
        list.push(makeIssue({ key: `staves:${pm.measureIndex}`, source: 'abgleich', kind: tr('Systeme'), severity: 'medium', measureIndex: pm.measureIndex, number: pm.number, page: pm.page, title: tr`Takt ${pm.number}: Zahl der Notenzeilen passt nicht`, description: tr`Partitur hat ${S.extracted.staffCount} Notenzeilen, im Bild wurden ${pm.staves.length} gefunden. Höhen können daneben liegen.` }));
      }
      for (const n of S.print ? [] : pm.notes) { // mit Notenzeichen aus der PDF gilt deren Abgleich
        if (n.check !== 'offstep' && n.check !== 'nohead') continue;
        const sug = n.suggest ? pitchObj(n.suggest, fifthsOf(pm.measureIndex)) : null;
        const sugNote = sug ? { ...n.note, ...sug } : null;
        list.push(makeIssue({
          key: `px:${n.id}:${n.note.step}${n.note.alter}${n.note.octave}`, source: 'pixel', kind: n.check === 'offstep' ? tr('Tonhöhe') : tr('Kein Kopf'),
          severity: n.check === 'offstep' ? 'high' : 'medium', measureIndex: pm.measureIndex, number: pm.number, page: pm.page, noteId: n.id, x: n.x, y: n.y,
          title: `${tr`Takt ${pm.number}, Zeile ${n.staff + 1}`}: ${noteLabel(n.note)}`,
          description: n.check === 'offstep' ? (sug && sug.octave * 7 + 'CDEFGAB'.indexOf(sug.step) > n.note.octave * 7 + 'CDEFGAB'.indexOf(n.note.step) ? tr('Der gedruckte Kopf sitzt eher eine Stufe höher.') : tr('Der gedruckte Kopf sitzt eher eine Stufe tiefer.')) : tr('An der erwarteten Stelle ist kein Notenkopf zu sehen (falsche Tonhöhe, Oktave oder Stelle?).'),
          fix: sugNote ? tr`Vorschlag: ${noteLabel(sugNote)}` : '', suggest: sug,
        }));
      }
    }
  }
  // Gegenprobe: übersehene Köpfe, unpassende Vorzeichen, halbe Haltebögen – nur in insgesamt verdächtigen Takten
  S.suspicion.forEach((m, mi) => {
    const pm = S.placed[mi];
    if (!m.level || !pm?.page) return;
    m.hints.forEach((h, k) => {
      if (S.print && h.code !== 'tie') return;
      if (S.readDiff[mi]?.same) return; // Zeichen für Zeichen wie gedruckt, auch die Bögen
      const o = h.noteId ? pm.notes.find((n) => n.id === h.noteId) : null;
      const sug = o && h.printed !== null ? { step: o.note.step, octave: o.note.octave, alter: h.printed } : null;
      list.push(makeIssue({
        key: o ? `acc:${o.id}:${o.note.step}${o.note.alter}${o.note.octave}` : h.code === 'unclaimed' ? `head:${mi}:${h.staff}:${Math.round(h.x)}:${Math.round(h.y)}` : `${h.code}:${mi}:${k}`,
        source: 'pixel', kind: { unclaimed: tr('Note fehlt?'), accidental: tr('Vorzeichen'), tie: tr('Haltebogen'), clash: tr('Vorzeichen') }[h.code],
        severity: m.level, measureIndex: mi, number: pm.number, page: pm.page, noteId: h.noteId, x: h.x, y: h.y,
        title: (h.staff === undefined ? tr`Takt ${pm.number}` : tr`Takt ${pm.number}, Zeile ${h.staff + 1}`) + (o ? `: ${noteLabel(o.note)}` : ''),
        description: h.text, fix: sug ? tr`Vorschlag: ${noteLabel({ ...o.note, ...sug })}` : '', suggest: sug,
      }));
    });
  });
  if (S.print) addPrintIssues(list);
  // Steht der ganze Takt in der PDF anders, ersetzt ein Eintrag alle Einzelbefunde der Prüfungen
  S.readDiff.forEach((d, mi) => {
    if (!readDiffers(mi)) return;
    for (let k = list.length - 1; k >= 0; k--) if (list[k].measureIndex === mi && ['pixel', 'pdf'].includes(list[k].source)) list.splice(k, 1);
    const number = S.extracted.measures[mi].number, more = d.lines.length - 3;
    list.push(makeIssue({
      key: readKey(mi), source: 'pdf', kind: tr('Takt'), severity: 'high', measureIndex: mi, number, page: S.assignment.boxes[mi]?.page ?? null,
      title: tr`Takt ${number}: steht in der PDF anders`, description: `${d.lines.slice(0, 3).join('; ')}${more > 0 ? ` ${more === 1 ? tr('und 1 weitere Änderung') : tr`und ${more} weitere Änderungen`}` : ''}.`,
      fix: tr('Der Knopf „nach der PDF korrigieren“ trägt das ein. „Kein Fehler“ nimmt den Takt davon aus.'),
    }));
  });
  // Regelprüfung: Taktlängen (sieht, was die Pixelprüfung nicht sieht: Notenwerte, Punkte, Triolen)
  if (S.rhythm) {
    const pageOf = (mi) => S.placed.find((p) => p.measureIndex === mi)?.page ?? null;
    for (const r of S.rhythm.issues) {
      if (readDiffers(r.measureIndex)) continue;
      list.push(makeIssue({ key: `rh:${r.measureIndex}:${r.code}`, source: 'regel', kind: r.kind, severity: r.severity, measureIndex: r.measureIndex, number: r.number, page: pageOf(r.measureIndex), title: r.title, description: r.description }));
    }
  }
  if (S.print) addCoverIssues(list);
  // Verdächtig, aber keine Prüfung nennt eine Stelle: der Takt soll trotzdem in der Liste stehen
  const named = new Set(list.map((i) => i.measureIndex));
  S.suspicion.forEach((m, mi) => {
    if (!m.level || named.has(mi) || S.print) return;
    const pm = S.placed[mi];
    list.push(makeIssue({
      key: `sus:${mi}`, source: 'pixel', kind: tr('Takt auffällig'), severity: m.level, measureIndex: mi, number: pm?.number ?? mi + 1, page: pm?.page ?? null,
      title: tr`Takt ${pm?.number ?? mi + 1}`, description: tr('Mehrere schwache Hinweise zusammen, keine einzelne Stelle. Bitte mit dem Druck vergleichen.'),
    }));
  });
  // KI-Meldungen zur selben Note wie eine Pixel-Meldung zusammenführen (zwei Quellen, ein Eintrag)
  for (const ci of S.claudeIssues) {
    const twin = ci.noteId && list.find((i) => (i.source === 'pixel' || i.source === 'pdf') && i.noteId === ci.noteId);
    if (twin) {
      twin.confirmed = true;
      twin.description = `${twin.description} ${tr`KI bestätigt: ${ci.description}`}`;
      if (!twin.suggest && ci.suggest) { twin.suggest = ci.suggest; twin.fix = ci.fix; }
      continue;
    }
    list.push(makeIssue({ ...ci }));
  }
  addProposals(list);
  for (const it of list) {
    // ausdrücklich gesetzter Zustand (auch „wieder öffnen“) geht vor; sonst schließt „Takt passt“ alle
    // Befunde des Takts, eine befundlose KI-Prüfung aber nur Pixel-Befunde, keine Regel-Befunde
    const hasMi = it.measureIndex !== null && it.measureIndex !== undefined;
    if (S.issueState.has(it.key)) it.state = S.issueState.get(it.key);
    else if (hasMi && (S.reviewed.has(it.measureIndex) || (S.kiReviewed.has(it.measureIndex) && it.source === 'pixel'))) it.state = 'done';
  }
  list.sort((a, b) => (a.page ?? 999) - (b.page ?? 999) || (a.measureIndex ?? 0) - (b.measureIndex ?? 0) || (a.x ?? 0) - (b.x ?? 0));
  absorbFindings(list);
  S.issues = list;
  renderIssues();
  updateButtons();
}

/** Steht in dem Takt noch gar keine Note, obwohl der Druck nicht verstanden ist? */
const isBlank = (mi) => !!S.placed[mi]?.box && !covered(mi) && !S.extracted.measures[mi].notes.some((n) => !n.rest);

/** Abweichungen von den Notenzeichen der PDF als Befunde. */
function addPrintIssues(list) {
  const P = S.print;
  const add = (key, d, o) => list.push(makeIssue({ key: `pdf:${d.measureIndex}:${key}`, source: 'pdf', severity: 'high', measureIndex: d.measureIndex, number: S.extracted.measures[d.measureIndex].number, page: S.assignment.boxes[d.measureIndex]?.page ?? null, x: d.x, y: d.y, ...o }));
  const title = (d, text = '') => tr`Takt ${S.extracted.measures[d.measureIndex].number}, Zeile ${d.staff + 1}` + text;
  const noteOf = (id) => S.extracted.measures[+id.split(':')[0]].notes.find((n) => n.id === id);
  const clefBad = new Map(); // Takt und Zeile → Noten im falschen Schlüssel
  for (const d of P.diffs) {
    if (d.clef) { const k = `${d.measureIndex}:${d.staff}`; if (!clefBad.has(k)) clefBad.set(k, []); clefBad.get(k).push(d); continue; }
    const n = noteOf(d.noteId), sign = d.to.step === n.step && d.to.octave === n.octave;
    add(`${d.noteId}:${n.step}${n.alter}${n.octave}`, d, {
      kind: sign ? tr('Vorzeichen') : tr('Tonhöhe'), noteId: d.noteId, suggest: d.to, title: title(d, `: ${noteLabel(n)}`),
      description: d.sure ? tr`In der PDF steht hier ${noteLabel({ ...n, ...d.to })}.` : tr`Ohne neues Vorzeichen wäre das ${noteLabel({ ...n, ...d.to })}. Falls ein Haltebogen vom vorigen Takt kommt, gilt dessen Vorzeichen weiter.`,
      fix: tr`Vorschlag: ${noteLabel({ ...n, ...d.to })}`,
    });
  }
  for (const [k, ds] of clefBad) add(`clef:${k}`, ds[0], { kind: tr('Schlüssel'), title: title(ds[0]), description: ds.length === 1 ? tr('Hier gilt laut PDF ein anderer Schlüssel. 1 Note ist deshalb falsch gelesen.') : tr`Hier gilt laut PDF ein anderer Schlüssel. ${ds.length} Noten sind deshalb falsch gelesen.` });
  for (const d of P.octaves) {
    const n = noteOf(d.noteId);
    add(`8va:${d.noteId}`, d, { kind: tr('Oktave'), noteId: d.noteId, suggest: d.to, title: title(d, `: ${noteLabel(n)}`), description: tr('Steht unter einer 8va, ist aber so eingetragen, wie sie gedruckt ist. Klingen würde sie eine Oktave versetzt.'), fix: tr`Vorschlag: ${noteLabel({ ...n, ...d.to })}` });
  }
  for (const d of P.noHead) add(`extra:${d.noteId}`, d, { kind: tr('Kein Kopf'), noteId: d.noteId, title: title(d, `: ${noteLabel(noteOf(d.noteId))}`), description: tr('Für diese Note gibt es in der PDF keinen Kopf auf dieser Höhe (erfunden, falsche Oktave oder falsche Stelle).') });
  // Ein leer gebliebener Takt ist ein einziger Befund, nicht einer je Kopf (addCoverIssues)
  for (const d of P.noNote) if (!isBlank(d.measureIndex)) add(`head:${d.staff}:${Math.round(d.x)}:${Math.round(d.y)}`, d, { kind: tr('Note fehlt'), title: title(d), description: d.small ? tr('In der PDF steht hier ein kleiner Kopf (Vorschlag), der in der Partitur fehlt.') : tr('In der PDF steht hier ein Kopf, der in der Partitur fehlt.') });
}

const MARKS = marked({ head: 'Notenkopf', rest: 'Pause', flag: 'Fähnchen', beam: 'Balken', dot: 'Punkt', accidental: 'Vorzeichen', digit: 'Ziffer', ottava: '8va', time: 'Taktart', barrepeat: 'Wiederholungszeichen', cross: 'Kreuz', slash: 'Rhythmusstrich', stem: 'Hals ohne Kopf', ledger: 'Hilfslinie ohne Kopf', unknown: 'unbekanntes Zeichen' });
const REASONS = marked({ stemless: 'Köpfe ohne Hals: Ihr Rhythmus steht nicht im Druck.', onsets: 'Die gedruckten Notenwerte füllen den Takt nicht genau.', tuplet: 'Eine Zahl über den Noten passt zu keiner Gruppe.', long: 'Die gedruckten Noten sind zusammen länger, als die Taktart erlaubt.', crossing: 'Zwei Stimmen überschneiden sich. Vermutlich fehlt im Druck eine Angabe zum Rhythmus.', repeat: 'Das Wiederholungszeichen verweist auf einen Takt, der selbst nicht sicher gelesen ist.' });

/**
 * Takte, die der Druck nicht vollständig hergibt oder in denen ein Zeichen übrig bleibt. Ohne diesen Eintrag sähen sie
 * aus wie geprüft. Wer den Takt schon selbst gesetzt oder bestätigt hat, wird nicht noch einmal gefragt.
 */
function addCoverIssues(list) {
  const named = new Set(list.map((i) => i.measureIndex));
  const add = (key, mi, o) => list.push(makeIssue({ key, source: 'pdf', kind: tr('Unvollständig'), severity: 'medium', measureIndex: mi, number: S.extracted.measures[mi].number, page: S.assignment.boxes[mi]?.page ?? null, ...o }));
  S.placed.forEach((pm, mi) => {
    if (!pm.box || covered(mi) || decided(mi)) return;
    const left = S.cover[mi] || [], number = S.extracted.measures[mi].number;
    const heads = isBlank(mi) ? S.print.noNote.filter((d) => d.measureIndex === mi).length : 0;
    if (!left.length && !heads && named.has(mi)) return;
    const count = new Map();
    for (const g of left) count.set(g.type, (count.get(g.type) || 0) + 1);
    if (heads) count.set('head', Math.max(heads, count.get('head') || 0));
    const what = [...count].map(([type, n]) => (n > 1 ? `${n} × ${tr(MARKS[type])}` : tr(MARKS[type]))).join(', ');
    const why = [...new Set([...(S.reads[mi]?.problems || []), S.reads[mi]?.doubt])].map((p) => REASONS[p]).filter(Boolean).map((t) => tr(t));
    add(`open:${mi}`, mi, {
      severity: heads || left.some((g) => g.type === 'unknown' || g.type === 'head') ? 'high' : 'medium', x: left[0]?.x, y: left[0]?.y,
      title: tr`Takt ${number}: nicht vollständig aus der PDF gelesen`,
      description: [what && tr`Gedruckt, aber nicht verstanden: ${what}.`, ...why, tr('Bitte mit dem Druck vergleichen.')].filter(Boolean).join(' '),
    });
  });
  for (const g of countGaps(S.pages.map((p, i) => ({ analysis: S.adjPages[i], texts: p.texts })), S.placed, S.rhythm, S.extracted.measures.flatMap((m, i) => (m.movement ? [i] : [])))) {
    if (S.source === 'pdf' && g.off > 0) continue; // jeder Takt steht so in der PDF; nur Mehrtaktpausen zählen weiter, als Striche da sind
    add(`count:${g.measureIndex}`, g.measureIndex, { severity: 'high', kind: tr('Taktzählung'), title: tr`Takt ${S.extracted.measures[g.measureIndex].number}: Im Druck steht hier Takt ${g.printed}`,
      description: g.off > 0 ? tr('Seit der letzten Zeile zählt die Partitur Takte zu viel.') : tr('Seit der letzten Zeile fehlen in der Partitur Takte.') });
  }
}

/** Takt nach einer Änderung gegen die PDF halten: { wrong, extra, missing, confirmed } oder null. */
function printOfMeasure(extracted, pm, mi) {
  if (!S.print || !pm?.box) return null;
  const p = printOf(extracted, S.placed.map((x) => (x.measureIndex === mi ? pm : x)));
  if (!p) return null;
  const n = (list) => list.filter((d) => d.measureIndex === mi).length;
  return { wrong: n(p.diffs.filter((d) => d.sure || d.clef)), extra: n(p.noHead), missing: n(p.noNote), confirmed: p.confirmed };
}

/** Wie viele Noten eines Takts nicht zum Druck passen; 0 auch ohne Notenzeichen in der PDF. */
const offPrint = (p) => (p ? p.wrong + p.extra + p.missing : 0);

const printKey = (d) => { const n = S.extracted.measures[d.measureIndex].notes.find((x) => x.id === d.noteId); return `pdf:${d.measureIndex}:${d.noteId}:${n.step}${n.alter}${n.octave}`; };
/** Eindeutige Abweichungen, ohne das, was von Hand als richtig markiert ist. Schlüssel gelten für alle Noten dahinter und bleiben ganz. */
const printFixes = () => (S.print ? S.print.diffs.filter((d) => d.sure && (d.clef || !(S.reviewed.has(d.measureIndex) || byHand(d.measureIndex) || (readDiffers(d.measureIndex) && readRejected(d.measureIndex)) || ['done', 'ignored'].includes(S.issueState.get(printKey(d)))))) : []);

/** Alle eindeutigen Abweichungen in einem Schritt übernehmen (ein Strg+Z nimmt alle zurück). */
function acceptPrint() {
  if (S.busy) return;
  const count = applyPrintFixes();
  if (!count) return;
  updateInspector();
  saveSoon();
  toast(count === 1 ? tr('1 Takt nach der PDF korrigiert. Strg+Z nimmt es zurück.') : tr`${count} Takte nach der PDF korrigiert. Ein Strg+Z nimmt alles zurück.`);
}

/**
 * Nach dem Erkennen und beim Öffnen eines gespeicherten Stands: alles, was sich berechnen lässt, ohne Knopf korrigieren.
 * Nimmt man es zurück, bleibt es für dieses Stück beim Knopf (S.autoOff). Fremde MusicXML ändert Leggio nicht ungefragt.
 */
function correctByItself() {
  if (S.autoOff || !READ.includes(S.source)) return 0;
  const count = applyPrintFixes({ auto: true });
  // Sitzen die Takte, stehen auch Lautstärke und Tempowörter fest: Erfundenes soll nicht erst beim Übernehmen verschwinden
  if (S.print) takeTempoSigns({ busy: false });
  if (!count) return 0;
  saveSoon({ beside: false }); // die Datei im Noten-Ordner ändert erst, was man selbst tut
  if (!S.trial && S.source !== 'pdf') toast(count === 1 ? tr('Leggio hat 1 Takt nach der PDF berichtigt. Strg+Z nimmt es zurück.') : tr`Leggio hat ${count} Takte nach der PDF berichtigt. Strg+Z nimmt alles zurück.`, { ms: 7000 });
  return count;
}

/** Länge einer Lesung in Vierteln: die längste Stimme. */
const lengthOf = (reading) => Math.max(0, ...reading.staves.flatMap((s) => s.voices.map((v) => v.reduce((a, n) => a + (n.chord ? 0 : quarters(n)), 0))));
/**
 * Einmal je Stück nach dem Erkennen oder Öffnen eines Scans: Triolen ohne gedruckte 3 ergänzen (scanfix.js), dann
 * Haltebögen und 8va mit dem Bild vergleichen (scanmarks.js). Rechnet
 * Sekunden, darum mit Pausen für die Oberfläche; solange ist S.busy gesetzt. Strg+Z nimmt es zurück.
 * @param {(done:number) => void} show  Fortschritt 0..1
 */
async function fixScan(show, free = async () => {}) {
  if (S.scanDone || S.autoOff || S.print || !S.rhythm || S.source !== 'homr') return; // so liest nur homr
  // Offene Vorschläge von Claude haben Geld gekostet und sind oft besser: Diese Takte bleiben, wie sie sind
  const old = S.extracted, open = [...S.proposals].filter(([mi, p]) => !p.applied && old.measures[mi] && measurePrint(mi) === p.print).map(([mi]) => mi);
  let last = performance.now(), from = 0;
  const pause = async (done) => { if (performance.now() - last < 40) return; show(from + done / 2); await sleep(0); await free(); last = performance.now(); };
  const look = () => ({ xmlText: S.xmlText, extracted: S.extracted, placed: S.placed, pages: S.adjPages, images: S.pages.map((p) => p.gray), assignment: S.assignment, rhythm: S.rhythm, pause });
  const touched = (mi) => S.reviewed.has(mi) || byHand(mi) || !!lastChange(mi);
  const hands = new Set(old.measures.map((m, mi) => mi).filter(touched)), done = new Set();
  /** Ergebnis übernehmen; beide Schritte zusammen sind einmal Strg+Z. */
  const take = (r) => {
    if (!r.changed.size && !r.times?.length) return;
    const now = extractNotes(r.xml), at = new Date().toISOString(), times = r.times || [];
    if (!done.size) { pushUndo(); S.undo.at(-1).auto = true; }
    for (const [mi, { before, reading, diff }] of r.changed) {
      const m = now.measures[mi];
      forgetMeasure(mi, changedNoteIds(diff, now, mi));
      S.corrections.push({ measureIndex: mi, measure: m.number, at, source: 'bild', how: 'von selbst', changes: [...(times.includes(mi) ? [tr`Taktart ${m.timeSig.join('/')} gilt weiter`] : []), ...describeDiff(diff, { timeSig: m.timeSig, staffCount: now.staffCount })], before: readingToText(before), after: readingToText(reading) });
      done.add(mi);
    }
    for (const mi of times) if (!r.changed.has(mi)) { S.corrections.push({ measureIndex: mi, measure: now.measures[mi].number, at, source: 'bild', how: 'von selbst', changes: [tr`Taktart ${now.measures[mi].timeSig.join('/')} gilt weiter`] }); done.add(mi); }
    S.xmlText = r.xml; S.extracted = now;
    evalCache.clear();
    for (const mi of open) S.proposals.set(mi, { ...S.proposals.get(mi), print: measurePrint(mi) }); // die Taktart kann eine andere sein
    recompute(); updateInspector();
  };
  try {
    const triplets = await restoreTriplets({ ...look(), skip: (mi) => hands.has(mi), keep: (mi) => open.includes(mi), known: new Map(open.map((mi) => [mi, lengthOf(S.proposals.get(mi).reading)])) });
    if (S.extracted !== old) return; // inzwischen ist etwas anderes geladen
    take(triplets);
    from = 0.5;
    const next = S.extracted, marks = await restoreMarks({ ...look(), skip: (mi) => hands.has(mi) || open.includes(mi) });
    if (S.extracted !== next) return;
    take(marks);
    S.scanDone = true;
    if (done.size) toast(done.size === 1 ? tr('Leggio hat 1 Takt nach dem Bild berichtigt. Strg+Z nimmt es zurück.') : tr`Leggio hat ${done.size} Takte nach dem Bild berichtigt. Strg+Z nimmt alles zurück.`, { ms: 7000 });
    saveSoon({ beside: false });
  } catch (e) { console.warn('Scan am Bild berichtigen:', e); }
}

/** Taktart, Tonart und Schlüssel nach der PDF setzen; Noten bleiben, wie sie sind. Liefert die betroffenen Takte. */
function applyHeads(how, auto) {
  const h = S.heads;
  if (!h) return [];
  let xml, now;
  try { xml = writeHeads(S.xmlText, S.extracted, h); now = extractNotes(xml); } catch (e) { console.warn('Taktart und Schlüssel eintragen:', e); return []; }
  const open = [...S.proposals].filter(([mi, p]) => !p.applied && S.extracted.measures[mi] && measurePrint(mi) === p.print).map(([mi]) => mi);
  pushUndo();
  if (auto) S.undo.at(-1).auto = true;
  const lines = new Map(), add = (mi, line) => lines.set(mi, [...(lines.get(mi) || []), line]);
  for (const t of h.times || []) add(t.measureIndex, tr`Taktart ${`${t.beats}/${t.type}`} nach der PDF`);
  for (const k of h.keys) add(k.measureIndex, tr('Vorzeichnung nach der PDF'));
  for (const c of h.clefs) add(0, tr`Schlüssel in Zeile ${c.staff + 1} nach der PDF`);
  for (const [mi, changes] of lines) if (!byHand(mi)) S.corrections.push({ measureIndex: mi, measure: S.extracted.measures[mi].number, at: new Date().toISOString(), source: 'pdf', how, changes });
  S.xmlText = xml; S.extracted = now;
  evalCache.clear();
  for (const mi of open) S.proposals.set(mi, { ...S.proposals.get(mi), print: measurePrint(mi) }); // sie haben Geld gekostet
  recompute();
  return h.measures;
}

/**
 * Jedem gedruckten Takt genau einen Takt der Partitur geben (printmeasures.js). Übersehene Taktstriche und verschluckte
 * Takte verschieben sonst alles dahinter. Was schon geprüft oder bezahlt ist, zieht mit um. Liefert die Zahl der Eingriffe.
 */
function alignToPrint(auto) {
  if (S.source === 'pdf') return 0; // da ist jeder Takt der gedruckte; leer gebliebene sähen sonst wie erfundene aus
  try {
    const match = matchMeasures(S.extracted, S.adjPages, S.pages.map((p) => p.glyphs));
    if (!match) return 0;
    const gone = new Set(match.steps.filter((s) => s.op === 'drop' || s.op === 'join').map((s) => s.from));
    if ([...gone].some((mi) => S.reviewed.has(mi) || byHand(mi))) return 0; // daran hat jemand gearbeitet
    const xml = alignMeasures(S.xmlText, match.steps), now = extractNotes(xml);
    const boxOf = (b) => b && [b.page, b.system, Math.round(b.x0), Math.round(b.x1)].join();
    const paid = [...S.proposals].filter(([mi, p]) => !p.applied && S.extracted.measures[mi] && measurePrint(mi) === p.print).map(([mi]) => [match.map[mi], boxOf(S.assignment.boxes[mi])]);
    pushUndo();
    if (auto) S.undo.at(-1).auto = true;
    Object.assign(S, moveReview(S, match.map));
    S.xmlText = xml; S.extracted = now;
    evalCache.clear(); readCache.clear();
    recompute();
    // Vorschläge gelten weiter, wenn sie denselben Ausschnitt des Blatts gesehen haben
    for (const [mi, box] of paid) if (S.proposals.has(mi) && boxOf(S.assignment.boxes[mi]) === box) S.proposals.set(mi, { ...S.proposals.get(mi), print: measurePrint(mi) });
    return match.steps.filter((s) => s.op !== 'keep').length;
  } catch (e) { console.warn('Takte nach der PDF ausrichten:', e); return 0; }
}

/**
 * Mit neuen Zählzeiten steht ein Schlüsselwechsel mitten im Takt oft noch zwischen den falschen Noten. Neu gesetzt wird er nur,
 * wenn danach mehr Noten auf ihren gedruckten Köpfen liegen.
 */
function clefsBetween(xml, changed) {
  const now = extractNotes(xml), moves = (m) => m.notes.some((n) => m.notes.some((o) => o.staff === n.staff && !n.shift && !o.shift && o.clef && n.clef && o.clef.sign !== n.clef.sign));
  if (!changed.some((mi) => now.measures[mi] && moves(now.measures[mi]))) return xml;
  const images = S.pages.map((p) => p.gray), layout = (ex) => layoutNotes(ex, S.adjPages, images, S.assignment, glyphs());
  const off = (ex) => layout(ex).reduce((a, m) => a + m.notes.filter((n) => n.check === 'nohead').length, 0);
  try {
    const next = placeClefs(xml, S.adjPages, glyphs(), layout);
    return off(extractNotes(next)) < off(now) ? next : xml;
  } catch (e) { console.warn('Schlüsselwechsel nach der PDF:', e); return xml; }
}

/** Eindeutige Abweichungen von der PDF eintragen, als ein Schritt zum Zurücknehmen. Liefert die Zahl der Takte. */
function applyPrintFixes({ auto = false } = {}) {
  const how = auto ? 'von selbst' : 'gesammelt';
  const undoAt = S.undo.length, moved = alignToPrint(auto);
  // Erst Taktart, Tonart und Schlüssel: Sind sie falsch, passt kaum eine Note zum Druck
  const heads = applyHeads(how, auto);
  const fixes = printFixes(), reads = readFixes();
  // Ein Schritt zum Zurücknehmen, auch wenn vorher schon Takte oder Zeilenköpfe berichtigt sind
  if (moved && S.undo.length > undoAt + 1) S.undo.length = undoAt + 1;
  if (!(fixes.length || reads.length)) return heads.length + moved;
  const old = S.extracted, whole = new Set(reads), measures = [...new Set(fixes.map((d) => d.measureIndex))].filter((mi) => !whole.has(mi));
  let count = 0;
  const open = [...S.proposals].filter(([mi, p]) => !p.applied && !S.readDiff[mi] && old.measures[mi] && measurePrint(mi) === p.print).map(([mi]) => mi);
  if (!heads.length && !moved) pushUndo(); // sonst gehört beides zu einem Schritt
  if (auto) S.undo.at(-1).auto = true;
  try {
    let xml = fixes.length ? applyPrint(S.xmlText, old, S.print, fixes) : S.xmlText;
    const free = S.readDiff.map((_, mi) => mi).filter((mi) => S.readDiff[mi] && !S.reviewed.has(mi) && !byHand(mi) && !readRejected(mi));
    const written = reads.length ? applyPrintReadings(xml, S.reads, free, S.placed) : { xml, changed: new Map() };
    xml = clefsBetween(written.xml, [...written.changed.keys()]);
    const now = extractNotes(xml);
    count = Math.min(now.measures.length, moved + new Set([...heads, ...measures, ...reads, ...written.changed.keys()]).size);
    for (const mi of new Set([...reads, ...written.changed.keys()])) {
      // gegenüber dem Stand vor dem Knopf; was erst durch die Nachbarn auffiel, steht nur in written
      const { lines, diff, before } = S.readDiff[mi].same ? written.changed.get(mi) : S.readDiff[mi];
      forgetMeasure(mi, changedNoteIds(diff, now, mi));
      S.corrections.push({ measureIndex: mi, measure: old.measures[mi].number, at: new Date().toISOString(), source: 'pdf', how, changes: lines, before: readingToText(before), after: readingToText(S.reads[mi].reading) });
    }
    for (const mi of measures) {
      const ds = fixes.filter((d) => d.measureIndex === mi);
      S.corrections.push({
        measureIndex: mi, measure: old.measures[mi].number, at: new Date().toISOString(), source: 'pdf', how,
        changes: ds.map((d) => { const n = old.measures[mi].notes.find((x) => x.id === d.noteId); return tr`Zeile ${d.staff + 1}: ${noteLabel({ ...n, ...d.to })} statt ${noteLabel(n)}`; }),
      });
      S.fixNotes.delete(mi);
    }
    S.xmlText = xml; S.extracted = now;
    if (!auto) for (const d of fixes) if (!whole.has(d.measureIndex)) S.edited.add(d.noteId);
  } catch (e) {
    S.extracted = old; stepBack();
    toast(tr`Nichts übernommen: ${said(e)}`, { error: true });
    return 0;
  }
  // Offene Vorschläge von Claude gelten weiter, wo die PDF den Takt nicht vollständig hergibt; sie haben Geld gekostet
  evalCache.clear();
  for (const mi of open) S.proposals.set(mi, { ...S.proposals.get(mi), print: measurePrint(mi) });
  recompute();
  for (const mi of open) {
    const p = S.proposals.get(mi);
    try { if (p && !evaluateProposal(mi, p).lines.length) { S.proposals.delete(mi); S.issueState.delete(`fix:${mi}`); } } catch { /* steht auf der Karte */ }
  }
  // Befunde aus Claudes Prüfung, die damit erledigt sind
  for (const ci of S.claudeIssues) if (whole.has(ci.measureIndex) && canPropose(ci) && !S.issueState.has(ci.key)) S.issueState.set(ci.key, 'done');
  const left = new Set((S.print?.diffs || []).map((d) => d.measureIndex));
  for (const ci of S.claudeIssues) {
    const mine = fixes.filter((d) => d.measureIndex === ci.measureIndex);
    if (mine.length && !left.has(ci.measureIndex) && !S.issueState.has(ci.key) && (isClef(ci) ? mine.some((d) => d.clef) : ci.rawKind ? ci.rawKind === 'accidental' : ci.kind === 'Vorzeichen')) S.issueState.set(ci.key, 'done');
  }
  rebuildIssues(); draw();
  return count;
}
function renderIssues() {
  renderFixMeta(); renderSteps();
  const ul = $('#issueList');
  const open = S.issues.filter((i) => i.state === 'open');
  $('#cntOpen').textContent = open.length;
  $('#cntAll').textContent = S.issues.length;
  const shown = S.filter === 'open' ? open : S.issues;
  $('#issuesEmpty').hidden = shown.length > 0;
  $('#issuesEmpty').textContent = !S.extracted ? tr('Noch nichts zu prüfen.') : S.issues.length ? tr('Alles erledigt.') : S.print && S.extracted.measures.every((_, mi) => covered(mi)) ? tr('Jedes gedruckte Zeichen ist in den Noten wiedergefunden.') : tr('Keine Auffälligkeiten. Trotzdem stichprobenartig mit „Blinken“ vergleichen – Pixel- und Taktlängen-Prüfung sehen z. B. keine vertauschten Notenwerte, die sich im Takt ausgleichen.');
  let lastPage = undefined;
  const html = [];
  for (const it of shown) {
    if (it.page !== lastPage) { html.push(`<li class="issue-group">${it.page ? tr`Seite ${esc(it.page)}` : tr('Allgemein')}</li>`); lastPage = it.page; }
    const cls = esc(['issue', it.severity, `src-${it.source}`, `state-${it.state}`, S.selIssue === it.key ? 'sel' : ''].join(' '));
    const srcLabel = it.confirmed ? tr('Pixel + KI') : { pixel: tr('Pixel'), pdf: 'PDF', claude: tr('KI'), abgleich: tr('Abgleich'), regel: tr('Regel') }[it.source] || it.source;
    // Nur die gewählte Stelle ist aufgeklappt: eine Zeile je Takt, damit die Liste zu überblicken bleibt
    if (it.state === 'open' && S.selIssue !== it.key) {
      html.push(`<li class="${cls}" data-key="${esc(it.key)}"><div class="ihead"><b>${esc(it.title)}</b><span class="src">${esc(it.proposal ? tr(TRUST_NAME[trustOf(it)]) : it.source === 'pdf' ? 'PDF' : it.kind)}</span></div></li>`);
      continue;
    }
    if (it.proposal && it.state === 'open') { html.push(proposalCard(it, cls)); continue; }
    const canApply = it.suggest && it.noteId && it.state === 'open';
    const note = it.state === 'open' && fixNote(it.measureIndex);
    const canAsk = it.state === 'open' && canPropose(it);
    html.push(`<li class="${cls}" data-key="${esc(it.key)}">
      <div class="ihead"><b>${esc(it.title)}</b><span class="src">${esc(srcLabel)} · ${esc(it.kind)}</span></div>
      ${it.description ? `<p class="idesc">${esc(it.description)}</p>` : ''}
      ${it.fix ? `<div class="ifix">${esc(it.fix)}</div>` : ''}
      ${note ? `<p class="idesc">${esc(note)}</p>` : ''}
      ${it.state === 'open' ? `<div class="iact">${canApply ? `<button class="btn" data-act="apply">${tr('Übernehmen')}</button>` : ''}${canAsk ? `<button class="btn" data-act="propose"${S.busy || !S.status?.claude.sdk ? ' disabled' : ''} title="${tr('Claude liest diesen Takt neu und schlägt eine Korrektur vor. Geändert wird erst, wenn du bestätigst.')}">${tr('Korrektur vorschlagen')}</button>` : ''}<button class="btn" data-act="done">${tr('Erledigt')}</button><button class="btn" data-act="ignore">${tr('Kein Fehler')}</button></div>` : `<div class="iact"><button class="btn" data-act="reopen"${it.proposal?.applied ? ' hidden' : ''}>${tr('wieder öffnen')}</button></div>`}
    </li>`);
  }
  ul.innerHTML = html.join('');
  drawProofs();
}

$('#issueList').addEventListener('click', (e) => {
  const li = e.target.closest('.issue');
  if (!li) return;
  const it = S.issues.find((i) => i.key === li.dataset.key);
  if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act, line = lineAt(e);
  if (line) { blinkLine(line.it, line.k, BLINK); return; }
  if (act === 'hear') { hearProposal(e.target.closest('[data-hear]').dataset.hear); return; }
  if (act === 'ignore' && it.proposal) { rejectProposal(it); return; }
  if (act === 'done' || act === 'ignore' || act === 'reopen') {
    pushUndo();
    const next = act !== 'reopen' && S.selIssue === it.key ? issueAfter(it) : null;
    S.issueState.set(it.key, act === 'reopen' ? 'open' : act === 'done' ? 'done' : 'ignored');
    rebuildIssues(); draw();
    if (next) focusIssue(S.issues.find((i) => i.key === next.key && i.state === 'open') || next);
    return;
  }
  if (act === 'propose' || act === 'again') { runProposals([it.measureIndex]); return; }
  if (act === 'accept') { acceptProposal(it.measureIndex); return; }
  if (act === 'edit') { editMeasure(it.measureIndex, it.proposal); return; }
  if (act === 'apply') {
    applyPitch(it.noteId, it.suggest, it.source === 'pdf' ? 'pdf' : 'hand');
    S.issueState.set(it.key, 'done');
    rebuildIssues();
    return;
  }
  focusIssue(it);
});

/** Die offene Stelle nach dieser, am Ende wieder von vorn; null, wenn sonst nichts offen ist. */
function issueAfter(it) {
  const open = openIssues(), k = open.findIndex((i) => i.key === it?.key);
  const next = open[(k + 1) % open.length];
  return next && next.key !== it?.key ? next : null;
}
function nextIssue() {
  const open = openIssues();
  if (open.length) focusIssue(issueAfter({ key: S.selIssue }) || open[0]);
}

/** Takt im Blatt zeigen, ohne den Schritt zu wechseln (Wiederholungszeichen, Systeme). */
function showMeasure(mi, page) {
  if (page) showPage(page);
  S.selected = { measureIndex: mi, noteId: null };
  updateInspector(); draw();
  scrollToMeasure({ measureIndex: mi });
}

function focusIssue(it) {
  listener.stop();
  if (S.step !== 3) goStep(3);
  S.side = '';
  S.selIssue = it.key;
  if (it.page) showPage(it.page);
  S.selected = it.measureIndex !== null && it.measureIndex !== undefined ? { measureIndex: it.measureIndex, noteId: it.noteId || null } : null;
  renderIssues();
  updateInspector();
  draw();
  scrollToMeasure(it);
  blinkIssue(it);
  $('#issueList .issue.sel')?.scrollIntoView({ block: it.proposal ? 'start' : 'nearest' });
}

$$('[data-filter]').forEach((b) => (b.onclick = () => {
  S.filter = b.dataset.filter;
  $$('[data-filter]').forEach((x) => x.classList.toggle('active', x === b));
  renderIssues();
}));

// ---------------------------------------------------------------------------------------------
// Anzeige

/** Seite als Canvas: grau zum Lesen (homr, Claude), mit `color` in den Farben der PDF zum Ansehen. Die letzten zwei werden zwischengespeichert. */
const canvasCache = [];
function pageCanvas(pg, { color = false } = {}) {
  const tint = color ? pg.color : null;
  const hit = canvasCache.find((c) => c.pg === pg && c.tint === tint);
  if (hit) return hit.canvas;
  const canvas = document.createElement('canvas');
  canvas.width = pg.width; canvas.height = pg.height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(pg.width, pg.height);
  paintPage(pg.gray, tint, img.data);
  ctx.putImageData(img, 0, 0);
  canvasCache.unshift({ pg, tint, canvas });
  if (canvasCache.length > 2) canvasCache.pop();
  return canvas;
}

function showPage(n) {
  if (!S.pages.length) return;
  stopSpots();
  S.page = Math.max(1, Math.min(S.pages.length, n));
  const pg = S.pages[S.page - 1];
  const cv = $('#cvPage'), ov = $('#cvOverlay');
  cv.width = ov.width = pg.width;
  cv.height = ov.height = pg.height;
  cv.getContext('2d').drawImage(pageCanvas(pg, { color: true }), 0, 0);
  $('#pageInfo').textContent = tr`Seite ${S.page} / ${S.pages.length}`;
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
  $('#zoomInfo').textContent = S.zoom === 1 ? tr('ganze Seite') : S.zoom === 'width' ? tr('Seitenbreite') : `${Math.round((w / f.page) * 100)} %`; // 100 % = ganze Seite
  if (S.step === 4) draw(); // die Schilder bleiben bei jedem Zoom lesbar groß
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
  S.zoomed = true;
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

let signHits = []; // Flächen der Schilder auf dem Blatt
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
  // Geisterköpfe und Befunde nur beim Prüfen; beim Übernehmen zählt der Druck, umrandet ist der gewählte Takt
  if (S.step !== 3) {
    const pm = S.placed.find((p) => p.measureIndex === S.selected?.measureIndex && p.page === S.page);
    if (pm) drawOverlay(ctx, [{ ...pm, notes: [] }], { focusMeasure: pm.measureIndex });
    signHits = S.step === 4 && S.skeleton ? drawSigns(ctx, signTags(), ov.width / ($('#pageBox').clientWidth || ov.width)) : [];
    return;
  }
  // Unter einem Wiederholungszeichen steht kein Kopf, den das Bild bestätigen könnte; hier zählt, dass die PDF verstanden ist
  const understood = (p) => S.reads[p.measureIndex]?.repeats && covered(p.measureIndex) && S.readDiff[p.measureIndex].same;
  drawOverlay(ctx, S.placed.filter((p) => p.page === S.page).map((p) => (understood(p) ? { ...p, status: 'ok' } : p)), {
    opacity: +$('#rngOpacity').value / 100,
    labels: $('#chkLabels').checked,
    boxes: $('#chkBoxes').checked,
    selected: S.selected?.noteId || null,
    focusMeasure: S.selected?.measureIndex ?? null,
    flagged,
    edited: S.edited,
    lengths: new Map((S.rhythm?.measures || []).filter((m) => !S.reviewed.has(m.index)).map((m) => [m.index, lengthMark(m)]).filter(([, t]) => t)),
  });
  if ($('#chkBoxes').checked) drawChords(ctx, chordMarks(S.extracted, S.placed.filter((p) => p.page === S.page), S.chords), +$('#rngOpacity').value / 100);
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
$('#btnZoomSwap').onclick = () => setZoom(S.zoom === 'width' ? 1 : 'width');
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

// ---------------------------------------------------------------------------------------------
// Betroffene Noten blinken lassen

let spotTimer = 0;
const spotSvg = (box, spots) => `<svg class="spots" viewBox="${box.join(' ')}" aria-hidden="true">${spots.map(({ x, y, s, rest, small, gone }) => `<ellipse class="${gone ? 'gone' : ''}" cx="${x}" cy="${y}" rx="${s * (rest ? 1.3 : small ? 0.95 : 1.25)}" ry="${s * (rest ? 2 : small ? 0.8 : 1.05)}" stroke-width="${s * 0.26}"/>`).join('')}</svg>`;
function stopSpots() { clearTimeout(spotTimer); for (const el of $$('.spots')) el.remove(); }
/** Kreise um die Noten, auf dem Blatt und im gedruckten Takt der Karte. Nach `ms` hören sie auf, ohne Angabe erst mit stopSpots. */
function showSpots(spots, { page, rect = null, ms = 0 }) {
  stopSpots();
  if (!spots.length) return;
  const pg = S.pages[S.page - 1];
  if (page === S.page && pg) $('#pageBox').insertAdjacentHTML('beforeend', spotSvg([0, 0, pg.width, pg.height], spots));
  if (rect) $('#issueList .issue.sel .pfig-print')?.insertAdjacentHTML('beforeend', spotSvg(rect, spots));
  if (ms) spotTimer = setTimeout(stopSpots, ms);
}
const BLINK = 4200; // sechsmal, danach steht das Blatt wieder ruhig
function blinkIssue(it) {
  stopSpots();
  const pm = S.placed.find((p) => p.measureIndex === it.measureIndex);
  if (it.proposal && it.state === 'open') blinkLine(it, null, BLINK);
  else if (it.noteId && pm) showSpots(spotOf(pm, it.noteId), { page: pm.page, ms: BLINK });
}
/** Eine Zeile der Änderungsliste (k) oder alle (null). */
function blinkLine(it, k, ms = 0) {
  let v;
  try { v = evaluateProposal(it.measureIndex, it.proposal); } catch { return; } // steht auf der Karte
  const pm = S.placed.find((p) => p.measureIndex === it.measureIndex);
  showSpots(k === null ? v.spots.flat() : v.spots[k] || [], { page: pm?.page, rect: v.rect, ms });
}
const lineAt = (e) => { const li = e.target.closest?.('[data-line]'), it = li && S.issues.find((i) => i.key === S.selIssue && i.proposal); return it ? { it, k: Number(li.dataset.line) } : null; };
$('#issueList').addEventListener('pointerover', (e) => { const l = e.pointerType !== 'touch' && lineAt(e); if (l) blinkLine(l.it, l.k); });
$('#issueList').addEventListener('pointerout', (e) => { if (e.pointerType !== 'touch' && lineAt(e)) stopSpots(); });

// ---------------------------------------------------------------------------------------------
// Takt anhören

synth.setSound(loadSettings().sound); // wie im Notenpult gewählt
const listener = createListener(synth);
function markListening() { for (const b of $$('[data-hear]')) { const on = b.dataset.hear === listener.key; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); } }
function hear(key, reading, more = {}) {
  if (!tonesOf(reading).length) { listener.stop(); toast(tr('In diesem Takt stehen nur Pausen.')); return; }
  listener.play(key, reading, { bpm: quarterBpm(pieceTempo()), ...more, onEnd: () => { more.onEnd?.(); markListening(); } })
    .catch((e) => toast(tr`Der Takt lässt sich nicht abspielen: ${said(e)}`, { error: true }));
  markListening();
}
/** `now:12` oder `then:12`: der Takt, wie er ist, oder wie Claude ihn liest. */
function hearProposal(key) {
  const [side, mi] = key.split(':');
  hear(key, side === 'then' ? S.proposals.get(Number(mi)).reading : currentReading(S.xmlText, S.extracted, Number(mi)));
}
const PLAY = '<svg class="i" aria-hidden="true"><use href="#i-play"/></svg>';
$('#btnHear').onclick = () => { if (S.selected && S.xmlText) hear('sheet', currentReading(S.xmlText, S.extracted, S.selected.measureIndex)); };

let blinkTimer = null;
$('#btnBlink').onclick = () => toggleBlink();
function stopBlink() {
  clearInterval(blinkTimer); blinkTimer = null;
  document.body.classList.remove('blink-orig', 'blink-xml');
  $('#btnBlink').setAttribute('aria-pressed', 'false');
}
function toggleBlink() {
  if (blinkTimer) { stopBlink(); return; }
  $('#btnBlink').setAttribute('aria-pressed', 'true');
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
  // Beim Ändern der Reihenfolge wählt ein Klick den Takt; auf ein Schild getippt, geht das Ändern auf
  const sign = S.step === 4 && signHits.find((h) => x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1);
  if (sign || (S.step === 4 && S.side === 'order')) {
    const mi = sign ? sign.measureIndex : hit?.measure.measureIndex;
    if (mi === undefined) return;
    S.selected = { measureIndex: mi, noteId: null };
    if (S.side === 'order') { renderOrder(); draw(); } else openSide('order');
    return;
  }
  if (hit && S.step !== 3) goStep(3); // wer in die Noten tippt, will sie prüfen
  S.selected = hit ? { measureIndex: hit.measure.measureIndex, noteId: hit.note?.id || null } : null;
  S.selIssue = null;
  updateInspector();
  renderIssues();
  draw();
});

$('#cvOverlay').addEventListener('dblclick', () => { if (S.selected && S.step === 3) editMeasure(S.selected.measureIndex); });

function selectedNote() {
  if (!S.selected?.noteId) return null;
  const pm = S.placed.find((p) => p.measureIndex === S.selected.measureIndex);
  return pm?.notes.find((n) => n.id === S.selected.noteId) || null;
}

/** Geht die Taktlänge nicht auf? Auftakte und andere erklärbare Teiltakte zählen nicht. */
const lengthBad = (r) => !!lengthMark(r);
/** Taktart zum Rechnen: Ein freier Takt ist immer so lang wie das, was darin steht. */
const sigOf = (m, reading) => (m.free ? [Math.round(1e6 * Math.max(...lengths(reading, [4, 4]).map((x) => x.sum))) / 1e6, 4] : m.timeSig);

let stripFor = { xml: null, mi: null, html: '' };
/** Längenstreifen eines Takts der jetzigen Partitur; das Lesen kostet bei langen Stücken etwas Zeit. */
function measureStrip(mi) {
  if (stripFor.xml !== S.xmlText || stripFor.mi !== mi) {
    let html = '';
    try { const now = currentReading(S.xmlText, S.extracted, mi); html = rhythmStrip(now, sigOf(S.extracted.measures[mi], now), { bad: lengthBad(S.rhythm?.measures[mi]) }); } catch (e) { console.warn('Längenstreifen:', e); }
    stripFor = { xml: S.xmlText, mi, html };
  }
  return stripFor.html;
}

function updateInspector() {
  $('#btnUndo').disabled = !S.undo.length;
  const insp = $('#inspector');
  if (!S.selected || !S.extracted) { insp.hidden = true; return; }
  insp.hidden = false;
  const m = S.extracted.measures[S.selected.measureIndex];
  const n = selectedNote();
  const pm = S.placed.find((p) => p.measureIndex === S.selected.measureIndex);
  $('#inspTitle').textContent = !n ? tr`Takt ${m?.number}` : lang() === 'de' ? `${noteLabel(n.note)} (${noteSign(n.note)})` : noteSign(n.note);
  const checkTxt = { ok: tr('Kopf gefunden'), weak: tr('unsicher'), offstep: tr('eine Stufe daneben?'), nohead: tr('kein Kopf gefunden') }[n?.check] || '';
  $('#inspInfo').textContent = n ? `${tr`Takt ${m.number}, Zeile ${n.staff + 1}`}${VALUE_NAME[n.note.type] ? ', ' + tr(VALUE_NAME[n.note.type]) : ''}${checkTxt ? ' · ' + checkTxt : ''}` : S.reviewed.has(S.selected.measureIndex) ? tr('geprüft') : '';
  $('#inspInfo').title = m ? measureToText(m, null, tr) : '';
  // Längen nur, wo sie nicht aufgehen; sonst stehen sie im Takt-Editor
  $('#inspStrip').innerHTML = m && lengthBad(S.rhythm?.measures[S.selected.measureIndex]) ? measureStrip(S.selected.measureIndex) : '';
  for (const b of $$('[data-edit]')) b.disabled = b.dataset.edit !== 'ok' && !n;
  for (const b of $$('[data-box]')) b.disabled = !pm?.box;
  $('#btnEditMeasure').disabled = !pm?.box;
  $('#btnHear').disabled = !m;
}

function pushUndo() {
  S.undo.push({
    xml: S.xmlText, edited: new Set(S.edited), reviewed: new Set(S.reviewed), issueState: new Map(S.issueState),
    claudeIssues: S.claudeIssues.map((i) => ({ ...i })), proposals: new Map([...S.proposals].map(([k, p]) => [k, { ...p }])), corrections: S.corrections.slice(), at: Date.now(), boxEdits: { ignore: new Set(S.boxEdits.ignore), merge: new Set(S.boxEdits.merge) },
  });
  if (S.undo.length > 100) S.undo.shift();
  $('#btnUndo').disabled = false;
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

function applyPitch(noteId, p, source = 'hand') {
  try {
    pushUndo();
    S.xmlText = applyEdits(S.xmlText, [{ id: noteId, op: 'pitch', step: p.step, alter: p.alter, octave: p.octave }]);
    S.edited.add(noteId);
    const mi = +noteId.split(':')[0], n = S.extracted.measures[mi].notes.find((x) => x.id === noteId);
    noteChange(mi, [`${noteLabel({ ...n, ...p })} ← ${noteLabel(n)}`], source);
    recompute(); updateInspector();
  } catch (e) { toast(said(e), { error: true }); }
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
  const cur = n.note, fifths = S.extracted.measures[mi]?.staffFifths[cur.staff] || 0;
  if (kind === 'up' || kind === 'down') applyPitch(n.id, shiftStep(cur, kind === 'up' ? 1 : -1, fifths));
  else if (kind === 'sharp' || kind === 'flat') {
    const alter = Math.max(-2, Math.min(2, (cur.alter || 0) + (kind === 'sharp' ? 1 : -1)));
    applyPitch(n.id, { step: cur.step, octave: cur.octave, alter });
  } else if (kind === 'delete') {
    pushUndo();
    const removesElement = removesNoteElement(n);
    S.xmlText = applyEdits(S.xmlText, [{ id: n.id, op: 'delete' }]);
    noteChange(mi, [`− ${noteLabel(cur)}`]);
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
  toast(b.dataset.box === 'ignore' ? tr('Kasten wird übersprungen – Takte rücken nach.') : tr('Kästen verbunden.'));
}));
$('#btnUndo').onclick = undo;
function undo() {
  if (S.busy) { toast(tr('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.')); return; }
  stepBack();
}

function stepBack() {
  const u = S.undo.pop();
  if (!u) return;
  const before = S.xmlText;
  if (u.auto) S.autoOff = true;
  S.xmlText = u.xml; S.edited = u.edited; S.reviewed = u.reviewed; S.boxEdits = u.boxEdits;
  S.issueState = u.issueState; S.claudeIssues = u.claudeIssues;
  // Vorschläge, die erst nach diesem Schritt kamen, behalten (sie haben Geld gekostet); veraltete fallen in recompute weg
  for (const [mi, p] of S.proposals) if (p.at > u.at && !p.applied) u.proposals.set(mi, p);
  const filed = S.xmlText !== before || S.corrections.length !== u.corrections.length;
  S.proposals = u.proposals; S.corrections = u.corrections;
  recompute(); updateInspector();
  if (filed) saveSoon();
}

window.addEventListener('keydown', (e) => {
  if (!$('#dlgSettings').hidden) { if (e.key === 'Escape') $('#dlgSettings').hidden = true; return; }
  if (editor.isOpen || !$('#dlgEdit').hidden) return; // eigene Tasten, siehe editor.js
  if (!$('#dlgOverview').hidden) {
    if (e.key === 'Escape') closeOverview();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); renderOverview(); }
    return;
  }
  if (e.target.matches('input, select, textarea')) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return; // Browser-Kürzel nicht abfangen
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('button, a, summary, details, [role="button"], [tabindex]')) return; // Enter/Leertaste gehören dem Element
  if (picking()) return;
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
    case 'Enter': {
      // Auf einem offenen Vorschlag bestätigt Enter die Korrektur, nicht „Takt passt“
      const pr = S.issues.find((i) => i.key === S.selIssue && i.proposal && i.state === 'open');
      let ok = false;
      if (pr) try { ok = evaluateProposal(pr.measureIndex, pr.proposal).ok; } catch { /* lässt sich nicht einsetzen: steht auf der Karte */ }
      if (ok) acceptProposal(pr.measureIndex);
      else if (pr) toast(tr('Dieser Vorschlag hat Warnungen. Bitte rechts mit dem Knopf entscheiden.'));
      else if (S.selected) editSelected('ok');
      break;
    }
    case 'Escape': stopSpots(); listener.stop(); if (S.side) { openSide(''); break; } S.selected = null; S.selIssue = null; updateInspector(); renderIssues(); draw(); break;
    case 'e': case 'E': if (S.step !== 3) break; if (S.selected) { e.preventDefault(); editMeasure(S.selected.measureIndex); } else if (S.placed?.length) toast(tr('Erst einen Takt anklicken, dann E drücken.')); break;
    case 'b': case 'B': toggleBlink(); break;
    case 'l': case 'L': $('#chkLabels').checked = !$('#chkLabels').checked; draw(); break;
    case '0': setZoom(1); break;
    case '+': case '=': zoomIn(); break;
    case '-': zoomOut(); break;
    case 'n': case 'N': { // nächste offene Stelle
      nextIssue();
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

function price(model) { return Object.hasOwn(PRICES, model) ? PRICES[model] : PRICES[DEFAULT_MODEL]; }

/** Grobe Kosten einer Anfrage in $; bei „niedrig“ denkt das Modell etwa halb so viel. */
function estimate(model, tokensIn, tokensOut) {
  const [pi, po] = price(model);
  return (tokensIn * pi + tokensOut * ($('#selEffort').value === 'low' ? 0.5 : 1) * po) / 1e6;
}

function addUsage(r) {
  const u = r.usage || {};
  const [pi, po] = price(r.model);
  S.usage.in += u.input_tokens || 0;
  S.usage.out += u.output_tokens || 0;
  S.usage.cost += ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6;
  $('#checkMeta').textContent = tr`Claude hat bisher ${euro(S.usage.cost)} gekostet.`;
  $('#checkMeta').title = tr`${S.usage.in.toLocaleString(locale())} Token rein, ${S.usage.out.toLocaleString(locale())} raus`;
}

$('#btnCheckPage').onclick = () => runCheck([S.page]);
$('#btnCheckAll').onclick = () => runCheck(S.pages.map((p) => p.num));

const failedText = (n) => (n ? tr`, ${n} fehlgeschlagen` : '');

async function runCheck(pageNums) {
  if (!S.extracted) return;
  const onlySuspect = $('#chkOnlySuspect').checked;
  const jobs = [];
  for (const pn of pageNums) {
    const pg = S.pages[pn - 1];
    S.adjPages[pn - 1].systems.forEach((sys, si) => {
      const placed = S.placed.filter((p) => p.page === pn && p.system === si);
      if (!placed.length) return;
      // Offen ist ein Befund, ein Takt, den die PDF nicht vollständig hergibt, oder (beim Scan) ein Verdacht
      const undecided = (p) => S.issues.some((i) => i.state === 'open' && i.measureIndex === p.measureIndex) || (S.print ? !S.readDiff[p.measureIndex] : p.status !== 'ok' || S.suspicion[p.measureIndex]?.level);
      if (onlySuspect && !placed.some(undecided)) return;
      jobs.push({ pn, pg, sys, si, placed });
    });
  }
  if (!jobs.length) { toast(onlySuspect ? tr('Hier ist nichts mehr offen, was Claude prüfen müsste.') : tr('Nichts zu prüfen.')); return; }
  const model = $('#selModel').value;
  const est = jobs.length * estimate(model, 2600, 1800);
  if (jobs.length > 3 && !confirmCost(costWarning() + tr`${jobs.length} Systeme mit ${model} prüfen: geschätzt ${euro(est)}. Fortfahren?`)) return;
  S.side = ''; // zurück zur Prüfliste, dort kommen die Befunde an
  S.busy = true; updateButtons();
  const total = jobs.length;
  const checked = new Set(jobs.flatMap((j) => j.placed.map((p) => p.measureIndex)));
  const staffNames = Array.from({ length: S.extracted.staffCount }, (_, k) => `Zeile ${k + 1}`);
  let done = 0, failed = 0;
  const show = () => runPart(tr`${done} von ${total} Systemen fertig` + failedText(failed), done / total, 2 / total); // zwei Anfragen laufen nebeneinander
  startRun(3, tr('Claude vergleicht mit dem Druck')); show();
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
        const facts = (S.rhythm?.issues || []).filter((i) => j.placed.some((p) => p.measureIndex === i.measureIndex)).map((i) => `${i.title}: ${i.description}`);
        const r = await api('/api/validate', { method: 'POST', json: { image: orig.dataUrl, overlay: over.dataUrl, text, facts, style: $('#selStyle').value, model, effort: $('#selEffort').value, pageInfo: `page ${j.pn}, system ${j.si + 1}` } });
        addUsage(r);
        ingestClaude(j, orig, r.data);
      } catch (e) {
        failed++;
        toast(`${tr`Seite ${j.pn}, System ${j.si + 1}`}: ${said(e)}`, { error: true, ms: 6000 });
        if (/Schlüssel|Zugang|401/.test(e.message)) { jobs.length = 0; }
      }
      done++;
      show();
      rebuildIssues(); draw();
    }
  };
  try { await Promise.all([worker(), worker()]); } finally {
    endRun(); idle();
    addUsage({ usage: {}, model });
    const fin = document.createElement('div');
    fin.textContent = `${tr`Fertig: ${done} Systeme geprüft`}${failedText(failed)}.`;
    $('#checkMeta').append(fin);
    // Claude übersieht falsche Taktlängen; gerechnet ist gerechnet
    const wrong = [...checked].filter((mi) => lengthBad(S.rhythm?.measures[mi])).length;
    if (wrong) fin.append(` ${wrong === 1 ? tr('1 Takt geht rechnerisch nicht auf und bleibt offen, egal was Claude dazu sagt.') : tr`${wrong} Takte gehen rechnerisch nicht auf und bleiben offen, egal was Claude dazu sagt.`}`);
  }
  // Gleich weiter: zu den betroffenen Takten Korrekturen vorschlagen lassen
  const fix = fixableMeasures().filter((mi) => checked.has(mi));
  if (fix.length && failed < total && $('#chkAutoFix').checked) await runProposals(fix);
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
    const kind = { pitch: tr('Tonhöhe'), accidental: tr('Vorzeichen'), octave: tr('Oktave'), rhythm: tr('Rhythmus'), missing_note: tr('fehlt'), extra_note: tr('zu viel'), rest: tr('Pause'), tie: tr('Bindung'), clef: tr('Schlüssel'), key: tr('Tonart'), time: tr('Taktart'), barline: tr('Taktstrich'), measure_alignment: tr('Zuordnung'), chord_symbol: tr('Akkord'), other: tr('Sonstiges') }[iss.kind] || iss.kind;
    S.claudeIssues.push({
      key: `ai:${base}:${iss.measure}:${iss.kind}:${k}:${iss.found}`, sysKey: base, source: 'claude', kind, rawKind: iss.kind,
      measureIndex: pm ? pm.measureIndex : null, number: iss.measure, page: job.pn, x, y, noteId, suggest,
      severity: ['low', 'medium', 'high'].includes(iss.severity) ? iss.severity : 'medium',
      title: iss.staff ? tr`Takt ${iss.measure}, Zeile ${iss.staff}` : tr`Takt ${iss.measure}`,
      description: iss.description,
      fix: [iss.found && tr`erkannt: ${iss.found}`, iss.expected && tr`im Bild: ${iss.expected}`].filter(Boolean).join(' · '),
    });
  });
  if ((!data.issues || !data.issues.length) && data.overall === 'ok') {
    for (const p of job.placed) S.kiReviewed.add(p.measureIndex);
  }
}

// ---------------------------------------------------------------------------------------------
// Korrekturvorschläge: Claude liest einen Takt neu, geprüft wird lokal, eingesetzt erst nach Bestätigung

/** Befunde, die ein neu gelesener Takt beheben kann (Schlüssel, Taktstriche, Akkordsymbole nicht). */
const NOTE_KINDS = new Set(['pitch', 'accidental', 'octave', 'rhythm', 'missing_note', 'extra_note', 'rest', 'tie']);
const NOTE_KINDS_DE = new Set(['Tonhöhe', 'Vorzeichen', 'Oktave', 'Rhythmus', 'fehlt', 'zu viel', 'Pause', 'Bindung']); // gespeicherte Stände ohne rawKind, immer deutsch
const isClef = (it) => (it.rawKind ? it.rawKind === 'clef' : it.kind === 'Schlüssel');
function canPropose(it) {
  if (it.proposal || it.key === readKey(it.measureIndex) || it.measureIndex === null || it.measureIndex === undefined || !S.assignment?.boxes[it.measureIndex]) return false;
  return it.source === 'pixel' || it.source === 'pdf' || it.source === 'regel' || (it.source === 'claude' && (it.rawKind ? NOTE_KINDS.has(it.rawKind) : NOTE_KINDS_DE.has(it.kind)));
}

/** Takte mit offenem Befund von Claude oder der Taktlängen-Prüfung, die noch keinen Vorschlag haben. */
function fixableMeasures() {
  return [...new Set(S.issues.filter((i) => i.state === 'open' && canPropose(i) && i.severity !== 'low' && (i.source !== 'pixel' || i.confirmed)
    && !S.readDiff[i.measureIndex] // was die PDF vollständig hergibt, braucht keine Anfrage
    && !fixNote(i.measureIndex) && !(S.proposals.has(i.measureIndex) && !S.proposals.get(i.measureIndex).applied)).map((i) => i.measureIndex))].sort((a, b) => a - b);
}

/** Hinweis zum Takt, solange er unverändert ist. */
function fixNote(mi) {
  const f = S.fixNotes.get(mi);
  return f && S.extracted?.measures[mi] && f.print === measurePrint(mi) ? f.text : '';
}

/** Überschrift eines Befunds ohne die Taktnummer; Befunde bleiben in der Sprache, in der sie entstanden sind. */
const withoutBar = (title) => title.replace(/^(Takt|Bar) [^,:]*[,:]?\s*/, '');
const measurePrint = (mi) => fingerprint(S.extracted.measures[mi], S.assignment.boxes[mi]);

/** Nur diesen Takt einer Fassung auf die Seite legen (mit Pixelprüfung). */
function placeMeasure(xmlText, mi) {
  const extracted = extractNotes(xmlText);
  const boxes = S.assignment.boxes.map((b, i) => (i === mi ? b : null));
  const images = S.pages.map((p) => p.gray), placed = layoutNotes(extracted, S.adjPages, images, { ...S.assignment, boxes }, glyphs());
  let suspicion = null;
  try { suspicion = assessMeasures(extracted, checkRhythm(xmlText), S.adjPages, images, placed)[mi]; } catch (e) { console.warn('Fehlerverdacht:', e); }
  return { extracted, pm: placed[mi], suspicion };
}

const SHARP = 3; // so viel feiner als das Seitenbild: die 5400 Pixel, mit denen Noten üblicherweise gescannt sind
const sharpCache = { hash: null, doc: null, bands: new Map() };
/**
 * Eine Notenzeile frisch aus der PDF, in voller Schärfe. Das Seitenbild ist zum Rechnen verkleinert, kleine Vorzeichen
 * verschwimmen darin. `gray` ohne farbige Eintragungen, `color` mit ihnen.
 * @returns {Promise<{gray:HTMLCanvasElement, color:HTMLCanvasElement, y0:number, k:number}>} k: Pixel je Seitenpixel
 */
function sharpBand(pn, si) {
  const c = sharpCache;
  if (c.hash !== S.pdf.hash) {
    dropSharp();
    c.hash = S.pdf.hash; c.doc = openPdfDocument(S.pdf.bytes);
  }
  const key = `${pn}:${si}`;
  if (!c.bands.has(key)) c.bands.set(key, (async () => {
    const pg = S.pages[pn - 1], sys = S.adjPages[pn - 1].systems[si], page = await (await c.doc).getPage(pg.num);
    const y0 = Math.max(0, Math.floor(sys.top - 14 * sys.spacing)), y1 = Math.min(pg.height, Math.ceil(sys.bottom + 14 * sys.spacing));
    const color = document.createElement('canvas');
    color.width = pg.width * SHARP; color.height = (y1 - y0) * SHARP;
    const ctx = color.getContext('2d', { willReadFrequently: true });
    const viewport = page.getViewport({ scale: (pg.width * SHARP) / page.getViewport({ scale: 1 }).width, offsetY: -y0 * SHARP });
    await page.render({ canvas: color, canvasContext: ctx, viewport, background: 'rgb(255,255,255)' }).promise;
    const id = ctx.getImageData(0, 0, color.width, color.height), lum = toGray(id.data, color.width, color.height);
    // Ob Farbe verschwindet, ist für die ganze Seite entschieden: Auch der Ausschnitt folgt dem Seitenbild
    paintPage({ data: pg.color && pg.color.lum !== pg.gray.data ? withoutColor(id.data, lum) : lum, width: color.width, height: color.height }, null, id.data);
    const gray = document.createElement('canvas');
    gray.width = color.width; gray.height = color.height;
    gray.getContext('2d').putImageData(id, 0, 0);
    return { gray, color, y0, k: SHARP };
  })());
  if (c.bands.size > 3) c.bands.delete(c.bands.keys().next().value); // je Zeile rund 100 MB; drei Anfragen laufen nebeneinander
  return c.bands.get(key);
}
function dropSharp() {
  sharpCache.doc?.then((d) => d.loadingTask.destroy()).catch(() => {});
  Object.assign(sharpCache, { hash: null, doc: null, bands: new Map() });
}

/** Die ganze Notenzeile mit Marken am gefragten Takt: Hier sieht Claude Tonartwechsel und Bögen von nebenan. */
function lineOf(pm, band) {
  const pg = S.pages[pm.page - 1], sys = S.adjPages[pm.page - 1].systems[pm.system], s = sys.spacing;
  const x0 = Math.max(0, sys.x0 - 2 * s), x1 = Math.min(pg.width, sys.x1 + 1.5 * s), y0 = Math.max(band.y0, sys.top - 6 * s), y1 = Math.min(band.y0 + band.color.height / band.k, sys.bottom + 6 * s);
  const c = document.createElement('canvas'), k = 2400 / (x1 - x0);
  c.width = 2400; c.height = Math.round((y1 - y0) * k);
  const ctx = c.getContext('2d');
  ctx.drawImage(band.color, x0 * band.k, (y0 - band.y0) * band.k, (x1 - x0) * band.k, (y1 - y0) * band.k, 0, 0, c.width, c.height);
  ctx.fillStyle = '#d81b9a';
  for (const x of [pm.box.x0, pm.box.x1]) for (const y of [0, c.height - 1.5 * s * k]) ctx.fillRect((x - x0) * k - 4, y, 8, 1.5 * s * k);
  return c.toDataURL('image/png');
}

/**
 * Ausschnitt eines Takts mit blauen Marken an den Taktgrenzen, optional mit Systemanfang (für Claude)
 * und eingezeichneten Noten; `color`: in den Farben der PDF, zum Ansehen. Der Rand zeigt etwas vom Nachbartakt: So sieht man, ob der Kasten sitzt.
 */
function cropMeasure(pm, { header = false, overlay = null, edited = null, selected = null, bows = undefined, width = 1500, color = false, band = null, margin = 2.5 } = {}) {
  const pg = S.pages[pm.page - 1];
  const sys = S.adjPages[pm.page - 1].systems[pm.system];
  const s = sys.spacing, W = pg.width;
  // Hohe Hilfslinien und 8va-Zeichen gehören dazu; in der PDF steht, wie weit sie reichen
  const mine = (pg.glyphs || []).filter((g) => ['head', 'ottava'].includes(g.type) && g.x > pm.box.x0 - s && g.x < pm.box.x1 && g.y > sys.top - 12 * s && g.y < sys.bottom + 12 * s
    && S.adjPages[pm.page - 1].systems.every((o) => o === sys || Math.abs(g.y - (sys.top + sys.bottom) / 2) < Math.abs(g.y - (o.top + o.bottom) / 2))).map((g) => g.y);
  const y0 = Math.max(0, Math.round(Math.min(sys.top - 5 * s, ...mine.map((y) => y - 2.5 * s)))), y1 = Math.min(pg.height, Math.round(Math.max(sys.bottom + 5 * s, ...mine.map((y) => y + 2.5 * s))));
  const x0 = Math.max(0, Math.round(pm.box.x0 - margin * s)), x1 = Math.min(W, Math.round(pm.box.x1 + margin * s));
  const m = S.extracted.measures[pm.measureIndex];
  const hx0 = Math.max(0, Math.round(sys.x0 - 1.5 * s)), hx1 = Math.round(sys.x0 + (6 + Math.abs(m.keyFifths)) * s);
  const hw = header && hx1 < x0 ? hx1 - hx0 : 0, bar = hw ? Math.round(s) : 0;
  const w = hw + bar + x1 - x0, h = y1 - y0;
  const k = Math.min(band ? 6 : 3, width / w);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const ctx = c.getContext('2d');
  ctx.scale(k, k);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  const src = band ? (color ? band.color : band.gray) : pageCanvas(pg, { color });
  const paint = (x, wide, to) => (band ? ctx.drawImage(src, x * band.k, (y0 - band.y0) * band.k, wide * band.k, h * band.k, to, y0, wide, h) : ctx.drawImage(src, x, y0, wide, h, to, y0, wide, h));
  ctx.translate(0, -y0);
  if (hw) { paint(hx0, hw, 0); ctx.fillStyle = '#2456c8'; ctx.fillRect(hw + bar * 0.3, y0, bar * 0.4, h); }
  ctx.translate(hw + bar - x0, 0);
  paint(x0, x1 - x0, x0);
  ctx.strokeStyle = '#2456c8'; ctx.lineWidth = Math.max(2, s * 0.25);
  for (const x of [pm.box.x0, pm.box.x1]) for (const [a, b] of [[y0, sys.top - 3 * s], [sys.bottom + 3 * s, y1]]) { ctx.beginPath(); ctx.moveTo(x, a); ctx.lineTo(x, b); ctx.stroke(); }
  if (overlay) {
    ctx.beginPath(); ctx.rect(x0, y0, x1 - x0, h); ctx.clip();
    drawOverlay(ctx, [overlay], { opacity: 0.8, boxes: false, selected, edited: edited || undefined, bows });
  }
  return { canvas: c, rect: [x0, y0, w, h], get dataUrl() { return c.toDataURL('image/png'); }, header: !!hw, toPage: (fx, fy) => ({ x: fx * w - hw - bar + x0, y: fy * h + y0 }) };
}

/** Claude nach einem Takt fragen und die Antwort lokal prüfen. Ändert die Partitur nicht. */
async function requestProposal(mi, model, effort) {
  const pm = S.placed.find((p) => p.measureIndex === mi);
  if (!pm?.box) throw new Error(tr('kein Taktkasten auf der Seite'));
  const m = S.extracted.measures[mi], print = measurePrint(mi), hash = S.pdf.hash;
  const findings = S.issues.filter((i) => i.measureIndex === mi && i.state === 'open' && !i.proposal);
  const old = S.issues.find((i) => i.proposal && i.measureIndex === mi);
  const befunde = [...findings, ...(old?.absorbed || [])].map((i) => [withoutBar(i.title), i.description, i.fix].filter(Boolean).join(' – '));
  // Ein übersehener Schlüsselwechsel gilt weiter: offene Schlüsselbefunde der letzten Takte mitgeben
  for (const i of S.issues) {
    if (isClef(i) && i.state === 'open' && !i.proposal && Number.isInteger(i.measureIndex) && i.measureIndex < mi && i.measureIndex >= mi - 3) {
      befunde.push(`Clef finding in measure ${S.extracted.measures[i.measureIndex].number}, ${mi - i.measureIndex} measure(s) earlier; it still applies here unless a later clef cancels it: ${[i.description, i.fix].filter(Boolean).join(' – ')}`);
    }
  }
  const read = (i) => (S.extracted.measures[i] ? currentReading(S.xmlText, S.extracted, i) : undefined), around = { prev: read(mi - 1), current: read(mi), next: read(mi + 1) };
  const near = (i, reading) => { const o = S.extracted.measures[i]; return reading && `Measure ${o.number}${o.keyFifths !== m.keyFifths ? ` (key signature ${o.keyFifths}, positive = sharps)` : ''}:\n${readingToText(reading)}`; };
  // Geht die PDF nicht noch einmal auf, muss das Seitenbild reichen
  const band = await sharpBand(pm.page, pm.system).catch((e) => { console.warn('Notenzeile scharf zeichnen:', e); return null; });
  if (S.pdf?.hash !== hash) return;
  const margin = band ? 7 : 2.5, image = cropMeasure(pm, { header: !band, band, margin }), scanned = !hasPrintedNotes();
  const r = await api('/api/correct', { method: 'POST', json: {
    image: image.dataUrl, header: image.header, overlay: cropMeasure(pm, { header: !band, band, margin, overlay: pm, width: 1000 }).dataUrl, line: band ? lineOf(pm, band) : undefined,
    style: scanned && $('#selStyle').value === 'engraved' ? 'scan' : $('#selStyle').value, model, effort,
    number: m.number, timeSig: m.timeSig, keyFifths: m.keyFifths, clefs: m.clefs,
    current: readingToText(around.current), findings: befunde, prev: near(mi - 1, around.prev), next: near(mi + 1, around.next),
    questions: questionsFor(around), signs: scanned ? signsSeen({ pm, img: S.pages[pm.page - 1].gray }) : [], printed: S.print && S.reads[mi]?.ink?.length ? inkText(S.reads[mi].ink) : undefined,
  } });
  addUsage(r);
  if (S.pdf?.hash !== hash || !S.extracted?.measures[mi] || measurePrint(mi) !== print) return; // inzwischen von Hand geändert
  const d = r.data;
  S.fixNotes.delete(mi);
  const say = (text) => S.fixNotes.set(mi, { text, print });
  let after;
  try { after = validateReading(d.reading); } catch (e) { say(tr`Claudes Vorschlag war nicht verwendbar: ${said(e)}`); return; }
  const done = completeTuplets(after, m.timeSig);
  const base = { reading: done.reading, filled: done.filled, match: d.measure_match, confidence: d.confidence, key: Number.isInteger(d.key_fifths) ? d.key_fifths : undefined, unsure: (d.answers || []).some((a) => a.answer === 'unsure'), note: d.note, model: r.model || model, effort, print, at: Date.now() };
  let v;
  try { v = evaluateProposal(mi, base); } catch (e) { say(tr`Claudes Vorschlag passt nicht zur Partitur: ${said(e)}`); return; }
  if (!v.lines.length) {
    S.proposals.delete(mi);
    say(`${d.measure_match === 'other' ? tr('Claude meint, der Bildausschnitt zeigt einen anderen Takt. Bitte den Taktkasten prüfen.') : tr('Claude hat den Takt neu gelesen und würde nichts ändern.')} ${d.note}${lengthBad(S.rhythm?.measures[mi]) ? ` ${tr('Das stimmt so nicht: Die Taktlänge geht nicht auf.')}` : ''}`);
    return;
  }
  // Passt der Vorschlag schlechter zu den Zeichen der PDF als das, was schon dasteht, hilft er niemandem
  const now = offPrint(printOfMeasure(S.extracted, pm, mi)), then = offPrint(v.print);
  if (then > now) {
    S.proposals.delete(mi);
    say(tr`Claudes Vorschlag passt schlechter zum Druck als der jetzige Stand (${then} statt ${now} Abweichungen) und ist verworfen.`);
    return;
  }
  S.proposals.set(mi, base);
  S.issueState.delete(`fix:${mi}`);
}

const evalCache = new Map(); // Takt-Index → { p, v }; gilt, solange der Takt unverändert ist (sonst fällt der Vorschlag weg)
/** Wo eine Änderung im Blatt steht, je Zeile der Liste: neue und geänderte Noten an ihrem neuen Platz, entfallene am alten. */
function spotsOf(changes, after, placedAfter, before, placedBefore) {
  const used = new Set(), gone = new Set();
  return changes.map(({ of }) => of.flatMap(({ staff, from, to }) => {
    const n = to ? findNote(after, staff, to, used) : findNote(before, staff, from, gone);
    if (!n) return [];
    (to ? used : gone).add(n.id);
    return spotOf(to ? placedAfter : placedBefore, n.id, !to);
  }));
}
function spotOf(pm, id, gone = false) {
  const p = pm?.notes?.find((x) => x.id === id);
  return p ? [{ x: p.x, y: p.y, s: pm.staves[p.staff]?.spacing || 10, rest: !!p.rest, small: !!p.grace, gone }] : [];
}

/** Vorschlag gegen die jetzige Partitur rechnen: Änderungen, Prüfungen, Bilder. */
function evaluateProposal(mi, p) {
  const hit = evalCache.get(mi);
  if (hit?.p === p.at) return hit.v;
  // Vorschläge aus einem gespeicherten Stand kennen die Ergänzung noch nicht
  if (!p.filled) { const done = completeTuplets(p.reading, S.extracted.measures[mi].timeSig); p.reading = done.reading; p.filled = done.filled; }
  const before = currentReading(S.xmlText, S.extracted, mi);
  const diff = diffReadings(before, p.reading);
  const m = S.extracted.measures[mi];
  const changes = describeChanges(diff, { timeSig: m.timeSig, staffCount: S.extracted.staffCount }), lines = changes.map((c) => c.text);
  const { xml } = applyCorrection(S.xmlText, S.extracted, mi, p.reading);
  const { extracted, pm, suspicion } = placeMeasure(xml, mi);
  const placedBefore = S.placed.find((x) => x.measureIndex === mi);
  const ids = changedNoteIds(diff, extracted, mi);
  const print = printOfMeasure(extracted, pm, mi);
  const verdict = assess({ print, before, after: p.reading, newXml: xml, mi, placedBefore, placedAfter: pm, match: p.match, confidence: p.confidence });
  const doubts = [...(print ? [] : signDoubts({ diff, measure: extracted.measures[mi], pm, img: S.pages[pm?.page - 1]?.gray })), ...tieDoubts(before, p.reading), ...keyDoubts(m.keyFifths, p.key)];
  const safe = trust({
    doubts, misfits: [headMisfits(placedBefore, S.suspicion[mi]), headMisfits(pm, suspicion)],
    printed: !!print && !print.wrong && !print.extra && !print.missing,
    checks: verdict.checks, diff, filled: p.filled, confidence: p.confidence === 'high' && p.unsure ? 'medium' : p.confidence, rhythmBefore: S.rhythm?.measures[mi]?.status,
    placedAfter: pm, ids, suspicionAfter: suspicion,
  });
  // Bögen im Vergleich: „Jetzt“ zeigt fehlende und überzählige, „Nach der Korrektur“ die neuen
  const bows = pm?.box && placedBefore?.box ? compareBows(placedBefore, pm) : null;
  const v = {
    lines, diff, print, spots: spotsOf(changes, extracted.measures[mi], pm, m, placedBefore), ids, before, ...verdict, trust: safe,
    strips: { now: rhythmStrip(before, sigOf(m, before), { bad: lengthBad(S.rhythm?.measures[mi]) }), then: rhythmStrip(p.reading, sigOf(m, p.reading), { bad: verdict.checks.some((c) => c.kind === 'length' && !c.ok) }) }, suspicion: [S.suspicion[mi]?.p, suspicion?.p],
    rect: pm?.box ? cropMeasure(pm, { width: 90 }).rect : null,
    images: pm?.box ? { orig: cropMeasure(pm, { width: 900, color: true }).dataUrl, now: cropMeasure(pm, { width: 900, color: true, overlay: placedBefore, bows: bows ? { absent: bows.absent, extra: bows.extra } : undefined }).dataUrl, then: cropMeasure(pm, { width: 900, color: true, overlay: pm, edited: ids, bows: bows ? { fresh: bows.fresh } : undefined }).dataUrl } : null,
    bows: !!bows && (bows.absent.length > 0 || bows.extra.size > 0),
  };
  evalCache.set(mi, { p: p.at, v });
  return v;
}

/** Nach dem Durchlauf: Takte, zu denen kein Vorschlag kam. */
function renderFixMeta() {
  if (S.busy) return;
  $('#fixMeta').textContent = S.fixFailed === 1 ? tr('1 Takt ohne Vorschlag, weil die Anfrage fehlschlug.') : S.fixFailed ? tr`${S.fixFailed} Takte ohne Vorschlag, weil die Anfrage fehlschlug.` : '';
}

async function runProposals(list) {
  if (S.busy || !S.extracted || !list.length) return;
  const model = $('#selFixModel').value, effort = $('#selEffort').value;
  const est = list.length * estimate(model, 8000, 3000);
  if (list.length > 3 && !confirmCost(costWarning() + tr`Korrekturen für ${list.length} Takte mit ${model} vorschlagen: geschätzt ${euro(est)}. Geändert wird erst, wenn du einen Vorschlag bestätigst. Fortfahren?`)) return;
  S.side = '';
  S.busy = true; updateButtons();
  const total = list.length, queue = list.slice();
  let done = 0, failed = 0;
  const show = () => runPart((total === 1 ? '' : tr`${done} von ${total} Takten fertig`) + failedText(failed), done / total, 3 / total); // drei Anfragen laufen nebeneinander
  startRun(3, total === 1 ? tr('Claude liest den Takt neu') : tr('Claude liest die Takte neu'));
  show(); renderIssues();
  const worker = async () => {
    while (queue.length) {
      const mi = queue.shift();
      try { await requestProposal(mi, model, effort); } catch (e) {
        failed++;
        toast(`${tr`Takt ${S.extracted?.measures[mi]?.number ?? mi + 1}`}: ${said(e)}`, { error: true, ms: 6000 });
        if (/Schlüssel|Zugang|401/.test(e.message)) queue.length = 0;
      }
      done++; show(); rebuildIssues(); draw();
    }
  };
  try { await Promise.all([worker(), worker(), worker()]); } finally {
    S.fixFailed = failed;
    dropSharp(); endRun(); idle();
  }
  const first = S.issues.find((i) => i.proposal && i.state === 'open' && list.includes(i.measureIndex));
  if (first) focusIssue(first);
  if (list.length > 1 && openProposals().length > 1) openOverview();
}

/** Vorschläge als Einträge der Prüfliste; veraltete (Takt inzwischen geändert) fallen weg. */
function addProposals(list) {
  if (!S.extracted || !S.assignment) return;
  for (const [mi, p] of [...S.proposals]) {
    if (!S.extracted.measures[mi]) { S.proposals.delete(mi); continue; }
    // Partitur und PDF sind sich einig: ein anderslautender Vorschlag ist überholt
    if (!p.applied && S.readDiff[mi]?.same) { S.proposals.delete(mi); S.issueState.delete(`fix:${mi}`); continue; }
    if (!p.applied && measurePrint(mi) !== p.print) { S.proposals.delete(mi); S.issueState.delete(`fix:${mi}`); continue; }
    const m = S.extracted.measures[mi];
    list.push(makeIssue({
      key: `fix:${mi}`, source: 'claude', kind: tr('Korrektur'), severity: 'high', proposal: p, measureIndex: mi, number: m.number, page: S.assignment.boxes[mi]?.page ?? null,
      x: undefined, title: p.applied ? tr`Takt ${m.number}: Korrektur übernommen` : tr`Takt ${m.number}: Korrekturvorschlag`, description: p.note || '', fix: '',
    }));
  }
}

/** Solange ein Vorschlag offen ist, stehen die übrigen Befunde des Takts in seiner Karte statt einzeln. */
function absorbFindings(list) {
  for (const pr of list.filter((i) => i.proposal && i.state === 'open')) {
    pr.absorbed = list.filter((i) => i !== pr && i.measureIndex === pr.measureIndex && i.state === 'open' && canPropose(i));
    for (const i of pr.absorbed) list.splice(list.indexOf(i), 1);
  }
}

const TRUST_NAME = marked({ sure: 'Passt zum Druck', look: 'Kurz ansehen', critical: 'Passt nicht' });
const trustChip = (level) => `<span class="ptrust ${level}"><b>${tr(TRUST_NAME[level])}</b></span>`;
/** Worauf man im Druck schauen soll; ohne offene Frage, was schon geprüft ist. */
const askList = (v) => (v.trust.reasons.length ? `<ul class="pask">${v.trust.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
  : `<p class="pfine">${tr('Taktlänge und Notenköpfe gehen auf.')}</p>`);

/** Einstufung eines Vorschlags; lässt er sich nicht einsetzen, ist er kritisch. */
function trustOf(it) {
  try { return evaluateProposal(it.measureIndex, it.proposal).trust.level; } catch { return 'critical'; }
}

/** Aufklappzeile der Vorschlagskarte. */
const more = (label, body) => `<details class="pmore"><summary>${label}</summary>${body}</details>`;

const MANY = 6; // ab so vielen Stellen verdecken Kreise den Druck mehr, als sie helfen
/** Druck, jetzige Fassung und Vorschlag nebeneinander. Die beiden gesetzten Bilder trägt drawProofs nach. */
function proofFigs(mi, number, v) {
  if (!v.images) return '';
  const bar = tr`Takt ${esc(number)}`, spots = v.spots.flat(), rings = spots.length <= MANY ? spotSvg(v.rect, spots).replace('class="spots"', 'class="rings"') : '';
  const pic = (k, t) => `<figure><figcaption>${t}</figcaption><span class="engraved" data-proof="${k}:${mi}" role="img" aria-label="${t}, ${bar}">${v.proof?.[k] || ''}</span></figure>`;
  return `<div class="proof"><figure><figcaption>${tr('Gedruckt')}</figcaption><span class="pfig pfig-print"><img src="${v.images.orig}" alt="${tr('Gedruckt')}, ${bar}">${rings}</span></figure>${pic('now', tr('Jetzt gelesen'))}${pic('then', tr('Claudes Vorschlag'))}</div>`;
}
let proofRun = 0;
/** Fehlende Takte setzen, einen nach dem anderen, damit die Seite bedienbar bleibt. Geht es nicht, stehen die Köpfe wie früher auf dem Druck. */
async function drawProofs() {
  const run = ++proofRun;
  for (const mi of new Set($$('[data-proof]:empty').map((e) => Number(e.dataset.proof.split(':')[1])))) {
    await new Promise((done) => { setTimeout(done); });
    if (run !== proofRun) return; // inzwischen neu aufgebaut
    const p = S.proposals.get(mi);
    if (!p || p.applied) continue;
    let v;
    try { v = evaluateProposal(mi, p); } catch { continue; } // steht auf der Karte
    if (!v.proof) {
      let proof;
      try { proof = await proofPictures({ xml: S.xmlText, extracted: S.extracted, mi, reading: p.reading, diff: v.diff }); } catch (e) {
        console.warn('Takt setzen:', e);
        proof = Object.fromEntries(['now', 'then'].map((k) => [k, `<img src="${v.images[k]}" alt="">`]));
      }
      v.proof = proof;
    }
    for (const k of ['now', 'then']) for (const el of $$(`[data-proof="${k}:${mi}"]:empty`)) el.innerHTML = v.proof[k];
  }
}
const earButton = (k, mi, t, title) => `<button class="btn" data-act="hear" data-hear="${k}:${mi}" aria-pressed="${listener.key === `${k}:${mi}`}" title="${title}">${PLAY}<span>${t}</span></button>`;
const earButtons = (mi) => earButton('now', mi, tr('Jetzt'), tr('Takt anhören, wie er jetzt in der Partitur steht')) + earButton('then', mi, tr('Vorschlag'), tr('Takt anhören, wie er nach der Korrektur klingt'));

/**
 * Vorschlagskarte: oben, was man zum Entscheiden braucht (Druck, jetzige und neue Fassung im Vergleich, Claudes Begründung,
 * offene Fragen), darunter zum Aufklappen die Einzelheiten.
 */
function proposalCard(it, cls) {
  let v;
  try { v = evaluateProposal(it.measureIndex, it.proposal); } catch (e) {
    return `<li class="${cls} proposal" data-key="${esc(it.key)}"><div class="ihead"><b>${esc(it.title)}</b></div><p class="idesc">${tr`Lässt sich nicht einsetzen: ${esc(said(e))}`}</p><div class="iact"><button class="btn" data-act="ignore">${tr('Verwerfen')}</button></div></li>`;
  }
  const dis = S.busy ? ' disabled' : '';
  const diff = (l) => `<ul class="pdiff">${l.map((x, k) => (v.spots[k]?.length ? `<li><button type="button" data-line="${k}" title="${tr('Zeigt die Stelle im Notenbild')}">${esc(x)}</button></li>` : `<li>${esc(x)}</li>`)).join('')}</ul>`;
  const good = v.checks.filter((c) => c.ok);
  const checks = (l) => (l.length ? `<ul class="pchecks">${l.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}">${esc(c.text)}</li>`).join('')}</ul>` : '');
  const found = it.absorbed?.length ? `<ul>${it.absorbed.map((i) => `<li>${esc([withoutBar(i.title), i.description, i.fix].filter(Boolean).join(' · '))}</li>`).join('')}</ul>` : '';
  return `<li class="${cls} proposal${v.trust.level !== 'critical' ? '' : ' warn'}" data-key="${esc(it.key)}">
      <div class="ihead"><b>${esc(it.title)}</b></div>
      ${trustChip(v.trust.level)}
      ${it.description ? `<p class="idesc">${esc(it.description)}</p>` : ''}
      ${askList(v)}
      ${proofFigs(it.measureIndex, it.number, v)}
      <div class="iact hear">${earButtons(it.measureIndex)}</div>
      ${v.lines.length <= 3 ? diff(v.lines) : more(tr`${v.lines.length} Änderungen im Einzelnen`, diff(v.lines))}
      ${more(tr('Taktlängen'), `<h4>${tr('Jetzt gelesen')}</h4>${v.strips.now}<h4>${tr('Claudes Vorschlag')}</h4>${v.strips.then}`)}
      ${more(tr('Geprüft und gemeldet'), `${found}${checks(good)}<div class="iact"><button class="btn" data-act="again"${dis} title="${tr('Claude liest den Takt noch einmal')}">${tr('Neu fragen')}</button></div>`)}
      <div class="iact"><button class="btn" data-act="accept"${dis}>${v.trust.level !== 'critical' ? tr('Übernehmen') : tr('Trotzdem übernehmen')}</button><button class="btn" data-act="edit"${dis}>${tr('Bearbeiten')}</button><button class="btn" data-act="ignore">${tr('Ablehnen')}</button></div>
    </li>`;
}

/**
 * Neue Fassung eines Takts in die Partitur schreiben und protokollieren. Rechnet nicht neu und legt
 * keinen Undo-Schritt an, damit mehrere Takte zusammen übernommen werden können.
 */
function writeMeasure(mi, reading, { lines, ids, before }, log) {
  const absorbed = S.issues.find((i) => i.key === `fix:${mi}`)?.absorbed || [];
  S.xmlText = applyCorrection(S.xmlText, S.extracted, mi, reading).xml;
  forgetMeasure(mi, ids);
  for (const i of absorbed) if (i.source === 'claude') S.issueState.set(i.key, 'done');
  S.corrections.push({ measureIndex: mi, measure: S.extracted.measures[mi].number, at: new Date().toISOString(), ...log, changes: lines, before: readingToText(before), after: readingToText(reading) });
}

/** Der Takt ist neu geschrieben: Bezüge auf seine alten Noten und erledigte Befunde lösen. */
function forgetMeasure(mi, ids) {
  // Noten-IDs dieses Takts gelten nicht mehr; Pixel-, Verdachts- und Regelbefunde werden neu gerechnet
  const mine = (id) => String(id || '').startsWith(`${mi}:`);
  S.edited = new Set([...[...S.edited].filter((id) => !mine(id)), ...ids]);
  for (const k of [...S.issueState.keys()]) if (/^(px|rh|acc|head|tie|clash|sus|pdf|open):/.test(k) && k.split(':')[1] === String(mi)) S.issueState.delete(k);
  for (const ci of S.claudeIssues) if (ci.measureIndex === mi && mine(ci.noteId)) { ci.noteId = null; ci.suggest = null; }
  // mit Pixel-Meldungen zusammengeführte KI-Befunde haben keinen eigenen Eintrag in der Liste
  for (const ci of S.claudeIssues) if (ci.measureIndex === mi && canPropose(ci)) S.issueState.set(ci.key, 'done');
  // „Takt passt“ galt dem alten Inhalt; neue Befunde müssen wieder offen erscheinen
  S.reviewed.delete(mi); S.kiReviewed.delete(mi); S.fixNotes.delete(mi);
}

const warningsOf = (v) => v.checks.filter((c) => !c.ok).map((c) => c.text);
function writeProposal(mi, p, v, how) {
  writeMeasure(mi, p.reading, v, { source: 'claude', how, model: p.model, effort: p.effort, trust: v.trust.level, suspicion: v.suspicion, warnings: warningsOf(v) });
  S.proposals.set(mi, { ...p, applied: true });
  S.issueState.set(`fix:${mi}`, 'done');
}
const openProposals = () => S.issues.filter((i) => i.proposal && i.state === 'open');

/** Bestätigter Vorschlag → MusicXML ändern, protokollieren, speichern. Strg+Z nimmt es zurück. */
function acceptProposal(mi, { stay = false } = {}) {
  const p = S.proposals.get(mi);
  if (!p || p.applied || S.busy) return;
  try {
    const v = evaluateProposal(mi, p);
    const number = S.extracted.measures[mi].number;
    pushUndo();
    try { writeProposal(mi, p, v, 'einzeln'); } catch (e) { S.undo.pop(); throw e; }
    recompute(); updateInspector();
    saveSoon();
    toast(tr`Takt ${number} korrigiert. Strg+Z nimmt es zurück.`);
    if (stay) return;
    const next = openProposals().find((i) => i.measureIndex > mi) || openProposals()[0];
    if (next) focusIssue(next);
  } catch (e) { toast(said(e), { error: true }); }
}

/** Offene Vorschläge in einem Schritt übernehmen, nur die sicheren oder alle (ein Strg+Z nimmt alle zurück). */
function acceptMany(all) {
  if (S.busy) return;
  const list = proposalViews().filter((x) => x.v && (all || x.v.trust.level === 'sure'));
  if (!list.length) return;
  const old = { xml: S.xmlText, ex: S.extracted };
  pushUndo();
  try {
    for (const { it, v } of list) {
      writeProposal(it.measureIndex, it.proposal, v, 'gesammelt');
      S.extracted = extractNotes(S.xmlText);
    }
  } catch (e) {
    S.extracted = old.ex;
    undo();
    toast(tr`Nichts übernommen: ${said(e)}`, { error: true });
    return;
  }
  recompute(); updateInspector();
  saveSoon();
  toast(list.length === 1 ? tr('1 Takt korrigiert. Strg+Z nimmt es zurück.') : tr`${list.length} Takte korrigiert. Ein Strg+Z nimmt alle zurück.`);
}

// ---------------------------------------------------------------------------------------------
// Übersicht: alle offenen Vorschläge auf einen Blick, die dringenden zuerst

function proposalViews() {
  return openProposals().map((it) => {
    try { return { it, v: evaluateProposal(it.measureIndex, it.proposal) }; } catch (e) { return { it, v: null, error: said(e) }; }
  });
}

function openOverview() { $('#dlgOverview').hidden = false; renderOverview(); $('#dlgOverview .modal-card').scrollTop = 0; }
function closeOverview() { $('#dlgOverview').hidden = true; listener.stop(); }
function renderOverview() {
  const all = proposalViews();
  const of = (l) => all.filter((x) => (x.v ? x.v.trust.level : 'critical') === l);
  const sure = of('sure').length;
  $('#ovCount').textContent = all.length ? tr`${all.length} offen. Passt zum Druck: ${sure}, kurz ansehen: ${of('look').length}, passt nicht: ${of('critical').length}` : '';
  $('#ovSure').hidden = !sure;
  $('#ovSure').disabled = S.busy;
  $('#ovSure').textContent = sure === 1 ? tr('Den passenden übernehmen') : tr`Die ${sure} passenden übernehmen`;
  const usable = all.filter((x) => x.v).length;
  $('#ovAll').hidden = usable < 2 || usable === sure;
  $('#ovAll').disabled = S.busy;
  $('#ovAll').textContent = tr`Alle ${usable} übernehmen`;
  $('#ovAgain').hidden = all.length < 2;
  $('#ovAgain').disabled = S.busy || !S.status?.claude.sdk;
  $('#ovExport').hidden = !all.length;
  $('#ovExportCritical').hidden = !of('critical').length || of('critical').length === all.length;
  $('#ovBody').innerHTML = all.length ? `<div class="ov-grid">${['critical', 'look', 'sure'].flatMap(of).map(ovCard).join('')}</div>` : `<p class="ov-empty">${tr('Alle Vorschläge sind entschieden.')}</p>`;
  drawProofs();
}
function ovCard({ it, v, error }) {
  const dis = S.busy ? ' disabled' : '', level = v ? v.trust.level : 'critical';
  const head = `<div class="ihead"><b>${tr`Takt ${esc(it.number)}`}</b><span class="src">${tr`Seite ${esc(it.page ?? '–')}`}</span>${trustChip(level)}</div>`;
  if (!v) return `<article class="ov-card${level === 'critical' ? ' critical' : ''}" data-mi="${it.measureIndex}">${head}<p class="idesc">${tr`Lässt sich nicht einsetzen: ${esc(error)}`}</p><div class="iact"><button class="btn" data-ov="ignore">${tr('Verwerfen')}</button></div></article>`;
  const lines = `<ul class="pdiff">${v.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
  return `<article class="ov-card${level === 'critical' ? ' critical' : ''}" data-mi="${it.measureIndex}">
      <div class="ov-say">${head}
        ${it.description ? `<p class="idesc">${esc(it.description)}</p>` : ''}
        ${askList(v)}
        ${v.lines.length <= 3 ? lines : more(tr`${v.lines.length} Änderungen im Einzelnen`, lines)}
        <div class="iact"><button class="btn" data-ov="accept"${dis}>${level !== 'critical' ? tr('Übernehmen') : tr('Trotzdem übernehmen')}</button><button class="btn" data-ov="edit"${dis}>${tr('Bearbeiten')}</button><button class="btn" data-ov="ignore">${tr('Ablehnen')}</button></div>
      </div>
      <div class="ov-see">${proofFigs(it.measureIndex, it.number, v)}<div class="iact hear">${earButtons(it.measureIndex)}<button class="btn" data-ov="show">${tr('Im Blatt zeigen')}</button></div></div>
    </article>`;
}
$('#dlgOverview').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]') || e.target.id === 'dlgOverview') { closeOverview(); return; }
  const ear = e.target.closest('[data-hear]');
  if (ear) { hearProposal(ear.dataset.hear); return; }
  const act = e.target.closest('[data-ov]')?.dataset.ov;
  if (!act) return;
  if (act === 'sure' || act === 'all') { acceptMany(act === 'all'); renderOverview(); return; }
  if (act === 'again') { closeOverview(); runProposals(openProposals().map((i) => i.measureIndex)); return; }
  if (act === 'export' || act === 'exportCritical') { exportProposals(act === 'exportCritical'); return; }
  const mi = Number(e.target.closest('[data-mi]').dataset.mi), it = openProposals().find((i) => i.measureIndex === mi);
  if (!it) return;
  if (act === 'show') { closeOverview(); focusIssue(it); return; }
  if (act === 'edit') { editMeasure(mi, it.proposal); return; }
  if (act === 'accept') acceptProposal(mi, { stay: true });
  if (act === 'ignore') rejectProposal(it);
  renderOverview();
});
$('#btnOverview').onclick = openOverview;

/** Offene Vorschläge mit Bildern, Prüfungen und Noten in eine HTML-Datei schreiben, zum Weitergeben und Gegenprüfen. */
function exportProposals(onlyCritical) {
  const items = proposalViews().map(({ it, v, error }) => {
    const p = it.proposal;
    return {
      measure: it.number, page: it.page, level: v ? v.trust.level : 'critical', reasons: v?.trust.reasons || [], changes: v?.lines || [], checks: v?.checks || [], error,
      note: p.note || '', model: p.model, effort: p.effort, at: p.at ? new Date(p.at).toISOString() : null, match: p.match, confidence: p.confidence, suspicion: v?.suspicion || [],
      before: readingToText(currentReading(S.xmlText, S.extracted, it.measureIndex)), after: readingToText(p.reading), reading: p.reading, images: v?.images || null, strips: v?.strips || null,
    };
  }).filter((i) => !onlyCritical || i.level === 'critical');
  if (!items.length) return;
  // Der Längenstreifen soll in der Datei aussehen wie hier
  const css = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }).filter((r) => /^:root$|\.rstrip|\.rs-/.test(r.selectorText || '')).map((r) => r.cssText).join('\n');
  const html = proposalsHtml({ pdf: S.pdf.name, created: new Date().toISOString(), xml: S.xmlText, stripCss: css, levelName: Object.fromEntries(Object.entries(TRUST_NAME).map(([k, t]) => [k, tr(t)])), items });
  download(new Blob([html], { type: 'text/html' }), `${stem(S.pdf.name)}.${onlyCritical ? 'kritische-vorschlaege' : 'vorschlaege'}.html`);
}

/** Ablehnen wird mit der Einstufung protokolliert: So lässt sich später messen, wie gut sie trifft. */
function rejectProposal(it) {
  pushUndo();
  S.issueState.set(it.key, 'ignored');
  let v = null;
  try { v = evaluateProposal(it.measureIndex, it.proposal); } catch { /* ließ sich nicht einsetzen */ }
  S.corrections.push({ measureIndex: it.measureIndex, measure: it.number, at: new Date().toISOString(), source: 'claude', how: 'abgelehnt', model: it.proposal.model, effort: it.proposal.effort, trust: v?.trust.level, suspicion: v?.suspicion, changes: v?.lines || [] });
  rebuildIssues(); draw();
  saveSoon();
}

// ---------------------------------------------------------------------------------------------
// Takt von Hand bearbeiten (editor.js)

/** Lesung in die Partitur schreiben, samt Schlüssel und 8va der Noten (clefmarks.js), Bindebögen (bows.js) und Akkorden (chordsigns.js), und nur diesen Takt auf die Seite legen. */
function layReading(mi, reading) {
  let xml = writeSlurs(writeClefs(applyCorrection(S.xmlText, S.extracted, mi, reading).xml, mi, reading), mi, reading);
  if (reading.chords) ({ xml } = writeChords(xml, new Map([[mi, reading.chords]])));
  xml = writePlaces(xml, mi, reading, S.assignment.boxes[mi], spacingOf(mi));
  const extracted = extractNotes(xml);
  const boxes = S.assignment.boxes.map((b, i) => (i === mi ? b : null));
  return { xml, extracted, measure: extracted.measures[mi], pm: layoutNotes(extracted, S.adjPages, S.pages.map((p) => p.gray), { ...S.assignment, boxes }, glyphs())[mi] };
}
const spacingOf = (mi) => { const b = S.assignment.boxes[mi]; return b ? S.adjPages[b.page - 1].systems[b.system].spacing : 0; };
/** Erster Takt jedes Systems: Dort steht der Schlüssel jeder Zeile gedruckt (Muster für printmarks.js). */
function systemClefs(page) {
  const pg = S.adjPages[page - 1];
  return pg.systems.flatMap((sys, si) => {
    const first = S.assignment.boxes.findIndex((b) => b && b.page === page && b.system === si);
    return first < 0 ? [] : sys.staffIdx.map((k, i) => ({ sign: S.extracted.measures[first].clefs[i]?.sign, st: pg.staves[k], x0: sys.x0 })).filter((o) => o.sign);
  });
}

const editor = createEditor({
  toast,
  hear,
  hush: () => listener.stop(),
  /** Einmal je Öffnen: Ausgangslesung mit Schlüssel je Note, was im Bild steht, und der Ausschnitt der Seite. */
  begin(mi, plain) {
    // Schlüssel und 8va je Note aus der Partitur: für die jetzige Lesung genau, für einen Vorschlag nach der Zählzeit
    const now = S.extracted.measures[mi], reading = tag(structuredClone(plain), now.clefs), ids = idsOf(reading, now);
    for (const s of reading.staves) s.voices.forEach((v, voice) => { const on = onsets(v); v.forEach((n, i) => {
      const id = ids.get(`${s.staff}:${voice}:${i}`), here = now.notes.filter((o) => o.staff === s.staff - 1 && !o.rest);
      const o = here.find((q) => q.id === id) || here.filter((q) => q.onset <= on[i] + 1e-6).sort((p, q) => q.onset - p.onset)[0] || here[0];
      if (o?.clef) n.clef = { ...o.clef };
    }); });
    readPlaces(reading, now, S.assignment.boxes[mi], spacingOf(mi));
    const { pm, measure } = layReading(mi, reading);
    reading.slurs = slursOf(reading, measure);
    reading.chords = chordsIn(now);
    // Erster Ton jeder Zeile im nächsten Takt: Dorthin geht ein Bogen über den Taktstrich
    const after = S.extracted.measures[mi + 1]?.notes || [], next = Array.from({ length: S.extracted.staffCount }, (_, k) => after.filter((n) => n.staff === k && !n.rest && !n.chord && !n.grace).sort((a, b) => a.onset - b.onset)[0]?.id || null);
    const pg = S.pages[pm.page - 1], adj = S.adjPages[pm.page - 1], sys = adj.systems[pm.system], s = sys.spacing;
    const marks = readMarks({ pm, img: pg.gray, pg: adj, starts: () => systemClefs(pm.page), glyphs: S.print ? systemGlyphs(S.adjPages, S.pages.map((p) => p.glyphs), pm.page - 1, pm.system) : null });
    // Hoch genug für alle Hilfslinien und die 8va-Linie dieses Takts
    const ys = [...(pm.printed || []), ...marks.far, ...pm.notes].map((n) => n.y), dash = marks.dashes.map((d) => d.y);
    const x0 = Math.max(0, Math.round(pm.box.x0 - 2.5 * s)), x1 = Math.min(pg.width, Math.round(pm.box.x1 + 2 * s));
    const y0 = Math.max(0, Math.round(Math.min(sys.top - 3.5 * s, ...ys.map((y) => y - 3.5 * s), ...dash.map((y) => y - 1.5 * s)))), y1 = Math.min(pg.height, Math.round(Math.max(sys.bottom + 3 * s, ...ys.map((y) => y + 2 * s), ...dash.map((y) => y + 1.5 * s))));
    const canvas = document.createElement('canvas');
    canvas.width = (x1 - x0) * 2; canvas.height = (y1 - y0) * 2;
    canvas.getContext('2d').drawImage(pageCanvas(pg, { color: true }), x0, y0, x1 - x0, y1 - y0, 0, 0, canvas.width, canvas.height);
    return { reading, next, marks, canvas, view: { x0, y0, x1, y1, box: pm.box, s, top: sys.top, bottom: sys.bottom }, staves: marks.staves };
  },
  /** Lesung legen und mit dem Bild vergleichen. Wirft mit deutscher Meldung, wenn sie sich nicht schreiben lässt. */
  render(mi, reading, marks) {
    const { pm, measure } = layReading(mi, reading), m = S.extracted.measures[mi];
    return { pm, measure, facts: gatherFacts({ reading, timeSig: sigOf(m, reading), fifths: m.keyFifths || 0, pm, measure, img: S.pages[pm.page - 1].gray, marks }) };
  },
  onAccept({ mi, reading, fromProposal, changed }) {
    if (S.busy) { toast(tr('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.')); return false; }
    if (fromProposal && !changed) { acceptProposal(mi, { stay: !$('#dlgOverview').hidden }); refreshOverview(); return true; }
    try {
      const before = currentReading(S.xmlText, S.extracted, mi), diff = diffReadings(before, reading), m = S.extracted.measures[mi];
      const { xml, extracted } = layReading(mi, reading), p = S.proposals.get(mi), where = { timeSig: m.timeSig, staffCount: S.extracted.staffCount }, old = tag(structuredClone(before));
      old.slurs = slursOf(old, m);
      const placed = placesDiffer(readPlaces(old, m, S.assignment.boxes[mi], spacingOf(mi)), reading) ? [tr('Lage einer Note im Bild geändert')] : [];
      const notes = [...describeDiff(diff, where), ...describeSlurs(old, reading, where)], chords = describeChords(chordsIn(m), reading.chords || chordsIn(m)), lines = [...notes, ...placed, ...chords];
      pushUndo();
      writeMeasure(mi, reading, { before, lines: lines.length ? lines : [tr('Schlüssel, 8va oder Sichtbarkeit einer Pause geändert')], ids: changedNoteIds(diff, extracted, mi) },
        { source: 'hand', how: fromProposal ? 'Vorschlag bearbeitet' : 'von Hand', ...(chords.length ? { chords: true } : {}), ...((chords.length || placed.length) && !notes.length ? { only: chords.length ? 'chords' : 'place' } : {}), ...(fromProposal ? { model: p?.model, effort: p?.effort } : {}) });
      S.xmlText = xml;
      S.issueState.set(`sus:${mi}`, 'done'); // eben selbst mit dem Druck verglichen; handfeste Befunde bleiben offen
      if (p && !p.applied) { S.proposals.set(mi, { ...p, applied: true }); S.issueState.set(`fix:${mi}`, 'done'); }
      recompute(); updateInspector(); saveSoon(); refreshOverview();
      toast(tr`Takt ${m.number} geändert. Strg+Z nimmt es zurück.`);
      return true;
    } catch (e) { toast(said(e), { error: true }); return false; }
  },
  /** Nächster Takt mit offenem Befund, am Ende wieder von vorn. */
  onNext(mi) {
    const open = S.issues.filter((i) => i.state === 'open' && i.severity !== 'low' && i.measureIndex !== mi && S.placed.some((p) => p.measureIndex === i.measureIndex && p.box)).sort((a, b) => a.measureIndex - b.measureIndex);
    const it = open.find((i) => i.measureIndex > mi) || open[0];
    if (!it) { toast(tr('Kein weiterer auffälliger Takt.')); return; }
    focusIssue(it);
    editMeasure(it.measureIndex);
  },
});
const refreshOverview = () => { if (!$('#dlgOverview').hidden) renderOverview(); };

function editMeasure(mi, proposal = null) {
  stopSpots(); listener.stop();
  if (S.busy) { toast(tr('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.')); return; }
  const pm = S.placed.find((p) => p.measureIndex === mi), m = S.extracted?.measures[mi];
  if (!m) return;
  if (!pm?.box) { toast(tr('Dieser Takt hat keinen Platz auf der Seite. Erst die Taktkästen richten.')); return; }
  const before = currentReading(S.xmlText, S.extracted, mi), reading = proposal ? proposal.reading : before;
  editor.open({ mi, number: m.number, timeSig: sigOf(m, reading), fifths: m.keyFifths || 0, fromProposal: !!proposal, reading, before });
}
$('#btnEditMeasure').onclick = () => { if (S.selected) editMeasure(S.selected.measureIndex); };

$('#btnFixAll').onclick = () => runProposals(fixableMeasures());

// ---------------------------------------------------------------------------------------------
// Übernehmen

let saving = Promise.resolve();
/** Nach einer bestätigten Korrektur von selbst speichern (Browser und, falls vorhanden, Datei neben der PDF). */
function saveSoon({ beside = true } = {}) {
  if (S.trial) return; // erst zeigen, dass die zweite Lesung besser ist
  saving = saving.then(async () => {
    try {
      const path = await save({ quiet: true, beside });
      const time = new Date().toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
      $('#saveMeta').textContent = path ? tr`Gespeichert um ${time} in ${path}.` : tr`Gespeichert um ${time} im Browser.`;
    } catch (e) { toast(tr`Speichern fehlgeschlagen: ${said(e)}`, { error: true }); }
  });
}

/** Schlüssel, an dem die Spielansicht erkennt, ob ein gespeichertes Layout zur MusicXML passt. */
async function layoutKey(text) {
  return hashBytes(new TextEncoder().encode(text || ''));
}

async function save({ quiet = false, beside = true } = {}) {
  const entry = {
    hash: S.pdf.hash, name: S.pdf.name, pdf: new Blob([S.pdf.bytes], { type: 'application/pdf' }),
    xml: S.xmlText, source: S.source, sourceName: S.sourceName,
    pageMap: S.assignment.pageMap,
    // Wo jeder Takt auf den Seiten steht (inkl. Korrekturen an den Taktkästen): für Markierung,
    // „Hier bin ich“, Mitscrollen und die Zeilen-Ansicht im Spielmodus
    layout: buildMeasureLayout(S.adjPages, S.assignment, S.extracted, { source: 'einlesen', scoreKey: await layoutKey(S.xmlText) }),
    review: {
      reviewed: [...S.reviewed], edited: [...S.edited], issueState: [...S.issueState],
      boxEdits: { ignore: [...S.boxEdits.ignore], merge: [...S.boxEdits.merge], print: !S.boxesByHand }, claudeIssues: S.claudeIssues,
      open: S.issues.filter((i) => i.state === 'open').length,
      skeleton: S.skeletonConfirmed,
      kiReviewed: [...S.kiReviewed], autoOff: S.autoOff, orderTaken: S.orderTaken, scanDone: S.scanDone,
      proposals: [...S.proposals], corrections: S.corrections,
      rhythm: S.rhythm ? S.rhythm.summary : null,
    },
  };
  try {
    await putEntry(entry);
    S.savedXml = entry.xml; renderSteps();
  } catch (e) {
    if (e?.name === 'QuotaExceededError') throw new Error(tr('Browser-Speicher voll. Ältere eingelesene Stände löschen (Browser-Einstellungen → Websitedaten für localhost) oder die MusicXML herunterladen.'));
    throw e;
  }
  if (!ASIDE) rememberRecent({ name: S.pdf.name, hash: S.pdf.hash, libPath: S.pdf.libPath || undefined, kind: 'pdf' });
  // PDF stammt aus dem Noten-Ordner: MusicXML daneben ablegen, damit alles an einem Ort liegt
  if (S.pdf.libPath && beside) {
    try { const p = await saveScoreBeside(S.pdf.libPath, S.xmlText); if (quiet) return p; toast(tr`Gespeichert, auch als ${p} im Noten-Ordner.`, { ms: 4000 }); }
    catch (e) { toast(tr`Im Browser gespeichert, aber nicht im Noten-Ordner: ${said(e)}`, { error: true }); }
  }
}

async function finish() {
  try {
    await save();
    location.href = `index.html?werkstatt=${encodeURIComponent(S.pdf.hash)}`;
  } catch (e) { toast(tr`Speichern fehlgeschlagen: ${said(e)}`, { error: true }); }
}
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
    corrections: S.corrections,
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
  if (S.busy) { toast(tr('Bitte warten, bis die laufende Erkennung/Prüfung fertig ist.')); return; }
  const files = [...e.dataTransfer.files];
  const pdf = files.find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const other = files.find((f) => f !== pdf);
  if (pdf) await openPdf(pdf);
  if (other && S.pages.length && (pdf || mayReplace())) await openScoreFile(other);
});

const statusRead = refreshStatus();
updateButtons();

/** Nebenbei: erst den Auftrag geben, beim zweiten Mal das Ergebnis abgleichen und speichern. */
async function readAside({ item, free }) {
  await statusRead;
  if (!S.status) return null;
  // Die gemerkte Schrift gehört zum zuletzt von Hand gelesenen Stück; an Handschrift scheitern beide Leser ohnehin
  if ($('#selStyle').value === 'jazz') $('#selStyle').value = 'engraved';
  const kept = item.stored && await getEntry(item.stored);
  if (item.stored && !kept?.pdf) return { state: 'error', say: marked('nicht mehr im Browser gespeichert') };
  await openPdf(kept ? new File([kept.pdf], kept.name) : await fetchLibraryFile(item.path), { whole: true, libPath: kept ? kept.libPath : item.path });
  if (!S.pdf) return { state: 'error', say: marked('Die PDF ließ sich nicht öffnen.') };
  /** Ein weiteres Leseprogramm anstellen. Der alte Auftrag muss weg, sonst gibt der Server ihn für dieses Stück noch einmal zurück. */
  const askNext = async (by, first) => {
    if (item.job) await api(`/api/omr/${item.job}`, { method: 'DELETE' });
    return { state: 'wait', job: await orderReading(by, item.key), by, first };
  };
  /** Die Lesung bis hierher ist gespeichert und steht, auch wenn sich kein weiteres Programm anstellen lässt. */
  const improve = async (by) => {
    if (!by) return { state: 'done' };
    try { return await askNext(by, { ...rating(), key: await layoutKey(S.xmlText) }); } catch (e) { console.warn('Weiterer Leser:', e); return { state: 'done' }; }
  };
  if (S.xmlText) {
    // Von Hand gelesen oder schon angefasst: nie überschreiben. Nur die eigene erste Lesung darf einer besseren weichen
    if (!item.first || item.first.key !== await layoutKey(S.xmlText) || worked()) return { state: 'done' };
    if (!item.job) return improve(helper()); // Leggio wurde neu gestartet, der Auftrag ist weg
    const again = await api(`/api/omr/${item.job}`);
    if (again.state !== 'done') return { state: 'done' };
    await free(true);
    const alone = S.source === 'pdf';
    if (alone) joinReading(readingOf(again, item.by)); else tryReading(readingOf(again, item.by), item.first);
    await saving;
    return improve(alone && helper(item.by));
  }
  if (!item.job) {
    if (!S.pages.some((p) => p.analysis.systems.length)) return { state: 'look', say: marked('Keine Notenlinien gefunden.') };
    if (S.starts.length > 1 && !item.single) return { state: 'look', say: marked('Vermutlich stehen mehrere Stücke darin.') };
    let by = reader();
    if (by === 'pdf') {
      await free(true);
      if (takeAlone()) {
        await saving;
        if (S.savedXml !== S.xmlText) return { state: 'error', say: marked('Die gelesenen Noten ließen sich nicht speichern.') };
        return improve(helper());
      }
      by = reader({ alone: false });
    }
    if (!by) return { state: 'error', say: marked('Es ist kein Leseprogramm eingerichtet.') };
    return { state: 'wait', job: await orderReading(by, item.key), by };
  }
  const st = await api(`/api/omr/${item.job}`);
  const more = secondReader(item.by);
  if (st.state !== 'done') return more ? askNext('homr') : { state: 'error', say: st.error };
  await free(true);
  takeReading(readingOf(st, item.by));
  await fixScan(() => {}, free);
  await saving;
  const saved = S.xmlText && S.savedXml === S.xmlText;
  return saved ? improve(more && isWeak(rating()) && 'homr') : { state: 'error', say: marked('Die gelesenen Noten ließen sich nicht speichern.') };
}
if (ASIDE) readAside(ASIDE).catch((e) => (e.offline ? null : { state: 'error', say: e.message })).then(ASIDE.done);
else runQueue({
  idle: () => !S.busy,
  onDone: (item) => {
    if (item.state === 'done' && S.pdf?.hash === item.key && !S.xmlText && !S.busy) openPdf(new File([S.pdf.bytes], S.pdf.name), { whole: true, libPath: S.pdf.libPath });
    else toast(doneText(item), { error: item.state !== 'done', ms: 6000 });
  },
});

// Aus dem Regal oder aus geöffneten Noten: einlesen.html?lib=<Pfad im Noten-Ordner> oder ?stueck=<Hash der PDF>
{
  const params = new URLSearchParams(location.search);
  const libPath = params.get('lib'), hash = params.get('stueck');
  if (hash) {
    getEntry(hash).then(async (e) => {
      if (!e?.pdf) throw new Error(tr('nicht mehr im Browser gespeichert'));
      // Noten, die nur zur geöffneten PDF dazugelegt waren
      const beside = JSON.parse(sessionStorage.getItem('leggio.stueck.xml') || 'null');
      await openPdf(new File([e.pdf], e.name), { whole: beside?.hash === hash, libPath: e.libPath });
      if (S.pdf && !S.xmlText && beside?.hash === hash) await openScoreFile(new File([beside.xml], beside.name));
    }).catch((e) => toast(tr`Die PDF konnte nicht geladen werden: ${said(e)}`, { error: true }));
  }
  if (libPath) {
    fetchLibraryFile(libPath)
      .then(async (file) => {
        // Kein gespeicherter Stand im Browser, aber eine MusicXML daneben im Ordner? Dann die laden (nachbessern).
        const beside = await fetchLibraryFile(libPath.replace(/\.pdf$/i, '.musicxml')).catch(() => null);
        await openPdf(file, { whole: !!beside, libPath });
        if (S.pdf && !S.xmlText && beside) await openScoreFile(beside);
      })
      .catch((e) => toast(tr`Konnte „${libPath}“ nicht laden: ${said(e)}`, { error: true }));
  }
}
