// Rückgängig/Wiederholen für Annotationen (ohne DOM).
//
// Ein Schritt ist eine Liste { id, before, after }: Kopien des Eintrags davor und danach, null = gab es
// nicht. Angewendet wird nach id, nicht nach Position. So bleibt der Verlauf gültig, auch wenn sich
// doc.items zwischendurch von außen ändert (Import, zweites Gerät).

const LIMIT = 200;
const copy = (it) => (it ? structuredClone(it) : null);

export class History {
  constructor() { this.clear(); }
  clear() { this.done = []; this.undone = []; this.group = null; }
  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }

  /** Mehrere Änderungen (z. B. eine Radierbewegung) zu einem Schritt zusammenfassen. */
  begin() { this.end(); this.group = []; }
  end() {
    const g = this.group;
    this.group = null;
    if (!g) return;
    // je Eintrag nur Anfang und Ende; angelegt und gleich wieder verworfen ist kein Schritt
    const byId = new Map();
    for (const c of g) { const m = byId.get(c.id); if (m) m.after = c.after; else byId.set(c.id, { ...c }); }
    const step = [...byId.values()].filter((c) => c.before || c.after);
    if (step.length) this._push(step);
  }

  record(before, after) {
    const c = { id: (after || before).id, before: copy(before), after: copy(after) };
    if (this.group) this.group.push(c); else this._push([c]);
  }

  _push(step) {
    this.done.push(step);
    if (this.done.length > LIMIT) this.done.shift();
    this.undone = [];
  }

  undo(items) { return this._move(this.done, this.undone, items, 'before'); }
  redo(items) { return this._move(this.undone, this.done, items, 'after'); }

  _move(from, to, items, side) {
    const step = from.pop();
    if (!step) return false;
    to.push(step);
    for (const c of side === 'before' ? [...step].reverse() : step) {
      const i = items.findIndex((x) => x.id === c.id);
      const it = copy(c[side]);
      if (it && i >= 0) items[i] = it; else if (it) items.push(it); else if (i >= 0) items.splice(i, 1);
    }
    return true;
  }
}
