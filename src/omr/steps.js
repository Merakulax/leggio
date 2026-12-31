/**
 * Leggio – Ablauf von „Noten einlesen“: vier Schritte, je Schritt eine Haupttaste.
 *
 * Hier steht nur, was dran ist. Es wird aus dem Stand abgeleitet und nirgends gespeichert; Texte und
 * Wirkung der Tasten stehen in studio.js. Eigenes Modul, damit sich der Ablauf ohne Browser testen lässt.
 */

/** Schritte: 1 PDF, 2 Erkennen, 3 Prüfen, 4 Übernehmen. */
export const STEPS = [1, 2, 3, 4];

/** Lässt sich der Schritt schon öffnen? 2 braucht eine PDF, 3 und 4 brauchen Noten. */
export const reachable = (step, { pdf, score }) => (step === 1 ? true : step === 2 ? !!pdf : !!(pdf && score));

/**
 * Ist der Schritt erledigt (Haken statt Nummer)? Prüfen ist es ohne offene Stellen, Übernehmen, wenn die
 * Spielreihenfolge bestätigt (`order`) und der jetzige Stand gespeichert ist (`saved`).
 */
export function finished(step, { pdf, score, open, order, saved }) {
  if (step === 1) return !!pdf;
  if (step === 2) return !!(pdf && score);
  if (step === 3) return !!(pdf && score) && !open;
  return !!(order && saved);
}

/**
 * Die eine Haupttaste: der nächste sinnvolle Handgriff im Schritt.
 * @param {{step:number, picking?:boolean, pdf?:boolean, score?:boolean, handwriting?:boolean, printBars?:number, proposals?:number, open?:number}} s
 *   picking: wählt gerade ein Stück aus einer großen PDF; printBars: Takte, die sich ohne KI nach der PDF korrigieren lassen; proposals: offene Vorschläge von Claude;
 *   open: alle offenen Stellen
 */
export function mainAction(s) {
  switch (s.step) {
    case 1: return s.picking ? 'takePiece' : s.pdf ? 'toRecognize' : 'openPdf';
    case 2: return s.score ? 'toCheck' : s.handwriting ? 'transcribe' : 'recognize';
    case 3:
      if (s.printBars) return 'printFix'; // kostenlos und genau: vor allem, was Claude oder Handarbeit braucht
      if (s.proposals > 1) return 'overview';
      return s.open ? 'nextIssue' : 'toApply';
    default: return 'finish';
  }
}
