/**
 * Leggio – „Seiten zuschneiden“: je Seite einen Rahmen ziehen, außerhalb davon ist im Blatt nichts mehr zu sehen.
 *
 * Vorgeschlagen wird der Rahmen aus den gefundenen Notenzeilen (src/score/crop.js). Gespeichert wird er erst mit „Fertig“, in den
 * Eintragungen des Stücks. Die PDF selbst bleibt, wie sie ist.
 */
import { WHOLE, dragCorner, normalizeCrop, suggestCrop } from '../score/crop.js';
import { onLang, tr } from '../i18n.js';

const PAGE_W = 1100, THUMB_W = 90; // Breite der Bilder (px)

/**
 * @param {object} app
 * @param {() => {doc:object, sizes:{w:number,h:number}[], crop:object|undefined, layout:object|null, page:number}|null} app.piece
 * @param {(crop:object|null) => void} app.save
 */
export function createZuschnitt(app) {
  const $ = (s) => document.querySelector(s);
  const box = $('#cropSheet'), stage = $('#cropStage'), strip = $('#cropStrip'), keys = $('#cropKeys'), say = $('#cropSay');
  let piece = null, boxes = [], hints = {}, at = 0, images = new Map(), run = 0;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const key = (text, cls, go, off = false) => { const b = el('button', `key ${cls}`.trim(), text); b.type = 'button'; b.onclick = go; b.disabled = off; return b; };

  /** Bild einer Seite als Leinwand, einmal je Breite. */
  function picture(i, width) {
    const id = `${i}|${width}`, known = images.get(id);
    if (known) return known;
    const c = el('canvas'), size = piece.sizes[i], mine = run;
    c.width = width; c.height = Math.round((width * size.h) / size.w);
    images.set(id, c);
    piece.doc.render(i + 1, width / size.w).then((bitmap) => {
      if (mine !== run) { bitmap.close?.(); return; }
      c.width = bitmap.width; c.height = bitmap.height;
      c.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close?.();
    }).catch((e) => console.warn('Zuschneiden, Seite:', e));
    return c;
  }
  const pct = ([x0, y0, x1, y1]) => ({ left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });

  function draw() {
    if (box.hidden) return;
    const n = boxes.length, size = piece.sizes[at], wrap = el('div', 'crop-page'), frame = el('div', 'crop-frame');
    $('#cropTitle').textContent = n > 1 ? tr`Seite ${at + 1} von ${n} zuschneiden` : tr('Seite zuschneiden');
    say.textContent = tr('Zieh die Ecken. Was außerhalb liegt, ist beim Spielen nicht zu sehen. Die PDF bleibt, wie sie ist.');
    wrap.style.aspectRatio = `${size.w} / ${size.h}`;
    wrap.style.setProperty('--ratio', size.w / size.h);
    const put = () => {
      const b = boxes[at];
      Object.assign(frame.style, pct(b));
      dots.forEach((d, i) => { d.style.left = `${b[i === 0 || i === 3 ? 0 : 2] * 100}%`; d.style.top = `${b[i < 2 ? 1 : 3] * 100}%`; });
      const small = strip.children[at]?.querySelector('i');
      if (small) Object.assign(small.style, pct(b));
    };
    const names = [tr('Ecke links oben'), tr('Ecke rechts oben'), tr('Ecke rechts unten'), tr('Ecke links unten')];
    const dots = names.map((name, i) => {
      const d = el('button', 'scan-dot');
      d.type = 'button'; d.setAttribute('aria-label', name);
      let from = null;
      const corner = () => [boxes[at][i === 0 || i === 3 ? 0 : 2], boxes[at][i < 2 ? 1 : 3]];
      d.onpointerdown = (e) => { d.setPointerCapture(e.pointerId); from = [e.clientX, e.clientY, ...corner()]; e.preventDefault(); d.focus(); };
      d.onpointermove = (e) => { if (!from) return; const r = wrap.getBoundingClientRect(); boxes[at] = dragCorner(boxes[at], i, from[2] + (e.clientX - from[0]) / r.width, from[3] + (e.clientY - from[1]) / r.height); put(); };
      d.onpointerup = d.onpointercancel = () => { from = null; };
      d.onkeydown = (e) => {
        const s = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!s) return;
        e.preventDefault(); e.stopPropagation();
        const [x, y] = corner();
        boxes[at] = dragCorner(boxes[at], i, x + s[0] * 0.005, y + s[1] * 0.005); put();
      };
      return d;
    });
    wrap.append(picture(at, PAGE_W), frame, ...dots);
    stage.replaceChildren(wrap);
    strip.hidden = n < 2;
    strip.replaceChildren(...boxes.map((b, i) => {
      const t = el('button', 'scan-thumb'), pic = el('i');
      t.type = 'button';
      t.setAttribute('aria-pressed', String(i === at));
      t.setAttribute('aria-label', tr`Seite ${i + 1}`);
      t.style.aspectRatio = `${piece.sizes[i].w} / ${piece.sizes[i].h}`;
      Object.assign(pic.style, pct(b));
      t.append(picture(i, THUMB_W), pic, el('span', '', String(i + 1)));
      t.onclick = () => { at = i; draw(); };
      return t;
    }));
    put();
    const set = (b) => { boxes[at] = [...b]; draw(); };
    keys.replaceChildren(
      key(tr('Abbrechen'), '', close),
      key(tr('Ganze Seite'), '', () => set(WHOLE)),
      key(tr('An den Noten ausrichten'), '', () => set(hints[at + 1]), !hints[at + 1]),
      ...(n > 1 && normalizeCrop(piece.crop) ? [key(tr('Alle Seiten wieder ganz'), '', () => { boxes = boxes.map(() => [...WHOLE]); draw(); })] : []),
      key(tr('Fertig'), 'lit', () => { const crop = normalizeCrop(Object.fromEntries(boxes.map((b, i) => [i + 1, b]))); close(); app.save(crop); }),
    );
  }

  function open() {
    piece = app.piece();
    if (!piece) return;
    run++;
    images = new Map();
    hints = suggestCrop(piece.layout);
    const own = normalizeCrop(piece.crop);
    // Beim ersten Mal steht der Vorschlag schon da; ein eigener Zuschnitt bleibt, wie er ist
    boxes = piece.sizes.map((_, i) => [...((own || hints)[i + 1] || WHOLE)]);
    at = Math.min(boxes.length, Math.max(1, piece.page || 1)) - 1;
    box.hidden = false;
    draw();
    $('#cropClose').focus();
  }
  function close() {
    if (box.hidden) return;
    run++;
    box.hidden = true;
    stage.replaceChildren(); strip.replaceChildren();
    images = new Map(); piece = null;
  }
  $('#cropClose').onclick = close;
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); e.preventDefault(); }
    e.stopPropagation(); // die Tasten der Spielansicht ruhen hier
  });
  onLang(draw);

  return { open, close, get shown() { return !box.hidden; } };
}
