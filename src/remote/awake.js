/**
 * Bildschirm wach halten, solange es mindestens einen Grund gibt: keepAwake(true, 'listen').
 *
 * Die Wake-Lock-API gibt es nur im secure context (Laptop über localhost). Auf dem Tablet läuft Leggio
 * über http://192.168.…; dort springt ein stummes Mini-Video aus einem Canvas ein: Chromium hält den
 * Bildschirm an, solange ein Video sichtbar spielt (blink/…/media/video_wake_lock.cc). Es liegt in
 * voller Größe unsichtbar hinter den Noten, weil ältere Versionen eine Mindestgröße verlangen.
 *
 * Beides kann das System jederzeit beenden. Darum wird alle paar Sekunden nachgesehen und nötigenfalls neu
 * begonnen. Ob der Bildschirm wirklich an bleibt, erfährt eine Seite nie direkt, nur hinterher: `lastSleep`.
 */
const CHECK_MS = 4000;
const IDLE_MS = 14000; // kürzeste Bildschirmzeit bei Android ist 15 s; wer kurz vorher tippte, war es selbst

const reasons = new Set();
const watchers = new Set();
let lock = null, asking = false, video = null, painter = 0, timer = 0;
let playedTo = -1;  // Stand des Videos bei der letzten Kontrolle
let shown = 'aus';
let touched = Date.now(), hiddenAt = 0, idleAtHide = 0;
let sleep = null;

const visible = () => document.visibilityState === 'visible';

export function keepAwake(on, reason = 'tablet') {
  if (reasons.has(reason) === !!on) return;
  if (on) reasons.add(reason); else reasons.delete(reason);
  update();
}

/** 'aus' (nicht verlangt) | 'wakelock' | 'video' | 'fehlt' (verlangt, wirkt aber nicht) */
export const awakeState = () => shown;

/** Als die Seite zuletzt ohne Zutun verschwand: { at: Uhrzeit in ms, idle: ms seit der letzten Berührung } */
export const lastSleep = () => sleep;

/** fn() bei jedem Wechsel von awakeState() und nach jedem Aufwachen. */
export function onAwake(fn) { watchers.add(fn); return () => watchers.delete(fn); }
const tell = () => { for (const fn of watchers) fn(); };

function settle() {
  const now = !reasons.size ? 'aus' : lock ? 'wakelock' : video && !video.paused ? 'video' : 'fehlt';
  // Verdeckt ruht beides, das ist kein Fehler; während der Anfrage steht das Ergebnis noch aus
  if (now === shown || (now === 'fehlt' && (asking || !visible()))) return;
  shown = now;
  tell();
}

async function update() {
  clearInterval(timer);
  if (!reasons.size) {
    const l = lock; lock = null;
    l?.release().catch(() => {});
    stopVideo(); settle();
    return;
  }
  timer = setInterval(check, CHECK_MS);
  if (!visible()) { stopVideo(); return; }
  if (navigator.wakeLock && !lock && !asking) {
    asking = true;
    try {
      const l = await navigator.wakeLock.request('screen');
      l.addEventListener('release', () => { if (lock === l) { lock = null; setTimeout(update, 300); } });
      if (reasons.size) lock = l; else l.release().catch(() => {});
    } catch { /* abgelehnt, etwa im Energiesparmodus: dann das Video */ }
    asking = false;
  }
  if (asking) return;
  if (lock || !reasons.size) stopVideo(); else if (visible()) await startVideo();
  settle();
}

/** Läuft es noch? Ein angehaltenes oder hängendes Video wird neu gebaut, ein verlorener Lock neu verlangt. */
function check() {
  if (!visible()) return;
  if (lock) return;
  if (video && !video.paused && video.currentTime !== playedTo) {
    playedTo = video.currentTime;
    if (!navigator.wakeLock) return;
  } else if (video) { stopVideo(); video.remove(); video = null; }
  update();
}

async function startVideo() {
  if (!video) {
    const canvas = document.createElement('canvas');
    if (!canvas.captureStream) return;
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext('2d');
    video = document.createElement('video');
    video.muted = true; video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.className = 'awake-video';
    let n = 0;
    video.paint = () => { ctx.fillStyle = n++ % 2 ? '#000' : '#010101'; ctx.fillRect(0, 0, 16, 16); };
    video.paint();
    video.srcObject = canvas.captureStream();
    video.addEventListener('pause', settle);
    document.body.prepend(video);
    playedTo = -1;
  }
  if (!video.paused) return;
  clearInterval(painter);
  painter = setInterval(video.paint, 1000);
  // Stumme Videos dürfen ohne Berührung starten; falls doch nicht, versucht es die nächste Kontrolle oder Berührung
  await video.play().catch(() => {});
}

function stopVideo() { clearInterval(painter); video?.pause(); }

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!visible()) {
      hiddenAt = Date.now();
      idleAtHide = shown === 'wakelock' || shown === 'video' ? hiddenAt - touched : 0;
    } else {
      if (hiddenAt && idleAtHide >= IDLE_MS) { sleep = { at: hiddenAt, idle: idleAtHide }; tell(); }
      hiddenAt = 0; touched = Date.now();
    }
    update();
  });
  for (const type of ['pointerdown', 'pointerup', 'keydown']) {
    document.addEventListener(type, () => { touched = Date.now(); if (shown === 'fehlt') update(); }, { passive: true, capture: true });
  }
}
