// Leggio – Seite „Akkorde“ (akkorde.html): Liedtext mit Akkorden einfügen und aufräumen, dazu das Liedblatt: der Text mit den
// Akkorden, jeder Griff einmal oben. Die Klaviernoten zum selben Lied zeigt das Notenpult (index.html?lied=…, piano.js).
// Lesen und Säubern: sheet.js. Reihenfolge, Längen, Tonart: song.js. Speicher und Zwischenablage: store.js.

import { lang, said, tr, translatePage } from '../i18n.js';
import { noteName } from '../score/chords.js';
import * as synth from '../input/synth.js';
import { loadSettings } from '../annot/storage.js';
import { keepAwake } from '../remote/awake.js';
import { applyLabels, bestOf, buildSong, countChords, readSong } from './sheet.js';
import { handsOf } from './piano.js';
import { countsIn } from './grooves.js';
import { BAR, firstWords, inKey, keepBeats, newEntry, nextLength, setBeats, steps, tappedLength, turnKey } from './song.js';
import { clipTexts, deleteSong, findSong, loadSongs, saveSong, takePaste } from './store.js';

translatePage();
synth.setSound(loadSettings().sound); // wie im Notenpult gewählt

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const HAIKU = [0.1, 0.5]; // $ je 1 Mio. Token
const body = document.body;

/** Das offene Lied, so wie es gespeichert wird: { id, title, raw, lines, kinds, doubts, given, picks, song, semitones, german, bpm } */
let E = null;
let view = null;       // inKey(…): Tonart und Namen, wie sie gerade zu sehen sind
let seq = [];          // steps(song)
let at = 0;            // Stelle in seq
let mode = '';         // '' | 'run' | 'tap'
let since = 0;         // seit wann der jetzige Akkord dran ist
let starts = 0;         // zählt Starts, damit ein alter nicht weiterläuft
let ticks = 0;         // gezählte Schläge des jetzigen Akkords
let sound = localStorage.getItem('leggio.songs.quiet') !== '1', sounding = []; // Begleitung ist an, bis man sie abschaltet
let claude = false, asking = false;
let chordEls = new Map(), lineEls = new Map(), gripEls = new Map();

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (cls, text, fn) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; };
let toastTimer = 0;
function toast(text, bad = false) {
  $('toast').textContent = text; $('toast').classList.toggle('bad', bad); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}
function keep() {
  if (!E) return;
  try { saveSong(E); } catch (e) { toast(said(e), true); }
}

// ---- Einfügen ----

function showPaste(raw = '') {
  stop(); E = null;
  body.dataset.view = 'paste';
  $('songName').textContent = tr('Akkorde');
  $('raw').value = raw; $('btnTake').disabled = !raw.trim(); $('pasteSay').textContent = '';
  $('blatt').scrollTop = 0;
  renderSongs();
  $('raw').focus();
}
function renderSongs() {
  const host = $('songs'), all = loadSongs();
  host.replaceChildren();
  if (!all.length) return;
  const ul = el('ul', 'songs');
  for (const s of all) {
    const li = el('li'), open = button('open', null, () => toNotes(s));
    open.append(el('b', null, s.title), el('span', null, s.song.artist));
    const del = button('del', null, () => {
      if (!confirm(tr`„${s.title}“ löschen? Das lässt sich nicht zurücknehmen.`)) return;
      deleteSong(s.id); renderSongs();
    });
    del.title = tr`„${s.title}“ löschen …`; del.setAttribute('aria-label', del.title);
    del.append(icon('trash'));
    li.append(open, del); ul.append(li);
  }
  host.append(el('h3', null, tr('Deine Lieder')), ul);
}
function icon(name) {
  const svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
  svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

let editing = null; // Lied, dessen Text gerade geändert wird
function take(texts) {
  const best = bestOf(texts);
  if (!best || !countChords(best.song)) {
    $('raw').value = texts[0] || ''; $('btnTake').disabled = !texts[0]?.trim();
    $('pasteSay').textContent = texts[0]?.trim() ? tr('Darin sind keine Akkorde zu finden. Sie müssen über dem Text oder in eckigen Klammern stehen, zum Beispiel [Am].') : tr('Die Zwischenablage enthält keinen Text.');
    return;
  }
  const entry = newEntry(best, editing), again = !!editing;
  entry.title ||= tr('Ohne Titel');
  editing = null;
  // Ist nichts zu klären, geht es gleich zu den Klaviernoten; wer den Text ändert, will ihn sehen
  if (again || entry.doubts.length || entry.song.guessed) openSong(entry); else toNotes(entry);
}
/** Dasselbe Lied als Klaviernoten im Notenpult */
function toNotes(entry) {
  try { saveSong(entry); } catch (e) { toast(said(e), true); openSong(entry); return; }
  location.href = `index.html?lied=${encodeURIComponent(entry.id)}`;
}
$('raw').addEventListener('input', () => { $('btnTake').disabled = !$('raw').value.trim(); $('pasteSay').textContent = ''; });
$('btnTake').onclick = () => take([$('raw').value]);
addEventListener('paste', (e) => {
  if (E || (e.target === $('raw') && $('raw').value.trim())) return; // in schon stehenden Text fügt der Browser selbst ein
  const texts = clipTexts(e.clipboardData);
  if (!texts.length) return;
  e.preventDefault();
  take(texts);
});

// ---- Lied ----

function openSong(entry) {
  E = entry; at = 0; mode = '';
  body.dataset.view = 'song';
  keep(); draw();
  $('blatt').scrollTop = 0;
  if (sound) synth.prepareSynth().catch(() => { /* meldet sich beim Abspielen */ });
}
/** Neu bauen, wenn sich geändert hat, welche Zeile was ist. */
function rebuild() {
  E.song = keepBeats(E.song, buildSong(E.lines, E.kinds, E.given, E.picks));
  at = 0; keep(); draw();
}
function relabel(line, kind) {
  E.kinds[line] = kind;
  E.doubts = E.doubts.filter((d) => d.line !== line);
  rebuild();
}

function draw() {
  view = inKey(E.song, E);
  seq = steps(E.song); at = Math.min(at, Math.max(0, seq.length - 1));
  chordEls = new Map(); lineEls = new Map();
  const sheet = $('sheet'), title = el('input', 'title');
  title.value = E.title; title.setAttribute('aria-label', tr('Titel'));
  title.onchange = () => { E.title = title.value.trim() || E.title; title.value = E.title; $('songName').textContent = E.title; keep(); };
  sheet.replaceChildren(title);
  if (E.song.artist) sheet.append(el('p', 'by', E.song.artist));
  const [ask, mend] = checks();
  if (ask) sheet.append(ask);
  sheet.append(legend());
  const unsure = new Set(E.doubts.map((d) => d.line));
  for (const s of E.song.sections) {
    if (s.name) sheet.append(el('p', 'part', s.times > 1 ? tr`${s.name}, ${s.times}-mal` : s.name));
    if (s.tab) sheet.append(el('p', 'note', tr('Hier steht eine Gitarren-Tabulatur, sie ist ausgeblendet.')));
    for (const l of s.lines) sheet.append(drawLine(l, unsure.has(l.from) || unsure.has(l.words)));
  }
  sheet.append(mend);
  $('songName').textContent = E.title;
  side(); mark(false);
}
/** Jeder Griff einmal, in der Reihenfolge, in der die Akkorde kommen */
function legend() {
  const box = el('div', 'grips');
  gripEls = new Map();
  for (const { chord } of seq) {
    const name = view.name(chord.name), grip = view.chord(chord.name);
    if (gripEls.has(name) || !grip) continue;
    const notes = handsOf(grip), b = button('grip', null, () => { hush(); wake().then(() => ring(notes)); });
    b.append(el('b', null, name));
    if (notes.length) {
      const [low, ...rest] = notes.map((n) => noteName(n, E.german)), text = el('span');
      text.append(el('i', null, low), ` ${rest.join(' ')}`);
      b.append(keysOf(notes), text);
      b.title = tr`Links ${low}, rechts ${rest.join(' ')}`;
    } else b.append(el('span', null, tr('kein Akkord, Pause')));
    gripEls.set(name, b); box.append(b);
  }
  return box;
}
function drawLine(l, unsure) {
  const row = el('div', 'ln');
  lineEls.set(l, row);
  // Schnitte vor jedem Akkord und nach jedem Leerzeichen; Stücke eines Worts bleiben zusammen
  const cuts = [...l.chords].sort((a, b) => a.at - b.at);
  const text = l.chords.length ? l.text.padEnd(cuts.at(-1).at + 1) : l.text;
  /** Ist bis zum nächsten Akkord genug Text, dass sich die Namen nicht berühren? */
  const room = (c) => { const next = cuts[cuts.indexOf(c) + 1]; return !next || next.at - c.at > view.name(c.name).length * 1.4 + (c.beats && c.beats !== BAR ? 3 : 1); };
  let word = null;
  const piece = (chord, part) => {
    if (!word) row.append(word = el('span', 'w'));
    const s = el('span', 's');
    if (cuts.length) { const top = el('i'); if (chord) { top.append(chordButton(l, chord)); if (text.trim() && room(chord)) top.className = 'over'; } s.append(top); }
    if (text.trim()) s.append(part || ' '); // reine Akkordzeilen brauchen keine leere Textzeile
    word.append(s);
  };
  let pos = 0;
  const run = (chord, end) => {
    const parts = text.slice(pos, end).match(/\S*\s+|\S+/g) || [''];
    parts.forEach((p, i) => { piece(i ? null : chord, p); if (/\s$/.test(p) || !p) word = null; });
    pos = end;
  };
  if (!cuts.length || cuts[0].at > 0) run(null, cuts[0]?.at ?? text.length);
  cuts.forEach((c, i) => run(c, Math.max(pos, cuts[i + 1]?.at ?? text.length)));
  if (l.times > 1) row.append(el('span', 'times', tr`${l.times}-mal`));
  if (unsure) {
    row.classList.add('unsure');
    row.append(button('out', tr('Weglassen'), () => { if (l.words !== undefined) E.kinds[l.words] = 'drop'; relabel(l.from, 'drop'); }));
  }
  return row;
}
function chordButton(line, chord) {
  const b = button('c', view.name(chord.name), () => {
    at = Math.max(0, seq.findIndex((s, i) => s.chord === chord && (mode ? i >= at : true)));
    if (seq[at]?.chord !== chord) at = seq.findIndex((s) => s.chord === chord);
    since = performance.now(); ticks = 0; mark(); wake().then(strike);
  });
  if (chord.beats && chord.beats !== BAR) b.append(el('small', null, String(chord.beats)));
  chordEls.set(chord, b);
  return b;
}

/** @returns {[Element|null, Element]} über dem Lied, was unsicher ist; darunter, was wegfiel und wie man nachbessert */
function checks() {
  const n = E.doubts.length;
  let first = null;
  const ask = () => {
    const b = button('act', asking ? tr('Claude sortiert …') : tr('Mit Claude aufräumen'), askClaude);
    b.disabled = asking;
    b.title = tr('Schickt den eingefügten Text an Claude Haiku. Das kostet deutlich unter einem Cent.');
    return b;
  };
  if (n || E.song.guessed || asking) {
    const box = el('div', 'check-box'), acts = el('div', 'acts');
    if (n) box.append(el('p', null, n === 1 ? tr('Bei einer Zeile ist unklar, ob sie zum Lied gehört. Sie ist gestreift.') : tr`Bei ${n} Zeilen ist unklar, ob sie zum Lied gehören. Sie sind gestreift.`));
    if (E.song.guessed) box.append(el('p', null, tr('Beim Kopieren sind die Abstände verloren gegangen. Über welcher Silbe die Akkorde stehen, ist geschätzt.')));
    if (n && !claude) box.append(el('p', null, tr('Mit einem Claude-Zugang (unter „Noten einlesen“ → Einstellungen) sortiert Claude das für dich.')));
    if ((n && claude) || asking) acts.append(ask());
    if (n) acts.append(button('act soft', tr('Passt alles so'), () => { E.doubts = []; keep(); draw(); }));
    if (acts.children.length) box.append(acts);
    first = box;
  }
  const box = el('details', 'left'), list = el('ul'), k = E.song.skipped.length;
  box.append(el('summary', null, k === 0 ? tr('Text nachbessern') : k === 1 ? tr('Eine Zeile weggelassen, Text nachbessern') : tr`${k} Zeilen weggelassen, Text nachbessern`));
  for (const s of E.song.skipped) {
    const li = el('li');
    li.append(el('span', null, s.text), button('', tr('Gehört dazu'), () => relabel(s.line, kindOf(s.line))));
    list.append(li);
  }
  const acts = el('div', 'acts');
  acts.append(button('act soft', tr('Text bearbeiten'), () => { const old = E; showPaste(old.raw); editing = old; }));
  if (claude && !n && !asking) acts.append(ask());
  if (k) box.append(list);
  box.append(acts);
  return [first, box];
}
/** Was wäre die Zeile, wenn sie zum Lied gehört? */
function kindOf(i) {
  const { kinds } = readSong(E.lines[i]);
  return /^(?:chords|inline|mixed|section|tab)$/.test(kinds[0]) ? kinds[0] : 'lyrics';
}

async function askClaude() {
  if (asking) return;
  const mine = E;
  asking = true; draw();
  try {
    const r = await fetch('/api/song', { method: 'POST', headers: { 'X-Leggio': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: mine.lines, lang: lang() }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    const next = applyLabels(mine.lines, mine.kinds, data.data), song = buildSong(mine.lines, next.kinds, next.given, next.picks);
    if (!countChords(song)) throw new Error(tr('Claude hat in dem Text kein Lied gefunden. Es bleibt, wie es war.'));
    const moved = next.kinds.filter((x, i) => x !== mine.kinds[i]).length;
    if (next.given.title && mine.title === (mine.song.title || firstWords(mine.song))) mine.title = next.given.title;
    Object.assign(mine, next, { doubts: [], song: keepBeats(mine.song, song) });
    if (!mine.bpmSet && song.bpm) mine.bpm = song.bpm;
    const cents = ((data.usage.input_tokens * HAIKU[0] + data.usage.output_tokens * HAIKU[1]) / 1e4).toFixed(2);
    toast(moved === 0 ? tr`Claude sieht es genauso (${cents} ¢).` : moved === 1 ? tr`Claude hat eine Zeile anders eingeordnet (${cents} ¢).` : tr`Claude hat ${moved} Zeilen anders eingeordnet (${cents} ¢).`);
    if (E === mine) at = 0;
    try { saveSong(mine); } catch (e) { toast(said(e), true); }
  } catch (e) { toast(said(e), true); }
  asking = false;
  if (E) draw();
}

// ---- Leiste ----

function side() {
  $('valKey').textContent = view.key.minor ? tr`${view.keyText}-Moll` : tr`${view.keyText}-Dur`;
  $('valBpm').textContent = E.bpm;
  $('btnSpelling').setAttribute('aria-pressed', E.german);
  $('btnSound').setAttribute('aria-pressed', sound);
  $('btnCount').setAttribute('aria-pressed', countsIn(E));
  const { capo } = E.song, there = E.semitones === capo;
  $('btnCapo').hidden = !capo;
  if (capo) {
    $('capoDo').textContent = there ? tr('Zurück zu den Griffen') : tr('Wie das Original klingt');
    $('capoSay').textContent = there ? tr`klingt wie mit Kapo ${capo}` : capo === 1 ? tr('Kapo 1: einen Halbton höher') : tr`Kapo ${capo}: ${capo} Halbtöne höher`;
  }
  $('tapDo').textContent = mode === 'tap' ? tr('Leertaste: nächster Akkord') : tr('Mitklopfen');
  $('tapSay').textContent = mode === 'tap' ? tr('oder hier tippen') : tr('Leggio lernt die Längen');
  $('btnTap').setAttribute('aria-pressed', mode === 'tap');
  $('runIcon').setAttribute('href', mode ? '#i-stop' : '#i-play');
  $('runText').textContent = mode ? tr('Stopp') : tr('Loslaufen');
  $('btnRun').disabled = $('btnTap').disabled = !seq.length;
}
/** Stelle zeigen: in der Zeile und bei den Griffen */
function mark(scroll = true) {
  const now = seq[at], name = now && view.name(now.chord.name);
  $('sheet').classList.toggle('on', !!mode);
  let past = !!now;
  for (const [l, row] of lineEls) {
    if (l === now?.line) past = false;
    row.classList.toggle('now', !!mode && l === now.line); row.classList.toggle('past', past);
  }
  for (const [c, b] of chordEls) b.classList.toggle('pick', c === now?.chord);
  for (const [n, b] of gripEls) b.classList.toggle('pick', !!mode && n === name);
  $('lenLabel').textContent = now ? tr`Dauer ${name}` : tr('Dauer');
  $('valLen').textContent = !now ? '' : now.beats === 1 ? tr('1 Schlag') : tr`${now.beats} Schläge`;
  if (mode && scroll) {
    const host = $('blatt'), row = lineEls.get(now.line), y = Math.max(0, row.offsetTop - host.offsetTop - host.clientHeight * 0.3);
    if (Math.abs(host.scrollTop - y) > 8) host.scrollTop = y;
  }
}
/** Eine Oktave von c' bis h': genau dort liegt die rechte Hand. Der Bass steht daneben als Buchstabe. */
function keysOf(notes) {
  const right = new Set(notes.filter((n) => n.hand === 'R').map((n) => n.midi % 12)), white = [], black = [];
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 210 80'); svg.setAttribute('aria-hidden', 'true');
  let x = 0;
  for (let pc = 0; pc < 12; pc++) {
    const dark = [1, 3, 6, 8, 10].includes(pc), r = document.createElementNS(NS, 'rect');
    for (const [k, v] of Object.entries(dark ? { x: x - 9, y: 1, width: 18, height: 48 } : { x: x + 1, y: 1, width: 28, height: 78 })) r.setAttribute(k, v);
    r.setAttribute('class', `${dark ? 'black' : 'white'}${right.has(pc) ? ' down' : ''}`);
    (dark ? black : white).push(r);
    if (!dark) x += 30;
  }
  svg.append(...white, ...black);
  return svg;
}

// ---- Spielen ----

let ringTimer = 0;
function hush() { clearTimeout(ringTimer); sounding.forEach((p) => synth.noteOff(p)); sounding = []; }
function strike() {
  hush();
  const chord = seq[at] && view.chord(seq[at].chord.name);
  if (chord) ring(handsOf(chord));
}
function ring(notes) {
  if (!sound) return;
  sounding = notes.map((n) => n.midi);
  sounding.forEach((p, i) => synth.noteOn(p, i ? 58 : 72));
  if (!mode) ringTimer = setTimeout(hush, 1800); // nur angetippt: ausklingen lassen
}
/** Ton bereit machen; geht nur nach einem Klick oder Tastendruck. Ohne Ton läuft das Lied trotzdem. */
async function wake() {
  if (!sound) return;
  // Gibt es kein Ausgabegerät, antwortet der Browser nie: dann nach kurzer Zeit ohne Ton los
  try { await Promise.race([synth.resumeSynth(), new Promise((done) => { setTimeout(done, 1200); })]); } catch (e) { sound = false; side(); toast(said(e), true); }
}
function stop() {
  if (mode) keepAwake(false, 'akkorde');
  mode = ''; synth.allOff(); sounding = [];
}
async function start(how) {
  mode = how;
  if (how === 'tap' || at >= seq.length - 1) at = 0;
  keepAwake(true, 'akkorde');
  side(); mark();
  const mine = ++starts;
  await wake();
  if (mode !== how || mine !== starts) return; // inzwischen angehalten
  since = performance.now(); ticks = 0;
  strike();
  if (how === 'run') requestAnimationFrame(tick);
}
function halt() { stop(); if (E) { side(); mark(false); } }
function tick(t) {
  if (mode !== 'run') return;
  const long = (seq[at].beats * 60000) / E.bpm;
  if (t - since >= long) {
    if (at + 1 >= seq.length) { halt(); return; }
    // War das Fenster verdeckt, steht die Uhr des Browsers: von hier weiter, statt alles nachzuholen
    since = t - since > long + 1000 ? t : since + long;
    at++; ticks = 0; strike(); mark();
  }
  // Die Eins ist betont, gezählt ab dem Anfang des Lieds
  const beat = Math.min(seq[at].beats - 1, Math.floor((t - since) / (60000 / E.bpm)));
  if (beat >= ticks) {
    ticks = beat + 1;
    if (sound && countsIn(E)) synth.click((seq.slice(0, at).reduce((n, s) => n + s.beats, 0) + beat) % BAR === 0);
  }
  requestAnimationFrame(tick);
}
function tapNext() {
  const t = performance.now(), { line, chord } = seq[at];
  setBeats(E.song, line, chord, tappedLength(t - since, E.bpm));
  since = t;
  const last = at + 1 >= seq.length;
  if (last) stop(); else at++;
  keep(); draw(); mark();
  if (last) { at = 0; mark(false); toast(tr('Fertig. Loslaufen spielt jetzt mit deinen Längen.')); } else strike();
}

$('btnRun').onclick = () => (mode ? halt() : start('run'));
$('btnTap').onclick = () => { if (mode === 'tap') tapNext(); else { stop(); start('tap'); } $('btnTap').blur(); };
$('btnSound').onclick = async () => {
  sound = !sound; side();
  localStorage.setItem('leggio.songs.quiet', sound ? '0' : '1');
  if (!sound) { hush(); return; }
  await wake();
  if (mode) strike();
};
const shift = (by) => { E.semitones = turnKey(E.semitones, by); keep(); draw(); strike(); };
$('btnDown').onclick = () => shift(-1);
$('btnUp').onclick = () => shift(1);
$('btnCapo').onclick = () => { E.semitones = E.semitones === E.song.capo ? 0 : E.song.capo; keep(); draw(); strike(); };
const pace = (by) => { E.bpm = Math.max(30, Math.min(240, E.bpm + by)); E.bpmSet = true; keep(); side(); };
$('btnSlower').onclick = () => pace(-4);
$('btnFaster').onclick = () => pace(4);
$('btnCount').onclick = () => { E.count = !countsIn(E); keep(); side(); };
$('btnSpelling').onclick = () => { E.german = !E.german; keep(); draw(); };
const stretch = (by) => { const s = seq[at]; if (!s) return; setBeats(E.song, s.line, s.chord, nextLength(s.beats, by)); keep(); draw(); };
$('btnShorter').onclick = () => stretch(-1);
$('btnLonger').onclick = () => stretch(1);
$('btnNotes').onclick = () => { stop(); toNotes(E); };
$('btnOther').onclick = () => { editing = null; showPaste(); };

addEventListener('keydown', (e) => {
  if (!E || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input, textarea, summary')) return;
  if (e.key === ' ') {
    e.preventDefault();
    if (e.repeat || !seq.length) return;
    if (mode === 'tap') tapNext(); else if (mode) halt(); else start('run');
  } else if (e.key === 'Escape' && mode) halt();
  else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && seq.length) {
    e.preventDefault();
    at = Math.max(0, Math.min(seq.length - 1, at + (e.key === 'ArrowRight' ? 1 : -1)));
    since = performance.now(); ticks = 0; strike(); mark();
  }
});

// ---- Start ----

fetch('/api/status', { headers: { 'X-Leggio': '1' } }).then((r) => (r.ok ? r.json() : null)).then((s) => { claude = !!s?.claude?.configured; if (claude && E) draw(); }).catch(() => { /* ohne Server geht alles bis auf Claude */ });

const handed = takePaste(), known = findSong(new URLSearchParams(location.search).get('lied'));
history.replaceState(null, '', location.pathname);
if (known) openSong(known); else { showPaste(); if (handed) take(handed); }
