/**
 * Leggio – „Noten fotografieren“ und „Takt genauer scannen“ am Tablet.
 *
 * Fotografiert wird mit der Kamera-App des Tablets (<input capture>). Eine Kamera in der Seite selbst gäbe der Browser im
 * Heimnetz ohne https nicht her. Jedes Foto wird hier geradegerückt (src/scan/flatten.js), man sieht das Ergebnis und kann die
 * Ecken verschieben. Zum Laptop gehen die fertigen Seiten; dort entsteht das Stück (src/remote/scans.js). Werden Scans zum
 * Auswerten aufgehoben, folgen danach die Originalfotos und ein Protokoll, ohne dass jemand darauf wartet.
 */
import { randomId } from '../remote/link.js';
import { onLang, said, tr } from '../i18n.js';
import { forgetPhotos, keepPhotos, keptPhotos } from './fotospeicher.js';

const FAR = 9, BLURRED = 0.3; // Linienabstand im Foto in Pixeln, Schärfe der Notenlinien (flatten.js): darunter ein Hinweis
const WORK_MS = 90e3, WAIT_MS = 5 * 60e3;
const CORNERS = [[0.04, 0.03], [0.96, 0.03], [0.96, 0.97], [0.04, 0.97]]; // zum Ziehen, wenn das Blatt nicht zu finden war

/** Was mit einem Foto nicht stimmt, höchstens ein Satz. */
export function photoHint({ staves, photoSpacing, sharp }, bar = false) {
  if (!staves) return bar ? tr('Hier sind keine Notenlinien zu erkennen. Fotografier die Zeile gerade von oben und bei mehr Licht.') : tr('Hier sind keine Notenlinien zu erkennen. Dreh das Bild, oder fotografier die Seite noch einmal.');
  if (photoSpacing < FAR) return tr('Die Noten sind auf dem Foto sehr klein. Geh näher heran, bis die Seite das Bild füllt.');
  if (sharp < BLURRED) return tr('Das Foto ist vielleicht unscharf. Halt das Tablet ruhig, und tipp in der Kamera auf die Noten.');
  return '';
}

/**
 * @param {object} app
 * @param {() => boolean} app.connected
 * @param {(m:object) => boolean} app.send      Nachricht an den Laptop
 * @param {(mi:number) => string} app.labelFor  Taktnummer
 * @param {(o:{mi:number, reading:object}) => Promise<{now:string, then:string}|null>} app.pictures  der Takt bisher und neu, gesetzt
 * @param {() => string|null} app.pieceId       Kennung des offenen Stücks
 * @param {(msg:string, o?:object) => void} app.toast
 */
export function createKamera(app) {
  const $ = (s) => document.querySelector(s);
  const box = $('#camSheet'), stage = $('#scanStage'), say = $('#scanSay'), strip = $('#scanStrip'), keys = $('#scanKeys'), nameIn = $('#scanName'), shot = $('#scanShot'), pick = $('#scanPick');
  let pages = [], at = 0, mode = 'start', bar = null, sent = null, worker = null, jobs = new Map(), jobNr = 0, timer = 0, replace = false, run = 0;
  let keep = false, seen = []; // zum Auswerten: alle Fotos seit der letzten Sendung, auch verworfene: { photo, p, tries }
  let looked = false;          // nach einem Neuladen schon nach angefangenen Fotos gesehen?
  /** Bis die Seiten am Laptop sind, überstehen sie auch ein Neuladen. */
  const hold = () => { if (!bar) { if (pages.length) keepPhotos(pages, nameIn.value); else forgetPhotos(); } };


  // ---- Rechnen ----

  const stopWorker = (why) => { worker?.terminate(); worker = null; for (const j of jobs.values()) { clearTimeout(j.timer); j.reject(new Error(why)); } jobs.clear(); };
  function compute(job) {
    if (!worker) {
      worker = new Worker(new URL('../scan/flatten.worker.js', import.meta.url), { type: 'module' });
      worker.onerror = (e) => stopWorker(e.message || tr('Das Foto ließ sich nicht bearbeiten.'));
      worker.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); clearTimeout(j?.timer); if (data.ok) j?.resolve(data.value); else j?.reject(new Error(data.error)); };
    }
    return new Promise((resolve, reject) => {
      const id = ++jobNr;
      jobs.set(id, { resolve, reject, timer: setTimeout(() => stopWorker(tr('Das Foto ließ sich nicht bearbeiten.')), WORK_MS * (jobs.size + 1)) }); // die davor sind zuerst dran
      worker.postMessage({ id, job });
    });
  }
  const drop = (p) => { for (const u of [p.url, p.viewUrl]) if (u) URL.revokeObjectURL(u); };

  /** Eine Seite (neu) geraderücken. */
  async function flat(p, quad) {
    const nr = (p.nr = (p.nr || 0) + 1);
    p.busy = true; p.error = ''; p.hand = quad;
    hold();
    draw();
    try {
      const out = await compute({ blob: p.photo, turn: p.turn, ...(quad === undefined ? {} : { quad }) });
      if (p.nr !== nr || !pages.includes(p)) return;
      drop(p);
      traceOf(p)?.tries.push({ at: Date.now(), ...out.trace, hint: photoHint(out, !!bar) });
      Object.assign(p, out, { url: URL.createObjectURL(out.jpeg), viewUrl: URL.createObjectURL(out.view) });
    } catch (e) {
      if (p.nr !== nr) return;
      console.warn('Foto:', e);
      traceOf(p)?.tries.push({ at: Date.now(), turn: p.turn, quad, error: String(e?.message || e) });
      p.error = tr('Das Bild ließ sich nicht öffnen. Nimm ein Foto im Format JPEG oder PNG.');
    }
    p.busy = false;
    draw();
  }

  function take(files) {
    files = [...files];
    if (!files.length) return;
    const pdf = files.find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (pdf && !bar) { sendPdf(pdf); return; }
    const fresh = files.filter((f) => !/\.pdf$/i.test(f.name)).map((photo) => ({ key: randomId(), photo, turn: 0 }));
    if (!fresh.length) return;
    if (keep) seen.push(...fresh.map((p) => ({ p, photo: p.photo, at: Date.now(), tries: [] })));
    if (bar) { pages.forEach(drop); pages = fresh.slice(0, 1); at = 0; } else if (replace && pages[at]) { drop(pages[at]); pages.splice(at, 1, ...fresh); } else { at = pages.length; pages.push(...fresh); }
    replace = false;
    mode = 'look';
    for (const p of fresh) p.busy = true; // sonst zeichnet die erste schon die übrigen, noch ohne Bild
    for (const p of fresh) if (pages.includes(p)) flat(p);
  }
  shot.onchange = pick.onchange = (e) => { take(e.target.files); e.target.value = ''; };

  // ---- Zum Auswerten ----

  const traceOf = (p) => seen.find((s) => s.p === p);
  /** Originale und Protokoll nachreichen, eins nach dem anderen. Klappt es nicht, fehlt eben ein Test-Scan. */
  async function trace(id, more) {
    if (!keep || !seen.length) return;
    const list = seen.map((s) => ({ ...s, page: pages.indexOf(s.p) + 1 || null }));
    seen = [];
    const about = {
      ...more, sentAt: Date.now(), device: navigator.userAgent, screen: [screen.width, screen.height, devicePixelRatio], ...(bar ? { mi: bar.mi, bar: bar.label } : {}),
      // page: als welche Seite es zum Laptop ging, null = verworfen
      photos: list.map(({ photo, at: when, tries, page }, i) => ({ n: i + 1, page: more.sent ? page : null, name: photo.name, type: photo.type, bytes: photo.size, taken: photo.lastModified, at: when, tries })),
    };
    const put = async (path, body, json) => {
      for (let left = 3; ; left--) try { await post(path, body, json); return; } catch (e) { if (left <= 1 || !(e instanceof TypeError)) throw e; await new Promise((r) => setTimeout(r, 4000)); }
    };
    try {
      await put(`/tablet/trace?id=${id}`, JSON.stringify(about), true);
      for (const [i, { photo }] of list.entries()) await put(`/tablet/trace?id=${id}&n=${i}`, photo).catch((e) => console.warn('Test-Scan, Foto:', e));
    } catch (e) { console.warn('Test-Scan:', e); }
  }

  // ---- Schicken ----

  const post = async (path, body, json) => {
    const r = await fetch(path, { method: 'POST', headers: { 'X-Leggio': '1', ...(json ? { 'Content-Type': 'application/json' } : {}) }, body });
    if (!r.ok) throw new Error(await r.text() || `HTTP ${r.status}`);
  };
  async function send(blobs, name) {
    if (!app.connected()) { app.toast(tr('Keine Verbindung zum Laptop.'), { error: true }); return; }
    const mine = ++run, piece = bar ? app.pieceId() : null;
    sent = { id: randomId(), state: 'sending', n: 0, all: blobs.length, name };
    mode = 'sent';
    draw();
    try {
      for (const [n, b] of blobs.entries()) {
        await post(`/tablet/photo?id=${sent.id}&n=${n}${bar ? '' : `&of=${blobs.length}`}`, b);
        if (mine !== run) return;
        sent.n = n + 1; draw();
      }
      await post('/tablet/scan', JSON.stringify({ id: sent.id, n: blobs.length, ...(bar ? { piece, mi: bar.mi } : { name }) }), true);
      trace(sent.id, { sent: true, name });
      if (mine !== run) return;
      if (sent.state === 'sending') sent.state = 'waiting';
      wait();
    } catch (e) {
      if (mine !== run) return;
      sent.state = 'failed';
      sent.say = e instanceof TypeError ? tr('Keine Verbindung zum Laptop.') : said(e);
    }
    draw();
  }
  function wait() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (sent && ['waiting', 'busy'].includes(sent.state)) { sent.state = 'failed'; sent.say = tr('Der Laptop antwortet nicht.'); draw(); } }, WAIT_MS);
  }
  const sendPages = () => send(pages.map((p) => p.jpeg), nameIn.value.trim() || defaultName());
  const sendPdf = (f) => { if (f.size > 80e6) { app.toast(tr('Die Datei ist zu groß.'), { error: true }); return; } send([f], nameIn.value.trim() || f.name.replace(/\.pdf$/i, '')); };
  const defaultName = () => tr`Fotografierte Noten ${new Date().toLocaleDateString(document.documentElement.lang || 'de', { day: 'numeric', month: 'long' })}`;

  /** Meldung vom Laptop zu dem, was gerade geschickt wurde. */
  function answer(m) {
    if (!sent || m.id !== sent.id) {
      if (m.t === 'scanned' && m.state === 'done') app.toast(tr`„${m.name}“ ist fertig eingelesen.`, { ms: 6000 });
      return;
    }
    if (m.t === 'openfail') { sent.opening = false; app.toast(tr`„${sent.name}“ ließ sich am Laptop nicht öffnen.`, { error: true }); draw(); return; }
    Object.assign(sent, { state: m.state, say: m.say || '', lines: m.lines, reading: m.reading, pics: null });
    if (m.name) sent.name = m.name;
    if (m.state === 'busy') wait(); else clearTimeout(timer);
    if (m.t === 'bar' && m.state === 'put') { app.toast(tr`Takt ${bar.label} ist übernommen.`); close(); return; }
    if (m.state === 'new') {
      const mine = sent;
      app.pictures({ mi: m.mi, reading: m.reading }).then((p) => { mine.pics = p; if (sent === mine) draw(); }).catch((e) => console.warn('Vergleich:', e));
    }
    if (['stored', 'done'].includes(m.state) && m.t === 'scanned') { pages.forEach(drop); pages = []; forgetPhotos(); }
    draw();
  }

  // ---- Zeichnen ----

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const key = (text, cls, go, off = false) => { const b = el('button', `key ${cls}`.trim(), text); b.type = 'button'; b.onclick = go; b.disabled = off; return b; };
  const image = (url, alt) => Object.assign(el('img'), { src: url, alt });

  function draw() {
    if (box.hidden) return;
    const p = pages[at];
    box.dataset.mode = mode;
    $('#scanTitle').textContent = bar ? tr`Takt ${bar.label} genauer scannen` : tr('Noten fotografieren');
    $('#scanNameRow').hidden = !!bar || mode !== 'look';
    nameIn.placeholder = defaultName();
    strip.hidden = !!bar || mode !== 'look' || pages.length < 2;
    strip.replaceChildren(...pages.map((q, i) => {
      const b = el('button', 'scan-thumb');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(i === at));
      b.setAttribute('aria-label', tr`Seite ${i + 1}`);
      if (q.url) b.append(image(q.url, ''));
      b.append(el('span', '', String(i + 1)));
      b.onclick = () => { at = i; draw(); };
      return b;
    }));
    ({ start: drawStart, look: drawLook, corners: drawCorners, sent: drawSent })[mode](p);
  }

  function drawStart() {
    say.textContent = '';
    const tips = el('ul', 'scan-tips');
    tips.append(...(bar
      ? [tr('Halt das Tablet quer und gerade über die Notenzeile.'), tr('Nimm den Takt mit den Takten daneben auf, beide Hände, nah heran.'), tr('Leggio liest ihn neu und zeigt dir den Unterschied. Geändert wird erst, wenn du zustimmst.')]
      : [tr('Leg das Blatt flach hin, bei gutem Licht und ohne Schatten auf den Noten.'), tr('Eine Seite je Foto, möglichst von oben, die ganze Seite im Bild.'), tr('Schräg oder leicht gewölbt macht nichts, das rückt Leggio gerade.')]).map((t) => el('li', '', t)));
    stage.replaceChildren(tips);
    keys.replaceChildren(key(tr('Aus der Galerie wählen …'), '', () => pick.click()), key(tr('Foto machen'), 'lit', () => shot.click()));
    pick.accept = bar ? 'image/*' : 'image/*,application/pdf'; pick.multiple = !bar;
  }

  function drawLook(p) {
    if (!p) { mode = 'start'; draw(); return; }
    const busy = pages.some((q) => q.busy), bad = pages.some((q) => q.error);
    stage.replaceChildren(p.busy ? el('p', 'scan-wait', tr('Wird geradegerückt …')) : p.error ? el('p', 'scan-wait', p.error) : image(p.url, tr('Das geradegerückte Foto')));
    say.textContent = p.busy || p.error ? '' : photoHint(p, !!bar);
    keys.replaceChildren(
      key(tr('Ecken anpassen'), '', () => { mode = 'corners'; draw(); }, p.busy || !!p.error),
      key(tr('Drehen'), '', () => { p.turn = (p.turn + 1) % 4; flat(p); }, p.busy || !!p.error),
      key(tr('Neu aufnehmen'), '', () => { replace = true; shot.click(); }),
      ...(bar ? [] : [
        ...(pages.length > 1 ? [key(tr('Seite weglassen'), '', () => { drop(p); pages.splice(at, 1); hold(); at = Math.min(at, pages.length - 1); draw(); })] : []),
        key(tr('Nächste Seite'), 'lift', () => { replace = false; shot.click(); }),
      ]),
      key(bar ? tr('Takt lesen lassen') : tr('An den Laptop schicken'), 'lit', () => { if (bar) send([p.jpeg]); else sendPages(); }, busy || bad),
    );
  }

  /** Vier Ecken über dem Foto, mit dem Finger zu ziehen; unter dem Finger zeigt eine Lupe die Stelle. */
  function drawCorners(p) {
    let quad = (p.quad || CORNERS).map((c) => [...c]);
    const wrap = el('div', 'scan-corners'), img = image(p.viewUrl, tr('Das Foto')), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), area = document.createElementNS(NS, 'polygon'), glass = el('div', 'scan-glass');
    svg.setAttribute('viewBox', '0 0 1 1'); svg.setAttribute('preserveAspectRatio', 'none'); svg.append(area);
    glass.hidden = true;
    const names = [tr('Ecke links oben'), tr('Ecke rechts oben'), tr('Ecke rechts unten'), tr('Ecke links unten')];
    const put = () => { area.setAttribute('points', quad.map((c) => c.join()).join(' ')); dots.forEach((d, i) => { d.style.left = `${quad[i][0] * 100}%`; d.style.top = `${quad[i][1] * 100}%`; }); };
    const zoom = (i) => {
      const r = img.getBoundingClientRect(), [x, y] = quad[i], S = 148, Z = 3;
      glass.style.backgroundImage = `url("${p.viewUrl}")`;
      glass.style.backgroundSize = `${r.width * Z}px ${r.height * Z}px`;
      glass.style.backgroundPosition = `${S / 2 - x * r.width * Z}px ${S / 2 - y * r.height * Z}px`;
      glass.classList.toggle('right', x < 0.5); // immer auf der anderen Seite, sonst liegt der Finger davor
      glass.hidden = false;
    };
    const move = (i, x, y) => {
      const next = quad.map((c, k) => (k === i ? [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))] : c));
      // Überschlagen dürfen sich die Seiten nicht
      if (next.every((a, k) => { const b = next[(k + 1) % 4], c = next[(k + 2) % 4]; return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0.002; })) quad = next;
      put(); zoom(i);
    };
    const dots = names.map((name, i) => {
      const d = el('button', 'scan-dot');
      d.type = 'button'; d.setAttribute('aria-label', name);
      let from = null;
      d.onpointerdown = (e) => { d.setPointerCapture(e.pointerId); from = [e.clientX, e.clientY, ...quad[i]]; zoom(i); e.preventDefault(); };
      d.onpointermove = (e) => { if (!from) return; const r = img.getBoundingClientRect(); move(i, from[2] + (e.clientX - from[0]) / r.width, from[3] + (e.clientY - from[1]) / r.height); };
      d.onpointerup = d.onpointercancel = () => { from = null; glass.hidden = true; };
      d.onkeydown = (e) => { const s = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (s) { e.preventDefault(); move(i, quad[i][0] + s[0] * 0.004, quad[i][1] + s[1] * 0.004); } };
      d.onblur = () => { glass.hidden = true; };
      return d;
    });
    wrap.append(img, svg, ...dots, glass);
    stage.replaceChildren(wrap);
    put();
    say.textContent = tr('Zieh die vier Punkte auf die Ecken des Blatts.');
    const done = (q) => { mode = 'look'; flat(p, q); };
    keys.replaceChildren(key(tr('Abbrechen'), '', () => { mode = 'look'; draw(); }), key(tr('Ganzes Foto nehmen'), '', () => done(null)), key(tr('Ecken suchen lassen'), '', () => done(undefined)), key(tr('Geraderücken'), 'lit', () => done(quad)));
  }

  function drawSent() {
    const { state, name, n, all } = sent, again = key(tr('Noch ein Foto'), '', () => { if (state === 'new' || state === 'same') app.send({ t: 'takebar', id: sent.id, on: false }); sent = null; mode = 'start'; draw(); });
    const text = (t, sub) => { const d = el('div', 'scan-wait'); d.append(el('p', '', t), ...(sub ? [el('small', '', sub)] : [])); return d; };
    say.textContent = '';
    const open = () => key(sent.opening ? tr('Wird geöffnet …') : tr('Öffnen'), 'lit', () => { if (!app.send({ t: 'openscan', id: sent.id })) { app.toast(tr('Keine Verbindung zum Laptop.'), { error: true }); return; } sent.opening = true; draw(); }, !!sent.opening);
    const more = key(tr('Nächstes Stück fotografieren'), '', () => { reset(); mode = 'start'; draw(); });
    if (state === 'sending') { stage.replaceChildren(text(all > 1 ? tr`Seite ${Math.min(n + 1, all)} von ${all} geht an den Laptop …` : tr('Geht an den Laptop …'))); keys.replaceChildren(); } else if (state === 'failed') {
      stage.replaceChildren(text(bar ? tr('Das hat nicht geklappt.') : tr('Die Noten sind nicht am Laptop angekommen.'), sent.say));
      keys.replaceChildren(...(bar ? [again] : [more, ...(pages.length ? [key(tr('Zurück zu den Seiten'), 'lift', () => { mode = 'look'; draw(); }), key(tr('Noch einmal schicken'), 'lit', sendPages)] : [])]));
    } else if (bar) {
      if (state === 'same') { stage.replaceChildren(text(tr`Aus der Nähe steht in Takt ${bar.label} dasselbe wie bisher.`, tr('Stimmt der Takt trotzdem nicht, ändere ihn am Laptop unter „Prüfen“.'))); keys.replaceChildren(again, key(tr('Schließen'), 'lit', close)); } else if (state === 'new') {
        const grid = el('div', 'scan-compare'), side = (title, node) => { const f = el('figure'); f.append(el('figcaption', '', title), node); return f; };
        const pic = (svg) => { const d = el('div', 'scan-pic'); if (svg) d.innerHTML = svg; else d.textContent = '…'; return d; }; // SVG aus der eigenen Notensetzung
        grid.append(side(tr('Dein Foto'), image(pages[0].url, tr('Das geradegerückte Foto'))), side(tr('Bisher gelesen'), pic(sent.pics?.now)), side(tr('Neu gelesen'), pic(sent.pics?.then)));
        const list = el('ul', 'scan-diff');
        list.append(...(sent.lines || []).slice(0, 8).map((l) => el('li', '', l)));
        stage.replaceChildren(grid, list);
        const settle = (on) => { if (!app.send({ t: 'takebar', id: sent.id, on })) { app.toast(tr('Keine Verbindung zum Laptop.'), { error: true }); return; } if (on) { sent.state = 'waiting'; sent.putting = true; draw(); } else close(); };
        keys.replaceChildren(again, key(tr('So lassen'), '', () => settle(false)), key(tr('Übernehmen'), 'lit', () => settle(true)));
      } else { stage.replaceChildren(text(sent.putting ? tr('Wird übernommen …') : state === 'busy' ? tr`Der Laptop liest Takt ${bar.label} …` : tr('Geht an den Laptop …'), sent.putting ? '' : tr('Das dauert etwa eine halbe Minute.'))); keys.replaceChildren(); }
    } else {
      const has = state !== 'waiting';
      stage.replaceChildren(!has ? text(tr('Geht an den Laptop …')) : state === 'stored' ? text(tr`„${name}“ liegt im Regal.`, tr('Der Laptop liest jetzt die Noten ein, das dauert einige Minuten. Du kannst das Bild schon öffnen.'))
        : state === 'done' ? text(tr`„${name}“ ist fertig eingelesen.`) : text(tr`„${name}“ liegt im Regal, aber nur als Bild.`, sent.say));
      keys.replaceChildren(...(has ? [more, open()] : []));
    }
  }

  // ---- Auf und zu ----

  function reset() { trace(randomId(), { sent: false }); run++; clearTimeout(timer); pages.forEach(drop); pages = []; at = 0; sent = null; replace = false; nameIn.value = ''; seen = []; }
  /** Die Seite hat neu geladen, während fotografiert wurde: dort weitermachen. */
  async function resume() {
    const old = await keptPhotos();
    if (!old || !box.hidden) return;
    bar = null; nameIn.value = old.name;
    pages = old.pages; at = pages.length - 1; mode = 'look';
    if (keep) seen = pages.map((p) => ({ p, photo: p.photo, at: Date.now(), tries: [] }));
    box.hidden = false;
    for (const p of pages) p.busy = true;
    for (const p of [...pages]) flat(p, p.hand);
    app.toast(tr('Deine Fotos sind noch da. Fehlt das letzte, nimm es noch einmal auf.'), { ms: 8000 });
  }
  function close() { if (!bar) forgetPhotos(); reset(); stopWorker(''); bar = null; box.hidden = true; }
  function open(mi = null) {
    if (!box.hidden) return;
    reset();
    bar = mi === null ? null : { mi, label: app.labelFor(mi) };
    mode = 'start';
    box.hidden = false;
    draw();
    $('#scanClose').focus();
  }
  $('#scanClose').onclick = () => {
    // Fotos wegzuwerfen kostet Arbeit: beim ersten Tippen nachfragen
    if (!bar && mode !== 'sent' && pages.length && !$('#scanClose').dataset.sure) { $('#scanClose').dataset.sure = '1'; say.textContent = tr('Die Fotos sind noch nicht am Laptop. Noch einmal auf ✕ tippen, um sie wegzuwerfen.'); setTimeout(() => { delete $('#scanClose').dataset.sure; }, 4000); return; }
    delete $('#scanClose').dataset.sure;
    if (bar && sent && ['new', 'same'].includes(sent.state)) app.send({ t: 'takebar', id: sent.id, on: false });
    close();
  };
  onLang(draw);

  return {
    open, close, answer,
    get shown() { return !box.hidden; },
    /** Ein Stück ist am Tablet aufgegangen. */
    opened() { if (!box.hidden && (sent?.opening || bar)) close(); },
    /**
     * Darf dieses Tablet noch? Nein heißt es auch kurz, wenn am Laptop die Seite wechselt oder Leggio neu startet. Fotos und das
     * Warten auf eine Antwort bleiben deshalb stehen; ist wirklich ausgeschaltet, sagt es der Laptop beim Schicken.
     */
    allow(on, keeping = false) {
      if (on) keep = keeping;
      document.body.classList.toggle('may-add', on);
      if (!on && !box.hidden && !pages.length && !sent) close();
      if (on && !looked) { looked = true; resume(); }
    },
  };
}
