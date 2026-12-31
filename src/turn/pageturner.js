/**
 * Leggio – PageTurner (Blätterlogik).
 *
 * Entscheidet aus dem Zustand des ScoreFollowers, wann umgeblättert wird: sobald die nächste gespielte
 * Stelle, die auf einer anderen Seite (bzw. einem anderen Seitenpaar) liegt, höchstens `leadBeats`
 * Schläge entfernt ist – vorwärts wie rückwärts (Wiederholungen). Nur bei ausreichender Konfidenz,
 * nie doppelt für dieselbe Stelle, und manuelles Blättern hat Vorrang (Sperrzeit).
 */

const DEFAULTS = {
  leadBeats: 2,            // turn this many beats before the first note on the other page
  minConfidence: 0.6,
  spread: 1,               // pages shown side by side: 1 = single page, 2 = two-page spread, 3 = three pages …
  firstSpreadSingle: false, // spread 2 only: page 1 stands alone (cover layout), pairs are 2-3, 4-5, …
  lockoutMs: 4000,         // no automatic turn for this long after a manual one
  rearmBeats: 2,           // distance beyond leadBeats at which a handled boundary may fire again
};

function normalisePageMap(pageMap) {
  const pm = (Array.isArray(pageMap) ? pageMap : [])
    .filter((e) => e && Number.isFinite(e.page) && Number.isFinite(e.firstMeasureIndex))
    .map((e) => ({ page: e.page, firstMeasureIndex: e.firstMeasureIndex }))
    .sort((a, b) => a.firstMeasureIndex - b.firstMeasureIndex || a.page - b.page);
  return pm;
}

/**
 * Page (1-based) on which a written measure lies.
 * @param {Array<{page:number, firstMeasureIndex:number}>} pageMap
 * @param {number} measureIndex
 * @returns {number}
 */
export function pageForMeasure(pageMap, measureIndex) {
  if (!Array.isArray(pageMap) || !pageMap.length) return 1;
  let page = null;
  let best = -Infinity;
  let firstPage = null;
  let firstIdx = Infinity;
  for (const e of pageMap) {
    if (!e) continue;
    if (e.firstMeasureIndex <= measureIndex && e.firstMeasureIndex >= best) { best = e.firstMeasureIndex; page = e.page; }
    if (e.firstMeasureIndex < firstIdx) { firstIdx = e.firstMeasureIndex; firstPage = e.page; }
  }
  return page !== null ? page : (firstPage !== null ? firstPage : 1);
}

/** Performed measures [{ measureIndex, perfBeat }]; derived from `performance` if the score lacks them. */
function performedMeasures(score) {
  if (Array.isArray(score.performanceMeasures) && score.performanceMeasures.length) return score.performanceMeasures;
  const out = [];
  const evs = new Map((score.events || []).map((e) => [e.id, e]));
  let last = null;
  for (const p of score.performance || []) {
    const ev = evs.get(p.eventId);
    const start = p.perfBeat - (ev ? ev.beatInMeasure : 0);
    if (!last || last.measureIndex !== p.measureIndex || start > last.perfBeat + 1e-6) {
      last = { measureIndex: p.measureIndex, perfBeat: start };
      out.push(last);
    }
  }
  return out;
}

function normSpread(v) { const n = Math.round(Number(v)); return n >= 2 && n <= 6 ? n : 1; }

export class PageTurner {
  /**
   * @param {object} score Score model
   * @param {Array<{page:number, firstMeasureIndex:number}>} pageMap
   * @param {object} [opts] leadBeats, minConfidence, spread (1|2), firstSpreadSingle, lockoutMs, currentPage
   */
  constructor(score, pageMap, opts = {}) {
    this.score = score;
    this.opts = { ...DEFAULTS, ...opts };
    this.pageMap = normalisePageMap(pageMap);
    this._range = opts.range || null;
    this._build();
    this.currentPage = opts.currentPage || (this.pageMap.length ? this.pageMap[0].page : 1);
    this._lockUntil = -Infinity;
    this._done = -1;        // ordinal of the boundary measure already handled
    this._manual = null;    // { posView } while the user's own page choice is respected
    this._lastTime = 0;
  }

  /** Replace the page map (e.g. after the user edited it or the layout changed). */
  setPageMap(pageMap) { this.pageMap = normalisePageMap(pageMap); this._build(); this._done = -1; }

  /** Switch between single pages (1), two-page spreads (2) or more pages side by side. */
  setSpread(spread, firstSpreadSingle = this.opts.firstSpreadSingle) {
    this.opts.spread = normSpread(spread);
    this.opts.firstSpreadSingle = !!firstSpreadSingle;
    this._build();
    this._done = -1;
  }

  /** Practise only these written measures (inclusive, null = whole piece): no turning to pages beyond them. */
  setRange(range) { this._range = range; this._build(); this._done = -1; }

  /** Identifier of the view (page or spread) showing `page`. */
  viewOf(page) {
    const n = normSpread(this.opts.spread);
    if (n === 1) return page;
    return Math.floor((page - 1 + this._offset()) / n);
  }

  _offset() { return this.opts.firstSpreadSingle && normSpread(this.opts.spread) === 2 ? 1 : 0; }

  /** First page of the spread containing `page` (the page itself for single-page view). */
  spreadStart(page) {
    const n = normSpread(this.opts.spread);
    if (n === 1) return page;
    return Math.max(1, this.viewOf(page) * n + 1 - this._offset());
  }

  _build() {
    const pm = performedMeasures(this.score);
    const K = pm.length;
    this._pm = pm;
    this._page = new Array(K);
    this._next = new Int32Array(K).fill(-1); // next performed measure on a different view
    for (let k = 0; k < K; k++) this._page[k] = pageForMeasure(this.pageMap, pm[k].measureIndex);
    for (let k = K - 2; k >= 0; k--) {
      this._next[k] = this.viewOf(this._page[k + 1]) !== this.viewOf(this._page[k]) ? k + 1 : this._next[k + 1];
    }
    const g = this._range;
    if (g) for (let k = 0; k < K; k++) {
      // the passage ends before the next page: whoever practises it goes back, not on
      for (let j = k + 1; this._next[k] >= 0 && j <= this._next[k]; j++) if (pm[j].measureIndex > g[1] || pm[j].measureIndex < g[0]) this._next[k] = -1;
    }
    // performed-measure ordinal for every performance index
    const perf = this.score.performance || [];
    this._ord = new Int32Array(perf.length);
    let k = 0;
    for (let i = 0; i < perf.length; i++) {
      while (k + 1 < K && pm[k + 1].perfBeat <= perf[i].perfBeat + 1e-9) k++;
      this._ord[i] = k;
    }
  }

  /** Tell the turner that the user turned pages by hand; automatic turns pause for `lockoutMs`. */
  notifyManualTurn(page, timeMs) {
    const t = Number.isFinite(timeMs) ? timeMs : this._lastTime;
    this.currentPage = page;
    this._lockUntil = t + this.opts.lockoutMs;
    this._manual = { posView: undefined };
  }

  /** Forget turn history (e.g. after loading another page map); optionally set the shown page. */
  reset(page) {
    if (Number.isFinite(page)) this.currentPage = page;
    this._lockUntil = -Infinity;
    this._done = -1;
    this._manual = null;
  }

  /**
   * @param {object} st follower state
   * @returns {{page:number, reason:'lead'|'repeat'|'sync', spreadStart:number}|null} null = do nothing
   */
  update(st) {
    if (!st || !this._pm.length || !this._ord.length) return null;
    if (Number.isFinite(st.timeMs)) this._lastTime = st.timeMs;
    const i = Math.max(0, Math.min(this._ord.length - 1, st.perfIndex | 0));
    const k = this._ord[i];
    const posPage = this._page[k];
    const posView = this.viewOf(posPage);
    const o = this.opts;
    const nb = this._next[k];
    const dist = nb >= 0 ? this._pm[nb].perfBeat - st.perfBeat : Infinity;

    // re-arm a handled boundary once the player is clearly elsewhere
    if (this._done >= 0 && (nb !== this._done || dist > o.leadBeats + o.rearmBeats)) this._done = -1;
    if (this._manual && this._manual.posView === undefined) this._manual.posView = posView;
    if (this._manual && this._manual.posView !== posView) this._manual = null;

    if (this._lastTime < this._lockUntil) return null;
    if (st.lost || !(st.confidence >= o.minConfidence)) return null;

    if (nb >= 0 && dist <= o.leadBeats) {
      if (this._done === nb) return null; // never twice for the same boundary
      this._done = nb;
      const target = this._page[nb];
      if (this.viewOf(target) === this.viewOf(this.currentPage)) return null; // already showing it
      this.currentPage = target;
      this._manual = null;
      return { page: target, reason: target < posPage ? 'repeat' : 'lead', spreadStart: this.spreadStart(target) };
    }

    // shown page does not contain the playing position (start elsewhere, relocation)
    if (this.viewOf(this.currentPage) !== posView && !this._manual && this._done < 0) {
      this.currentPage = posPage;
      return { page: posPage, reason: 'sync', spreadStart: this.spreadStart(posPage) };
    }
    return null;
  }
}

/**
 * Optional helper for line-wise scrolling: the entry of `lineMap` (same shape as a page map, e.g.
 * [{ line: 0, firstMeasureIndex: 0 }, …]) that should be visible `leadBeats` ahead of the position.
 * @returns {object|null} the lineMap entry
 */
export function lineTurnTarget(score, lineMap, st, leadBeats = 1) {
  if (!st || !Array.isArray(lineMap) || !lineMap.length) return null;
  const pm = performedMeasures(score);
  if (!pm.length) return null;
  const beat = st.perfBeat + leadBeats;
  let lo = 0;
  let hi = pm.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pm[mid].perfBeat <= beat + 1e-9) lo = mid; else hi = mid - 1;
  }
  const m = pm[lo].measureIndex;
  let best = null;
  for (const e of lineMap) {
    if (e && e.firstMeasureIndex <= m && (!best || e.firstMeasureIndex >= best.firstMeasureIndex)) best = e;
  }
  return best || lineMap[0];
}
