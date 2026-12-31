/**
 * Leggio – hilft beim Verbinden des Tablets: welche Adresse passt, und woran es liegt, wenn die Seite dort nicht
 * lädt. Hier entstehen nur die Sätze; gemessen wird am Laptop in tools/netz.mjs.
 */
import { tr } from '../i18n.js';

const short = (u) => u.url.replace(/^http:\/\/|\/$/g, '');
const base = (ip) => ip.split('.').slice(0, 3).join('.');

/** Adressen zur Auswahl. Virtuelle (WSL, VirtualBox, VPN …) erreicht kein Tablet; gezeigt werden sie nur, wenn es keine anderen gibt. */
export function choices(urls) {
  const real = urls.filter((u) => u.kind !== 'virtuell');
  return real.length ? { shown: real, hidden: urls.filter((u) => u.kind === 'virtuell') } : { shown: urls, hidden: [] };
}

export function addressLabel(u) {
  const what = u.kind === 'hotspot' ? tr('Hotspot dieses Laptops')
    : u.kind === 'wlan' ? (u.net ? tr`WLAN „${u.net}“` : tr('WLAN'))
      : u.kind === 'virtuell' ? tr`Virtuell (${u.name})` : tr('Netzwerkkabel');
  return `${what}: ${short(u)}`;
}

/** Wann gilt welche Adresse? Leer, wenn es nur eine gibt. */
export function addressHint({ shown }) {
  if (shown.length < 2) return '';
  const has = (k) => shown.some((u) => u.kind === k);
  if (has('hotspot')) return tr('Das sind verschiedene Wege zu diesem Laptop. „Hotspot“ gilt, wenn das Tablet mit dem Hotspot dieses Laptops verbunden ist, sonst nimm das WLAN.');
  if (has('wlan') && has('kabel')) {
    return shown.every((u) => base(u.address) === base(shown[0].address))
      ? tr('Das sind zwei Wege zu diesem Laptop im selben Netz. Nimm WLAN. Lädt die Seite nicht, probier das Netzwerkkabel.')
      : tr('Das sind zwei Wege zu diesem Laptop in verschiedenen Netzen. „WLAN“ gilt, wenn das Tablet im selben WLAN ist, „Netzwerkkabel“, wenn es im WLAN des Routers ist, an dem das Kabel steckt.');
  }
  return tr('Das sind verschiedene Wege zu diesem Laptop. Lädt die Seite mit der ersten Adresse nicht, probier die andere.');
}

/** Ist das Tablet überhaupt bis zum Laptop gekommen? */
export function knockText({ knock }) {
  return knock ? tr`Ein Gerät (${knock}) hat Leggio erreicht, das Netz ist also in Ordnung. Gib dort den Code ein oder scanne den QR-Code neu.`
    : tr('Bisher hat kein Gerät Leggio erreicht.');
}

/** Was die Windows-Firewall zur gewählten Adresse sagt. @returns {{text:string, bad:boolean}|null} null: unbekannt */
export function firewallText(u, exe) {
  if (!u?.firewall) return null;
  if (u.firewall === 'offen') return { bad: false, text: tr('Die Windows-Firewall lässt das Tablet in diesem Netz herein.') };
  const path = tr('Windows-Sicherheit → Firewall- und Netzwerkschutz → „Zugriff von App durch Firewall zulassen“ → „Einstellungen ändern“');
  if (u.kind === 'hotspot') return { bad: true, text: tr`Die Windows-Firewall sperrt das Tablet aus, denn ein Hotspot gilt in Windows als öffentliches Netz. ${path}, dort bei jedem Eintrag „Node.js“ den Haken bei „Öffentlich“ setzen und ihn später wieder entfernen.` };
  if (u.profile === 'Public') return { bad: true, text: tr`Windows hält das Netz „${u.net || u.name}“ für öffentlich und lässt das Tablet nicht herein. Das wird für jedes WLAN einzeln eingestellt, auch für das des Repeaters: Einstellungen → Netzwerk und Internet → Eigenschaften der Verbindung → „Privates Netzwerk“.` };
  if (u.firewall === 'gesperrt') return { bad: true, text: tr`Die Windows-Firewall sperrt Node.js ausdrücklich, auch in privaten Netzen. Das passiert, wenn ihre Frage beim ersten Mal weggeklickt wurde. ${path}, dort bei jedem Eintrag „Node.js“ den Haken bei „Privat“ setzen.` };
  return { bad: true, text: tr`In der Windows-Firewall fehlt die Freigabe für Node.js. ${path}, dort bei „Node.js“ den Haken bei „Privat“ setzen. Fehlt der Eintrag, über „Andere App zulassen“ diese Datei wählen: ${exe}` };
}

/**
 * Ergebnis für eine eingetippte Tablet-Adresse.
 * @param {{ip:string, via:string|null, answers:boolean|null}} r
 * @param {object} u  gewählte Adresse
 */
export function reachText(r, u) {
  if (!r.via) return tr`Das Tablet ist in einem anderen Netz als der Laptop (${r.ip}, der Laptop hat ${u.address}). So ist es bei einem Gastnetz und bei Repeatern, die ein eigenes Netz aufmachen. Verbinde beide mit demselben WLAN, beide am Repeater oder beide am Router.`;
  if (r.answers === false) return tr('Beide sind im selben Netz, aber das Tablet antwortet dem Laptop nicht. Wahrscheinlich trennt der Repeater seine Geräte voneinander. Die Einstellung heißt dort „AP-Isolation“, „Gastnetz“ oder bei der FRITZ!Box „WLAN-Geräte dürfen untereinander kommunizieren“. Lass das Tablet beim Prüfen an, sonst antwortet es auch nicht.');
  if (r.answers !== true) return tr('Beide sind im selben Netz.');
  return u.firewall === 'offen' ? tr('Der Laptop erreicht das Tablet, das WLAN ist in Ordnung. Lädt die Seite trotzdem nicht, sperrt wahrscheinlich ein anderes Schutzprogramm auf dem Laptop oder ein VPN auf einem der Geräte.')
    : tr('Der Laptop erreicht das Tablet, das WLAN ist in Ordnung. Dann sperrt sehr wahrscheinlich die Firewall des Laptops.');
}
