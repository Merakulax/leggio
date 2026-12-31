// Leggio – Seite „Noten bearbeiten“ (bearbeiten.html?stueck=<Hash>): importierte MusicXML ohne PDF Takt für Takt ändern.
// Das Fenster ist dasselbe wie beim Einlesen (src/omr/editor.js), nur setzt hier engrave.js den Takt statt eines Drucks.
//
// Ablage: omr/store.js unter dem Hash der Datei, { hash, name, original, xml, libPath }. `original` ist die Datei, wie sie
// kam, `xml` die Fassung mit den Änderungen (fehlt, solange es keine gibt). Die Datei selbst fasst Leggio nicht an. Weil der
// Hash bleibt, bleiben auch die Eintragungen am Stück.

import { said, tr, translatePage } from '../i18n.js';
import { loadSettings } from '../annot/storage.js';
import * as synth from '../input/synth.js';
import { quarterBpm, defaultTempo } from '../score/tempo.js';
import { parseMusicXML } from '../score/musicxml.js';
import { offBars } from '../score/incoming.js';
import { dropHiddenRows } from '../score/rows.js';
import { XmlView } from '../view/xmlview.js';
import { slursOf, writeSlurs } from '../omr/bows.js';
import { chordsIn, writeChords } from '../omr/chordsigns.js';
import { writeClefs } from '../omr/clefmarks.js';
import { applyCorrection, currentReading, onsets, parsePitch } from '../omr/correct.js';
import { createEditor } from '../omr/editor.js';
import { midiOf, createListener, tonesOf } from '../omr/listen.js';
import { extractNotes } from '../omr/notes.js';
import { idsOf, lengths, tag } from '../omr/readingedit.js';
import { getEntry, putEntry } from '../omr/store.js';
import { createEngraver } from './engrave.js';

const $ = (s) => document.querySelector(s);

// Fenster und Symbole aus einlesen.html holen, bevor übersetzt wird
{
  const other = new DOMParser().parseFromString(await (await fetch('einlesen.html')).text(), 'text/html');
  document.body.prepend(document.adoptNode(other.querySelector('body > svg')));
  document.body.append(document.adoptNode(other.querySelector('#dlgEdit')));
}
translatePage();
synth.setSound(loadSettings().sound); // wie im Notenpult gewählt

function toast(text, { error = false, ms = 4500 } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

const hash = new URLSearchParams(location.search).get('stueck');
/** Offenes Stück: base = ohne Änderungen, xml = jetzt, extracted = extractNotes(xml), undo = frühere Fassungen */
const P = { name: '', base: '', xml: '', extracted: null, undo: [], bpm: 100 };

// ---- Blatt ----

const view = new XmlView($('#sheet'), { onPageChange: showPage, onRendered: showPage });
view.labelFor = (mi) => P.extracted?.measures[mi]?.number ?? String(mi + 1);
function showPage() {
  $('#pageNo').textContent = `${view.page} / ${view.pageCount}`;
  $('#btnPrev').disabled = !view.canPrev(); $('#btnNext').disabled = !view.canNext();
}
let drawing = Promise.resolve();
/** Neue Fassung zeigen. Setzt das ganze Stück neu, deshalb nacheinander. */
function show(xml) {
  P.xml = xml; P.extracted = extractNotes(xml);
  $('#btnUndo').disabled = !P.undo.length; $('#btnReset').disabled = xml === P.base;
  const list = offBars(xml);
  $('#offPanel').hidden = !list.length;
  $('#offTitle').textContent = list.length === 1 ? tr('Ein Takt geht nicht auf') : tr`${list.length} Takte gehen nicht auf`;
  $('#offList').replaceChildren(...list.map((m) => {
    const b = document.createElement('button');
    b.className = 'key'; b.textContent = tr`Takt ${m.number}: ${m.mark}`; b.title = m.reason;
    b.onclick = () => edit(m.mi);
    return b;
  }));
  drawing = drawing.then(async () => {
    if (P.xml !== xml) return; // inzwischen gibt es eine neuere
    view.offBars = list;
    await view.load(xml, P.name);
  }).catch((e) => toast(tr`Die Noten lassen sich nicht zeichnen: ${said(e)}`, { error: true }));
  return drawing;
}
let saving = Promise.resolve();
function save() {
  const xml = P.xml === P.base ? null : P.xml;
  saving = saving.then(() => putEntry({ hash, xml })).then(() => { $('#saveMeta').textContent = xml ? tr('Gespeichert. Deine Datei selbst bleibt unverändert.') : ''; })
    .catch((e) => toast(tr`Speichern fehlgeschlagen: ${said(e)}`, { error: true, ms: 8000 }));
}
function change(xml) { P.undo.push(P.xml); show(xml); save(); }
function undo() { if (!P.undo.length) return; const xml = P.undo.pop(); show(xml); save(); }

const sheet = $('#sheet');
let down = null;
sheet.addEventListener('pointerdown', (e) => { down = e.button ? null : { x: e.clientX, y: e.clientY, page: view.page }; });
sheet.addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') view.setHighlight(view.measureAt(e.clientX, e.clientY) && { measureIndex: view.measureAt(e.clientX, e.clientY).measureIndex }); });
sheet.addEventListener('pointerleave', () => view.setHighlight(null));
sheet.addEventListener('click', (e) => {
  if (!down || down.page !== view.page || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return; // gewischt, nicht getippt
  const hit = view.measureAt(e.clientX, e.clientY);
  if (hit) edit(hit.measureIndex);
});

// ---- Takt bearbeiten ----

const listener = createListener(synth);
function markListening() { for (const b of document.querySelectorAll('[data-hear]')) { const on = b.dataset.hear === listener.key; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); } }
function hear(key, reading, more = {}) {
  if (!tonesOf(reading).length) { listener.stop(); toast(tr('In diesem Takt stehen nur Pausen.')); return; }
  listener.play(key, reading, { bpm: P.bpm, ...more, onEnd: () => { more.onEnd?.(); markListening(); } }).catch((e) => toast(tr`Der Takt lässt sich nicht abspielen: ${said(e)}`, { error: true }));
  markListening();
}
const sigOf = (m, reading) => (m.free ? [Math.round(1e6 * Math.max(...lengths(reading, [4, 4]).map((x) => x.sum))) / 1e6, 4] : m.timeSig);

/** Lesung in die Partitur schreiben, samt Schlüssel und 8va, Bindebögen und Akkorden. */
function write(mi, reading) {
  let xml = writeSlurs(writeClefs(applyCorrection(P.xml, P.extracted, mi, reading).xml, mi, reading), mi, reading);
  if (reading.chords) ({ xml } = writeChords(xml, new Map([[mi, reading.chords]])));
  return xml;
}
/** Zu jeder Note der Lesung ihre Stelle im gesetzten Takt. */
function positions(reading, heads) {
  const pos = new Map(), left = new Set(heads);
  for (const st of reading.staves) for (const v of st.voices) {
    const on = onsets(v);
    v.forEach((n, i) => {
      const rest = !parsePitch(n.pitch), off = (h) => Math.abs(h.onset - on[i]);
      // Ein Nachschlag steht im Satz bei der Note davor, deshalb zählt bei kleinen Noten nur der nächste
      const near = [...left].filter((h) => h.staff === st.staff - 1 && h.rest === rest && h.grace === !!n.grace && (n.grace || off(h) < 1e-3) && (rest || h.midi === midiOf(n.pitch))).sort((a, b) => off(a) - off(b));
      if (!near.length) return;
      left.delete(near[0]);
      pos.set(n.u, { x: near[0].x, y: near[0].y, staff: st.staff, check: 'ok', ...(n.grace ? { small: true } : {}) });
    });
  }
  return pos;
}

const engrave = await createEngraver();
const editor = createEditor({
  engraved: true, toast, hear, hush: () => listener.stop(),
  begin(mi, plain) {
    const now = P.extracted.measures[mi], reading = tag(structuredClone(plain), now.clefs), ids = idsOf(reading, now);
    for (const s of reading.staves) s.voices.forEach((v, voice) => v.forEach((n, i) => { const o = now.notes.find((q) => q.id === ids.get(`${s.staff}:${voice}:${i}`)); if (o?.clef) n.clef = { ...o.clef }; }));
    reading.slurs = slursOf(reading, now);
    reading.chords = chordsIn(now);
    // Erster Ton jeder Zeile im nächsten Takt: Dorthin geht ein Bogen über den Taktstrich
    const after = P.extracted.measures[mi + 1]?.notes || [];
    return { reading, next: Array.from({ length: P.extracted.staffCount }, (_, k) => after.filter((n) => n.staff === k && !n.rest && !n.chord && !n.grace).sort((a, b) => a.onset - b.onset)[0]?.id || null), marks: null };
  },
  render(mi, reading) {
    const m = P.extracted.measures[mi], { heads, ...pic } = engrave(write(mi, reading), mi);
    return { pic, facts: { reading, timeSig: sigOf(m, reading), fifths: m.keyFifths || 0, s: pic.view.s, pos: positions(reading, heads), signs: new Map(), printed: [] } };
  },
  onAccept({ mi, reading }) {
    try { change(write(mi, reading)); } catch (e) { toast(said(e), { error: true }); return false; }
    toast(tr`Takt ${P.extracted.measures[mi].number} geändert. Strg+Z nimmt es zurück.`);
    return true;
  },
  onNext(mi) { if (P.extracted.measures[mi + 1]) edit(mi + 1); else toast(tr('Das war der letzte Takt.')); },
});
$('#edNext').title = tr('Weiter zum nächsten Takt (Umschalt+Eingabetaste)');

function edit(mi) {
  listener.stop(); view.setHighlight(null);
  const m = P.extracted?.measures[mi];
  if (!m) return;
  if (!view.pages[view.page - 1]?.systems.includes(view.measures[mi]?.sys)) view.showPage(view.pageOfMeasure(mi), { animate: false });
  try { editor.open({ mi, number: m.number, timeSig: sigOf(m, currentReading(P.xml, P.extracted, mi)), fifths: m.keyFifths || 0, reading: currentReading(P.xml, P.extracted, mi) }); } catch (e) { toast(said(e), { error: true }); }
}

// ---- Leiste ----

$('#btnPrev').onclick = () => view.prev();
$('#btnNext').onclick = () => view.next();
$('#btnUndo').onclick = undo;
$('#btnReset').onclick = () => { if (P.xml === P.base) return; change(P.base); toast(tr('Alle Änderungen zurückgenommen. Strg+Z holt sie wieder.')); };
$('#btnSave').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([P.xml], { type: 'application/vnd.recordare.musicxml+xml' }));
  a.download = `${P.name}.musicxml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
};
for (const a of [$('#toNotes'), $('#btnDone')]) {
  if (hash) a.href = `index.html?noten=${encodeURIComponent(hash)}`;
  // Erst fertig speichern, dann gehen
  a.addEventListener('click', async (e) => { if (e.button || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); await saving; location.href = a.href; });
}
addEventListener('keydown', (e) => {
  if (editor.isOpen || e.altKey) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); } else if (e.ctrlKey || e.metaKey) return;
  else if (['ArrowRight', 'PageDown'].includes(e.key)) { e.preventDefault(); view.next(); } else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); view.prev(); }
});

// ---- Öffnen ----

const entry = hash && await getEntry(hash);
if (!entry?.original) toast(tr('Dieses Stück ist hier nicht bekannt. Öffne es im Regal und wähle in der Leiste „Prüfen“.'), { error: true, ms: 60_000 });
else try {
  P.name = entry.name.replace(/\.[^.]+$/, '');
  $('#pieceName').textContent = P.name; document.title = `${P.name} – Leggio`;
  P.base = dropHiddenRows(entry.original);
  const xml = entry.xml || P.base, score = parseMusicXML(xml);
  P.bpm = quarterBpm(defaultTempo(score, xml));
  await show(xml);
} catch (e) { toast(tr`Diese Noten lassen sich nicht bearbeiten: ${said(e)}`, { error: true, ms: 60_000 }); }
document.body.dataset.ready = '1';
