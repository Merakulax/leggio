// Welche Adresse fürs Tablet, was sagt die Windows-Firewall, und was steht dann im Panel?
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanWindows, firewallVerdict, isPrivateAddress, lanAddresses, netOf, sameNet } from '../tools/netz.mjs';
import { addressHint, addressLabel, choices, firewallText, knockText, reachText } from '../src/remote/netzhilfe.js';

const v4 = (address, o = {}) => [{ family: 'IPv4', address, internal: false, netmask: '255.255.255.0', mac: '3c:21:9c:00:00:01', ...o }];
const kinds = (list) => list.map((a) => `${a.kind} ${a.address}`);

test('Netzadressen: nur private zählen', () => {
  for (const a of ['192.168.1.5', '10.0.0.1', '172.16.0.1', '172.31.9.9', '127.0.0.1', '::ffff:192.168.0.2']) assert.ok(isPrivateAddress(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '192.169.1.1', '::1', '', undefined, '10.0.0', '192.168.1.999', '192.168.1.5; calc']) assert.ok(!isPrivateAddress(a), String(a));
});

test('Adressen: WLAN vor Kabel, eigener Hotspot ganz vorn, virtuelle hinten', () => {
  const ifs = {
    'vEthernet (WSL)': v4('172.20.0.1'), 'Ethernet 2': v4('192.168.56.1', { mac: '0a:00:27:00:00:0b' }), Ethernet: v4('192.168.2.40'),
    WLAN: v4('192.168.1.23'), lo: v4('127.0.0.1', { internal: true }), WAN: v4('84.1.2.3'), Tot: v4('169.254.7.7'),
  };
  assert.deepEqual(kinds(lanAddresses(ifs, '192.168.2.40')), ['wlan 192.168.1.23', 'kabel 192.168.2.40', 'virtuell 172.20.0.1', 'virtuell 192.168.56.1', 'virtuell 169.254.7.7']);
  const hot = lanAddresses({ ...ifs, 'LAN-Verbindung* 10': v4('192.168.137.1') }, '192.168.1.23', [{ name: 'LAN-Verbindung* 10', virtual: true, media: 'Native 802.11' }]);
  assert.equal(kinds(hot)[0], 'hotspot 192.168.137.1');
  // Umbenannter WLAN-Adapter und VPN, die nur Windows selbst erkennt
  const named = lanAddresses({ Heim: v4('10.0.0.5'), Firma: v4('10.8.0.2') }, '10.8.0.2', [{ name: 'Heim', virtual: false, media: 'Native 802.11' }, { name: 'Firma', virtual: true, media: '' }]);
  assert.deepEqual(kinds(named), ['wlan 10.0.0.5', 'virtuell 10.8.0.2']);
});

test('Gleiches Netz richtet sich nach der Netzmaske', () => {
  assert.ok(sameNet('192.168.178.40', '192.168.178.23'));
  assert.ok(!sameNet('192.168.179.40', '192.168.178.23'));
  assert.ok(sameNet('192.168.179.40', '192.168.178.23', '255.255.252.0'));
  assert.ok(!sameNet('172.16.0.2', '192.168.0.2', '255.0.0.0'));
});

test('Windows-Firewall: Sperre geht vor Freigabe, Art des Netzes und Port zählen', () => {
  const exe = 'C:\\Program Files\\nodejs\\node.exe';
  const rule = (action, profiles, more = `App=${exe}|`) => `v2.32|Action=${action}|Active=TRUE|Dir=In|Protocol=6|${profiles.map((p) => `Profile=${p}|`).join('')}${more}Name=Node.js|`;
  const ask = (rules, profile = 'Private', on = {}) => firewallVerdict(cleanWindows({ rules, on }), { exe, port: 8766, profile }, { ProgramFiles: 'C:\\Program Files' });
  assert.equal(ask([]), null, 'keine einzige Regel: nicht lesbar');
  assert.equal(ask([rule('Allow', [], 'LPort=443|')]), 'fehlt');
  assert.equal(ask([rule('Allow', ['Private'])]), 'offen');
  assert.equal(ask([rule('Allow', ['Private'])], 'Public'), 'fehlt');
  assert.equal(ask([rule('Allow', [])], 'Public'), 'offen', 'ohne Angabe gilt sie überall');
  assert.equal(ask([rule('Allow', ['Private']), rule('Block', ['Private', 'Public'])]), 'gesperrt');
  assert.equal(ask([rule('Block', ['Public']), rule('Allow', ['Private'])]), 'offen');
  assert.equal(ask([rule('Allow', ['Private'], 'App=%programfiles%\\NodeJS\\node.exe|')]), 'offen');
  assert.equal(ask([rule('Allow', ['Private'], 'App=C:\\andere.exe|')]), 'fehlt');
  assert.equal(ask([rule('Allow', ['Private'], 'LPort2_10=8000-9000|')]), 'offen');
  assert.equal(ask([rule('Allow', ['Private'], 'LPort=80|')]), 'fehlt');
  assert.equal(ask([rule('Allow', ['Private'], `App=${exe}|RA4=10.0.0.7|`)]), 'fehlt', 'nur für einen fremden Rechner');
  assert.equal(ask([rule('Allow', ['Private'], `App=${exe}|RA4=LocalSubnet|`)]), 'offen');
  assert.equal(ask([rule('Allow', ['Private']).replace('Active=TRUE', 'Active=FALSE')]), 'fehlt');
  assert.equal(ask([rule('Allow', ['Private']).replace('Protocol=6', 'Protocol=17')]), 'fehlt', 'nur UDP');
  assert.equal(ask([rule('Block', [])], 'Private', { Private: false }), 'offen', 'Firewall ist aus');
});

test('Netztyp: was Windows nicht kennt, gilt als öffentlich', () => {
  const win = cleanWindows({ rules: [], nets: { adapter: 'WLAN', name: 'Repeater', category: 'Private' } });
  assert.deepEqual(netOf(win, 'WLAN'), { net: 'Repeater', profile: 'Private' });
  assert.deepEqual(netOf(win, 'LAN-Verbindung* 10'), { net: '', profile: 'Public' });
});

test('Panel: Auswahl ohne virtuelle Adapter, Erklärung nur wenn nötig', () => {
  const u = (kind, address, o = {}) => ({ kind, address, url: `http://${address}:8766/`, name: kind, net: '', firewall: null, ...o });
  const wlan = u('wlan', '192.168.1.23', { net: 'Zuhause' }), kabel = u('kabel', '192.168.1.40'), wsl = u('virtuell', '172.20.0.1');
  assert.deepEqual(choices([wlan, wsl]), { shown: [wlan], hidden: [wsl] });
  assert.deepEqual(choices([wsl]).shown, [wsl], 'lieber eine virtuelle als keine');
  assert.equal(addressLabel(wlan), 'WLAN „Zuhause“: 192.168.1.23:8766');
  assert.equal(addressHint(choices([wlan, wsl])), '');
  assert.match(addressHint(choices([wlan, kabel])), /im selben Netz/);
  assert.match(addressHint(choices([wlan, u('kabel', '192.168.2.40')])), /verschiedenen Netzen/);
  assert.match(addressHint(choices([u('hotspot', '192.168.137.1'), wlan])), /Hotspot/);
  assert.match(knockText({ knock: '192.168.1.77' }), /192\.168\.1\.77.*erreicht/);

  assert.equal(firewallText(wlan, 'node.exe'), null, 'unbekannt: nichts behaupten');
  assert.equal(firewallText({ ...wlan, firewall: 'offen' }, '').bad, false);
  assert.match(firewallText({ ...wlan, firewall: 'fehlt', profile: 'Public' }, '').text, /„Zuhause“ für öffentlich/);
  assert.match(firewallText({ ...wlan, firewall: 'gesperrt', profile: 'Private' }, '').text, /sperrt Node\.js ausdrücklich/);
  assert.match(firewallText({ ...wlan, firewall: 'fehlt', profile: 'Private' }, 'C:\\node.exe').text, /C:\\node\.exe/);
  assert.match(firewallText(u('hotspot', '192.168.137.1', { firewall: 'fehlt', profile: 'Public' }), '').text, /„Öffentlich“/);

  assert.match(reachText({ ip: '192.168.2.9', via: null, answers: true }, wlan), /anderen Netz/);
  assert.match(reachText({ ip: '192.168.1.9', via: wlan.address, answers: false }, wlan), /AP-Isolation/);
  assert.match(reachText({ ip: '192.168.1.9', via: wlan.address, answers: true }, { ...wlan, firewall: 'gesperrt' }), /Firewall des Laptops/);
});
