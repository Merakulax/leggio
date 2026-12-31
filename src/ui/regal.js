/**
 * Leggio – die Startseite: oben die Stücke, an denen du zuletzt warst, darunter alle als Liste. Suche und Mappen
 * (= Unterordner im Noten-Ordner) stehen im Pult, hochkant über der Liste. Seltenes liegt hinter den drei Punkten.
 *
 * Was ein Stück ist und wie seine Dateien wandern, steht in src/library.js.
 */

import {
  arrivals, byName, fetchLibrary, fetchLibraryFile, fillHashes, freshScans, listPieces, loadRecent, loadTrash, markTrash, movePiece, moveRecent,
  purgePiece, restorePiece, revealLibrary, saveNewFile, stem, trashPiece, TRASH_DAYS,
} from '../library.js';
import { lang, locale, onLang, said, tr } from '../i18n.js';
import { cancelQueued, enqueue, isOpen, loadQueue } from '../omr/queue.js';
import { drawBar, pickList, queueLabel } from './nebenbei.js';
import { FREE, freePiece, LEVELS } from '../learn/free.js';

const RECENT = 5, SORT_KEY = 'leggio.regal.sort', DAY = 864e5;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
  svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
function key(text, cls, fn, sign) {
  const b = el('button', `key ${cls}`);
  b.type = 'button';
  if (sign) b.append(icon(sign));
  b.append(el('span', '', text));
  if (fn) b.onclick = fn;
  return b;
}
const when = (t) => {
  const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / DAY);
  if (days <= 0) return tr`heute, ${d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })} Uhr`;
  if (days === 1) return tr('gestern');
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
};
const label = (p) => (p.notesFile ? p.by : p.demo ? (p.demo === 'pdf' ? tr('Demo mit PDF') : tr('Demo als Notensatz')) : p.kind === 'midi' ? 'MIDI' : p.kind !== 'pdf' ? tr('Notensatz')
  : !p.notes ? tr('nur Bild') : p.open ? (p.open === 1 ? tr('eine Stelle offen') : tr`${p.open} Stellen offen`) : tr('mit Noten'));
const folderName = (f) => f.split('/').join(' / ');

/**
 * Fenster mit einer Frage. Escape und ein Klick daneben zählen als null.
 * @param {{title:string, body?:(string|Node)[], keys:[string, string, any][], focus?:Element}} q  keys: Text, Klasse, Antwort;
 *   die Klasse „lit“ gehört der Taste, die auch Enter auslöst
 * @returns {Promise<any>}
 */
export function ask({ title, body = [], keys, focus }) {
  return new Promise((resolve) => {
    const d = el('dialog', 'ask-box'), form = el('form'), acts = el('div', 'acts');
    let answer = null;
    form.append(el('h2', '', title), ...body.map((b) => (typeof b === 'string' ? el('p', '', b) : b)), acts);
    for (const [text, cls, value] of keys) {
      const b = key(text, cls, () => { answer = value; d.close(); });
      acts.append(b);
      if (cls.includes('lit')) form.onsubmit = (e) => { e.preventDefault(); b.click(); };
    }
    if (!form.onsubmit) form.onsubmit = (e) => e.preventDefault();
    form.append(Object.assign(el('button'), { hidden: true })); // damit Enter in einem Feld abschickt
    d.append(form);
    d.addEventListener('keydown', (e) => e.stopPropagation()); // Tastenkürzel gehören der Seite dahinter
    d.addEventListener('pointerdown', (e) => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => { d.remove(); resolve(answer); });
    document.body.append(d);
    d.showModal();
    (focus || acts.querySelector('.first') || acts.lastElementChild).focus();
    focus?.select?.();
  });
}

/** Beim ersten Mal: erklären, wo die Noten hinkommen. @returns {Promise<'store'|'look'|'folder'|null>} */
export const askStore = (dir) => ask({
  title: tr('Leggio legt deine Noten in einen Ordner'),
  body: [
    tr('Eine Kopie kommt in deinen Noten-Ordner und steht ab jetzt im Regal. Deine Datei bleibt, wo sie ist.'),
    el('p', 'path', dir),
    tr('Was du im Regal umbenennst, in eine Mappe legst oder löschst, ändert sich auch in diesem Ordner. Gelöschtes bleibt 30 Tage im Papierkorb.'),
  ],
  keys: [[tr('Nur ansehen'), 'quiet', 'look'], [tr('Anderer Ordner …'), 'quiet', 'folder'], [tr('Ins Regal legen'), 'lit first', 'store']],
});

/**
 * @param {object} els  host: Platz für die Stücke, aside: Leiste fürs Einlesen nebenbei, nav: Suche und Mappen, search, maps, info, bin: Taste „Papierkorb“
 * @param {object} h
 * @param {(piece:object, activity?:string) => void} h.open
 * @param {(piece:object) => void} h.read          zu „Noten einlesen“
 * @param {object} h.store                         src/omr/store.js
 * @param {object} h.lessons                       Klavierkurs (src/ui/lessons.js)
 * @param {(hash:string) => Promise<number>} h.written      Zahl der Eintragungen
 * @param {(hash:string) => Promise<void>} h.forget  alles vergessen, was der Browser zu einem Stück weiß
 * @param {(text:string, opts?:object) => void} h.toast
 */
export function createShelf(els, h) {
  const { host, search } = els;
  let pieces = [], bin = [], queue = [], dir = '', state = '', folder = null, inBin = false, extra = null; // extra: 'learn' = Klavier lernen, 'free' = Freie Stücke
  let sort = 'name', coming = ''; // coming: was gerade vom Tablet unterwegs ist
  try { if (localStorage.getItem(SORT_KEY) === 'last') sort = 'last'; } catch { /* gesperrt */ }

  // ---- Laden ----

  let run = 0, busy = 0, known = null; // known: der Noten-Ordner beim letzten Blick
  const own = new Set(); // hat Leggio selbst hineingelegt
  async function refresh(got = fetchLibrary()) {
    const mine = ++run;
    const [lib, stored] = await Promise.all([got, h.store?.listEntries ? h.store.listEntries().catch(() => []) : []]);
    if (mine !== run) return;
    take(lib, lib?.files, stored);
    if (!lib) return;
    announce(lib);
    const files = await fillHashes(lib.files);
    if (mine === run && files !== lib.files) take(lib, files, stored);
    if (mine === run) await sweep();
  }
  /** Sagen, was von außen dazugekommen ist: In der Liste nach Namen fiele es nicht auf. */
  function announce(lib) {
    const fresh = known?.dir === lib.dir && !busy ? arrivals(known.files, lib.files).filter((f) => !own.has(f.path)) : [];
    known = lib;
    if (fresh.length) h.toast(fresh.length === 1 ? tr`Neu im Regal: „${stem(fresh[0].name)}“` : tr`${fresh.length} neue Stücke im Regal.`, { ms: 6000 });
  }
  /** Regelmäßig, solange das Regal zu sehen ist: neu lesen, wenn sich im Noten-Ordner etwas getan hat. */
  async function poll() {
    const wait = () => busy || menu.matches(':popover-open') || document.querySelector('dialog[open]');
    if (!known || wait()) return;
    const lib = await fetchLibrary();
    const print = (l) => JSON.stringify([l.dir, l.files.map((f) => [f.path, f.size, f.mtime])]);
    if (lib && !wait() && print(lib) !== print(known)) await refresh(lib);
  }
  /** Leggio legt selbst Stücke ab: nicht als neu melden. @param {() => Promise<{path:string}[]>} fn */
  async function store(fn) {
    busy++;
    try { const list = await fn(); for (const p of list) own.add(p.path); return list; } finally { busy--; }
  }
  function take(lib, files, stored) {
    const gone = loadTrash();
    pieces = listPieces(files || null, stored, loadRecent(), { trash: lib?.trash, gone });
    bin = [
      ...(lib?.trash || []).map((t) => ({ id: t.id, at: t.at, hash: t.hash, name: stem(t.files[0].split('/').pop()) })),
      ...stored.filter((s) => gone[s.hash]).map((s) => ({ at: gone[s.hash], hash: s.hash, name: stem(s.name) })),
    ].sort((a, b) => b.at - a.at);
    dir = lib?.dir || '';
    queue = loadQueue();
    const now = JSON.stringify([lang(), pieces, bin, dir, queue]);
    if (now === state) return; // beim Zurückkommen ins Fenster hat sich meist nichts getan
    state = now;
    draw();
  }
  /** Nach 30 Tagen ist der Papierkorb leer. */
  async function sweep() {
    const old = bin.filter((t) => Date.now() - t.at > TRASH_DAYS * DAY);
    for (const t of old) await purge(t).catch((e) => console.warn('Papierkorb:', e.message));
    if (old.length) await refresh();
  }

  // ---- Zeichnen ----

  const words = () => search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const mine = () => pieces.filter((p) => !p.demo);
  const order = (list) => [...list].sort((a, b) => !!a.demo - !!b.demo || (sort === 'last' && b.at - a.at) || byName(a, b));

  // ---- Nebenbei einlesen ----

  /** Eintrag der Warteschlange zu einem Stück ohne Noten. */
  const queued = (p) => (p.notes ? null : queue.find((i) => i.key === p.hash && i.state !== 'done'));
  const unread = () => pieces.filter((p) => p.kind === 'pdf' && !p.demo && !p.notes && p.hash && !isOpen(queued(p)));
  /** Fragen, welche Stücke Leggio nebenbei lesen soll. */
  async function readMany(list) {
    if (!list.length) return;
    const pick = pickList(list);
    const go = await ask({
      title: list.length === 1 ? tr('Noten einlesen?') : tr`Noten von ${list.length} Stücken einlesen?`,
      body: [pick.node, tr('Leggio liest sie nebenbei. Du kannst solange spielen oder andere Stücke prüfen. Leggio rechnet auf diesem Rechner, das kostet nichts und dauert je nach Länge einige Minuten.')],
      keys: [[tr('Jetzt nicht'), 'quiet', null], [tr('Einlesen'), 'lit first', true]],
    });
    if (!go) return;
    enqueue(pick.chosen().map((p) => ({ key: p.hash, name: p.path?.split('/').pop() || `${p.name}.pdf`, path: p.path, stored: p.stored })));
    queueChanged();
  }
  /** Nur der Stand ist neu: neu zeichnen. Ist ein Stück fertig, auch die Noten dazu holen. */
  function queueChanged() {
    const before = queue;
    queue = loadQueue();
    drawBar(els.aside);
    if (queue.some((i) => i.state === 'done' && before.find((b) => b.key === i.key)?.state !== 'done')) refresh();
    else if (state && !menu.matches(':popover-open')) draw();
  }

  function go({ folder: f = null, bin: b = false, extra: x = null }) {
    folder = f; inBin = b; extra = x; search.value = '';
    draw();
    els.scroll.scrollTop = 0;
  }

  // Neu gezeichnete Tasten sind andere: Geschähe das zwischen Drücken und Loslassen, ginge der Klick verloren
  let pressed = false, late = false;
  host.addEventListener('pointerdown', () => { pressed = true; });
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => setTimeout(() => { pressed = false; if (late) draw(); }), true);

  function draw() {
    late = pressed;
    if (pressed) return;
    drawBar(els.aside);
    const folders = [...new Set(pieces.map((p) => p.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
    if (folder && !folders.includes(folder)) folder = null;
    if (!bin.length) inBin = false;
    const n = mine().length, q = words();
    els.info.textContent = n === 1 ? tr('Ein Stück') : n ? tr`${n} Stücke` : tr('Noch leer. Zieh deine erste PDF hier herein.');
    els.info.title = dir;
    els.box.classList.toggle('first', !n);
    els.box.hidden = !!extra && !q.length; // Kurs und freie Stücke haben ihre eigene Überschrift
    const map = (f, text, count) => {
      const b = key(text, '', () => go({ folder: f }));
      b.append(el('small', '', String(count)));
      b.title = text;
      b.setAttribute('aria-pressed', String(!inBin && !extra && !q.length && folder === f));
      return b;
    };
    const side = (name, text, sign, count) => {
      const b = key(text, 'side', () => go({ extra: name }), sign);
      b.append(el('small', '', count));
      b.setAttribute('aria-pressed', String(extra === name && !q.length));
      return b;
    };
    els.maps.replaceChildren(side('learn', tr('Klavier lernen'), 'learn', h.lessons.count()), side('free', tr('Freie Stücke'), 'score', String(FREE.length)), ...(folders.length || extra ? [map(null, tr('Alle Stücke'), n), ...folders.map((f) => map(f, folderName(f), pieces.filter((p) => p.folder === f).length))] : []));
    els.bin.hidden = !bin.length;
    els.bin.setAttribute('aria-pressed', String(inBin));
    els.binCount.textContent = String(bin.length);

    watch?.disconnect();
    const out = [];
    if (q.length) {
      const hits = order(pieces.filter((p) => { const t = `${p.name} ${p.folder} ${p.by || ''}`.toLowerCase(); return q.every((w) => t.includes(w)); }));
      out.push(bar(hits.length === 1 ? tr('Ein Stück gefunden') : tr`${hits.length} Stücke gefunden`), ...hits.map(row));
      const free = FREE.map(freePiece).filter((p) => !hits.some((x) => x.key === p.key) && q.every((w) => `${p.name} ${p.by}`.toLowerCase().includes(w)));
      if (free.length) out.push(bar(tr('Freie Stücke'), []), ...free.map(freeRow));
      else if (!hits.length) out.push(el('p', 'none-found', tr('Kein Titel und keine Mappe passt dazu.')));
    } else if (extra === 'learn') {
      out.push(...h.lessons.draw());
    } else if (extra === 'free') {
      out.push(...freeShelf());
    } else if (inBin) {
      const empty = key(tr('Papierkorb leeren …'), 'lift', emptyBin);
      out.push(bar(tr('Papierkorb'), [empty]), ...bin.map(binRow));
    } else if (folder) {
      out.push(...fromTablet(), bar(folderName(folder)), ...order(pieces.filter((p) => p.folder === folder)).map(row));
    } else {
      out.push(...fromTablet());
      const last = pieces.filter((p) => p.at).slice(0, RECENT);
      if (last.length) {
        const box = el('section', `recent n${last.length}`);
        box.setAttribute('aria-label', tr('Zuletzt geöffnet'));
        box.append(...last.map((p, i) => card(p, !i)));
        out.push(box);
      }
      out.push(bar(tr('Alle Stücke')), ...order(pieces).map(row));
    }
    host.replaceChildren(...out);
  }

  /** Vom Tablet: was gerade ankommt und was noch niemand geöffnet hat, in jeder Mappe obenan. */
  function fromTablet() {
    const fresh = freshScans(pieces);
    if (!fresh.length && !coming) return [];
    const box = el('section', 'from-tablet');
    box.append(bar(tr('Vom Tablet'), []));
    if (coming) { const p = el('p', 'coming', coming); p.setAttribute('role', 'status'); box.append(p); }
    box.append(...fresh.map((p) => row(p, 'small scan'))); // eigenes Bild: Dasselbe Stück steht unten noch einmal
    return [box];
  }

  function bar(title, keys) {
    const b = el('header', 'bar');
    b.append(el('h2', '', title));
    if (!keys) {
      const todo = unread();
      const pick = (s, text) => { const k = key(text, 'mid', () => { sort = s; try { localStorage.setItem(SORT_KEY, s); } catch { /* gilt dann nur jetzt */ } draw(); }); k.setAttribute('aria-pressed', String(sort === s)); return k; };
      keys = [el('span', 'by', tr('Sortiert nach')), pick('name', tr('Name')), pick('last', tr('Zuletzt'))];
      if (todo.length > 1) keys.unshift(key(tr`${todo.length} Stücke einlesen …`, 'lift mid read-many', () => readMany(todo)));
    }
    b.append(...keys);
    return b;
  }

  function cover(p, size) {
    const c = el('button', `cover none ${size}`);
    c.title = tr`„${p.name}“ öffnen`;
    c.setAttribute('aria-label', c.title);
    c.onclick = () => h.open(p);
    c.append(icon(p.kind === 'pdf' ? 'blank' : 'score'));
    preview(c, p, size, h.store);
    return c;
  }
  function status(p, more = '') {
    const q = queued(p), hint = q && ['look', 'error'].includes(q.state), e = el('p', p.open || hint ? 'state open' : 'state');
    if (q) {
      e.append(icon(hint ? 'warn' : 'blank'), queueLabel(q));
      if (q.say) e.title = said(q.say);
      return e;
    }
    e.append(icon(!p.notes ? 'blank' : p.open ? 'warn' : 'score'), more ? tr`${label(p)}, zuletzt ${more}` : label(p));
    return e;
  }
  /** Der nächste sinnvolle Schritt. */
  const next = (p) => (isOpen(queued(p)) ? key(tr('Ansehen'), 'lift mid', () => h.open(p)) : !p.notes ? key(tr('Einlesen'), 'lift mid', () => h.read(p)) : p.open ? key(tr('Prüfen'), 'lift mid', () => h.read(p)) : key(tr('Öffnen'), 'lift mid', () => h.open(p)));
  function title(tag, p) {
    const t = el(tag, '', p.name);
    t.title = p.path || p.name;
    return t;
  }

  function card(p, hero) {
    const a = el('article', hero ? 'piece hero' : 'piece'), board = el('div', 'board'), name = el('div', 'name');
    name.append(title('h3', p), status(p, hero ? when(p.at) : ''));
    board.append(name);
    if (hero) {
      const acts = el('div', 'acts');
      if (p.notes) acts.append(key(tr('Spielen'), 'lit mid', () => h.open(p, 'play')), key(tr('Üben'), 'lift mid', () => h.open(p, 'practice')));
      else acts.append(...(isOpen(queued(p)) ? [] : [key(tr('Einlesen'), 'lit mid', () => h.read(p))]), key(tr('Ansehen'), 'lift mid', () => h.open(p)));
      board.append(acts);
    }
    board.append(dots(p));
    a.append(cover(p, hero ? 'big' : 'card'), board);
    return a;
  }
  function row(p, size) {
    const r = el('article', 'row');
    r.append(cover(p, typeof size === 'string' ? size : 'small'), title('h3', p), el('span', 'where-in', folder ? '' : folderName(p.folder)), status(p), next(p), dots(p));
    return r;
  }
  function freeRow(p) {
    const r = el('article', 'row free');
    r.append(cover(p, 'small'), title('h3', p), el('span', 'by-whom', p.by), el('span', 'state', p.pages === 1 ? tr`${p.pages} Seite` : tr`${p.pages} Seiten`), key(tr('Öffnen'), 'lift mid', () => h.open(p)));
    return r;
  }
  function freeShelf() {
    const out = [el('h1', '', tr('Freie Stücke')), el('p', 'intro', tr('Klavierstücke, deren Urheberrecht abgelaufen ist. Leggio kennt ihre Noten schon: öffnen, zuhören lassen, spielen.'))];
    for (const [level, name] of Object.entries(LEVELS)) out.push(bar(tr(name), []), ...FREE.filter((f) => f.level === +level).map((f) => freeRow(freePiece(f))));
    const from = el('p', 'intro small', `${tr('Notensatz: Mutopia Project, freigegeben als Public Domain.')} `);
    from.append(Object.assign(el('a', '', 'mutopiaproject.org'), { href: 'https://www.mutopiaproject.org/', target: '_blank', rel: 'noopener' }));
    return [...out, from];
  }
  function binRow(t) {
    const r = el('article', 'row in-bin'), days = Math.max(1, Math.ceil(TRASH_DAYS - (Date.now() - t.at) / DAY));
    r.append(el('h3', '', t.name), el('span', 'where-in', days === 1 ? tr('noch einen Tag hier') : tr`noch ${days} Tage hier`),
      key(tr('Zurück ins Regal'), 'lift mid', () => act(() => back(t))),
      key(tr('Endgültig löschen …'), 'quiet mid', async () => { if (await sure([t])) act(() => purge(t), tr`„${t.name}“ ist endgültig gelöscht.`); }));
    return r;
  }

  // ---- Menü hinter den drei Punkten ----

  const menu = el('div', 'shelf-menu');
  menu.popover = 'auto';
  menu.addEventListener('keydown', (e) => {
    const all = [...menu.children], i = all.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus(); }
    if (e.key !== 'Escape') e.stopPropagation();
  });
  document.body.append(menu);
  let menuOf = null, menuAt = 0, closedAt = 0;
  menu.addEventListener('toggle', (e) => { if (e.newState === 'closed') { closedAt = Date.now(); menuOf?.setAttribute('aria-expanded', 'false'); } });
  els.scroll.addEventListener('scroll', () => { if (menu.matches(':popover-open') && Math.abs(menuOf.getBoundingClientRect().top - menuAt) > 4) menu.hidePopover(); }, { passive: true });

  function dots(p) {
    if (p.demo) return el('span');
    const b = el('button', 'key quiet icon dots');
    b.title = tr`Mehr zu „${p.name}“`;
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-haspopup', 'menu');
    b.append(icon('dots'));
    b.onclick = () => {
      if (menuOf === b && Date.now() - closedAt < 250) { menuOf = null; return; } // der Klick hat es gerade geschlossen
      const item = (text, sign, fn) => key(text, '', () => { menu.hidePopover(); fn(p); }, sign);
      menu.replaceChildren(...[
        isOpen(queued(p)) && item(tr('Nicht mehr einlesen'), 'close', () => cancelQueued([p.hash]).then(queueChanged)),
        item(tr('Umbenennen …'), 'pen', rename),
        dir && item(p.path ? tr('In Mappe legen …') : tr('In den Noten-Ordner legen …'), 'folder', move),
        p.path && item(tr('Im Ordner zeigen'), 'search', () => revealLibrary(p.path).catch((e) => h.toast(said(e), { error: true }))),
        item(tr('Löschen …'), 'trash', remove),
      ].filter(Boolean));
      menuOf = b;
      menuAt = b.getBoundingClientRect().top;
      b.setAttribute('aria-expanded', 'true');
      menu.showPopover();
      const at = b.getBoundingClientRect(), { width, height } = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, at.right - width)}px`;
      menu.style.top = `${at.bottom + height + 8 > innerHeight ? Math.max(8, at.top - height - 4) : at.bottom + 4}px`;
      menu.firstChild.focus();
    };
    return b;
  }

  // ---- Was die Dateien ändert ----

  /** Ausführen, Fehler zeigen, Regal neu lesen. */
  async function act(fn, done) {
    busy++;
    try {
      try { const text = await fn(); if (text || done) h.toast(text || done); } catch (e) { h.toast(said(e), { error: true, ms: 6000 }); }
      await refresh();
    } finally { busy--; }
  }
  /** Der Browser merkt sich Pfade zu eingelesenen Stücken und zum Band, aus dem sie stammen. */
  async function follow(from, to) {
    moveRecent(from, to);
    for (const e of await h.store?.listEntries?.() || []) {
      const origin = e.origin?.libPath === from ? { ...e.origin, libPath: to } : null;
      if (e.libPath === from || origin) await h.store.putEntry({ hash: e.hash, ...(e.libPath === from && { libPath: to, name: to.split('/').pop() }), ...(origin && { origin }) });
    }
  }
  async function relocate(p, to) {
    const path = await movePiece(p.path, to);
    if (path !== p.path) await follow(p.path, path);
    return path;
  }

  async function rename(p) {
    const inp = Object.assign(el('input', 'text'), { type: 'text', value: p.name, maxLength: 90, autocomplete: 'off' });
    inp.setAttribute('aria-label', tr('Neuer Name'));
    const body = [inp];
    if (p.path) body.push(p.beside?.length ? tr('PDF und Noten heißen danach auch im Noten-Ordner so.') : tr('Die Datei heißt danach auch im Noten-Ordner so.'));
    if (!await ask({ title: tr('Stück umbenennen'), body, focus: inp, keys: [[tr('Abbrechen'), 'quiet', null], [tr('Umbenennen'), 'lit', true]] })) return;
    const name = inp.value.trim();
    if (!name || name === p.name) return;
    await act(async () => {
      if (!p.path) { await h.store.putEntry({ hash: p.stored, name: `${name}.pdf` }); return tr`Heißt jetzt „${name}“.`; }
      return tr`Heißt jetzt „${stem((await relocate(p, { name })).split('/').pop())}“.`;
    });
  }

  async function move(p) {
    const folders = [...new Set(pieces.map((x) => x.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
    const list = el('div', 'pick'), inp = Object.assign(el('input', 'text'), { type: 'text', maxLength: 90, autocomplete: 'off', placeholder: tr('Neue Mappe') });
    inp.setAttribute('aria-label', tr('Neue Mappe'));
    let to = p.path ? p.folder : '';
    const paint = () => list.childNodes.forEach((b, i) => b.setAttribute('aria-pressed', String(!inp.value.trim() && ['', ...folders][i] === to)));
    list.append(...['', ...folders].map((f) => key(f ? folderName(f) : tr('Keine Mappe'), '', () => { to = f; inp.value = ''; paint(); }, 'folder')));
    inp.oninput = paint;
    paint();
    const ok = await ask({ title: p.path ? tr`„${p.name}“ in eine Mappe legen` : tr`„${p.name}“ in den Noten-Ordner legen`, body: [list, inp, tr('Eine Mappe ist ein Unterordner in deinem Noten-Ordner.')], keys: [[tr('Abbrechen'), 'quiet', null], [tr('Hineinlegen'), 'lit first', true]] });
    if (!ok) return;
    const goal = inp.value.trim() || to;
    if (p.path && goal === p.folder) return;
    await act(async () => {
      let path;
      if (p.path) path = await relocate(p, { folder: goal });
      else {
        const e = await h.store.getEntry(p.stored);
        path = await saveNewFile(goal, `${p.name}.pdf`, await e.pdf.arrayBuffer());
        if (e.xml) await saveNewFile(path.split('/').slice(0, -1).join('/'), `${stem(path.split('/').pop())}.musicxml`, new TextEncoder().encode(e.xml));
        await h.store.putEntry({ hash: p.stored, libPath: path, name: path.split('/').pop() });
      }
      const at = path.split('/').slice(0, -1).join('/');
      return at ? tr`Liegt jetzt in „${folderName(at)}“.` : p.path ? tr('Liegt jetzt in keiner Mappe.') : tr('Liegt jetzt im Noten-Ordner.');
    });
  }

  async function remove(p) {
    const n = p.hash ? await h.written(p.hash) : 0, files = [p.path, ...(p.beside || [])].filter(Boolean).map((f) => f.split('/').pop());
    const body = [];
    if (files.length) body.push(files.length === 1 ? tr`Die Datei „${files[0]}“ wandert aus dem Noten-Ordner in den Papierkorb.` : tr`Diese Dateien wandern aus dem Noten-Ordner in den Papierkorb: ${files.join(', ')}`);
    body.push(n ? (n === 1 ? tr('Im Papierkorb bleibt das Stück 30 Tage, mit deiner Eintragung. So lange kannst du es zurückholen.') : tr`Im Papierkorb bleibt das Stück 30 Tage, mit deinen ${n} Eintragungen. So lange kannst du es zurückholen.`)
      : tr('Im Papierkorb bleibt das Stück 30 Tage. So lange kannst du es zurückholen.'));
    if (!await ask({ title: tr`„${p.name}“ löschen?`, body, keys: [[tr('Behalten'), 'quiet first', null], [tr('Löschen'), 'warn', true]] })) return;
    await act(async () => { if (p.path) await trashPiece(p.path); else markTrash(p.hash, Date.now()); }, tr`„${p.name}“ liegt im Papierkorb.`);
  }
  async function back(t) {
    if (!t.id) { markTrash(t.hash, null); return tr`„${t.name}“ steht wieder im Regal.`; }
    const path = await restorePiece(t.id);
    // Lag es zuletzt woanders, als der Browser denkt: Der Hash findet es, bei MusicXML und MIDI gilt der alte Pfad
    return tr`„${stem(path.split('/').pop())}“ steht wieder im Regal.`;
  }
  async function purge(t) {
    if (t.id) await purgePiece(t.id);
    // Eintragungen hängen am Inhalt der PDF: Steht dieselbe noch einmal im Regal oder Papierkorb, bleiben sie
    const again = !t.hash || pieces.some((p) => p.hash === t.hash) || bin.some((x) => x !== t && x.hash === t.hash);
    if (!again) await h.forget(t.hash);
    if (!t.id) markTrash(t.hash, null);
    bin = bin.filter((x) => x !== t);
  }
  const sure = (list) => ask({
    title: list.length === 1 ? tr`„${list[0].name}“ endgültig löschen?` : tr`${list.length} Stücke endgültig löschen?`,
    body: [tr('Weg sind dann die Noten samt Korrekturen, Fingersätzen und Notizen. Das lässt sich nicht zurücknehmen.')],
    keys: [[tr('Behalten'), 'quiet first', null], [tr('Endgültig löschen'), 'warn', true]],
  });
  async function emptyBin() {
    const all = [...bin];
    if (await sure(all)) await act(async () => { for (const t of all) await purge(t); }, tr('Der Papierkorb ist leer.'));
  }

  // ---- Suche ----

  search.addEventListener('input', draw);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); if (search.value) { search.value = ''; draw(); } else search.blur(); }
    else if (e.key === 'Enter' && words().length) host.querySelector('.row .cover')?.click();
  });
  els.bin.onclick = () => go({ bin: !inBin });
  // Hochkant ist im Pult kein Platz für Suche und Mappen
  const tall = matchMedia('(max-aspect-ratio: 1/1)');
  const place = () => (tall.matches ? els.box.after(els.nav) : els.navHome.before(els.nav));
  tall.addEventListener('change', place);
  place();
  onLang(() => { state = ''; });

  return { refresh, poll, store, queueChanged, /** @param {string} text  leer: nichts mehr unterwegs */ setComing(text) { if (text === coming) return; coming = text; if (state) draw(); }, /** @param {string[]} hashes  eben ins Regal gelegt */ offerReading(hashes) { return readMany(unread().filter((p) => hashes.includes(p.hash))); }, async list() { await refresh(); return pieces; }, focusSearch() { search.focus(); }, showAll() { folder = null; inBin = false; extra = null; search.value = ''; if (state) draw(); els.scroll.scrollTop = 0; }, showCourse() { go({ extra: 'learn' }); }, showFree() { go({ extra: 'free' }); } };
}

// ---- Vorschau der ersten Seite: erst wenn sie zu sehen ist, eine nach der anderen ----

const previews = new Map(); // Stück und Größe → { canvas, w: für diese Breite gezeichnet }
const todo = [];
let drawing = false;
const watch = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    watch.unobserve(e.target);
    todo.push(e.target._draw);
  }
  next();
}, { rootMargin: '200px' });
// Größeres Fenster oder Browser-Zoom: Was dafür zu klein gezeichnet ist, kommt noch einmal dran
let resized = 0;
if (watch) window.addEventListener('resize', () => {
  clearTimeout(resized);
  resized = setTimeout(() => { for (const c of document.querySelectorAll('.shelf .cover')) if (c._draw) watch.observe(c); }, 300);
});

function preview(cover, p, size, store) {
  const put = (c) => { cover.classList.remove('none'); cover.replaceChildren(c); };
  const id = `${p.key}|${size}`;
  if (previews.has(id)) put(previews.get(id).canvas); // gleich etwas zeigen, auch wenn es noch zu klein ist
  cover._draw = async () => {
    if (!cover.isConnected) return;
    // Ist inzwischen ein Stück offen, hat das Regal keine Breite: warten, bis es wieder zu sehen ist
    if (!cover.clientWidth) { watch.observe(cover); return; }
    const w = Math.max(200, cover.clientWidth * Math.min(2, devicePixelRatio || 1)); // sehr klein gezeichnet laufen die Notenlinien zu
    const have = previews.get(id);
    if (have?.w >= w) { if (!cover.contains(have.canvas)) put(have.canvas); return; } // für eine frühere Karte fertig geworden
    const c = await drawCover(p, w, store);
    previews.set(id, { canvas: c, w });
    put(c);
  };
  watch?.observe(cover);
}
/** Erste Seite eines Stücks. @returns {Promise<HTMLCanvasElement>} */
export async function drawCover(p, w, store) {
  const file = p.path ? await fetchLibraryFile(p.path) : p.demo ? await fetch(p.file) : (await store.getEntry(p.stored)).pdf;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return p.kind === 'pdf' ? drawPdfCover(bytes, w)
    : (await import('../view/xmlcover.js')).drawScoreCover(bytes, { midi: p.kind === 'midi', capx: /\.capx$/i.test(p.path), title: p.name, width: w, edited: async (hash) => (await store?.getEntry(hash))?.xml });
}
async function drawPdfCover(bytes, w) {
  const { openPdf } = await import('../view/pdfhost.js'), doc = await openPdf(bytes);
  try {
    const bmp = await doc.render(1, Math.min(4, w / doc.sizes[0].w));
    const c = Object.assign(el('canvas'), { width: bmp.width, height: bmp.height });
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    return c;
  } finally { doc.destroy(); }
}
async function next() {
  if (drawing) return;
  drawing = true;
  while (todo.length) await todo.shift()().catch((e) => console.warn('Vorschau:', e.message));
  drawing = false;
}
