import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
const base = realpathSync.native(tmpdir());
const list = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Shell.Application).Windows() | % { \"$($_.LocationURL)\"; $_.Document.SelectedItems() | % { \"   GEWAEHLT $($_.Path)\" } }";
const close = "(New-Object -ComObject Shell.Application).Windows() | % { $_.Quit() }";
const ps = (c) => execFileSync('powershell.exe', ['-NoProfile', '-Command', c], { encoding: 'utf8' });
let n = 0;
const home = realpathSync.native(process.env.USERPROFILE);
const cases = [];
for (let i = 1; i <= 6; i++) cases.push(
  ['Dokumente', join(home, 'Documents', 'Leggio'), `Übungen ${i}`, 'Für Elise, leicht & schön.pdf'],
  ['Temp', join(base, 'diag'), `t${i}`, 'Elise.pdf'],
  ['Windows', 'C:\\Windows', '', 'notepad.exe', 'given']);
for (const [title, root, dir, name, how] of cases) {
  const d = join(root, dir); const file = join(d, name);
  if (!how?.startsWith('given')) { mkdirSync(d, { recursive: true }); writeFileSync(file, 'x'); writeFileSync(join(d, 'Andere.pdf'), 'x'); }
  const args = how?.endsWith('bare') ? [`/select,${file}`] : [`/select,"${file}"`];
  spawn('explorer.exe', args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  await sleep(6000);
  console.log(`== ${title}: ${args.join(' ')}\n${ps(list)}`);
  try { ps(close); } catch { }
  await sleep(1500);
}
