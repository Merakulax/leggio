/**
 * Leggio – zeigt, ob der Bildschirm an bleibt (Sonne im Pult, Abschnitt „Bildschirm“ hinter dem Zahnrad),
 * und warnt vor einem leeren Akku. Die Technik dahinter steht in src/remote/awake.js.
 */
import { awakeState, lastSleep, onAwake } from '../remote/awake.js';
import { locale, onLang, tr } from '../i18n.js';

const LOW = [0.15, 0.07]; // hier wird je einmal gewarnt

/** Welche Warnstufe gilt? 0 = keine. Am Netz nie. */
export const batteryStep = (b) => (!b || b.charging ? 0 : LOW.filter((x) => b.level <= x).length);

/** @param {{tablet:boolean, toast:(msg:string, o?:object) => void, tellTablet:(msg:string) => void, listening:() => boolean}} app */
export function createScreenUi({ tablet, toast, tellTablet, listening }) {
  const $ = (s) => document.querySelector(s);
  const text = (el, t) => { el.textContent = t; el.hidden = !t; };
  let battery = null, step = 0, before = 'aus', sleepShown = null;

  const span = (ms) => (ms < 90e3 ? tr`${Math.round(ms / 1000)} Sekunden` : tr`${Math.round(ms / 60e3)} Minuten`);

  function stateText(s) {
    if (s === 'fehlt') return tr('Leggio kann den Bildschirm gerade nicht anhalten. Tippe einmal auf die Noten.');
    if (s !== 'aus') return tr('Leggio hält den Bildschirm an.');
    return tablet ? tr('Der Bildschirm darf ausgehen: 30 Minuten lang hat niemand getippt, und Leggio hört nicht zu.')
      : tr('Sobald Leggio zuhört oder ein Tablet verbunden ist, bleibt der Bildschirm an.');
  }

  function render() {
    const s = awakeState(), z = lastSleep();
    const chip = $('#awakeChip');
    chip.hidden = !tablet && s !== 'fehlt';
    chip.dataset.on = String(s === 'wakelock' || s === 'video');
    chip.classList.toggle('alarm', s === 'fehlt');
    chip.title = stateText(s);
    text($('#screenState'), stateText(s));
    $('#screenState').classList.toggle('ok', s === 'wakelock' || s === 'video');
    $('#screenState').classList.toggle('bad', s === 'fehlt');
    text($('#screenSleep'), tablet && z ? tr`Um ${new Date(z.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })} Uhr war Leggio plötzlich nicht mehr zu sehen, ${span(z.idle)} nach der letzten Berührung.` : '');
    const pct = battery && Math.round(battery.level * 100);
    text($('#screenPower'), !battery ? (tablet ? tr('Den Akkustand des Tablets kann Leggio nicht lesen, das erlaubt der Browser im Heimnetz nicht.') : '')
      : battery.charging ? tr`Akku: ${pct} %, am Netz.` : tr`Akku: ${pct} %, nicht am Netz.`);
    text($('#screenTip'), tablet
      ? tr('Häng das Tablet zum Üben am besten ans Ladegerät. Geht der Bildschirm trotzdem aus, schalte den Energiesparmodus ab und stell in den Android-Einstellungen unter „Anzeige“ den Bildschirm-Timeout auf den höchsten Wert.')
      : tr('Lass das Leggio-Fenster sichtbar und den Deckel offen. Ist es minimiert oder ganz verdeckt, kann der Laptop beim Zuhören einschlafen.'));
  }

  onAwake(() => {
    const s = awakeState(), z = lastSleep();
    if (s === 'fehlt' && before !== 'fehlt') toast(stateText(s), { error: true, ms: 6000 });
    before = s;
    // Einmal darauf hinweisen genügt; danach steht es hinter der Sonne
    if (tablet && z && !sleepShown) toast(tr`Der Bildschirm war aus, ${span(z.idle)} nach der letzten Berührung. Warst du das nicht selbst, tippe im Pult auf die Sonne.`, { ms: 9000 });
    sleepShown = z;
    render();
  });

  function onBattery() {
    const now = batteryStep(battery);
    if (now > step) {
      const pct = Math.round(battery.level * 100);
      const msg = tablet ? tr`Akku nur noch ${pct} %. Bitte das Tablet ans Ladegerät hängen.` : tr`Laptop: Akku nur noch ${pct} %. Bitte ans Ladegerät hängen.`;
      toast(msg, { error: true, ms: 12000 });
      if (!tablet) tellTablet(msg);
    }
    step = now;
    render();
  }
  // Gibt es nur im secure context, also am Laptop
  navigator.getBattery?.().then((b) => {
    battery = b;
    b.addEventListener('levelchange', onBattery);
    b.addEventListener('chargingchange', onBattery);
    onBattery();
  }).catch(() => {});

  if (!tablet) {
    let timer = 0;
    document.addEventListener('visibilitychange', () => {
      clearTimeout(timer);
      if (document.hidden && listening()) timer = setTimeout(() => { if (listening()) tellTablet(tr('Am Laptop ist das Leggio-Fenster nicht zu sehen. So kann er einschlafen.')); }, 4000);
    });
  }
  onLang(render);
  render();
}
