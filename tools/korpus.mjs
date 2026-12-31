#!/usr/bin/env node
/**
 * Leggio – Eval-Korpus für Benchmark und Hill-Climb laden, rendern und in Train/Holdout aufteilen.
 *
 *   npm run korpus                          (= node tools/korpus.mjs; Standardquellen, je 40 Stücke)
 *   node tools/korpus.mjs --liste           Quellen mit Lizenz und Werkzeugbedarf anzeigen
 *   node tools/korpus.mjs --quellen olimpic-scanned,openscore-lieder --max 20 --render sauber,mittel
 *
 * Ergebnis (Standard .leggio/korpus/, liegt nicht im Repository):
 *   train/stuecke/<slug>.pdf|.musicxml|.json     fertige Benchmark-Ordner:
 *   holdout/stuecke/<slug>.pdf|.musicxml|.json   node tools/benchmark.mjs .leggio/korpus/train
 *   manifest.json                                alle Einträge (Split, Herkunft, Lizenz, Reihenfolge)
 *   HERKUNFT.md                                  Herkunfts- und Lizenzliste zum Nachlesen
 * Downloads bleiben in .leggio/korpus-cache/<quelle>/ (zweiter Lauf ohne Netz).
 *
 * Ein Stück = eine Variante eines Ursprungsstücks („basis“): der Original-Scan bzw. -Druck aus der
 * Quelle und, wenn Verovio installiert ist, gerenderte Fassungen (sauber und mit Scan-Störungen,
 * tools/korpus/render.mjs). Gerenderte Fassungen entstehen nur, wenn die Treue-Prüfung zeigt, dass
 * Verovio die Referenz wirklich zeichnet.
 *
 * Split: Alle Varianten eines Werks („werk“, sonst „basis“) liegen immer im selben Split. Holdout ist
 * ein Werk, wenn es in tools/korpus/holdout.txt steht oder sein Hash (SHA-256 über SALZ + Werk) unter
 * HOLDOUT_ANTEIL liegt. Die Hash-Regel hängt nur vom Werk selbst ab – der Holdout verschiebt sich
 * also nicht, wenn der Korpus wächst; holdout.txt hält die Zuordnung zusätzlich fest
 * (--holdout-festschreiben ergänzt neue Holdout-Werke dort).
 *
 * Lizenzen: Quellen mit standard:false (nicht kommerziell oder ohne Lizenz) laufen nur, wenn man sie
 * ausdrücklich mit --quellen nennt; sie sind im Manifest als nurLokal markiert. Keine Korpusdaten ins
 * Repository legen – der Ordner .leggio/ steht in .gitignore.
 *
 * Optionen:
 *   --ziel <ordner>        Standard .leggio/korpus
 *   --cache <ordner>       Standard .leggio/korpus-cache
 *   --quellen a,b|alle     Standard: alle Quellen mit klarer, freier Lizenz (standard:true)
 *   --max 40|alle          höchstens so viele Ursprungsstücke je Quelle
 *   --max-seiten 4         längere Stücke überspringen (Quelle; Verovio-Satz bis 1,5 × so viele Seiten)
 *   --render sauber,mittel Render-Profile (sauber, leicht, mittel, stark) oder „aus“
 *   --neu                  train/, holdout/ und manifest.json vorher leeren
 *   --holdout-festschreiben  neue Holdout-Werke in tools/korpus/holdout.txt eintragen
 */

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, safeTarget } from './pruefstand.mjs';
import { parseXML, parseMusicXML } from '../src/score/musicxml.js';
import { serializeXML } from '../src/omr/edit.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Bekannte Quellen (tools/korpus/quellen/<id>.mjs), in dieser Reihenfolge. */
export const QUELLEN = ['olimpic-scanned', 'openscore-lieder', 'craigsapp-klavier'];
export const HOLDOUT_ANTEIL = 0.2;
export const SALZ = 'leggio-korpus-1';
export const HOLDOUT_DATEI = join(ROOT, 'tools', 'korpus', 'holdout.txt');
export const RENDER_PROFILE = ['sauber', 'leicht', 'mittel', 'stark'];
const STANDARD_MAX = 40;
const STANDARD_RENDER = ['sauber', 'mittel'];
const STANDARD_MAX_SEITEN = 4;

// ---------------------------------------------------------------------------------------------
// Split und Reihenfolge

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Gleichverteilter Wert in [0, 1) aus SALZ + Werk. */
export function hashAnteil(werk, salz = SALZ) {
  return parseInt(sha(`${salz}|${werk}`).slice(0, 8), 16) / 2 ** 32;
}

/** Stabile Reihenfolge je Ursprungsstück (alle Varianten gleich): --max-stuecke N nimmt immer dieselben. */
export function reihenfolge(basis) {
  return parseInt(sha(`reihenfolge|${basis}`).slice(0, 8), 16);
}

/** @returns {'train'|'holdout'} */
export function splitFuer(werk, holdoutListe = new Set(), anteil = HOLDOUT_ANTEIL) {
  return holdoutListe.has(werk) || hashAnteil(werk) < anteil ? 'holdout' : 'train';
}

/** holdout.txt lesen: ein Werk je Zeile, „#“ leitet Kommentare ein. */
export function parseHoldout(text) {
  const out = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const w = line.replace(/#.*$/, '').trim();
    if (w) out.add(w);
  }
  return out;
}

export async function ladeHoldout(file = HOLDOUT_DATEI) {
  try { return parseHoldout(await readFile(file, 'utf8')); } catch { return new Set(); }
}

// ---------------------------------------------------------------------------------------------
// Referenz und Slugs

/**
 * Referenz bereinigen: Noten, die nicht als gespielte Note im Bild stehen, werden zu unsichtbaren
 * Pausen (Stichnoten <cue/> und unsichtbare Noten print-object="no"; als Akkordton ganz entfernt).
 * Der Benchmark vergleicht sonst Noten, die keine Erkennung lesen soll. Takte und Dauern bleiben.
 * @returns {{xml:string, cue:number, unsichtbar:number}}
 */
export function bereinigeReferenz(xml) {
  if (!/<cue\b|print-object\s*=\s*["']no["']/.test(xml)) return { xml, cue: 0, unsichtbar: 0 };
  const doc = parseXML(xml);
  let cue = 0, unsichtbar = 0;
  const walk = (n) => {
    for (let i = n.children.length - 1; i >= 0; i--) {
      const c = n.children[i];
      if (c.name !== 'note') { walk(c); continue; }
      const istCue = c.children.some((k) => k.name === 'cue');
      const istUnsichtbar = c.attrs['print-object'] === 'no' && c.children.some((k) => k.name === 'pitch' || k.name === 'unpitched');
      if (!istCue && !istUnsichtbar) continue;
      if (c.children.some((k) => k.name === 'grace')) { n.children.splice(i, 1); }
      else if (c.children.some((k) => k.name === 'chord')) { n.children.splice(i, 1); }
      else {
        // zur unsichtbaren Pause: Tonhöhe → <rest/>, Bindungen/Notationen weg, Dauer bleibt
        const keep = new Set(['duration', 'voice', 'type', 'dot', 'time-modification', 'staff']);
        c.children = [{ name: 'rest', attrs: {}, children: [], text: '' }, ...c.children.filter((k) => keep.has(k.name))];
        c.attrs = { ...c.attrs, 'print-object': 'no' };
      }
      if (istCue) cue++; else unsichtbar++;
    }
  };
  walk(doc);
  const root = doc.children.find((c) => c.name === 'score-partwise' || c.name === 'score-timewise');
  return { xml: serializeXML(root || doc), cue, unsichtbar };
}

/** Slug-Teil aus beliebigem Text: klein, ASCII, Bindestriche. */
export function slugTeil(s, max = 80) {
  return String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
}

export function slugFuer(basis, variante) {
  const s = `${slugTeil(basis, 90)}-${slugTeil(variante, 30)}`;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(s)) throw new Error(`kein gültiger Slug aus ${JSON.stringify([basis, variante])}`);
  return s;
}

function kategorieFuer(quelle, variante, profil) {
  if (profil) return profil === 'sauber' ? 'Render (Verovio)' : `Render gestört (Verovio, ${profil})`;
  const kurz = quelle.kurz || quelle.titel;
  return `${quelle.stil === 'scan' ? 'Scan' : 'Druck'} (${kurz})`;
}

// ---------------------------------------------------------------------------------------------
// PDF aus Bildern (falls eine Quelle nur Bilder liefert)

export async function bilderZuPdf(bilder, titel = '') {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  if (titel) doc.setTitle(titel);
  const A4_BREITE = 595.28, A4_HOEHE = 841.89, RAND = 36;
  for (const b of bilder) {
    const img = b.typ === 'jpg' || b.typ === 'jpeg' ? await doc.embedJpg(b.bytes) : await doc.embedPng(b.bytes);
    const s = Math.min((A4_BREITE - 2 * RAND) / img.width, (A4_HOEHE - 2 * RAND) / img.height);
    const page = doc.addPage([A4_BREITE, A4_HOEHE]);
    page.drawImage(img, { x: RAND, y: A4_HOEHE - RAND - img.height * s, width: img.width * s, height: img.height * s });
  }
  return doc.save();
}

// ---------------------------------------------------------------------------------------------
// Quellen

export async function ladeQuelle(id) {
  if (!QUELLEN.includes(id)) throw new Error(`Unbekannte Quelle „${id}“. Bekannt: ${QUELLEN.join(', ')}`);
  const mod = await import(`./korpus/quellen/${id}.mjs`);
  if (!mod.quelle || typeof mod.holen !== 'function') throw new Error(`Quelle ${id}: Export quelle/holen fehlt`);
  return mod;
}

/** Quellen aus --quellen auswählen: Standard = alle mit standard:true; „alle“ = alle. */
export async function waehleQuellen(spec, laden = ladeQuelle) {
  const ids = spec === undefined || spec === true || spec === '' ? null
    : String(spec).trim() === 'alle' ? QUELLEN.slice()
      : String(spec).split(',').map((s) => s.trim()).filter(Boolean);
  const mods = [];
  for (const id of ids || QUELLEN) {
    const mod = await laden(id);
    if (!ids && !mod.quelle.standard) continue;
    mods.push(mod);
  }
  return mods;
}

// ---------------------------------------------------------------------------------------------
// Manifest und Herkunftsliste

async function ladeManifest(file) {
  try {
    const m = JSON.parse(await readFile(file, 'utf8'));
    if (m && Array.isArray(m.eintraege)) return m;
  } catch { /* neu */ }
  return { version: 1, eintraege: [] };
}

export function herkunftMarkdown(manifest) {
  const rows = manifest.eintraege.slice().sort((a, b) => a.quelle.localeCompare(b.quelle) || a.slug.localeCompare(b.slug));
  const quellen = new Map();
  for (const e of rows) {
    const q = quellen.get(e.quelle) || { n: 0, train: 0, holdout: 0, basis: new Set(), info: manifest.quellen?.[e.quelle] || {} };
    q.n++; q[e.split]++; q.basis.add(e.basis);
    quellen.set(e.quelle, q);
  }
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = [
    '# Herkunft und Lizenzen des Leggio-Eval-Korpus',
    '',
    `Erzeugt ${manifest.erzeugt || ''} mit tools/korpus.mjs. Holdout: ${Math.round((manifest.holdoutAnteil ?? HOLDOUT_ANTEIL) * 100)} % der Werke`
      + ` (Hash mit Salz „${manifest.salz || SALZ}“ oder Eintrag in tools/korpus/holdout.txt).`,
    '',
    'Diese Daten sind Testdaten und gehören nicht ins Repository. Einträge mit „nur lokal“ stehen unter einer',
    'nicht-kommerziellen Lizenz oder ohne Lizenz: nicht weitergeben.',
    '',
    '## Quellen',
    '',
    '| Quelle | Lizenz | nur lokal | Werke | Stücke (train / holdout) | Lizenz geprüft |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...quellen].map(([id, q]) => `| [${esc(q.info.titel || id)}](${q.info.url || ''}) | [${esc(q.info.lizenz)}](${q.info.lizenzUrl || ''}) | ${q.info.nurLokal ? 'ja' : 'nein'} | ${q.basis.size} | ${q.n} (${q.train} / ${q.holdout}) | ${esc(q.info.lizenzGeprueft)} |`),
    '',
    'Gerenderte Varianten (verovio-…) sind aus der Referenz derselben Quelle gesetzt und stehen unter deren Lizenz;',
    'Verovio selbst ist LGPL-3.0 und fügt den Bildern keine Rechte hinzu.',
    '',
    '## Stücke',
    '',
    '| Slug | Split | Quelle | Variante | Titel | Komponist | Lizenz | Link |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((e) => `| ${e.slug} | ${e.split} | ${e.quelle} | ${e.variante} | ${esc(e.titel)} | ${esc(e.komponist)} | ${esc(e.lizenz)} | ${e.url || ''}${e.imslp ? ` · [Scan](${e.imslp})` : ''} |`),
    '',
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Hauptlauf

/**
 * @param {object} o
 * @param {string} o.ziel  Korpus-Ordner
 * @param {string} o.cache Download-Cache
 * @param {object[]} o.quellen Quellen-Module ({quelle, holen})
 * @param {number} [o.max] Ursprungsstücke je Quelle
 * @param {number} [o.maxSeiten]
 * @param {string[]} [o.render] Render-Profile
 * @param {boolean} [o.neu]
 * @param {Set<string>} [o.holdout]
 * @param {{log?:Function, fetch?:Function, renderer?:object|null, now?:Date}} [deps]
 */
export async function baueKorpus(o, deps = {}) {
  const log = deps.log || ((s) => console.log(s));
  const { ziel, cache } = o;
  const max = o.max ?? STANDARD_MAX;
  const maxSeiten = o.maxSeiten ?? STANDARD_MAX_SEITEN;
  const profile = o.render ?? STANDARD_RENDER;
  const holdout = o.holdout ?? new Set();
  for (const p of profile) if (!RENDER_PROFILE.includes(p)) throw new Error(`Unbekanntes Render-Profil „${p}“. Bekannt: ${RENDER_PROFILE.join(', ')}`);

  if (o.neu) {
    for (const d of ['train', 'holdout']) await rm(join(ziel, d), { recursive: true, force: true });
    await rm(join(ziel, 'manifest.json'), { force: true });
  }
  for (const d of ['train', 'holdout']) await mkdir(join(ziel, d, 'stuecke'), { recursive: true });
  const manifestFile = join(ziel, 'manifest.json');
  const manifest = await ladeManifest(manifestFile);
  const bySlug = new Map(manifest.eintraege.map((e) => [e.slug, e]));
  manifest.quellen ||= {};

  // Renderer (Verovio) nur laden, wenn Profile gewünscht sind
  let renderer = deps.renderer !== undefined ? deps.renderer : null;
  if (profile.length && deps.renderer === undefined) {
    try {
      const mod = await import('./korpus/render.mjs');
      const av = await mod.renderAvailable();
      if (av.verovio && av.raster && av.pdf) renderer = mod;
      else log(`Hinweis: gerenderte Varianten übersprungen (${av.grund || 'Verovio/Canvas/pdf-lib fehlt – npm install'}).`);
    } catch (e) { log(`Hinweis: gerenderte Varianten übersprungen (${e.message}).`); }
  }
  let stoerung = null;
  if (renderer) stoerung = renderer.hashSeed ? renderer : await import('./korpus/stoerung.mjs');

  const stat = { stuecke: 0, basis: 0, render: 0, renderAus: 0, fehler: 0, neueHoldout: new Set() };
  const tmp = await mkdtemp(join(tmpdir(), 'leggio-korpus-'));

  async function schreibe(eintrag, pdf, xml) {
    const sdir = join(ziel, eintrag.split, 'stuecke');
    const other = join(ziel, eintrag.split === 'train' ? 'holdout' : 'train', 'stuecke');
    for (const ext of ['.pdf', '.musicxml', '.json']) await rm(safeTarget(other, eintrag.slug, ext), { force: true });
    await writeFile(safeTarget(sdir, eintrag.slug, '.pdf'), pdf);
    await writeFile(safeTarget(sdir, eintrag.slug, '.musicxml'), xml);
    const meta = {
      kategorie: eintrag.kategorie, stil: eintrag.stil,
      notiz: [eintrag.titel, eintrag.komponist].filter(Boolean).join(' – '),
      split: eintrag.split, basis: eintrag.basis, werk: eintrag.werk, variante: eintrag.variante, reihenfolge: eintrag.reihenfolge,
      herkunft: { quelle: eintrag.quelle, url: eintrag.url, lizenz: eintrag.lizenz, lizenzUrl: eintrag.lizenzUrl, nurLokal: eintrag.nurLokal, ...(eintrag.imslp ? { imslp: eintrag.imslp } : {}) },
      ...(eintrag.render ? { render: eintrag.render } : {}),
    };
    if (eintrag.merkmale) meta.merkmale = eintrag.merkmale;
    await writeFile(safeTarget(sdir, eintrag.slug, '.json'), JSON.stringify(meta, null, 2) + '\n');
    bySlug.set(eintrag.slug, eintrag);
    stat.stuecke++;
  }

  try {
    for (const mod of o.quellen) {
      const q = mod.quelle;
      const nurLokal = !q.standard;
      manifest.quellen[q.id] = { titel: q.titel, url: q.url, lizenz: q.lizenz, lizenzUrl: q.lizenzUrl, lizenzGeprueft: q.lizenzGeprueft, nurLokal, stil: q.stil };
      log(`\n■ Quelle ${q.id} – ${q.titel} (${q.lizenz}${nurLokal ? ', nur lokal' : ''})`);
      const ctx = { cache: join(cache, q.id), tmp, fetch: deps.fetch || globalThis.fetch, log: (s) => log(`  ${s}`), max, maxSeiten };
      await mkdir(ctx.cache, { recursive: true });
      let n = 0;
      try {
        for await (const e of mod.holen(ctx)) {
          n++;
          try {
            await verarbeite(e, q, nurLokal);
          } catch (err) {
            stat.fehler++;
            log(`  ✗ ${e?.basis || '?'}: ${err.message}`);
          }
        }
      } catch (err) {
        stat.fehler++;
        log(`  ✗ Quelle ${q.id} abgebrochen: ${err.message}`);
      }
      log(`  ${n} Ursprungsstück(e) aus ${q.id}`);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  async function verarbeite(e, q, nurLokal) {
    if (!e || typeof e.basis !== 'string' || typeof e.musicxml !== 'string') throw new Error('Eintrag ohne basis/musicxml');
    const basis = slugTeil(e.basis, 90);
    const werk = e.werk ? String(e.werk) : basis;
    const split = splitFuer(werk, holdout);
    if (split === 'holdout' && !holdout.has(werk)) stat.neueHoldout.add(werk);
    const ref = bereinigeReferenz(e.musicxml);
    let takte = 0;
    try { takte = parseMusicXML(ref.xml).measures.length; } catch (err) { throw new Error(`Referenz nicht lesbar: ${err.message}`); }
    if (!takte) throw new Error('Referenz ohne Takte');
    stat.basis++;
    const gemeinsam = {
      basis, werk, split, reihenfolge: reihenfolge(basis), quelle: q.id, lizenz: q.lizenz, lizenzUrl: q.lizenzUrl, nurLokal,
      titel: e.titel || '', komponist: e.komponist || '', url: e.url || q.url, imslp: e.imslp, takte,
      ...(ref.cue || ref.unsichtbar ? { bereinigt: { cue: ref.cue, unsichtbar: ref.unsichtbar } } : {}),
    };
    if (Array.isArray(e.merkmale)) gemeinsam.merkmale = e.merkmale;
    const zeile = [];
    // 1. Original aus der Quelle
    let pdf = e.pdf || null;
    if (!pdf && Array.isArray(e.bilder) && e.bilder.length) pdf = await bilderZuPdf(e.bilder, e.titel);
    if (pdf) {
      const variante = e.variante || (q.stil === 'scan' ? 'original-scan' : 'original-druck');
      await schreibe({ ...gemeinsam, slug: slugFuer(basis, variante), variante, kategorie: kategorieFuer(q, variante), stil: q.stil, seiten: e.seiten }, pdf, ref.xml);
      zeile.push(variante);
    }
    // 2. Gerenderte Varianten (nur bei bestandener Treue-Prüfung)
    if (renderer && profile.length) {
      const layoutSeed = 1 + (stoerung.hashSeed(basis, 'layout') % 12);
      let fid;
      try { fid = await renderer.checkFidelity(ref.xml, { seed: layoutSeed }); } catch (err) { fid = { ok: false, grund: err.message }; }
      if (!fid.ok) {
        stat.renderAus++;
        zeile.push(`Render übersprungen: ${fid.grund}`);
      } else {
        const r = await renderer.renderMusicXml(ref.xml, { seed: layoutSeed, titel: e.titel || basis });
        const maxRender = Math.ceil(maxSeiten * 1.5); // Verovio setzt großzügiger als die Vorlage
        if (r.pages > maxRender) {
          stat.renderAus++;
          zeile.push(`Render übersprungen: ${r.pages} Seiten > ${maxRender}`);
        } else {
          for (const profil of profile) {
            const seed = stoerung.hashSeed(basis, profil);
            const out = profil === 'sauber' ? r : await renderer.degrade({ svgs: r.svgs }, profil, { seed, titel: e.titel || basis });
            const variante = profil === 'sauber' ? 'verovio-druck' : `verovio-${profil}`;
            await schreibe({
              ...gemeinsam, slug: slugFuer(basis, variante), variante, kategorie: kategorieFuer(q, variante, profil),
              stil: profil === 'sauber' ? 'engraved' : 'scan', seiten: r.pages,
              render: { engine: 'verovio', version: r.version, layoutSeed, profil, stoerSeed: profil === 'sauber' ? null : seed, treueF1: Math.round(fid.f1 * 10000) / 10000 },
            }, out.pdf, ref.xml);
            stat.render++;
            zeile.push(variante);
          }
        }
      }
    }
    log(`  ${split === 'holdout' ? '◆' : '·'} ${basis} [${split}] ${zeile.join(', ') || 'nichts geschrieben (weder PDF noch Render)'}`);
  }

  manifest.version = 1;
  manifest.erzeugt = (deps.now || new Date()).toISOString();
  manifest.salz = SALZ;
  manifest.holdoutAnteil = HOLDOUT_ANTEIL;
  manifest.eintraege = [...bySlug.values()].sort((a, b) => a.reihenfolge - b.reihenfolge || a.slug.localeCompare(b.slug));
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(join(ziel, 'HERKUNFT.md'), herkunftMarkdown(manifest));
  const zaehl = (s) => manifest.eintraege.filter((e) => e.split === s).length;
  log(`\nFertig: ${stat.stuecke} Stück(e) aus ${stat.basis} Ursprungsstück(en) geschrieben (${stat.render} gerendert, ${stat.renderAus}× Render übersprungen, ${stat.fehler} Fehler).`);
  log(`Korpus gesamt: ${zaehl('train')} train, ${zaehl('holdout')} holdout → ${ziel}`);
  return { manifest, stat };
}

/** Neue Holdout-Werke an holdout.txt anhängen (sortiert, ohne Doppelte). */
export async function holdoutFestschreiben(werke, file = HOLDOUT_DATEI) {
  let text = '';
  try { text = await readFile(file, 'utf8'); } catch { /* neu */ }
  const alt = parseHoldout(text);
  const neu = [...werke].filter((w) => !alt.has(w)).sort();
  if (!neu.length) return 0;
  if (text && !text.endsWith('\n')) text += '\n';
  await writeFile(file, text + neu.join('\n') + '\n');
  return neu.length;
}

// ---------------------------------------------------------------------------------------------
// Kommandozeile

async function main() {
  const { opts } = parseArgs(process.argv.slice(2));
  if (opts.liste) {
    for (const id of QUELLEN) {
      const { quelle: q } = await ladeQuelle(id);
      console.log(`${q.id}${q.standard ? '' : ' (nur auf Nennung, nur lokal)'}\n  ${q.titel} – ${q.lizenz} ${q.lizenzUrl}\n  ${q.hinweis}\n`);
    }
    return;
  }
  const ziel = resolve(opts.ziel ? String(opts.ziel) : join(ROOT, '.leggio', 'korpus'));
  const cache = resolve(opts.cache ? String(opts.cache) : join(ROOT, '.leggio', 'korpus-cache'));
  const max = opts.max === 'alle' ? Infinity : opts.max !== undefined ? Number(opts.max) : STANDARD_MAX;
  if (!(max >= 0)) throw new Error('--max braucht eine Zahl ≥ 0 oder „alle“');
  const maxSeiten = opts['max-seiten'] !== undefined ? Number(opts['max-seiten']) : STANDARD_MAX_SEITEN;
  if (!(maxSeiten >= 1)) throw new Error('--max-seiten braucht eine Zahl ≥ 1');
  const render = opts.render === undefined ? STANDARD_RENDER
    : ['aus', 'false', 'nein'].includes(String(opts.render)) ? [] : String(opts.render).split(',').map((s) => s.trim()).filter(Boolean);
  const quellen = await waehleQuellen(opts.quellen);
  if (!quellen.length) throw new Error('Keine Quelle ausgewählt (--liste zeigt die Quellen)');
  const holdout = await ladeHoldout();
  const { stat } = await baueKorpus({ ziel, cache, quellen, max, maxSeiten, render, neu: !!opts.neu, holdout });
  if (stat.neueHoldout.size) {
    if (opts['holdout-festschreiben']) {
      const n = await holdoutFestschreiben(stat.neueHoldout);
      console.log(`${n} neue(s) Holdout-Werk(e) in tools/korpus/holdout.txt eingetragen.`);
    } else {
      console.log(`${stat.neueHoldout.size} Holdout-Werk(e) stehen noch nicht in tools/korpus/holdout.txt (Zuordnung per Hash, also stabil; festschreiben mit --holdout-festschreiben).`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`Fehler: ${e.message}`); process.exit(1); });
}
