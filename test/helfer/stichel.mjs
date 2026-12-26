// Ein kleiner Notenstecher für Tests: setzt aus Text wie „C5/4 [D5/8 E5/8] rest/4“ die Zeichen und Linien, die readPageGlyphs aus
// einer exportierten PDF liefert. So lässt sich eine Schreibweise prüfen, ohne eine PDF mit fremden Noten ins Repo zu legen.
import { barsFromPrint } from '../../src/omr/printbars.js';
import { pageFromPrint } from '../../src/omr/printstaves.js';

export const S = 16; // Abstand der Notenlinien in Pixeln
const HEAD = 1.25 * S, SIZE = 4 * S;
const TOP = { G: 5 * 7 + 3, F: 3 * 7 + 5, C: 4 * 7 + 4 }; // Tonstufe der obersten Linie: F5, A3, G4 (Altschlüssel)
const TAIL = { 8: 1, 16: 2, 32: 3 }, REST = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th' };

export class Blatt {
  /** @param {{zeilen?:string[], breite?:number, abstand?:number, linien?:Array, oben?:number}} o  zeilen: Schlüssel je Zeile; linien: Teilstücke der Notenlinien; links: Anfang der Zeile */
  constructor({ zeilen = ['G', 'F'], breite = 1700, abstand = 11 * S, oben = 300, linien = null, rand = true, links = 100 } = {}) {
    this.marks = [];
    this.x0 = links; this.x1 = breite; this.zeilen = zeilen.map((clef, k) => ({ clef, top: oben + k * abstand }));
    for (const z of this.zeilen) {
      for (let i = 0; i < 5; i++) for (const [a, b] of linien || [[this.x0, this.x1]]) this.linie(a, z.top + i * S, b, z.top + i * S, 1.5);
      this.schluessel(this.zeilen.indexOf(z), this.x0 + S, z.clef);
    }
    if (rand && zeilen.length > 1) this.linie(this.x0, oben, this.x0, this.unten, 2.5);
  }
  get unten() { return this.zeilen.at(-1).top + 4 * S; }
  push(...g) { this.marks.push(...g); return this; }
  linie(x, y, x1, y1, stroke = 1) { return this.push({ type: 'line', x, y, x1, y1, dashed: false, stroke }); }
  schluessel(k, x, sign, size = SIZE) {
    const line = { G: 2, F: 4, C: 3 }[sign], top = this.zeilen[k].top;
    this.zeilen[k].clef = sign;
    return this.push({ type: 'clef', sign, line, octaveChange: 0, x, y: top + (5 - line) * S, w: 2.5 * S * (size / SIZE), size });
  }
  zeit(x, oben, unten) {
    for (const z of this.zeilen) this.push({ type: 'time', value: oben, x, y: z.top + S, w: 1.3 * S, size: SIZE }, { type: 'time', value: unten, x, y: z.top + 3 * S, w: 1.3 * S, size: SIZE });
    return this;
  }
  /** Tonstufe wie „C5“ → Höhe in der Zeile k (im Schlüssel, der dort gerade gilt). */
  y(k, ton) {
    const [, step, oct] = /^([A-G])[#bn]?(-?\d)$/.exec(ton), z = this.zeilen[k];
    return z.top + ((TOP[z.clef] - (+oct * 7 + 'CDEFGAB'.indexOf(step))) * S) / 2;
  }
  punkt(x, y) { return this.push({ type: 'dot', x, y, w: 0.4 * S, size: SIZE }); }
  /** Taktstrich; dick: Breite eines dicken Strichs, durch: durch alle Zeilen. */
  strich(x, { dick = 0, durch = true } = {}) {
    for (const [a, b] of durch ? [[this.zeilen[0].top, this.unten]] : this.zeilen.map((z) => [z.top, z.top + 4 * S])) {
      if (dick) this.push({ type: 'beam', x, y: (a + b) / 2, x1: x + dick, y1: (a + b) / 2, w: dick, h: b - a }); else this.linie(x, a, x, b, 2.5);
    }
    return this;
  }
  /** Wiederholungspunkte in allen Zeilen, Mitte bei x. */
  doppelpunkt(x) { for (const z of this.zeilen) this.punkt(x - 0.2 * S, z.top + 1.5 * S).punkt(x - 0.2 * S, z.top + 2.5 * S); return this; }
  /**
   * Noten setzen. Wort: Töne mit „+“ verbunden (oder „rest“), „/“ Notenwert mit Punkten, „~“ davor heißt Vorschlag; [ … ] ein Balken.
   * @param {{hoch?:boolean, viertel?:number, laenge?:number}} o  viertel: Pixel je Viertel; laenge: der gedruckten Gruppe tatsächliche Dauer je Note (N-tolen)
   * @returns {Array<{x:number, y:number, ende:number}>} je Wort Lage des ersten Kopfs und Ende des Halses
   */
  noten(k, x0, text, { hoch = true, viertel = 90, faktor = 1 } = {}) {
    const out = []; let x = x0, balken = null;
    for (const wort of text.split(/\s+/)) {
      const auf = wort.startsWith('['), zu = wort.endsWith(']'), [, vor, was, wert, punkte] = /^\[?(~?)([^/]+)\/(\d+)(\.*)\]?$/.exec(wort);
      if (auf) balken = [];
      const k2 = vor ? 0.65 : 1, w = HEAD * k2, dauer = (4 / +wert) * (2 - 0.5 ** punkte.length) * faktor, mitte = this.zeilen[k].top + 2 * S;
      if (was === 'rest') { this.push({ type: 'rest', duration: REST[wert], x, y: mitte, w, size: SIZE }); out.push({ x, y: mitte, ende: mitte }); for (let i = 0; i < punkte.length; i++) this.punkt(x + w + 0.4 * S, mitte - S / 2); }
      else {
        const toene = was.split('+'), ys = toene.map((t) => this.y(k, t)), size = SIZE * k2;
        toene.forEach((t, i) => {
          this.push({ type: 'head', shape: wert === '1' ? 'whole' : wert === '2' ? 'half' : 'head', x, y: ys[i], w, size });
          const alter = { '#': 1, b: -1, n: 0 }[t[1]];
          if (alter !== undefined) this.push({ type: 'accidental', alter, x: x - 1.2 * S, y: ys[i], w: 0.9 * S, size });
          const linie = Math.abs(((ys[i] - this.zeilen[k].top) / S) % 1) < 0.1;
          for (let p = 0; p < punkte.length; p++) this.punkt(x + w + (0.4 + 0.6 * p) * S, ys[i] - (linie ? S / 2 : 0));
          const top = this.zeilen[k].top; // Hilfslinien
          for (let l = top - S; l > ys[i] - 1; l -= S) this.linie(x - 4, l, x + w + 4, l, 1.5);
          for (let l = top + 5 * S; l < ys[i] + 1; l += S) this.linie(x - 4, l, x + w + 4, l, 1.5);
        });
        const oben = Math.min(...ys), unten = Math.max(...ys), sx = hoch ? x + w - 0.5 : x + 0.5, ende = hoch ? oben - 3.5 * S * k2 : unten + 3.5 * S * k2;
        out.push({ x, y: ys[0], ende, hals: sx });
        if (balken) balken.push({ sx, von: hoch ? unten : oben, wert: TAIL[wert] || 0 });
        else if (wert !== '1') {
          this.linie(sx, hoch ? unten : oben, sx, ende);
          if (TAIL[wert]) this.push({ type: 'flag', value: TAIL[wert], x: sx, y: ende, w: 0.8 * S * k2, size });
        }
      }
      if (zu) { this.balken(balken, hoch, this.zeilen[k].top, k2); balken = null; }
      x += vor ? 0.3 * viertel : dauer * viertel;
    }
    return out;
  }
  balken(gruppe, hoch, top, k2) {
    const y = hoch ? Math.min(top, ...gruppe.map((n) => n.von)) - 3 * S : Math.max(top + 4 * S, ...gruppe.map((n) => n.von)) + 3 * S;
    for (const n of gruppe) this.linie(n.sx, n.von, n.sx, y);
    for (let stufe = 1; stufe <= 3; stufe++) for (let i = 0; i < gruppe.length; i++) {
      if (gruppe[i].wert < stufe) continue;
      let j = i;
      while (gruppe[j + 1]?.wert >= stufe) j++;
      const yy = y + (hoch ? 1 : -1) * (stufe - 1) * 0.75 * S, a = gruppe[i].sx, b = j > i ? gruppe[j].sx : a + (i ? -S : S);
      this.push({ type: 'beam', x: Math.min(a, b), y: yy, x1: Math.max(a, b), y1: yy, w: Math.abs(b - a), h: 0.5 * S * k2 });
      i = j;
    }
  }
  /** Die fertige Seite, wie Leggio sie nach dem Öffnen der PDF kennt. */
  seite(num = 1) {
    const width = 1800, height = 2500, glyphs = this.marks, analysis = pageFromPrint(glyphs, width, height);
    if (analysis) barsFromPrint(analysis, glyphs);
    return { num, width, height, glyphs, texts: [], analysis };
  }
}
