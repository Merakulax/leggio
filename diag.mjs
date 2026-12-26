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
for (const [title, dir, name, how] of [
  ['schlicht', 'a1', 'Elise.pdf'], ['schlicht nochmal', 'a2', 'Elise.pdf'], ['komma', 'a3', 'Elise, leicht.pdf'], ['und', 'a4', 'Elise & schön.pdf'], ['umlaut', 'a5', 'Für Elise.pdf'], ['leer', 'a6 b', 'Elise.pdf'],
  ['komma, ganzes Argument in Anf.', 'a7', 'Elise, leicht.pdf', 'whole'], ['leer, ganzes Argument', 'a8 b', 'Elise.pdf', 'whole'], ['getrennt', 'a9', 'Elise, leicht.pdf', 'apart'],
]) {
  const d = join(base, 'diag', dir); mkdirSync(d, { recursive: true }); const file = join(d, name); writeFileSync(file, 'x'); writeFileSync(join(d, 'Andere.pdf'), 'x');
  const args = how === 'whole' ? [`"/select,${file}"`] : how === 'apart' ? ['/select,', `"${file}"`] : [`/select,"${file}"`];
  spawn('explorer.exe', args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  await sleep(6000);
  console.log(`== ${title}: ${args.join(' ')}\n${ps(list)}`);
  try { ps(close); } catch { }
  await sleep(1500);
}
