/**
 * Leggio – das Pult: die eine Leiste mit allen Tasten, dazu die Schublade „Zuhören“ und die beiden Seiten hinter Titel
 * und Zahnrad (#more).
 *
 * Entscheidet nur, was gerade zu sehen ist, und schreibt es in Attribute am <body>; styles.css blendet danach ein und
 * aus. Was die Tasten bewirken, steht in app.js.
 *
 *   data-activity  play | practice | write   was du gerade tust (kommt von app.js)
 *   data-deck      home | listen | write | jump | tempo | view | chords | terms | song | here | range | hard | more   Mitte des Pults
 *   data-main      listen | done | back | read | ''                                    die Haupttaste
 */

import { tr } from '../i18n.js';

const DECKS = { jump: 'btnMeasure', tempo: 'btnTempo', view: 'btnView', chords: 'btnHarmony', terms: 'btnTerms', song: 'btnSong', here: 'btnHere', range: 'btnRange', hard: 'btnHard' }; // Deck → Taste, die es öffnet

/**
 * @param {object} app
 * @param {(name:string|null, before:string|null) => void} app.onDeck  ein Deck ging auf (oder null: zu)
 * @param {(open:boolean) => void} app.onDrawer
 * @param {(part:string|null) => void} app.onMore  'piece' | 'app' | 'where', null = geschlossen
 * @param {(text:string) => void} app.onJump       Zahl aus dem Tastenfeld
 */
export function createPult(app) {
  const body = document.body;
  const $ = (s) => document.querySelector(s);
  let deck = null, drawer = false, more = null, digits = '';

  const press = (id, on) => $(`#${id}`).setAttribute('aria-pressed', String(on));

  function sync() {
    const empty = body.dataset.view === 'empty', write = !empty && body.dataset.activity === 'write';
    const score = body.classList.contains('has-score');
    body.dataset.deck = more ? 'more' : empty ? 'home' : deck || (write ? 'write' : 'listen');
    body.dataset.main = more ? 'back' : empty ? '' : write ? 'done' : score ? 'listen'
      : body.dataset.view === 'pdf' && !body.classList.contains('tablet') ? 'read' : '';
    for (const [name, id] of Object.entries(DECKS)) press(id, deck === name && !more);
    press('btnListenSetup', drawer);
    press('btnTitle', more === 'piece'); press('btnApp', more === 'app' || more === 'where');
    $('#backText').textContent = empty ? tr('Zum Regal') : tr('Zu den Noten');
    $('#listenPanel').hidden = !drawer;
    body.classList.toggle('drawer-open', drawer);
    $('#more').hidden = !more;
    if (more) $('#more').dataset.part = more;
    for (const b of document.querySelectorAll('.more-tabs [data-part]')) b.setAttribute('aria-pressed', String(b.dataset.part === more));
  }

  function show(name) {
    if (more) closeMore();
    if (name && drawer) openDrawer(false); // hochkant verdeckt sie die Noten, auf die man gleich tippt
    if (deck === name) return;
    const before = deck;
    deck = name;
    if (name === 'jump') type('');
    sync();
    app.onDeck(name, before);
  }

  function openDrawer(on) {
    if (drawer === on) return;
    if (on && more) closeMore();
    if (on && deck) show(null);
    drawer = on;
    sync();
    app.onDrawer(on);
  }

  function openMore(part) {
    if (drawer) openDrawer(false);
    if (deck) show(null);
    more = part;
    sync();
    if (part !== 'where') $('#more').scrollTop = 0;
    app.onMore(part);
  }
  function closeMore() { more = null; sync(); app.onMore(null); }

  // ---- Tastenfeld „Zu Takt“ ----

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
  $('#btnMeasure').onclick = () => toggle('jump');
  $('#btnTempo').onclick = () => toggle('tempo');
  $('#btnView').onclick = () => toggle('view');
  $('#btnHarmony').onclick = () => toggle('chords');
  $('#btnTerms').onclick = () => toggle('terms');
  $('#btnSong').onclick = () => toggle('song');
  $('#btnHard').onclick = $('#btnHardNarrow').onclick = () => toggle('hard');
  $('#btnListenSetup').onclick = () => openDrawer(!drawer);
  $('#btnTitle').onclick = () => (more === 'piece' ? closeMore() : openMore('piece'));
  $('#btnApp').onclick = () => (more && more !== 'piece' ? closeMore() : openMore('app'));
  $('#btnBack').onclick = $('#btnMoreClose').onclick = closeMore;
  for (const b of document.querySelectorAll('.more-tabs [data-part]')) b.onclick = () => openMore(b.dataset.part);
  for (const b of document.querySelectorAll('[data-back]')) b.onclick = () => show(deck === 'chords' || deck === 'terms' ? 'view' : null);
  for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => openDrawer(false);

  sync();
  return {
    sync, show, openDrawer, openMore, jumpKey,
    get deck() { return deck; },
    get drawer() { return drawer; },
    get more() { return more; },
    /** Zu einem Abschnitt der beiden Seiten springen und ihn kurz zeigen. */
    topic(part, name) {
      openMore(part);
      const sec = document.querySelector(`#more section[data-topic="${name}"]`);
      for (const s of document.querySelectorAll('#more .found')) s.classList.remove('found');
      if (!sec) return;
      sec.classList.add('found');
      sec.scrollIntoView({ block: 'nearest' });
    },
    /** Schließt, was offen ist (das Oberste zuerst); true, wenn etwas offen war. */
    close() {
      if (more) closeMore(); else if (drawer) openDrawer(false); else if (deck) show(null); else return false;
      return true;
    },
  };
}
