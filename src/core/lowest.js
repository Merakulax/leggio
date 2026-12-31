/**
 * Kleinster Wert der letzten `windowMs`. Damit lassen sich zwei Uhren vergleichen, wenn Nachrichten unterschiedlich lange
 * brauchen: Die schnellste Nachricht sagt am genauesten, wie weit die Uhren auseinanderliegen. Das Fenster gleicht aus,
 * dass Uhren verschieden schnell gehen.
 */
export class Lowest {
  constructor(windowMs) { this.windowMs = windowMs; this.reset(); }

  reset() { this.seen = []; }

  add(value, now) {
    while (this.seen.length && this.seen.at(-1).value >= value) this.seen.pop();
    this.seen.push({ value, now });
    while (now - this.seen[0].now > this.windowMs) this.seen.shift();
    return this.seen[0].value;
  }

  /** null, solange nichts gemessen ist */
  get value() { return this.seen[0]?.value ?? null; }
}
