/**
 * Leggio – Freie Stücke: gemeinfreie Klaviermusik, die Leggio mitbringt (samples/frei/). Ohne DOM.
 *
 * Die Ausgaben stammen vom Mutopia Project und sind dort als Public Domain freigegeben; die Stücke aus dem Weihnachtsoratorium
 * (ohne Nummer) sind für Leggio neu gesetzt. Nummern und Herkunft stehen in samples/frei/HERKUNFT.md. Gelistet ist je Stufe vom Leichten zum Schweren.
 */
import { marked, tr } from '../i18n.js';

export const LEVELS = marked({ 1: 'Leichte Stücke', 2: 'Mittelschwere Stücke', 3: 'Schwere Stücke' });

/** id: Dateiname in samples/frei/, mutopia: Nummer der Ausgabe, fehlt bei eigenem Notensatz */
export const FREE = [
  { id: 'petzold-menuett-g-dur', ...marked({ name: 'Menuett G-Dur', by: 'Christian Petzold' }), level: 1, pages: 1, mutopia: 75 },
  { id: 'petzold-menuett-g-moll', ...marked({ name: 'Menuett g-Moll', by: 'Christian Petzold' }), level: 1, pages: 1, mutopia: 76 },
  { id: 'menuett-g-dur-anh-116', ...marked({ name: 'Menuett G-Dur, BWV Anh. 116', by: 'Notenbüchlein für Anna Magdalena Bach' }), level: 1, pages: 1, mutopia: 77 },
  { id: 'musette-d-dur', ...marked({ name: 'Musette D-Dur', by: 'Notenbüchlein für Anna Magdalena Bach' }), level: 1, pages: 1, mutopia: 79 },
  { id: 'menuett-f-dur', ...marked({ name: 'Menuett F-Dur, BWV Anh. 113', by: 'Notenbüchlein für Anna Magdalena Bach' }), level: 1, pages: 1, mutopia: 74 },
  { id: 'burgmueller-aufrichtigkeit', ...marked({ name: 'Aufrichtigkeit, op. 100 Nr. 1', by: 'Friedrich Burgmüller' }), level: 1, pages: 1, mutopia: 202 },
  { id: 'tschaikowski-morgengebet', ...marked({ name: 'Morgengebet, op. 39 Nr. 1', by: 'Pjotr Tschaikowski' }), level: 1, pages: 1, mutopia: 2032 },
  { id: 'tschaikowski-altfranzoesisches-lied', ...marked({ name: 'Altfranzösisches Lied, op. 39 Nr. 16', by: 'Pjotr Tschaikowski' }), level: 1, pages: 1, mutopia: 2080 },
  { id: 'burgmueller-arabeske', ...marked({ name: 'Arabeske, op. 100 Nr. 2', by: 'Friedrich Burgmüller' }), level: 1, pages: 1, mutopia: 203 },
  { id: 'burgmueller-hirtenlied', ...marked({ name: 'Hirtenlied, op. 100 Nr. 3', by: 'Friedrich Burgmüller' }), level: 1, pages: 1, mutopia: 218 },
  { id: 'burgmueller-unschuld', ...marked({ name: 'Unschuld, op. 100 Nr. 5', by: 'Friedrich Burgmüller' }), level: 1, pages: 1, mutopia: 214 },
  { id: 'tschaikowski-holzsoldaten', ...marked({ name: 'Marsch der Holzsoldaten, op. 39 Nr. 5', by: 'Pjotr Tschaikowski' }), level: 1, pages: 1, mutopia: 1806 },
  { id: 'burgmueller-fortschritt', ...marked({ name: 'Fortschritt, op. 100 Nr. 6', by: 'Friedrich Burgmüller' }), level: 2, pages: 1, mutopia: 215 },
  { id: 'burgmueller-bach', ...marked({ name: 'Rieselnder Bach, op. 100 Nr. 7', by: 'Friedrich Burgmüller' }), level: 2, pages: 1, mutopia: 216 },
  { id: 'burgmueller-ballade', ...marked({ name: 'Ballade, op. 100 Nr. 15', by: 'Friedrich Burgmüller' }), level: 2, pages: 2, mutopia: 227 },
  { id: 'bach-praeludium-c-dur', ...marked({ name: 'Präludium C-Dur, BWV 846', by: 'Johann Sebastian Bach' }), level: 2, pages: 2, mutopia: 5 },
  { id: 'satie-gymnopedie-1', ...marked({ name: 'Gymnopédie Nr. 1', by: 'Erik Satie' }), level: 2, pages: 2, mutopia: 37 },
  { id: 'chopin-prelude-a-dur', ...marked({ name: 'Prélude A-Dur, op. 28 Nr. 7', by: 'Frédéric Chopin' }), level: 2, pages: 1, mutopia: 470 },
  { id: 'chopin-prelude-e-moll', ...marked({ name: 'Prélude e-Moll, op. 28 Nr. 4', by: 'Frédéric Chopin' }), level: 2, pages: 1, mutopia: 468 },
  { id: 'chopin-prelude-c-moll', ...marked({ name: 'Prélude c-Moll, op. 28 Nr. 20', by: 'Frédéric Chopin' }), level: 2, pages: 1, mutopia: 472 },
  { id: 'chopin-prelude-h-moll', ...marked({ name: 'Prélude h-Moll, op. 28 Nr. 6', by: 'Frédéric Chopin' }), level: 2, pages: 2, mutopia: 469 },
  { id: 'bach-schaut-hin', ...marked({ name: 'Schaut hin, dort liegt im finstern Stall', by: 'Johann Sebastian Bach, Weihnachtsoratorium' }), level: 2, pages: 1 },
  { id: 'bach-ich-steh-an-deiner-krippen', ...marked({ name: 'Ich steh an deiner Krippen hier', by: 'Johann Sebastian Bach, Weihnachtsoratorium' }), level: 2, pages: 1 },
  { id: 'bach-wie-soll-ich-dich-empfangen', ...marked({ name: 'Wie soll ich dich empfangen', by: 'Johann Sebastian Bach, Weihnachtsoratorium' }), level: 2, pages: 1 },
  { id: 'bach-brich-an-morgenlicht', ...marked({ name: 'Brich an, o schönes Morgenlicht', by: 'Johann Sebastian Bach, Weihnachtsoratorium' }), level: 2, pages: 1 },
  { id: 'bach-bereite-dich-zion', ...marked({ name: 'Bereite dich, Zion', by: 'Johann Sebastian Bach, Weihnachtsoratorium' }), level: 2, pages: 3 },
  { id: 'beethoven-op-49-2-menuett', ...marked({ name: 'Sonate op. 49 Nr. 2, Tempo di Menuetto', by: 'Ludwig van Beethoven' }), level: 2, pages: 5, mutopia: 777 },
  { id: 'beethoven-op-49-2-allegro', ...marked({ name: 'Sonate op. 49 Nr. 2, Allegro', by: 'Ludwig van Beethoven' }), level: 2, pages: 5, mutopia: 776 },
  { id: 'kuhlau-sonatine-allegro', ...marked({ name: 'Sonatine op. 20 Nr. 1, Allegro', by: 'Friedrich Kuhlau' }), level: 2, pages: 2, mutopia: 232 },
  { id: 'kuhlau-sonatine-andante', ...marked({ name: 'Sonatine op. 20 Nr. 1, Andante', by: 'Friedrich Kuhlau' }), level: 2, pages: 1, mutopia: 233 },
  { id: 'beethoven-fuer-elise', ...marked({ name: 'Für Elise', by: 'Ludwig van Beethoven' }), level: 2, pages: 3, mutopia: 931 },
  { id: 'bach-invention-8', ...marked({ name: 'Invention Nr. 8 F-Dur', by: 'Johann Sebastian Bach' }), level: 2, pages: 2, mutopia: 61 },
  { id: 'bach-invention-2', ...marked({ name: 'Invention Nr. 2 c-Moll', by: 'Johann Sebastian Bach' }), level: 3, pages: 3, mutopia: 58 },
  { id: 'bach-hirtenmusik', ...marked({ name: 'Sinfonia (Hirtenmusik)', by: 'Johann Sebastian Bach, Weihnachtsoratorium' }), level: 3, pages: 5 },
  { id: 'brahms-walzer', ...marked({ name: 'Walzer As-Dur, op. 39 Nr. 15', by: 'Johannes Brahms' }), level: 3, pages: 2, mutopia: 794 },
  { id: 'chopin-walzer-h-moll', ...marked({ name: 'Walzer h-Moll, op. 69 Nr. 2', by: 'Frédéric Chopin' }), level: 3, pages: 4, mutopia: 511 },
  { id: 'rameau-tambourin', ...marked({ name: 'Tambourin', by: 'Jean-Philippe Rameau' }), level: 3, pages: 2, mutopia: 487 },
  { id: 'beethoven-pathetique-adagio', ...marked({ name: 'Pathétique, Adagio cantabile', by: 'Ludwig van Beethoven' }), level: 3, pages: 5, mutopia: 295 },
  { id: 'mozart-rondo-alla-turca', ...marked({ name: 'Türkischer Marsch (Rondo alla turca)', by: 'Wolfgang Amadeus Mozart' }), level: 3, pages: 5, mutopia: 108 },
  { id: 'chopin-minutenwalzer', ...marked({ name: 'Minutenwalzer, op. 64 Nr. 1', by: 'Frédéric Chopin' }), level: 3, pages: 4, mutopia: 483 },
  { id: 'debussy-arabesque-1', ...marked({ name: 'Arabesque Nr. 1', by: 'Claude Debussy' }), level: 3, pages: 5, mutopia: 1777 },
  { id: 'joplin-entertainer', ...marked({ name: 'The Entertainer', by: 'Scott Joplin' }), level: 3, pages: 4, mutopia: 263 },
  { id: 'joplin-maple-leaf-rag', ...marked({ name: 'Maple Leaf Rag', by: 'Scott Joplin' }), level: 3, pages: 4, mutopia: 23 },
];

/** So steht ein freies Stück im Regal, siehe listPieces in src/library.js. */
export const freePiece = (f) => ({
  key: `frei-${f.id}`, demo: `frei-${f.id}`, name: tr(f.name), by: tr(f.by), level: f.level, pages: f.pages, folder: '', kind: 'pdf',
  file: `samples/frei/${f.id}.pdf`, notesFile: `samples/frei/${f.id}.mxl`, notes: true, open: 0,
});
