/**
 * Leggio – das Pult: die eine Leiste mit allen Tasten, dazu die Schublade „Mikrofon | Klang | Stimmen | Probelauf“ und die Seite
 * mit den Reitern „Dieses Stück | Allgemein | Tablet | Aufbau“ (#more). Wohin eine neue Funktion gehört: docs/ARCHITECTURE.md, „Pult“.
 *
 * Entscheidet nur, was gerade zu sehen ist, und schreibt es in Attribute am <body>; styles.css blendet danach ein und
 * aus. Was die Tasten bewirken, steht in app.js.
 *
 *   data-activity  play | practice | write   was du gerade tust (kommt von app.js)
 *   data-deck      home | listen | setup | write | jump | tempo | metro | view | turning | chords | terms | song | range | hard | more   Mitte des Pults
 *   data-main      listen | done | back | read | ''                                    die Haupttaste
 */

import { tr } from '../i18n.js';

// Deck → Tasten, die es öffnen. „setup“ gibt es nur hochkant: Ansicht, Umblättern, Mikrofon und Klang hinter einer Taste
const DECKS = { jump: ['btnMeasure', 'btnHere'], tempo: ['btnTempo'], metro: ['btnMetro', 'btnMetroHome'], view: ['btnView'], turning: ['btnTurning'], chords: ['btnHarmony'], terms: ['btnTerms'], song: ['btnSong'], range: ['btnRange'], hard: ['btnHard'] };
const DRAWER = { mic: 'btnMic', sound: 'btnSound' }; // Reiter der Schublade → Taste im Pult; „camera“ gehört zu „Umblättern“

/**
 * @param {object} app
 * @param {(name:string|null, before:string|null) => void} app.onDeck  ein Deck ging auf (oder null: zu)
 * @param {(tab:string|null) => void} app.onDrawer  'mic' | 'sound' | 'voices' | 'trial' | 'camera', null = geschlossen
 * @param {(part:string|null) => void} app.onMore  'piece' | 'app' | 'tablet' | 'where', null = geschlossen
 * @param {(text:string) => void} app.onJump       Zahl aus dem Tastenfeld
 */
export function createPult(app) {
  const body = document.body;
  const $ = (s) => document.querySelector(s);
  let deck = null, drawer = null, more = null, digits = '';

  const press = (id, on) => $(`#${id}`).setAttribute('aria-pressed', String(on));

  function sync() {
    const empty = body.dataset.view === 'empty', write = !empty && body.dataset.activity === 'write';
    const score = body.classList.contains('has-score');
    body.dataset.deck = more ? 'more' : empty ? (deck === 'metro' ? deck : 'home') : deck || (write ? 'write' : 'listen');
    body.dataset.main = more ? 'back' : empty ? '' : write ? 'done' : score ? 'listen'
      : body.dataset.view === 'pdf' && !body.classList.contains('tablet') ? 'read' : '';
    for (const [name, keys] of Object.entries(DECKS)) for (const id of keys) press(id, deck === name && !more);
    for (const [name, id] of Object.entries(DRAWER)) press(id, drawer === name);
    if (drawer === 'voices') press('btnSound', true);
    if (drawer === 'camera') press('btnTurning', true);
    press('btnTitle', more === 'piece'); press('btnApp', !!more && more !== 'piece');
    $('#backText').textContent = empty ? tr('Zum Regal') : tr('Zu den Noten');
    $('#listenPanel').hidden = !drawer;
    if (drawer) $('#listenPanel').dataset.tab = drawer;
    body.classList.toggle('drawer-open', !!drawer);
    $('#more').hidden = !more;
    if (more) $('#more').dataset.part = more;
    for (const b of document.querySelectorAll('#more .tabs [data-part]')) b.setAttribute('aria-pressed', String(b.dataset.part === more));
    for (const b of document.querySelectorAll('#listenPanel .tabs [data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === drawer));
  }

  function show(name) {
    if (more) closeMore();
    if (name && drawer) openDrawer(null); // hochkant verdeckt sie die Noten, auf die man gleich tippt
    if (deck === name) return;
    const before = deck;
    deck = name;
    if (name === 'jump') type('');
    sync();
    app.onDeck(name, before);
  }

  function openDrawer(tab) {
    if (drawer === tab) return;
    if (tab && more) closeMore();
    if (tab && deck) show(null);
    drawer = tab;
    sync();
    if (tab) $('#listenPanel').scrollTop = 0;
    app.onDrawer(tab);
  }

  function openMore(part) {
    if (drawer) openDrawer(null);
    if (deck) show(null);
    more = part;
    sync();
    if (part !== 'where') $('#more').scrollTop = 0;
    app.onMore(part);
  }
  function closeMore() { more = null; sync(); app.onMore(null); }

  // ---- Tastenfeld „Wo bist du?“ ----

  function type(t) {
    digits = t.slice(0, 4);
    $('#jumpValue').textContent = digits || '–';
  }
  /** Taste vom Tastenfeld oder der Tastatur; true, wenn sie hierher gehörte. */
  function jumpKey(k) {
    if (deck !== 'jump') return false;
    if (/^\d$/.test(k)) type(digits + k);
    else if (k === 'back' || k === 'Backspace') type(digits.slice(0, -1));
    else if (k === 'go' || k === 'Enter') { if (digits) app.onJump(digits); else show(null); }
    else return false;
    return true;
  }
  $('#jumpPad').addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (b) jumpKey(b.dataset.n); });

  // ---- Tasten, die nur etwas auf- oder zumachen ----

  const toggle = (name) => show(deck === name ? null : name);
  $('#btnMeasure').onclick = $('#btnHere').onclick = () => toggle('jump');
  $('#btnSetup').onclick = () => show('setup');
  $('#btnSetupBack').onclick = () => show(null);
  $('#btnTurning').onclick = () => {
    if (drawer === 'camera') openDrawer(null);
    else if (body.classList.contains('has-score')) toggle('turning');
    else openDrawer('camera'); // ohne eingelesene Noten gibt es sonst nichts einzustellen
  };
  $('#btnTempo').onclick = () => toggle('tempo');
  $('#btnMetro').onclick = $('#btnMetroHome').onclick = () => toggle('metro');
  $('#btnView').onclick = () => toggle('view');
  $('#btnHarmony').onclick = () => toggle('chords');
  $('#btnTerms').onclick = () => toggle('terms');
  $('#btnSong').onclick = () => toggle('song');
  $('#btnHard').onclick = $('#btnHardNarrow').onclick = () => toggle('hard');
  for (const [name, id] of Object.entries(DRAWER)) $(`#${id}`).onclick = () => openDrawer(drawer === name || (name === 'sound' && drawer === 'voices') ? null : name);
  $('#btnTitle').onclick = () => (more === 'piece' ? closeMore() : openMore('piece'));
  $('#btnApp').onclick = () => (more && more !== 'piece' ? closeMore() : openMore('app'));
  $('#btnBack').onclick = $('#btnMoreClose').onclick = closeMore;
  for (const b of document.querySelectorAll('#more .tabs [data-part]')) b.onclick = () => openMore(b.dataset.part);
  for (const b of document.querySelectorAll('#listenPanel .tabs [data-tab]')) b.onclick = () => openDrawer(b.dataset.tab);
  for (const b of document.querySelectorAll('[data-back]')) b.onclick = () => show(deck === 'chords' || deck === 'terms' ? 'view' : null);
  for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => openDrawer(null);

  sync();
  return {
    sync, show, openDrawer, openMore, jumpKey,
    get deck() { return deck; },
    get drawer() { return drawer; },
    get more() { return more; },
    /** Zu einem Abschnitt der Einstellungsseite springen und ihn kurz zeigen. */
    topic(part, name) {
      openMore(part);
      const sec = document.querySelector(`#more section[data-topic="${name}"]`);
      for (const s of document.querySelectorAll('#more .found')) s.classList.remove('found');
      if (!sec) return;
      sec.classList.add('found');
      const box = sec.querySelector('details');
      if (box) box.open = true;
      sec.scrollIntoView({ block: 'nearest' });
    },
    /** Schließt, was offen ist (das Oberste zuerst); true, wenn etwas offen war. */
    close() {
      if (more) closeMore(); else if (drawer) openDrawer(null); else if (deck) show(null); else return false;
      return true;
    },
  };
}
