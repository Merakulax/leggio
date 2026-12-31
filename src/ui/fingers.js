/**
 * Leggio – Fingersätze vorschlagen: blasse Ziffern beim Eintragen, antippen übernimmt.
 *
 * Vorschläge werden nie gespeichert und ändern nichts, was schon dasteht: Gedruckte und selbst eingetragene Ziffern sind
 * für die Rechnung (score/fingering.js) fest, und ihre Noten bekommen keinen Vorschlag mehr. Erst das Antippen macht
 * daraus eine gewöhnliche Eintragung.
 */
import { extractNotes } from '../omr/notes.js';
import { hands, strokes, suggest } from '../score/fingering.js';
import { spots } from '../score/fingerspots.js';
import { hitMeasure } from '../score/layout.js';
import { FingerGhosts, matchDigits, placeDigits, strokeSpot } from '../view/fingerghosts.js';
import { tr } from '../i18n.js';

const SURE = 0.6;                               // darunter blasser: Dort sind sich auch Herausgeber oft uneinig
const REACH = { mouse: 3, pen: 8, touch: 14 };  // so nah an einem Vorschlag genügt (px)
const FAR_OFF = 1.5;                            // so viel schlechter muss der naheliegende Finger sein, damit Leggio ihn nennt
const SIDES = ['right', 'left'];

/**
 * @param {object} app
 * @param {() => object} app.state     S aus app.js: view, kind, xmlText, doc, layout, layoutStatus
 * @param {import('../annot/annotations.js').AnnotationManager} app.annots
 * @param {() => boolean} app.active   Werkzeug „Fingersatz“ ist an
 * @param {() => DOMRect} app.stage    sichtbarer Ausschnitt
 * @param {(text:string) => void} app.toast
 */
export function createFingers(app) {
  const $ = (s) => document.querySelector(s);
  const { annots } = app, ghosts = new FingerGhosts();
  let piece = null;   // { xmlText, x, byId, sides: [{ left, list }] }
  let sheet = null;   // { view, spaces, spots, spotsOn }: wo die Anschläge auf dem Blatt stehen, bis die Ansicht neu setzt
  const printed = new WeakMap(); // Ansicht → Map(Seite → gedruckte Ziffern, solange gelesen wird null)
  let waiting = 0;
  let wanted = false; // Jedes Stück beginnt ohne Vorschläge
  let why = '';    // warum der eben übernommene Finger nicht der naheliegende ist

  const on = () => wanted && app.active() && !!app.state().view && !!app.state().xmlText;

  function read() {
    const { xmlText } = app.state();
    if (piece?.xmlText === xmlText) return piece;
    sheet = null;
    try {
      const x = extractNotes(xmlText), h = hands(x), byId = new Map(x.measures.flatMap((m) => m.notes.map((n) => [n.id, n])));
      piece = { xmlText, x, byId, sides: SIDES.map((side) => ({ left: side === 'left', list: strokes(h[side], side === 'left') })) };
    } catch (e) { console.warn('Fingersätze:', e); piece = { xmlText, failed: true }; }
    return piece;
  }

  /** Wo jeder Anschlag steht. Seiten, deren Bild noch fehlt, kommen mit pageDrawn dazu. */
  function survey(p, view) {
    if (sheet?.view === view) return sheet;
    const spaces = p.x.measures.map((_, mi) => { const s = view.noteSpace?.(mi); return s?.ready && s.staves.length === p.x.staffCount ? s : null; });
    const spots = p.x.measures.map(() => []);
    p.sides.forEach((side, k) => side.list.forEach((s, i) => {
      const { mi, grace } = s.notes[0], space = spaces[mi];
      const at = space && !grace && strokeSpot(space, p.x.measures[mi], s.notes.map((n) => p.byId.get(n.id)));
      if (at) spots[mi].push({ ...at, below: side.left, k, i });
    }));
    // Zugeordnet wird je Seite, nicht je Takt: Eine Ziffer unter der linken Hand kann schon näher an der nächsten Zeile stehen
    const spotsOn = new Map();
    spots.forEach((list, mi) => { if (list.length) { const { page } = spaces[mi]; spotsOn.set(page, [...(spotsOn.get(page) || []), ...list]); } });
    return sheet = { view, spaces, spots, spotsOn };
  }

  /** Was schon dasteht: je Hand Anschlag → Finger. */
  function known(p, view, { spaces, spotsOn }) {
    const fixed = p.sides.map((side) => {
      const m = new Map();
      side.list.forEach((s, i) => { const f = s.notes.flatMap((n) => [n, ...(n.twins || [])]).map((n) => n.finger).filter(Boolean); if (f.length) m.set(i, f); });
      return m;
    });
    const put = (page, sp, digits) => matchDigits(sp, digits, spotsOn.get(page) || []).forEach((s, d) => {
      if (!s) return;
      const list = fixed[s.k].get(s.i) || [];
      if (!list.includes(digits[d].value)) fixed[s.k].set(s.i, [...list, digits[d].value]);
    });
    const { layout, doc } = app.state(), own = new Map(), measureOf = (page, x, y) => layout && hitMeasure(layout, page, x, y)?.measureIndex;
    for (const it of doc?.items || []) {
      if (it.kind !== 'finger') continue;
      const a = it.anchor, space = spaces[a.mode === 'xml' ? a.measureIndex : measureOf(a.page, a.x, a.y)];
      if (!space) continue;
      if (!own.has(space.page)) own.set(space.page, { sp: space.sp, digits: [] });
      own.get(space.page).digits.push({ ...space.point(a), value: +it.value });
    }
    for (const [page, { sp, digits }] of own) put(page, sp, digits);
    // Ziffern im Druck; als Text gesetzt können es auch Triolen und Taktzahlen sein
    if (view.printedFingers && layout) {
      if (!printed.has(view)) printed.set(view, new Map());
      const pages = printed.get(view);
      for (const [page] of spotsOn) {
        if (!pages.has(page)) {
          pages.set(page, null);
          view.printedFingers(page).then((list) => { pages.set(page, list); if (list.length && app.state().view === view) later(); });
        }
        const any = spaces.find((s) => s?.page === page), digits = (pages.get(page) || []).filter((d) => {
          const a = any.anchor(d.x, d.y), m = p.x.measures[measureOf(page, a.x, a.y)];
          return m && d.h < 2.2 * any.sp && (d.sure || (m.number !== String(d.value) && !m.notes.some((n) => n.tuplet === d.value)));
        });
        put(page, any.sp, digits);
      }
    }
    return { fixed, own };
  }

  function draw() {
    clearTimeout(waiting); waiting = 0;
    const p = on() ? read() : null, { view, kind, layout } = app.state();
    if (!p || p.failed || (kind === 'pdf' && !layout)) { ghosts.clear(); updateUi(); return; }
    const place = survey(p, view), { fixed, own } = known(p, view, place), marks = [], taken = new Map();
    const onPage = (page) => taken.get(page) || taken.set(page, []).get(page);
    for (const [page, { digits }] of own) onPage(page).push(...digits);
    const found = p.sides.map((side, k) => {
      const f = suggest(side.list, side.left, fixed[k]), free = side.free ||= suggest(side.list, side.left);
      // Jede übernommene Ziffer macht ihre Nachbarn sicherer. Neue Stellen sollen dadurch nicht auftauchen, nur wenn sich ein Finger ändert
      return { f, show: spots(side.list, f.map((x, i) => (String(x.fingers) === String(free[i].fingers) ? { ...x, sure: free[i].sure } : x)), side.left) };
    });
    place.spots.forEach((here, mi) => {
      const space = place.spaces[mi];
      for (const s of here) {
        const { f, show } = found[s.k], have = fixed[s.k].get(s.i) || [], { fingers, sure } = f[s.i];
        if (!show[s.i]) continue;
        if (have.length >= fingers.length) continue;
        const open = fingers.map((value, i) => ({ value, sure: sure[i] >= SURE })).filter((q) => !have.includes(q.value));
        // Gestapelt wie im Druck: der Daumen am nächsten an den Noten
        placeDigits(space, s, s.below, open.length, onPage(space.page)).forEach((at, i) => {
          // Liest sich die Ziffer dort als die einer anderen Note, bleibt sie weg
          if (matchDigits(space.sp, [at], place.spotsOn.get(space.page))[0] === s) marks.push({ ...open[i], instead: f[s.i].loss >= FAR_OFF ? f[s.i].obvious : null, anchor: space.anchor(at.x, at.y, p.byId.get(p.sides[s.k].list[s.i].notes[0].id).onset) });
        });
      }
    });
    ghosts.show(view, marks);
    updateUi();
  }
  const later = () => { if (!waiting && on()) waiting = setTimeout(draw, 60); };

  const take = (list) => annots.take(list.map((g) => ({ kind: 'finger', value: String(g.value), anchor: g.anchor })));

  /** Hat jemand einen Vorschlag angetippt? */
  function tap(ev) {
    if (!on()) return false;
    const g = ghosts.at(ev.clientX, ev.clientY, REACH[ev.pointerType] || REACH.mouse);
    why = g?.instead ? tr`statt ${g.instead.join('-')} für den Anschluss` : '';
    if (g) take([g]);
    return !!g;
  }

  function updateUi() {
    const S = app.state(), p = piece;
    $('#btnHints').setAttribute('aria-pressed', String(wanted));
    $('#btnHints').disabled = !S.xmlText;
    $('#hintsText').textContent = !S.xmlText ? tr('braucht eingelesene Noten') : !wanted ? tr('aus')
      : p?.failed ? tr('Noten nicht lesbar') : S.kind === 'pdf' && !S.layout ? (S.layoutStatus === 'searching' ? tr('Takte werden gesucht …') : tr('Takte nicht gefunden')) : why || tr('antippen übernimmt');
    $('#btnHintsTake').hidden = !wanted || !S.xmlText;
  }

  $('#btnHints').onclick = () => { wanted = !wanted; why = ''; draw(); };
  $('#btnHintsTake').onclick = () => {
    const list = ghosts.inside(app.stage());
    if (list.length) take(list); else app.toast(tr('Hier steht kein Vorschlag.'));
  };
  updateUi();

  return {
    tap, updateUi,
    /** Neu gesetzt, geblättert, anderes Stück oder anderes Werkzeug. */
    refresh() { sheet = null; if (!app.state().view) { wanted = false; why = ''; } draw(); },
    /** Eintragungen haben sich geändert: Die Vorschläge richten sich danach. */
    changed: later,
    pageDrawn(page) { if (on() && sheet && !sheet.spaces.some((s) => s?.page === page)) { sheet = null; later(); } },
  };
}
