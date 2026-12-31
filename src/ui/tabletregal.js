/**
 * Leggio – „Dein Regal“ am Tablet: Stücke suchen, ordnen, öffnen, den Klavierkurs beginnen und schwere Stellen üben. Titel,
 * Stand und Vorschaubilder kommen vom Laptop, und nur dessen Fenster lädt das Stück; von hier geht allein die Kennung aus der
 * Liste hinüber. Umbenennen, Löschen und Einlesen gibt es hier bewusst nicht. Ob das Regal überhaupt zu sehen ist, entscheidet
 * der Schalter am Laptop (geprüft in tools/tablet.mjs).
 */
import { FREE, LEVELS } from '../learn/free.js';
import { LESSONS } from '../learn/course.js';
import { locale, onLang, tr } from '../i18n.js';
import { hardCount, whyHard } from './hardplaces.js';

const SLOW_MS = 20e3; // so lange darf das Öffnen dauern, bis die Liste wieder frei ist
const RECENT = 3, SORT_KEY = 'leggio.regal.sort';

const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });
/** Eigene Stücke: weder mitgebrachte freie noch Schritte des Kurses */
const own = (p) => p.kind !== 'free' && p.kind !== 'lesson';
const isDemo = (p) => p.kind.startsWith('demo');

/** Eigene Stücke, die zur Suche und Mappe passen; die Demos stehen hinten. @param {'name'|'last'} sort */
export function pick(list, words, folder = null, sort = 'name') {
  return list
    .filter((p) => own(p) && (words.length ? words.every((w) => `${p.name} ${p.folder}`.toLowerCase().includes(w)) : folder === null || p.folder === folder))
    .sort((a, b) => isDemo(a) - isDemo(b) || (sort === 'last' && (b.at || 0) - (a.at || 0)) || byName(a, b));
}

/**
 * @param {object} app
 * @param {() => boolean} app.list             Titel anfordern; false = keine Verbindung
 * @param {(id:string, o:{act?:string, place?:number[]}) => boolean} app.open  act: play | practice, place: diese Stelle üben
 * @param {(id:string) => void} app.cover      Vorschaubild anfordern; ist es da, kommt `covered(id)`
 * @param {object} app.lessons                 Klavierkurs (src/ui/lessons.js)
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createTabletShelf(app) {
  const $ = (s) => document.querySelector(s), body = document.body;
  const box = $('#tabShelf'), search = $('#tabShelfSearch'), host = $('#tabShelfList'), maps = $('#tabShelfMaps'), nav = $('#tabShelfNav');
  let list = null, folder = null, extra = null, busy = null, slowTimer = 0, allowed = false, online = false, shown = false; // extra: learn | hard | free
  let sort = 'name';
  try { if (localStorage.getItem(SORT_KEY) === 'last') sort = 'last'; } catch { /* gesperrt */ }
  const empty = () => body.dataset.view === 'empty';

  function show(on, page = null) {
    on = on && allowed && online;
    if (on && (!shown || page)) { search.value = ''; folder = null; extra = page; box.scrollTop = 0; app.list(); }
    shown = on;
    box.hidden = !on;
    place();
    $('#btnTabShelf').setAttribute('aria-pressed', String(on));
    if (on) draw();
  }
  function free() { clearTimeout(slowTimer); busy = null; }

  // Wie am Laptop: quer stehen Suche und Mappen im Pult, sobald es sonst leer wäre, sonst über den Stücken
  const tall = matchMedia('(max-aspect-ratio: 1/1)');
  function place() {
    const inPult = shown && empty() && !tall.matches;
    if (inPult !== (nav.nextElementSibling?.id === 'shelfNavHome')) { if (inPult) $('#shelfNavHome').before(nav); else host.before(nav); }
    nav.hidden = !shown;
  }
  tall.addEventListener('change', place);

  // ---- Bausteine ----

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), use = document.createElementNS(NS, 'use');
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
    b.onclick = (e) => { e.stopPropagation(); fn(); }; // die ganze Zeile ist auch eine Taste
    return b;
  }
  const folderName = (f) => f.split('/').join(' / ');
  const when = (t) => {
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
    return days <= 0 ? tr('heute') : days === 1 ? tr('gestern') : new Date(t).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
  };
  const canPractice = (p) => p.kind !== 'image';
  const label = (p) => ({ image: tr('nur Bild'), song: tr('Lied'), 'demo-pdf': tr('Demo mit PDF'), 'demo-xml': tr('Demo als Notensatz'), free: p.by })[p.kind] ?? tr('mit Noten');

  // ---- Vorschaubilder: erst wenn sie zu sehen sind ----

  const have = new Set(), asked = new Set();
  const watch = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      watch.unobserve(e.target);
      const { id } = e.target.dataset;
      if (!asked.has(id)) { asked.add(id); app.cover(id); }
    }
  }, { rootMargin: '200px' });
  function fill(c) {
    const img = el('img');
    img.alt = '';
    img.onload = () => { c.classList.remove('none'); c.replaceChildren(img); };
    img.src = `/tablet/cover/${c.dataset.id}`;
  }
  function cover(p, size) {
    const c = el('button', `cover none ${size}`);
    c.type = 'button';
    c.setAttribute('aria-label', tr`„${p.name}“ öffnen`);
    c.append(icon(p.kind === 'image' ? 'blank' : 'score'));
    c.onclick = (e) => { e.stopPropagation(); open(p); };
    c.dataset.id = p.id;
    if (p.kind === 'song') return c; // nur Text
    if (have.has(p.id)) fill(c); else watch.observe(c);
    return c;
  }

  function status(p) {
    const n = p.hard?.length, e = el('p', n ? 'state open' : 'state');
    e.dataset.of = p.id;
    e.append(icon(n ? 'marker' : p.kind === 'image' ? 'blank' : 'score'), el('span', '', n ? hardCount(n) : label(p)));
    return e;
  }
  function opens(e, p) { e.dataset.id = p.id; e.onclick = () => open(p); return e; }

  function card(p, hero) {
    const a = opens(el('article', hero ? 'piece hero' : 'piece'), p), board = el('div', 'board'), name = el('div', 'name');
    name.append(el('h3', '', p.name), status(p));
    board.append(name);
    if (hero && canPractice(p)) {
      const acts = el('div', 'acts');
      acts.append(key(tr('Spielen'), 'lit mid', () => open(p, { act: 'play' })), key(tr('Üben'), 'lift mid', () => open(p, { act: 'practice' })));
      board.append(acts);
    }
    a.append(cover(p, hero ? 'big' : 'card'), board);
    return a;
  }
  function row(p) {
    const mine = p.kind !== 'free', r = opens(el('article', mine ? 'row' : 'row free-row'), p);
    r.append(cover(p, 'small'), el('h3', '', p.name), ...(mine ? [el('span', 'where-in', sort === 'last' && p.at ? when(p.at) : folder ? '' : folderName(p.folder))] : []), status(p),
      canPractice(p) ? key(tr('Üben'), 'lift mid', () => open(p, { act: 'practice' })) : key(tr('Ansehen'), 'lift mid', () => open(p)));
    return r;
  }
  function bar(title, ...keys) {
    const b = el('header', 'bar');
    b.append(el('h2', '', title), ...keys);
    return b;
  }
  function sorted(title) {
    const by = (s, text) => {
      const k = key(text, 'mid', () => { sort = s; try { localStorage.setItem(SORT_KEY, s); } catch { /* gilt dann nur jetzt */ } draw(); });
      k.setAttribute('aria-pressed', String(sort === s));
      return k;
    };
    return bar(title, el('span', 'by', tr('Sortiert nach')), by('name', tr('Name')), by('last', tr('Zuletzt')));
  }

  // ---- Seiten ----

  /** Freie Stücke heißen am Tablet in dessen Sprache. */
  const freeOnes = () => FREE.flatMap((f) => { const p = list.find((x) => x.kind === 'free' && x.ref === f.id); return p ? [{ ...p, name: tr(f.name), by: tr(f.by), level: f.level }] : []; });
  const troubled = () => list.filter((p) => p.hard?.length).sort((a, b) => (b.at || 0) - (a.at || 0));

  function home() {
    const last = list.filter((p) => p.last && p.kind !== 'lesson').sort((a, b) => a.last - b.last).slice(0, RECENT), out = [];
    if (last.length) {
      const s = el('section', `recent n${last.length}`);
      s.setAttribute('aria-label', tr('Zuletzt geöffnet'));
      s.append(...last.map((p, i) => card(p, !i)));
      out.push(s);
    }
    return [...out, sorted(tr('Alle Stücke')), ...pick(list, [], null, sort).map(row)];
  }
  function hardPage() {
    const all = troubled(), out = [el('h1', '', tr('Schwere Stellen')), el('p', 'intro', all.length ? tr('Hier bist du beim Üben öfter hängen geblieben. Antippen, dann bleibt Leggio dort, bis die Stelle sitzt.')
      : tr('Noch keine. Öffne ein Stück, geh auf „Üben“ und lass Leggio zuhören. Es merkt sich, wo du neu ansetzt oder zögerst. Die Stellen stehen hier, sobald du die Hälfte flüssig spielst.'))];
    for (const p of all) {
      out.push(bar(p.name), ...p.hard.map((h) => {
        const r = el('article', 'row hard-row'), go = () => open(p, { place: [h.from, h.to] });
        r.dataset.id = p.id;
        r.onclick = go;
        r.append(el('h3', '', !h.a ? tr('Schwere Stelle') : h.a === h.b ? tr`Takt ${h.a}` : tr`Takt ${h.a}–${h.b}`), el('span', 'why', whyHard(h).join(', ')), key(tr('Üben'), 'lift mid', go));
        return r;
      }));
    }
    return out;
  }
  function freePage() {
    const out = [el('h1', '', tr('Freie Stücke')), el('p', 'intro', tr('Klavierstücke, deren Urheberrecht abgelaufen ist. Leggio kennt ihre Noten schon: öffnen, zuhören lassen, spielen.'))], all = freeOnes();
    for (const [level, name] of Object.entries(LEVELS)) out.push(bar(tr(name)), ...all.filter((p) => p.level === +level).map(row));
    return out;
  }
  function found(words) {
    const hits = pick(list, words), more = freeOnes().filter((p) => words.every((w) => `${p.name} ${p.by}`.toLowerCase().includes(w)));
    const out = [bar(hits.length === 1 ? tr('Ein Stück gefunden') : tr`${hits.length} Stücke gefunden`), ...hits.map(row)];
    if (more.length) out.push(bar(tr('Freie Stücke')), ...more.map(row));
    else if (!hits.length) out.push(el('p', 'none-found', tr('Kein Titel und keine Mappe passt dazu.')));
    return out;
  }

  function draw() {
    $('#btnTabShelfClose').hidden = empty();
    watch.disconnect();
    if (!list) { $('#tabShelfInfo').textContent = ''; maps.replaceChildren(); host.replaceChildren(el('p', 'none-found', tr('Die Titel kommen vom Laptop …'))); return; }
    const mine = list.filter((p) => own(p) && !isDemo(p)), n = mine.length;
    $('#tabShelfInfo').textContent = n === 1 ? tr('Ein Stück') : n ? tr`${n} Stücke` : '';
    const folders = [...new Set(mine.map((p) => p.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
    if (!folders.includes(folder)) folder = null;
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const to = (text, count, on, fn, sign) => {
      const b = key(text, sign ? 'side' : '', () => { search.value = ''; fn(); draw(); box.scrollTop = 0; }, sign);
      b.append(el('small', '', String(count)));
      b.setAttribute('aria-pressed', String(!words.length && on));
      return b;
    };
    const page = (name, text, sign, count) => to(text, count, extra === name, () => { extra = name; folder = null; }, sign);
    const map = (f, text, count) => to(text, count, !extra && folder === f, () => { extra = null; folder = f; });
    maps.replaceChildren(
      page('learn', tr('Klavier lernen'), 'learn', app.lessons.count()), page('hard', tr('Schwere Stellen'), 'marker', list.reduce((k, p) => k + (p.hard?.length || 0), 0)), page('free', tr('Freie Stücke'), 'score', FREE.length),
      map(null, tr('Alle Stücke'), n), ...folders.map((f) => map(f, folderName(f), mine.filter((p) => p.folder === f).length)));
    box.classList.toggle('plain', !!extra && !words.length); // diese Seiten haben ihre eigene Überschrift
    host.replaceChildren(...(words.length ? found(words) : extra === 'learn' ? app.lessons.draw() : extra === 'hard' ? hardPage() : extra === 'free' ? freePage()
      : folder ? [sorted(folderName(folder)), ...pick(list, [], folder, sort).map(row)] : home()));
    mark();
  }
  /** Zeigen, welches Stück gerade aufgeht, ohne alles neu zu zeichnen. */
  function mark() {
    host.classList.toggle('busy', !!busy);
    for (const e of host.querySelectorAll('article')) {
      const on = !!busy && e.dataset.id === busy, say = e.querySelector('.state span, .why');
      e.setAttribute('aria-busy', String(on));
      if (on && say) say.textContent = tr('Wird geöffnet …');
    }
  }

  function open(p, o = {}) {
    if (busy) return false;
    if (!app.open(p.id, o)) { app.toast(tr('Keine Verbindung zum Laptop.'), { error: true }); return false; }
    busy = p.id;
    slowTimer = setTimeout(() => { free(); if (shown) draw(); app.toast(tr('Der Laptop antwortet nicht.'), { error: true }); }, SLOW_MS);
    mark();
    return true;
  }

  search.addEventListener('input', () => { if (list) draw(); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !empty()) { e.stopPropagation(); show(false); } });
  // Wer aus dem Kurs kommt, sucht den nächsten Schritt und nicht die Stücke
  $('#btnTabShelf').onclick = () => show(!shown, shown || !app.lessons.now ? null : 'learn');
  $('#btnTabShelfClose').onclick = () => show(false);
  onLang(() => { if (shown) draw(); });

  return {
    get shown() { return shown; },
    toggle() { show(!shown); },
    /** @param {'learn'|'hard'|'free'} page */
    page(page) { show(true, page); },
    focusSearch() { show(true); search.focus(); },
    allow(on) {
      if (on === allowed) return;
      allowed = on;
      body.classList.toggle('may-open', on);
      if (!on) { list = null; have.clear(); asked.clear(); free(); } // was der Laptop nicht mehr zeigen will, bleibt hier nicht liegen
      show(on && empty());
      app.lessons.refresh();
    },
    online(on) { online = on; if (on) { for (const id of asked) if (!have.has(id)) asked.delete(id); } else free(); show(on && (shown || empty())); },
    show(items) { if (!allowed) return; list = items; if (shown) draw(); app.lessons.refresh(); },
    covered(id) { have.add(id); for (const c of host.querySelectorAll('.cover.none')) if (c.dataset.id === id) fill(c); },
    /** Stand des Kurses: Schritt → 'done' | 'smooth' */
    progress: () => Object.fromEntries((list || []).filter((p) => p.kind === 'lesson' && p.done).map((p) => [p.ref, p.done])),
    /** Einen Schritt des Kurses öffnen. @returns {boolean} */
    openLesson(id) { const p = LESSONS.some((l) => l.id === id) && list?.find((x) => x.kind === 'lesson' && x.ref === id); return !!p && open(p); },
    get canLearn() { return allowed && !!list; },
    /** Ein Stück ist da, meist das gerade gewählte. */
    opened() { free(); show(false); },
    closed() { free(); show(true); },
    failed(id) {
      if (busy !== id) return;
      free();
      if (shown) draw();
      app.toast(tr`„${list?.find((p) => p.id === id)?.name || ''}“ ließ sich am Laptop nicht öffnen.`, { error: true, ms: 6000 });
    },
  };
}
