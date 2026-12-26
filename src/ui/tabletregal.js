/**
 * Leggio – „Stücke“ am Tablet: suchen, nach Mappen ansehen, öffnen. Die Titel kommen vom Laptop, und nur dessen Fenster
 * lädt das Stück; von hier geht allein die Kennung aus der Liste hinüber. Umbenennen, Löschen und Einlesen gibt es hier
 * bewusst nicht. Ob das Regal überhaupt zu sehen ist, entscheidet der Schalter am Laptop (geprüft in tools/tablet.mjs).
 */
import { onLang, tr } from '../i18n.js';

const SLOW_MS = 20e3; // so lange darf das Öffnen dauern, bis die Liste wieder frei ist

/** Was zur Suche und Mappe passt, nach Titel sortiert; die Demos stehen hinten. */
export function pick(list, words, folder = null) {
  const demo = (p) => p.kind.startsWith('demo');
  return list
    .filter((p) => (words.length ? words.every((w) => `${p.name} ${p.folder}`.toLowerCase().includes(w)) : folder === null || p.folder === folder))
    .sort((a, b) => demo(a) - demo(b) || a.name.localeCompare(b.name, 'de', { numeric: true }));
}

/**
 * @param {object} app
 * @param {() => boolean} app.list             Titel anfordern; false = keine Verbindung
 * @param {(id:string) => boolean} app.open
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createTabletShelf(app) {
  const $ = (s) => document.querySelector(s), body = document.body;
  const box = $('#tabShelf'), search = $('#tabShelfSearch'), host = $('#tabShelfList'), maps = $('#tabShelfMaps');
  let list = null, folder = null, busy = null, slowTimer = 0, allowed = false, online = false, shown = false;
  const empty = () => body.dataset.view === 'empty';

  function show(on) {
    on = on && allowed && online;
    if (on && !shown) { search.value = ''; folder = null; box.scrollTop = 0; app.list(); }
    shown = on;
    box.hidden = !on;
    $('#btnTabShelf').setAttribute('aria-pressed', String(on));
    if (on) draw();
  }
  function free() { clearTimeout(slowTimer); busy = null; }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const label = (p) => ({ image: tr('nur Bild'), song: tr('Lied'), 'demo-pdf': tr('Demo mit PDF'), 'demo-xml': tr('Demo als Notensatz') })[p.kind] || '';
  function row(p) {
    const b = el('button', 'pick');
    b.append(el('span', '', p.name), el('small', '', busy === p.id ? tr('Wird geöffnet …') : [folder ? '' : p.folder.split('/').join(' / '), label(p)].filter(Boolean).join(', ')));
    b.disabled = !!busy;
    b.setAttribute('aria-busy', String(busy === p.id));
    b.onclick = () => open(p);
    return b;
  }
  function draw() {
    $('#btnTabShelfClose').hidden = empty();
    if (!list) { maps.replaceChildren(); host.replaceChildren(el('p', 'none-found', tr('Die Titel kommen vom Laptop …'))); return; }
    const folders = [...new Set(list.map((p) => p.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
    if (!folders.includes(folder)) folder = null;
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    maps.replaceChildren(...(folders.length ? [null, ...folders] : []).map((f) => {
      const b = el('button', 'key');
      b.append(el('span', '', f === null ? tr('Alle Stücke') : f.split('/').join(' / ')));
      b.setAttribute('aria-pressed', String(!words.length && folder === f));
      b.onclick = () => { folder = f; search.value = ''; draw(); };
      return b;
    }));
    const hits = pick(list, words, folder), last = list.filter((p) => p.last).sort((a, b) => a.last - b.last), out = [];
    if (!words.length && folder === null && last.length) out.push(el('h2', '', tr('Zuletzt geöffnet')), ...last.map(row), el('h2', '', tr('Alle Stücke')));
    out.push(...hits.map(row));
    if (!hits.length) out.push(el('p', 'none-found', tr('Kein Titel und keine Mappe passt dazu.')));
    host.replaceChildren(...out);
  }

  function open(p) {
    if (busy) return;
    if (!app.open(p.id)) { app.toast(tr('Keine Verbindung zum Laptop.'), { error: true }); return; }
    busy = p.id;
    slowTimer = setTimeout(() => { free(); draw(); app.toast(tr('Der Laptop antwortet nicht.'), { error: true }); }, SLOW_MS);
    draw();
  }

  search.addEventListener('input', draw);
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !empty()) { e.stopPropagation(); show(false); } });
  $('#btnTabShelf').onclick = () => show(!shown);
  $('#btnTabShelfClose').onclick = () => show(false);
  onLang(() => { if (shown) draw(); });

  return {
    get shown() { return shown; },
    toggle() { show(!shown); },
    allow(on) {
      if (on === allowed) return;
      allowed = on;
      body.classList.toggle('may-open', on);
      if (!on) { list = null; free(); } // was der Laptop nicht mehr zeigen will, bleibt hier nicht liegen
      show(on && empty());
    },
    online(on) { online = on; if (!on) free(); show(on && (shown || empty())); },
    show(items) { if (!allowed) return; list = items; if (shown) draw(); },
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
