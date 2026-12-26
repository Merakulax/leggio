/**
 * Leggio – Kamera zum Blättern: öffnet sie, schickt Bilder an face.worker.js und meldet, was FaceGestures daraus liest.
 *
 * Kein Bild wird gespeichert oder verschickt. Leggio schaltet die Kamera nie von selbst ein.
 */
import { FaceGestures } from './facegestures.js';

const EVERY_MS = 50;   // höchstens 20 Bilder je Sekunde; langsame Geräte nehmen sich mehr Zeit
const LOST_MS = 1000;  // so lange ohne Gesicht, bis die Anzeige es sagt

/**
 * @param {{ onTurn:(dir:-1|1)=>void, onState:(state:'off'|'starting'|'seen'|'lost')=>void, onSwing?:(share:number)=>void, onError:(e:Error)=>void }} on
 *   onSwing: Ausschlag des Kopfs, −1 … 1 (rechts +), 1 heißt weit genug
 */
export function createFaceCamera(on) {
  const gestures = new FaceGestures();
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true;
  let state = 'off', run = null; // run: { stream, worker, timer } des laufenden Durchgangs

  const to = (s) => { if (s !== state) { state = s; on.onState(s); } };

  function stop() {
    if (!run) return;
    const r = run;
    run = null;
    clearTimeout(r.timer);
    r.worker?.terminate();
    r.stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    to('off');
  }
  function fail(mine, e) { if (run !== mine) return; stop(); on.onError(e); }

  async function start() {
    if (run) return;
    const mine = (run = { stream: null, worker: null, timer: 0 });
    to('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
      if (run !== mine) { stream.getTracks().forEach((t) => t.stop()); return; } // inzwischen wieder ausgeschaltet
      mine.stream = stream;
      stream.getVideoTracks()[0].addEventListener('ended', () => fail(mine, new DOMException('', 'CameraEnded')));
      video.srcObject = stream;
      await video.play();
      if (run !== mine) return;
    } catch (e) { fail(mine, e); return; }

    const worker = (mine.worker = new Worker(new URL('./face.worker.js', import.meta.url), { type: 'module' }));
    let sent = 0, shown = -1, seen = 0;
    const next = () => { mine.timer = setTimeout(look, Math.max(0, sent + EVERY_MS - performance.now())); };
    async function look() {
      if (run !== mine) return;
      const now = performance.now();
      if (document.hidden || video.readyState < 2 || video.currentTime === shown) { mine.timer = setTimeout(look, 20); return; }
      shown = video.currentTime; sent = now;
      try {
        const frame = await createImageBitmap(video);
        if (run !== mine) { frame.close(); return; }
        worker.postMessage({ t: 'look', frame, at: now }, [frame]);
      } catch { next(); } // Bild gerade nicht zu haben, etwa beim Drehen des Tablets
    }
    worker.onerror = (e) => { e.preventDefault(); fail(mine, new Error(e.message)); };
    worker.onmessage = ({ data }) => {
      if (run !== mine) return;
      if (data.t === 'failed') { fail(mine, new DOMException(data.error || '', data.name || 'Error')); return; }
      if (data.t === 'ready') { gestures.reset(); seen = performance.now(); look(); return; }
      next();
      const dir = gestures.see(data.face, data.at);
      if (data.face) { seen = data.at; to('seen'); } else if (data.at - seen > LOST_MS) to('lost');
      on.onSwing?.(data.face ? gestures.share : 0);
      if (dir) on.onTurn(dir);
    };
    worker.postMessage({ t: 'load' });
  }

  return {
    video, start, stop,
    get state() { return state; },
    /** @param {{ kind:'head'|'wink', sensitivity:number }} opts */
    set({ kind, sensitivity }) {
      if (kind !== gestures.kind) gestures.reset();
      gestures.kind = kind; gestures.sensitivity = sensitivity;
    },
  };
}
