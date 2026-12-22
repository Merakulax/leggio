/**
 * Bildschirm wach halten, solange `keepAwake(true)` gilt.
 *
 * Die Wake-Lock-API gibt es nur im secure context (Laptop über localhost). Auf dem Tablet läuft Leggio
 * über http://192.168.…; dort springt ein stummes Mini-Video aus einem Canvas ein: Chromium hält den
 * Bildschirm an, solange ein Video sichtbar spielt (blink/…/media/video_wake_lock.cc). Es liegt in
 * voller Größe unsichtbar hinter den Noten, weil ältere Versionen eine Mindestgröße verlangen.
 */
let want = false;
let lock = null, video = null, painter = 0;

export function keepAwake(on) {
  if (want === !!on) return;
  want = !!on;
  update();
}

async function update() {
  const active = want && document.visibilityState === 'visible';
  if (navigator.wakeLock) {
    if (active && !lock) {
      try {
        const l = await navigator.wakeLock.request('screen');
        l.addEventListener('release', () => { if (lock === l) lock = null; });
        lock = l;
        if (!want) { lock = null; await l.release(); }
      } catch { /* Akku-Sparmodus o. Ä.: dann eben nicht */ }
    } else if (!want && lock) { const l = lock; lock = null; l.release().catch(() => {}); }
    return;
  }
  if (active) startVideo(); else stopVideo();
}

function startVideo() {
  if (!video) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext('2d');
    if (!canvas.captureStream) return;
    video = document.createElement('video');
    video.muted = true; video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.className = 'awake-video';
    let n = 0;
    video.paint = () => { ctx.fillStyle = n++ % 2 ? '#000' : '#010101'; ctx.fillRect(0, 0, 16, 16); };
    video.paint();
    video.srcObject = canvas.captureStream();
    document.body.prepend(video);
  }
  clearInterval(painter);
  painter = setInterval(video.paint, 1000);
  // Stumme Videos dürfen ohne Berührung starten; falls doch nicht, beim nächsten Tippen erneut versuchen
  video.play().catch(() => {});
}

function stopVideo() { clearInterval(painter); video?.pause(); }

/** Für Fehlersuche und Tests. */
export function awakeState() { return lock ? 'wakelock' : video && !video.paused ? 'video' : 'aus'; }

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', update);
  document.addEventListener('pointerup', () => { if (want && awakeState() === 'aus') update(); }, { passive: true });
}
