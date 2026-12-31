// Bildschirm wach halten (src/remote/awake.js) und sofort neu verbinden nach dem Aufwachen (src/remote/link.js)
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });

/** Gerade so viel Browser, wie die beiden Module brauchen. */
class Video extends EventTarget {
  paused = true; stuck = false; from = 0; refuse = false;
  setAttribute() {}
  remove() { this.gone = true; }
  async play() { if (Video.refuse) throw new Error('NotAllowed'); this.paused = false; this.from = Date.now(); }
  pause() { if (!this.paused) { this.paused = true; this.dispatchEvent(new Event('pause')); } }
  get currentTime() { return this.stuck ? 1 : (Date.now() - this.from) / 1000; }
}
const videos = [];
const doc = new EventTarget();
Object.assign(doc, {
  visibilityState: 'visible', body: { prepend() {} },
  createElement: (n) => {
    if (n === 'video') { videos.push(new Video()); return videos.at(-1); }
    return { getContext: () => ({ fillRect() {} }), captureStream: () => ({}) };
  },
});
put('document', doc);
put('window', new EventTarget());
const nav = {};
put('navigator', nav);

mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1e12 });
const { keepAwake, awakeState, lastSleep, onAwake } = await import('../src/remote/awake.js');
const { Link } = await import('../src/remote/link.js');

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const pass = async (ms) => { for (let t = 0; t < ms; t += 1000) { mock.timers.tick(1000); await settle(); } };
const show = async (on) => { doc.visibilityState = on ? 'visible' : 'hidden'; doc.dispatchEvent(new Event('visibilitychange')); await settle(); };

test('Tablet (ohne Wake Lock): Video läuft, wird bei Stillstand neu gebaut und meldet, wenn es nicht darf', async () => {
  const seen = [];
  const off = onAwake(() => seen.push(awakeState()));
  keepAwake(true, 'a'); await settle();
  assert.equal(awakeState(), 'video');
  await pass(12000);
  assert.equal(videos.length, 1, 'ein laufendes Video bleibt');

  videos[0].stuck = true;
  await pass(12000);
  assert.ok(videos[0].gone && videos.length === 2, 'hängendes Video ersetzt');
  assert.equal(awakeState(), 'video');

  Video.refuse = true;
  videos[1].pause();
  await pass(5000);
  assert.equal(awakeState(), 'fehlt');
  Video.refuse = false;
  doc.dispatchEvent(new Event('pointerdown')); await settle();
  assert.equal(awakeState(), 'video', 'eine Berührung genügt');

  keepAwake(true, 'b'); keepAwake(false, 'a'); await settle();
  assert.equal(awakeState(), 'video', 'ein Grund ist noch da');
  keepAwake(false, 'b'); await settle();
  assert.equal(awakeState(), 'aus');
  assert.ok(videos.at(-1).paused);
  assert.equal(seen.at(-1), 'aus');
  off();
});

test('Bildschirm geht von selbst aus: Zeitpunkt und Abstand zur letzten Berührung sind bekannt', async () => {
  keepAwake(true, 'a'); await settle();
  doc.dispatchEvent(new Event('pointerdown'));
  await pass(5000);
  await show(false); await show(true);
  assert.equal(lastSleep(), null, 'kurz nach einer Berührung war es der Mensch');
  await pass(120e3);
  const at = Date.now();
  await show(false);
  assert.equal(awakeState(), 'video', 'verdeckt ist kein Fehler');
  await pass(60e3);
  await show(true);
  assert.deepEqual(lastSleep(), { at, idle: 120e3 });
  assert.equal(awakeState(), 'video');
  keepAwake(false, 'a'); await settle();
});

test('Laptop: Wake Lock kommt nach Verlust zurück, bei Ablehnung springt das Video ein', async () => {
  const locks = [];
  let deny = false;
  nav.wakeLock = { async request() {
    if (deny) throw new Error('NotAllowedError');
    const l = new EventTarget();
    l.release = async () => { l.dispatchEvent(new Event('release')); };
    locks.push(l);
    return l;
  } };
  keepAwake(true, 'a'); await settle();
  assert.equal(awakeState(), 'wakelock');
  await locks[0].release(); await pass(1000);
  assert.equal(locks.length, 2, 'neu angefordert');
  assert.equal(awakeState(), 'wakelock');

  deny = true;
  await locks[1].release(); await pass(1000);
  assert.equal(awakeState(), 'video');
  deny = false;
  await pass(8000);
  assert.equal(awakeState(), 'wakelock', 'sobald es wieder geht');
  assert.ok(videos.at(-1).paused);

  keepAwake(false, 'a'); await settle();
  assert.equal(awakeState(), 'aus');
  await pass(8000);
  assert.equal(locks.length, 3, 'danach keine neue Anforderung');
});

test('Verbindung: nach dem Aufwachen sofort neu, eine frische bleibt', async () => {
  const calls = [];
  put('fetch', async (_, { signal }) => {
    calls.push(signal);
    return { ok: true, body: { getReader: () => ({ read: () => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('abort')))) }) } };
  });
  const link = new Link({ streamUrl: '/s', sendUrl: '/m', onMessage() {} });
  link.open(); await settle();
  assert.ok(link.up && calls.length === 1);
  await pass(2000);
  await show(false); await show(true);
  assert.equal(calls.length, 1, 'eben noch etwas gehört: bleibt');

  // Im Tiefschlaf laufen keine Timer, nur die Uhr geht weiter
  await show(false);
  mock.timers.setTime(Date.now() + 8000);
  await show(true);
  mock.timers.tick(1); await settle();
  assert.ok(calls[0].aborted);
  assert.equal(calls.length, 2, 'ohne Wartezeit neu verbunden');
  assert.ok(link.up);
  link.close(); await settle();
});
