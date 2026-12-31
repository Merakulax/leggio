/**
 * Leggio – unter welcher Adresse findet das Tablet diesen Laptop, und lässt Windows es herein?
 *
 * Liest nur, ändert nichts. Firewall-Regeln und Netztyp kommen über PowerShell (ohne Administratorrechte);
 * auf anderen Systemen bleiben sie unbekannt (null). Benutzt von tablet.mjs, erklärt in src/remote/netzhilfe.js.
 */
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';

/** IPv4 aus einem privaten Netz? (Socket-Adressen kommen teils als ::ffff:192.168.…) */
export function isPrivateAddress(addr) {
  const m = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(String(addr || ''));
  if (!m || m.slice(1).some((x) => +x > 255)) return false;
  const [a, b] = [+m[1], +m[2]];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

const HOTSPOT = '192.168.137.1'; // feste Adresse des „Mobilen Hotspots“ von Windows
const VIRTUAL_NAME = /vethernet|virtual|vmware|vbox|docker|hyper-v|wsl|tailscale|zerotier|wireguard|vpn|^(br-|veth|tun|tap|utun)/i;
// VirtualBox, VMware, Hyper-V, Parallels, TAP (OpenVPN): in Windows heißen diese Adapter oft nur „Ethernet 2“
const VIRTUAL_MAC = /^(0a:00:27|00:50:56|00:0c:29|00:05:69|00:15:5d|00:1c:42|00:ff:)/i;
const WLAN_NAME = /wi-?fi|wlan|wireless|drahtlos|^wl/i;
const RANK = { hotspot: 0, wlan: 1, kabel: 2, virtuell: 3 };

/**
 * Eigene private IPv4-Adressen, die wahrscheinlichste zuerst. Ein eingeschalteter Hotspot ist fürs Tablet gedacht,
 * sonst zählt das WLAN vor dem Kabel; innerhalb einer Art gewinnt `preferred` (der Weg ins Internet).
 * @param {{name:string, virtual:boolean, media:string}[]} adapters  was Windows über die Adapter weiß
 * @returns {{address:string, netmask:string, name:string, kind:'hotspot'|'wlan'|'kabel'|'virtuell'}[]}
 */
export function lanAddresses(ifs = networkInterfaces(), preferred = null, adapters = []) {
  const out = [];
  for (const [name, list] of Object.entries(ifs)) {
    const known = adapters.find((a) => a.name === name);
    for (const i of list || []) {
      if ((i.family !== 'IPv4' && i.family !== 4) || i.internal || !isPrivateAddress(i.address)) continue;
      const kind = i.address === HOTSPOT ? 'hotspot'
        : known?.virtual || VIRTUAL_NAME.test(name) || VIRTUAL_MAC.test(i.mac || '') || i.address.startsWith('169.254.') ? 'virtuell'
          : /802\.11|wireless/i.test(known?.media || '') || WLAN_NAME.test(name) ? 'wlan' : 'kabel';
      out.push({ address: i.address, netmask: i.netmask || '255.255.255.0', name, kind });
    }
  }
  const rank = (a) => RANK[a.kind] * 2 + (a.address === preferred ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b));
}

const bits = (ip) => ip.split('.').reduce((n, x) => ((n << 8) | +x) >>> 0, 0);
export const sameNet = (a, b, netmask = '255.255.255.0') => ((bits(a) & bits(netmask)) >>> 0) === ((bits(b) & bits(netmask)) >>> 0);

// ---------------------------------------------------------------- Windows

/** Nur lesende Abfragen; exportiert für die Prüfung in Tests. */
export const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$p = 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\SharedAccess\\Parameters\\FirewallPolicy'
$rules = @((Get-ItemProperty "$p\\FirewallRules").PSObject.Properties | Where-Object { "$($_.Value)" -like '*|Dir=In|*' } | ForEach-Object { "$($_.Value)" })
$on = @{}
foreach ($k in 'Domain', 'Private', 'Public') {
  $key = if ($k -eq 'Private') { 'StandardProfile' } else { "$($k)Profile" }
  $on[$k] = (Get-ItemProperty "$p\\$key").EnableFirewall -ne 0
}
$adapters = @(Get-NetAdapter | ForEach-Object { @{ name = "$($_.Name)"; virtual = [bool]$_.Virtual; media = "$($_.PhysicalMediaType)" } })
$nets = @(Get-NetConnectionProfile | ForEach-Object { @{ adapter = "$($_.InterfaceAlias)"; name = "$($_.Name)"; category = "$($_.NetworkCategory)" } })
@{ rules = $rules; on = $on; adapters = $adapters; nets = $nets } | ConvertTo-Json -Compress -Depth 4
`;

/** @returns {Promise<{rules:string[], on:object, adapters:object[], nets:object[]}|null>} null: kein Windows oder nicht lesbar */
export function readWindows() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')];
  return new Promise((done) => {
    execFile('powershell.exe', args, { windowsHide: true, timeout: 20e3, maxBuffer: 20e6, encoding: 'utf8' }, (err, out) => {
      try { done(cleanWindows(JSON.parse(out.slice(out.indexOf('{'))))); } catch { console.warn('Netzprüfung: PowerShell lieferte nichts Lesbares.', err?.message || ''); done(null); }
    });
  });
}

/** ConvertTo-Json macht aus einer Liste mit einem Eintrag je nach Version den Eintrag selbst. */
export function cleanWindows(v) {
  const list = (x) => (Array.isArray(x) ? x : x ? [x] : []);
  return { rules: list(v.rules).map(String), on: v.on || {}, adapters: list(v.adapters), nets: list(v.nets) };
}

const field = (rule, name) => [...rule.matchAll(new RegExp(`\\|${name}=([^|]*)`, 'gi'))].map((m) => m[1]);
const portIn = (spec, port) => spec.some((s) => { const [a, b = a] = s.split('-').map(Number); return port >= a && port <= b; });
/** Ausdrücke, die eine Regel auf Dienste, Store-Apps, Nutzer oder Absender einschränken: solche Regeln gelten für uns nicht sicher. */
const NARROW = /\|(Svc|AppPkgId|LUOwn|LUAuth|RUAuth|RMauth|IF|IFType|RPort|RPort2_10|RA4|Security\w*)=/i;

/**
 * Darf Node.js in Netzen dieser Art Verbindungen annehmen? Sperren gehen in Windows vor Freigaben.
 * @param {{exe:string, port:number, profile:'Private'|'Public'|'Domain'}} me
 * @returns {'offen'|'gesperrt'|'fehlt'|null}  gesperrt: eigene Sperrregel; fehlt: keine Freigabe; null: Regeln nicht lesbar
 */
export function firewallVerdict(win, { exe, port, profile }, env = process.env) {
  if (win.on[profile] === false) return 'offen';
  if (!win.rules.length) return null; // Windows bringt Hunderte mit
  const vars = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
  const path = (s) => s.replace(/%([^%]+)%/g, (all, n) => vars[n.toLowerCase()] ?? all).replaceAll('/', '\\').toLowerCase();
  let open = false;
  for (const r of win.rules) {
    if (!/\|Active=TRUE\|/i.test(r) || !/\|Dir=In\|/i.test(r)) continue;
    const profiles = field(r, 'Profile'), proto = field(r, 'Protocol')[0], app = field(r, 'App')[0], ports = [...field(r, 'LPort'), ...field(r, 'LPort2_10')];
    if (profiles.length && !profiles.some((p) => p.toLowerCase() === profile.toLowerCase())) continue;
    if (proto && proto !== '6' && proto !== '256') continue;
    if (app ? path(app) !== path(exe) : !ports.length) continue;
    if (ports.length && !portIn(ports, port)) continue;
    const block = /\|Action=Block\|/i.test(r);
    // Nur fürs eigene Subnetz freigegeben genügt: von dort kommt das Tablet
    if (NARROW.test(r.replace(/\|RA4=LocalSubnet\b/gi, ''))) continue;
    if (block) return 'gesperrt';
    if (/\|Action=Allow\|/i.test(r)) open = true;
  }
  return open ? 'offen' : 'fehlt';
}

/** Name und Art des Netzes an diesem Adapter. Nicht erkannte Netze (auch der eigene Hotspot) gelten in Windows als öffentlich. */
export function netOf(win, adapter) {
  const n = win.nets.find((x) => x.adapter === adapter);
  return { net: n?.name || '', profile: /^private$/i.test(n?.category) ? 'Private' : /^domain/i.test(n?.category) ? 'Domain' : 'Public' };
}

/** Antwortet das Gerät? null, wenn es sich nicht feststellen lässt. „TTL=“ steht in jeder Sprache nur bei echten Antworten. */
export function deviceAnswers(ip) {
  const args = process.platform === 'win32' ? ['-n', '3', '-w', '1000', ip] : ['-c', '3', ip];
  return new Promise((done) => {
    execFile('ping', args, { windowsHide: true, timeout: 6000, encoding: 'utf8' }, (err, out) => done(/ttl=\d/i.test(out || '') ? true : err?.code === 'ENOENT' ? null : false));
  });
}
