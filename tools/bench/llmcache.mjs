/**
 * Leggio-Hill-Climb – Zwischenspeicher für KI-Antworten.
 *
 * Ein Hill-Climb bewertet viele Rezepte, die sich oft nur in einem Schritt unterscheiden. Ohne
 * Zwischenspeicher würde jede Runde alle KI-Anfragen neu bezahlen. Schlüssel ist ein Hash über
 * Modell, Effort, System-Prompt, Inhalt (Bilder als Hash), Schema und max_tokens: Gleiche Anfrage →
 * gleiche Antwort, kostenlos. Wer die Streuung des Modells messen will, setzt `salt` (z. B. die
 * Wiederholungsnummer) – dann wird neu gefragt.
 *
 * Ehrlich: Mit Zwischenspeicher ist eine Bewertung deterministisch. Zufallsschwankungen des Modells
 * stecken dann einmalig in den gespeicherten Antworten und werden über Runden nicht neu gezogen.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export function requestKey(model, req, salt = '') {
  const h = createHash('sha256');
  // meta: Zusatzangaben, die nicht ans Modell gehen (Demo/Tests), aber Anfragen unterscheiden
  h.update(JSON.stringify({ model, salt, system: req.system || '', effort: req.effort ?? null, maxTokens: req.maxTokens ?? null, schema: req.schema || null, meta: req.meta ?? null }));
  for (const b of req.content || []) {
    if (b.type === 'image') h.update(`img:${b.mediaType}:${createHash('sha256').update(b.data).digest('hex')}`);
    else h.update(`txt:${b.text}`);
  }
  return h.digest('hex');
}

/**
 * Provider mit Zwischenspeicher umhüllen. Treffer kosten 0 $ und tragen `cached: true`.
 * Gleiche Anfragen, die gleichzeitig laufen (parallele Kandidaten), werden nur einmal gestellt:
 * die zweite wartet auf die erste und zählt als Treffer.
 * @param {{model:string, ask:Function}} provider
 * @param {string|null} dir  Ordner (null = nur im Speicher)
 * @param {{salt?:string, stats?:{hits:number, misses:number, savedUsd:number}, costOf?:(rec:object)=>number}} [o]  costOf: Preis einer gespeicherten Antwort (für „gespart“)
 */
export function cachedProvider(provider, dir, { salt = '', stats = null, costOf = (r) => r.costUsd || 0 } = {}) {
  const mem = new Map();
  const inflight = new Map();
  const st = stats || { hits: 0, misses: 0, savedUsd: 0 };
  return {
    ...provider,
    stats: st,
    async ask(req) {
      const key = requestKey(provider.model, req, salt);
      const file = dir ? join(dir, key.slice(0, 2), `${key}.json`) : null;
      let hit = mem.get(key);
      if (!hit && file && existsSync(file)) {
        try { hit = JSON.parse(await readFile(file, 'utf8')); mem.set(key, hit); } catch { hit = null; }
      }
      if (hit) {
        st.hits++;
        st.savedUsd += costOf(hit);
        return { ...hit, costUsd: 0, cached: true };
      }
      if (inflight.has(key)) {
        const rec = await inflight.get(key);
        st.hits++;
        st.savedUsd += costOf(rec);
        return { ...rec, costUsd: 0, cached: true };
      }
      st.misses++;
      const job = (async () => {
        const r = await provider.ask(req);
        const rec = { data: r.data, usage: r.usage, costUsd: r.costUsd ?? null, model: r.model };
        mem.set(key, rec);
        if (file) {
          // Ein Schreibfehler (z. B. Windows EPERM beim Umbenennen) darf die bezahlte Antwort nicht verwerfen
          const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
          try {
            await mkdir(join(dir, key.slice(0, 2)), { recursive: true });
            await writeFile(tmp, JSON.stringify(rec));
            await rename(tmp, file);
          } catch { await rm(tmp, { force: true }).catch(() => {}); }
        }
        return { r, rec };
      })();
      inflight.set(key, job.then((x) => x.rec));
      inflight.get(key).catch(() => {});
      try { return (await job).r; } finally { inflight.delete(key); }
    },
  };
}

/** Einfacher Begrenzer für gleichzeitige Aufrufe (z. B. KI-Anfragen über alle Kandidaten). */
export function limiter(n) {
  n = Math.max(1, Math.trunc(Number(n)) || 1); // 0/negativ/NaN würde nie etwas starten
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, res, rej } = queue.shift();
    Promise.resolve().then(fn).then(res, rej).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((res, rej) => { queue.push({ fn, res, rej }); next(); });
}
