/**
 * Leggio – wo liegen lokale Einstellungen (API-Schlüssel, Audiveris-Pfad)?
 *
 * Absichtlich AUSSERHALB des Programmordners, damit der statische Server sie nie ausliefern kann:
 *   Windows: %APPDATA%\Leggio\config.json
 *   macOS:   ~/Library/Application Support/Leggio/config.json
 *   Linux:   $XDG_CONFIG_HOME/leggio/config.json (Standard ~/.config/leggio)
 * Überschreibbar mit LEGGIO_CONFIG_DIR (Tests).
 */

import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function configDir(env = process.env, platform = process.platform) {
  if (env.LEGGIO_CONFIG_DIR) return env.LEGGIO_CONFIG_DIR;
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Leggio');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Leggio');
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'leggio');
}

/** Liest die Einstellungen; übernimmt einmalig eine alte <programm>/.leggio/config.json und löscht sie dort. */
export async function loadConfig(dir, legacyRoot) {
  const file = join(dir, 'config.json');
  try { return parseObj(await readFile(file, 'utf8')); } catch { /* noch keine */ }
  if (legacyRoot) {
    const legacy = join(legacyRoot, '.leggio', 'config.json');
    try {
      const cfg = parseObj(await readFile(legacy, 'utf8'));
      await saveConfig(dir, cfg);
      await rm(join(legacyRoot, '.leggio'), { recursive: true, force: true });
      return cfg;
    } catch { /* keine alte Datei */ }
  }
  return {};
}

export async function saveConfig(dir, cfg) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'config.json');
  const tmp = file + '.tmp';
  await writeFile(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, file);
}

function parseObj(text) {
  const v = JSON.parse(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('kein Objekt');
  return v;
}
