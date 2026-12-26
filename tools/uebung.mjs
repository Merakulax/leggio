/**
 * Leggio – Simuliertes Üben: jemand lernt ein Stück neu, stockt, korrigiert sich, setzt neu an, wiederholt
 * Stellen und blättert dabei. Misst, wie oft die Verfolgung an falsche Stellen springt und wie schnell sie
 * gewollten Sprüngen folgt. Deterministisch über `seed`.
 *
 * Annahme beim Blättern: Wer an einer Stelle auf einer anderen Seite weiterübt, muss sie sehen und blättert
 * deshalb meist vorher selbst (`selbstBlaettern`). Alles hier ist erfunden, nicht an echten Übenden geeicht.
 */
import { rng, measureOrdinals } from './simperf.mjs';
import { PageTurner, pageForMeasure } from '../src/turn/pageturner.js';

/** Wahrscheinlichkeiten je Ton (falsch, fehlt), je Anschlag (stocken, stottern, zusatz) und je Takt (Rest). */
export const PROFILE = {
  anfang: {
    tempo: 0.45, tempoDrift: 0.12, falsch: 0.12, korrigiert: 0.5, fehlt: 0.10, zusatz: 0.05, stocken: 0.12, stockenMs: [500, 3500],
    stottern: 0.06, ansatz: 0.13, schleife: 0.03, weit: 0.012, fremd: 0.015, haende: 0.35,
  },
  mittel: {
    tempo: 0.7, tempoDrift: 0.08, falsch: 0.06, korrigiert: 0.4, fehlt: 0.05, zusatz: 0.03, stocken: 0.04, stockenMs: [400, 2000],
    stottern: 0.025, ansatz: 0.06, schleife: 0.025, weit: 0.01, fremd: 0.008, haende: 0.15,
  },
  sicher: {
    tempo: 0.95, tempoDrift: 0.05, falsch: 0.02, korrigiert: 0.15, fehlt: 0.02, zusatz: 0.01, stocken: 0.005, stockenMs: [300, 1000],
    stottern: 0.004, ansatz: 0.01, schleife: 0.004, weit: 0.003, fremd: 0, haende: 0,
  },
  // Nur zur Kontrolle, nicht zum Einstellen: anderes Fehlerbild als oben
  fremdling: {
    tempo: 0.35, tempoDrift: 0.2, falsch: 0.16, weitDaneben: 0.5, korrigiert: 0.25, fehlt: 0.16, zusatz: 0.09, stocken: 0.08, stockenMs: [800, 7000],
    stottern: 0.09, ansatz: 0.09, schleife: 0.02, weit: 0.02, fremd: 0.03, haende: 0.5,
  },
};

/**
 * Zusätze zu einem Profil, angehängt mit „+“ (`profil('anfang+pausen')`). Ohne Zusatz bleiben die Sitzungen, wie sie waren.
 * rhythmus: je Anschlag zu früh/zu spät (Versatz) und zu kurz/zu lang (verschiebt alles Folgende).
 * pause: je Takt; danach geht es meist an Ort und Stelle weiter, sonst beim Taktanfang oder ein, zwei Takte davor.
 */
export const ZUSATZ = {
  rhythmus: { rhythmus: 0.35 },
  rhythmusstark: { rhythmus: 0.8 },
  pausen: { pause: 0.08, pauseMs: [6000, 60000] },
  geraeusche: { stille: { audio: 0.05, zimmer: 0.3 } }, // zu `pausen`: Töne je Sekunde, die das Mikrofon in der Stille erfindet
  atem: { pause: 0.08, pauseMs: [300, 300] }, // Kontrolle: dieselben Stellen und Töne wie bei `pausen`, nur ohne das Warten
};
export function profil(name) {
  const [p, ...z] = name.split('+');
  for (const x of [PROFILE[p], ...z.map((k) => ZUSATZ[k])]) if (!x) throw new Error(`Unbekanntes Profil „${name}“`);
  return Object.assign({}, PROFILE[p], ...z.map((k) => ZUSATZ[k]));
}

/**
 * Schwere Stellen: In einem Teil der Takte (Gruppen von 1 bis 3) passieren die Fehler gehäuft, sonst seltener. Gibt das Profil je notiertem Takt.
 * `mal`: wievielmal so oft dort; `sonst`: Faktor in den übrigen Takten. `abbruch` je Anschlag: mitten im Takt aufhören und neu ansetzen.
 */
export function schwereTakte(score, P, seed, { anteil = 0.1, mal = 4, sonst = 0.5, abbruch = 0.05 } = {}) {
  const rand = rng(seed * 6151 + 3);
  const gespielt = [...new Set(score.performance.map((p) => p.measureIndex))];
  const schwer = new Set();
  while (schwer.size < Math.max(1, Math.round(anteil * gespielt.length))) {
    const a = Math.floor(rand() * gespielt.length);
    for (let k = 0, n = 1 + Math.floor(rand() * 3); k < n && a + k < gespielt.length; k++) schwer.add(gespielt[a + k]);
  }
  const mit = (f, ab) => {
    const x = { ...P, abbruch: ab };
    for (const k of ['falsch', 'fehlt', 'zusatz', 'stocken', 'stottern', 'ansatz', 'schleife']) x[k] = Math.min(0.45, P[k] * f);
    return x;
  };
  const S = mit(mal, abbruch), L = mit(sonst, abbruch / 20);
  return { schwer, von: (mi) => (schwer.has(mi) ? S : L) };
}

/** Was zwischen Klavier und Follower schiefgeht. `zimmer`: Laptop-Mikrofon im Raum, deutlich schlechter als der Synth-Test. */
export const QUELLEN = {
  midi: null,
  audio: { ueberhoert: 0.10, oktave: 0.08, oberton: 0.08, geist: 0, conf: [0.4, 0.9] },
  zimmer: { ueberhoert: 0.22, oktave: 0.12, oberton: 0.18, geist: 0.15, conf: [0.3, 0.8] },
};

/** Seiten zu je `takte` Takten (die Korpus-Stücke haben selten brauchbare Seitenumbrüche). */
export function seiten(score, takte = 18) {
  const out = [];
  for (let m = 0, p = 1; m < score.measures.length; m += takte, p++) out.push({ page: p, firstMeasureIndex: m });
  return out;
}

/**
 * @param {object} score
 * @param {{seed?:number, profil?:object, quelle?:'midi'|'audio'|'zimmer', minuten?:number, pageMap?:object[], selbstBlaettern?:number,
 *   schwer?:{von:(measureIndex:number)=>object}, zeilen?:Array<string[]|null>, wechsel?:number}} o  schwer: siehe `schwereTakte`;
 *   zeilen: gespielt werden nur diese Zeilen (`events[].lines`), null = alles. Sind es mehrere, wechselt der Spieler je Takt mit
 *   der Wahrscheinlichkeit `wechsel` zu einer davon
 * @returns {{schritte:Array<{ev?:object, blaettern?:number, time:number, truth:number, fremd?:boolean, geist?:boolean, sprung?:object}>, spruenge:object[], endTime:number}}
 */
export function uebe(score, o = {}) {
  const rand = rng((o.seed ?? 1) * 7919 + 13);
  let P = o.profil || PROFILE.anfang;
  const Q = QUELLEN[o.quelle || 'midi'];
  const ende = (o.minuten ?? 5) * 60000;
  const pageMap = o.pageMap || seiten(score);
  const selbst = o.selbstBlaettern ?? 0.8;
  const perf = score.performance;
  const evs = new Map(score.events.map((e) => [e.id, e]));
  const ord = measureOrdinals(score);
  const M = ord[ord.length - 1] + 1;
  const first = new Array(M).fill(-1);
  for (let i = perf.length - 1; i >= 0; i--) first[ord[i]] = i;
  for (let k = M - 1; k >= 0; k--) if (first[k] < 0) first[k] = k + 1 < M ? first[k + 1] : perf.length - 1;
  const page = (i) => pageForMeasure(pageMap, perf[i].measureIndex);
  const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const between = (a, b) => a + (b - a) * rand();
  const rand2 = rng((o.seed ?? 1) * 104729 + 7); // eigene Zufallsfolge für die Zusätze
  const pausen = [];

  const schritte = [];
  const spruenge = [];
  let t = 1000;
  let drift = 1;
  let hand = 0; // 0 beide, 1 rechts, -1 links
  let zeilen = o.zeilen?.[0] || null;
  let sprung = null;
  let pause = null;
  const anzahl = new Array(M).fill(0);
  for (const k of ord) anzahl[k]++;
  const anschlaege = (k) => anzahl[k];
  const send = (pitch, time, truth, extra) => {
    let p = pitch;
    let conf = 1;
    if (Q) {
      if (rand() < Q.geist) ton(int(33, 88), time + between(0, 200), truth, 0.35, { ...extra, geist: true }); // Geräusch, Nachhall, Sprache
      if (rand() < Q.ueberhoert) return;
      if (rand() < Q.oktave) p += rand() < 0.7 ? 12 : -12;
      conf = between(...Q.conf);
      if (rand() < Q.oberton) ton(pitch + (rand() < 0.6 ? 12 : 19), time + 5, truth, 0.3, { ...extra, geist: true });
    }
    ton(p, time, truth, conf, extra);
  };
  const ton = (pitch, time, truth, confidence, extra) => {
    if (pitch < 21 || pitch > 108) return;
    // der erste gehörte Ton an der neuen Stelle startet die Uhr
    const neu = sprung && !extra?.geist && !extra?.fremd ? { sprung } : null;
    if (neu) { sprung.time = time; sprung = null; }
    if (pause && !extra?.geist && !extra?.fremd) { extra = { ...extra, pause }; pause.time = time; pause = null; }
    schritte.push({
      ev: { type: 'on', pitch, velocity: 80, time, source: Q ? 'audio' : 'midi', confidence }, time, truth, ...extra, ...neu,
    });
  };
  const daneben = () => (rand() < 0.5 ? -1 : 1) * (rand() < (P.weitDaneben || 0.12) ? int(3, 9) : int(1, 2));

  const springe = (i, nach, art) => {
    const s = { art, von: i, nach, time: t };
    if (page(nach) !== page(i) && rand() < selbst) { schritte.push({ blaettern: page(nach), time: t - 150, truth: i }); s.geblaettert = true; }
    s.seite = page(nach) !== page(i);
    spruenge.push(s);
    sprung = s;
    return nach;
  };

  let i = 0;
  let schleife = null; // { von, bis, rest }
  while (t < ende) {
    if (o.schwer) P = o.schwer.von(perf[i].measureIndex);
    const taktStart = i === first[ord[i]];
    if (P.pause && !sprung && rand2() < P.pause / anschlaege(ord[i])) {
      // Noten lesen: lange nichts, dann weiter
      const x = rand2();
      const w = rand2();
      const lang = P.pauseMs[0] * (P.pauseMs[1] / P.pauseMs[0]) ** rand2();
      const k = ord[i];
      const nach = x < 0.6 ? i : x < 0.8 ? first[k] : first[Math.max(0, k - (w < 0.6 ? 1 : 2))];
      const je = P.stille?.[o.quelle] || 0;
      if (je) for (let x2 = t + 1500 - Math.log(1 - rand2()) * 1000 / je; x2 < t + lang - 500; x2 -= Math.log(1 - rand2()) * 1000 / je) {
        schritte.push({ ev: { type: 'on', pitch: 40 + Math.floor(rand2() * 48), velocity: 40, time: x2, source: 'audio', confidence: 0.3 + 0.3 * rand2() }, time: x2, truth: i, geist: true });
      }
      t += lang;
      pause = { ms: lang, von: i, nach };
      pausen.push(pause);
      i = nach;
    }
    if (taktStart && i === first[ord[i]]) {
      const k = ord[i];
      if (rand() < 0.12) hand = rand() < P.haende ? (rand() < 0.5 ? 1 : -1) : 0;
      if (o.wechsel && rand2() < o.wechsel) zeilen = o.zeilen[Math.floor(rand2() * o.zeilen.length)];
      if (!schleife && k + 3 < M && rand() < P.schleife) schleife = { von: k, bis: Math.min(M - 1, k + int(1, 4)), rest: int(2, 5) };
      if (schleife && k > schleife.bis) {
        if (schleife.rest-- > 0) { t += between(300, 1500); i = springe(i, first[schleife.von], 'nah'); } else schleife = null;
      } else if (!schleife && k > 0 && rand() < (o.schwer && rand() < 0.5 ? o.schwer.von(perf[i - 1]?.measureIndex) : P).ansatz) { // hängen geblieben: im Takt davor oder vor diesem
        t += between(300, 2500);
        i = springe(i, first[Math.max(0, k - int(1, rand() < 0.7 ? 2 : 6))], 'nah');
      } else if (!schleife && rand() < P.weit) {
        t += between(1200, 5000);
        const r = rand();
        const ziel = r < 0.35 ? 0 : r < 0.6 ? first[ord[perf.findIndex((x) => x.measureIndex >= pageMap[int(0, pageMap.length - 1)].firstMeasureIndex)]] : first[int(0, M - 2)];
        if (Math.abs(ord[ziel] - k) > 6) { i = springe(i, ziel, 'weit'); }
      } else if (rand() < P.fremd) {
        // etwas ganz anderes: Tonleiter oder Geklimper
        t += between(300, 1500);
        const n = int(5, 24);
        let p = int(48, 76);
        const leiter = rand() < 0.5;
        const dir = rand() < 0.5 ? 1 : -1;
        for (let x = 0; x < n; x++) {
          send(p, t, i, { fremd: true });
          t += between(120, 450);
          p += leiter ? dir * (rand() < 0.3 ? 1 : 2) : int(-7, 7);
        }
        t += between(500, 2500);
      }
    }
    // ein Anschlag
    const pe = perf[i];
    const e = evs.get(pe.eventId);
    let ps = e.pitches;
    if (o.zeilen) { if (zeilen) ps = ps.filter((_, k) => zeilen.includes(e.lines[k])); } else if (hand) ps = ps.filter((p) => (hand > 0 ? p >= 60 : p < 60));
    if (ps.length && rand() < P.stocken) t += between(...P.stockenMs);
    const spread = ps.length > 1 ? (rand() < 0.15 ? 250 : 50) : 0;
    const weiter = i + 1 < perf.length ? Math.min(6000, (perf[i + 1].perfBeat - pe.perfBeat) * 60000 / ((score.tempoBpm || 100) * P.tempo * drift)) : 0;
    let versatz = 0;
    let laenge = 1;
    if (P.rhythmus) {
      if (rand2() < P.rhythmus) versatz = (rand2() - 0.5) * 0.7 * weiter; // zu früh oder zu spät, das Folgende bleibt
      if (rand2() < P.rhythmus) laenge = rand2() < 0.5 ? 0.35 + 0.45 * rand2() : 1.25 + 1.25 * rand2(); // zu kurz oder zu lang
    }
    for (const p of ps) {
      if (rand() < P.fehlt) continue;
      const at = t + versatz + rand() * spread;
      if (rand() < P.falsch) {
        send(p + daneben(), at, i);
        if (rand() < P.korrigiert) { const c = between(200, 900); send(p, at + c, i); t += c; }
      } else send(p, at, i);
    }
    if (ps.length && rand() < P.zusatz) send(ps[0] + int(-12, 12), t + between(50, 300), i);
    drift = Math.max(0.5, Math.min(1.6, drift * Math.exp((rand() - 0.5) * P.tempoDrift)));
    const bpm = (score.tempoBpm || 100) * P.tempo * drift;
    if (i + 1 >= perf.length) { t += between(2000, 5000); schleife = null; i = springe(i, 0, 'weit'); continue; }
    t += laenge * Math.min(6000, (perf[i + 1].perfBeat - pe.perfBeat) * 60000 / bpm);
    if (P.abbruch && !schleife && rand() < P.abbruch) {
      t += between(300, 2500);
      i = springe(i, first[Math.max(0, ord[i] - int(0, 2))], 'nah');
    } else if (ps.length && rand() < P.stottern) { t += between(150, 800); i = Math.max(0, i - int(0, 2)); } else i++;
  }
  schritte.sort((a, b) => a.time - b.time);
  return { schritte, spruenge, pausen, endTime: t, pageMap };
}

/**
 * Lässt einen Follower samt Blätterlogik zuhören. Der Follower darf `setView(von, bis, vonHand)` anbieten:
 * sichtbare notierte Takte (bis inklusive); `vonHand` heißt, der Mensch hat gerade selbst geblättert.
 * `danach(ev, truth)` läuft nach jedem gehörten Ton, `danach(null)` nach einem bejahten Vorschlag.
 */
export function miss(score, sess, follower, { antwort = true, danach = null } = {}) {
  const f = follower;
  const pm = sess.pageMap;
  const perf = score.performance;
  const turner = new PageTurner(score, pm, {});
  const page = (m) => pageForMeasure(pm, m);
  const range = (p) => {
    const k = pm.findIndex((e) => e.page === p);
    return [pm[k].firstMeasureIndex, k + 1 < pm.length ? pm[k + 1].firstMeasureIndex - 1 : score.measures.length - 1];
  };
  let shown = 1;
  const show = (p, hand) => { shown = p; f.setView?.(...range(p), hand); };
  show(1, false);
  let truth = 0;
  let last = f.state.measureIndex;
  let offen = null;
  const r = { ms: 0, falschGeblaettert: 0, fehlspruenge: 0, falscheSeiteMs: 0, danebenMs: 0, gefragt: 0, falschGefragt: 0, spruenge: [], pausen: [], tics: 0 };
  const near = (a, b, d) => Math.abs(a - b) <= d;
  const ahead = (i) => { // Seiten, auf denen es gleich weitergeht
    const s = new Set([page(perf[i].measureIndex)]);
    for (let j = i + 1; j < perf.length && perf[j].perfBeat - perf[i].perfBeat <= 5; j++) s.add(page(perf[j].measureIndex));
    return s;
  };
  let aheadFor = -1;
  let frage = 0; // seit wann der Vorschlag steht
  let ok = null;
  const check = () => {
    const st = f.state;
    const tm = perf[truth].measureIndex;
    if (aheadFor !== truth) { aheadFor = truth; ok = ahead(truth); }
    if (Math.abs(st.measureIndex - last) > 3 && !near(st.measureIndex, tm, 2)) {
      // Ablauf (Wiederholung) ist kein Sprung
      if (!(st.perfIndex > 0 && perf[st.perfIndex - 1].measureIndex === last)) r.fehlspruenge++;
    }
    last = st.measureIndex;
    if (offen && near(st.measureIndex, tm, 1) && !offen.gefunden) { offen.gefunden = true; offen.ms = clock - offen.s.time; }
    // Vorschlag „Weiter bei Takt …?“: stimmt er, tippt der Mensch nach 1,5 s auf Ja, sonst lässt er ihn stehen
    const v = f.suggestion ?? -1;
    if (v >= 0) {
      const stimmt = near(perf[v].measureIndex, tm, 2);
      if (!frage) { frage = clock; r.gefragt++; if (!stimmt) r.falschGefragt++; }
      if (antwort && stimmt && clock - frage > 1500) { f.jumpTo(v); danach?.(null); frage = 0; last = f.state.measureIndex; }
    } else frage = 0;
    const x = turner.update(f.state);
    if (x && x.page !== shown) { if (!ok.has(x.page)) r.falschGeblaettert++; show(x.page, false); }
  };
  let vorPause = false; // stimmte die Stelle beim letzten gespielten Ton?
  let nachPause = null; // die ersten Töne nach einer langen Pause
  let clock = sess.schritte.length ? sess.schritte[0].time - 200 : 0;
  const start = clock;
  const TICK = 50;
  const tick = () => {
    f.tick(clock);
    check();
    r.ms += TICK;
    if (!ok.has(shown)) r.falscheSeiteMs += TICK;
    if (!near(f.state.measureIndex, perf[truth].measureIndex, 1)) r.danebenMs += TICK;
  };
  const schliessen = () => { if (offen) r.spruenge.push({ art: offen.s.art, seite: offen.s.seite, geblaettert: !!offen.s.geblaettert, ms: offen.gefunden ? offen.ms : NaN }); offen = null; };
  for (const s of sess.schritte) {
    while (clock + TICK < s.time) { clock += TICK; tick(); }
    if (s.blaettern) { turner.notifyManualTurn(s.blaettern, s.time); show(s.blaettern, true); continue; }
    truth = s.truth;
    if (s.pause) {
      // nur wo die Stelle vor der Pause stimmte
      if (vorPause) r.pausen.push(nachPause = { weg: false, gefragt: false, toene: 0 });
      else nachPause = null;
    }
    if (s.sprung) {
      nachPause = null;
      schliessen();
      if (!near(perf[truth].measureIndex, f.state.measureIndex, 1)) offen = { s: s.sprung };
    }
    f.onNote(s.ev);
    danach?.(s.ev, truth);
    r.tics++;
    check();
    if (!s.geist) vorPause = near(f.state.measureIndex, perf[truth].measureIndex, 1);
    if (nachPause) {
      if (!near(f.state.measureIndex, perf[truth].measureIndex, 2)) nachPause.weg = true;
      if ((f.suggestion ?? -1) >= 0) nachPause.gefragt = true;
      if (++nachPause.toene >= 16) nachPause = null;
    }
  }
  schliessen();
  r.dauer = clock - start;
  return r;
}

const median = (a) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const quantil = (a, q) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(q * b.length))]; };

/** Ergebnisse mehrerer Sitzungen zusammenfassen. Raten je 10 Minuten Üben, Zeiten in Sekunden. */
export function fasse(rs) {
  const sum = (k) => rs.reduce((a, r) => a + r[k], 0);
  const ms = sum('ms');
  const je10 = 600000 / ms;
  const sp = rs.flatMap((r) => r.spruenge);
  // nicht gefunden zählt als unendlich langsam, geht also in Median und Quantil ein
  const zeit = (arr) => arr.map((s) => (Number.isFinite(s.ms) ? s.ms / 1000 : Infinity));
  const nah = zeit(sp.filter((s) => s.art === 'nah'));
  const weit = zeit(sp.filter((s) => s.art === 'weit'));
  const out = {
    falschGeblaettert: sum('falschGeblaettert') * je10,
    fehlspruenge: sum('fehlspruenge') * je10,
    falscheSeite: 100 * sum('falscheSeiteMs') / ms,
    daneben: 100 * sum('danebenMs') / ms,
    nahMedian: median(nah), nah80: quantil(nah, 0.8), nahVerpasst: 100 * nah.filter((x) => x === Infinity).length / (nah.length || 1),
    weitMedian: median(weit), weitVerpasst: 100 * weit.filter((x) => x === Infinity).length / (weit.length || 1),
    nNah: nah.length, nWeit: weit.length, minuten: ms / 60000,
    gefragt: sum('gefragt') * je10, falschGefragt: sum('falschGefragt') * je10,
  };
  const pausen = rs.flatMap((r) => r.pausen);
  out.nPausen = pausen.length;
  out.pauseWeg = 100 * pausen.filter((p) => p.weg).length / (pausen.length || NaN);
  // Eine Zahl zum Vergleichen: falsches Blättern stört am meisten, dann falsches Springen, dann falsch stehen
  out.aerger = 2 * out.falschGeblaettert + out.fehlspruenge + 0.5 * out.falscheSeite + 0.5 * out.daneben;
  return out;
}
