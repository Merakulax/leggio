/**
 * Leggio – Oberfläche fürs Blättern mit der Kamera: Seite „Mit der Kamera umblättern“ in der Schublade (über „Umblättern“) und Zeichen im Pult.
 * Die Kamera selbst: src/turn/facecamera.js, die Bewegungen: src/turn/facegestures.js.
 */
import { createFaceCamera } from '../turn/facecamera.js';
import { onLang, said, tr } from '../i18n.js';

/** Ohne sichere Adresse (Tablet im Heimnetz ohne die Chrome-Einstellung) gibt der Browser keine Kamera her. */
const canSee = () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;

/** @param {{ settings:object, persist:()=>void, tablet:boolean, toast:Function, turn:(dir:-1|1)=>void, awake:(on:boolean)=>void, open:()=>void, changed:()=>void }} app */
export function createFaceCam({ settings, persist, tablet, toast, turn, awake, open, changed }) {
  const $ = (s) => document.querySelector(s);
  const press = (el, on) => el.setAttribute('aria-pressed', String(!!on));
  let wanted = false; // eingeschaltet, aber der Browser lässt noch keine Kamera zu
  let flash = 0;

  const camera = createFaceCamera({
    onTurn(dir) {
      turn(dir);
      $('#camSeen').dataset.hit = dir > 0 ? 'right' : 'left';
      clearTimeout(flash);
      flash = setTimeout(() => { delete $('#camSeen').dataset.hit; }, 700);
    },
    onState(s) { awake(s !== 'off'); render(); },
    onSwing(share) { $('#camSwing').style.transform = `translateX(${share * 50}%)`; },
    onError(e) { console.warn('Kamera:', e?.name, e?.message || ''); toast(errorText(e), { error: true, ms: 8000 }); },
  });
  $('#camSeen').prepend(camera.video);

  function errorText(e) {
    const n = e?.name || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') {
      return tablet ? tr('Kein Zugriff auf die Kamera. Tippe links neben der Adresse auf das Symbol, dann auf „Berechtigungen“, und erlaube die Kamera. Fragt Android danach, erlaube sie auch für Chrome.')
        : tr('Kein Zugriff auf die Kamera. Erlaub sie im Browser (Symbol links in der Adresszeile) und schalte in Windows unter Einstellungen, Datenschutz, Kamera den Zugriff für Desktop-Apps ein.');
    }
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return tr('Keine Kamera gefunden.');
    if (n === 'NotReadableError' || n === 'AbortError') return tr('Die Kamera ist belegt. Schließ andere Programme, die sie benutzen, und versuch es noch einmal.');
    if (n === 'CameraEnded') return tr('Die Kamera ist ausgegangen. Schalte sie wieder ein, wenn du weiter mit ihr blättern willst.');
    if (n === 'NoWebGL') return tr('Dieser Browser nutzt die Grafikkarte nicht (WebGL ist aus). Ohne sie kann Leggio kein Kamerabild auswerten.');
    return tr`Blättern mit der Kamera geht gerade nicht: ${said(e)}`;
  }

  const stateText = (s) => ({
    starting: tr('Kamera startet …'),
    seen: tr('Leggio sieht dein Gesicht.'),
    lost: tr('Leggio sieht dein Gesicht nicht.'),
  })[s] || '';

  function render() {
    const s = camera.state, on = s !== 'off', wink = settings.cameraGesture === 'wink';
    $('#chkCamera').checked = on || wanted;
    $('#camOn').hidden = !on;
    $('#camSeen').dataset.state = s;
    $('#camSeen').dataset.kind = wink ? 'wink' : 'head';
    $('#camState').textContent = stateText(s);
    $('#camState').classList.toggle('bad', s === 'lost');
    for (const b of document.querySelectorAll('#camKind [data-gesture]')) press(b, (b.dataset.gesture === 'wink') === wink);
    $('#camHow').textContent = wink
      ? tr('Rechtes Auge kurz zukneifen: weiter. Linkes Auge: zurück. Blinzeln zählt nicht.')
      : tr('Kopf kurz nach rechts schnellen und zurück: weiter. Nach links: zurück. Es blättert, sobald du wieder aufs Blatt schaust. Ruhig zur Seite oder auf die Tasten schauen zählt nicht.');
    const chip = $('#camChip');
    chip.hidden = !on;
    chip.dataset.on = String(s === 'seen');
    chip.classList.toggle('alarm', s === 'lost');
    chip.title = stateText(s);
    $('#cameraText').textContent = !on ? tr('aus') : wink ? tr('Zwinkern') : tr('Kopf drehen');
    changed();
  }

  const apply = () => camera.set({ kind: settings.cameraGesture, sensitivity: settings.cameraSensitivity });

  function toggle(on) {
    wanted = on && !canSee();
    if (wanted && !tablet) { wanted = false; toast(tr('Die Kamera geht nur, wenn Leggio über http://localhost läuft (start.bat).'), { error: true, ms: 6000 }); }
    if (on && canSee()) { apply(); camera.start(); } else camera.stop();
    render();
  }

  $('#chkCamera').onchange = (e) => { e.target.blur(); toggle(e.target.checked); };
  for (const b of document.querySelectorAll('#camKind [data-gesture]')) b.onclick = () => { settings.cameraGesture = b.dataset.gesture; persist(); apply(); render(); };
  $('#camChip').onclick = $('#btnCamera').onclick = open;
  onLang(render);
  render();
  return { toggle, apply, get blocked() { return wanted; }, get state() { return camera.state; } };
}
