/**
 * Leggio – „Wo ist was?“: jede Funktion mit ihrem Ort und Tastenkürzel, durchsuchbar. Ein Klick führt hin.
 *
 * Neue Funktion? Hier eine Zeile dazu, dann ist sie auffindbar. `is` begrenzt sie: piece (Noten sind offen), pdf,
 * score (mit Noten im Sinn von MusicXML), host (Laptop), tablet, mayopen (Tablet darf Stücke öffnen), server (Leggio läuft über Node), song (eingefügtes Lied).
 */

import { tr } from '../i18n.js';

/** [Gruppe, [Name, Ort, Taste, wohin der Klick führt, `is`, weitere Suchwörter][]][]; Texte für src/i18n.en.js wie überall. */
export const ORTE = [
  ['Spielen und Üben', [
    ['Zuhören starten und stoppen', 'Haupttaste unten', 'Enter', 'listen', 'score', 'mithören mikrofon stopp'],
    ['Vorspielen, von vorn', 'Pult', '', 'play', 'score tablet', 'abspielen anhören simulator anfang start'],
    ['Zu einem Takt springen', 'auf die Taktzahl tippen', 'T', 'jump', 'piece', 'seite gehe zu'],
    ['„Hier bin ich“', 'Pult, dann Takt antippen', 'H', 'here', 'score', 'position stelle'],
    ['Durchgang wählen', 'fragt „Hier bin ich“ bei Wiederholungen', '', '', 'score', 'wiederholung mal'],
    ['Nur einen Bereich üben', 'Üben: Nur hier üben', 'B', 'range', 'score', 'übebereich schleife loop takte'],
    ['Schwere Stellen üben', 'Üben: Schwere Stellen', '', 'hard', 'score', 'schwierig lernen lernmodus fehler stocken hängen bleiben wiederholen langsam'],
    ['Klavier lernen, Kurs für den Anfang', 'Regal: Klavier lernen', '', 'course', 'host', 'anfänger einsteiger tutorial lernen schritte leichte stücke notenlesen unterricht'],
    ['Wie weit Leggio dir folgt', 'Zuhören einstellen', '', 'listenSetup', 'score', 'springen stufe folgen mithören'],
    ['Tempo und Bezugsnote', 'auf das Tempo tippen', '', 'tempo', 'score', 'bpm metronom achtel punktiert schneller langsamer ritardando fermate tempowechsel'],
    ['Swing und Spielweise', 'auf das Tempo tippen', '', 'tempo', 'score', 'swing shuffle jazz gerade triolisch ternär sechzehntel spielweise groove'],
    ['Von selbst umblättern, Vorlauf', 'Zuhören einstellen', '', 'listenSetup', 'score', 'automatisch blättern'],
    ['Takt markieren', 'Zuhören einstellen', '', 'listenSetup', 'score', 'markierung hervorheben'],
    ['Blättern', 'Pfeile im Pult, Pedal, Wischen', '← →', '', 'piece', 'umblättern fußpedal seite'],
    ['Mit Kopfbewegung oder Zwinkern blättern', 'Zuhören einstellen: Mit der Kamera umblättern', '', 'listenSetup', 'piece', 'kamera gesicht auge kopf drehen nicken geste konzert freihändig'],
    ['Seiten nebeneinander', 'Ansicht', '', 'view', 'pdf', 'doppelseite zwei drei'],
    ['Ganze Höhe, ganze Breite, Zeilen', 'Ansicht', '', 'view', 'pdf', 'größe einpassen umbrechen'],
    ['Größer und kleiner', 'Ansicht, Strg + Mausrad, zwei Finger', '+ −', 'view', 'piece', 'zoom'],
    ['Akkorde anzeigen, Griffe', 'Ansicht: Akkorde, dann einen Namen antippen', 'C', 'harmony', 'score', 'akkord akkordnamen harmonie umkehrung griff klaviatur chords band'],
    ['Was Wörter und Zeichen heißen', 'Ansicht: Begriffe, dann im Blatt antippen', 'W', 'terms', 'piece', 'begriffe wörterbuch glossar bedeutung italienisch übersetzen spielanweisung ritardando dolce legato erklären lexikon suchen handschrift'],
    ['Ohne Wiederholungen spielen', 'Stücktitel', '', 'topic:piece:repeats', 'score', 'klammer da capo'],
    ['Mikrofon, MIDI oder Simulator', 'Zuhören einstellen', '', 'listenSetup', 'score host', 'eingabe klavier gerät pegel test empfindlichkeit lautstärke ausgabe lautsprecher spielfehler klang flügel e-piano forte crescendo pedal begleitung akkorde leadsheet dynamik lautstärkezeichen'],
  ]],
  ['Eintragen', [
    ['Fingersatz', 'Eintragen, Ziffer wählen, Note antippen', 'G', 'tool:finger', 'piece', 'finger zahl'],
    ['Fingersätze vorschlagen lassen', 'Eintragen: Fingersatz: Vorschlagen', '', 'tool:finger', 'score', 'automatisch vorschlag finger übernehmen wechsel berechnen'],
    ['Notiz, Lautstärke, Pedal, Zeichen', 'Eintragen: Notiz', 'N', 'tool:text', 'piece', 'schreiben annotieren text dynamik forte piano crescendo atem kreuz stempel zählen hand'],
    ['Stift und Marker', 'Eintragen: Stift', 'S', 'tool:ink', 'piece', 'zeichnen freihand farbe breite'],
    ['Eintrag ändern oder verschieben', 'Eintragen: Auswählen', 'A', 'tool:select', 'piece', 'löschen größe bearbeiten annotation'],
    ['Radieren', 'Eintragen, Radiergummi', 'R', 'tool:erase', 'piece', 'löschen weg radierer'],
    ['Rückgängig und wiederholen', 'Eintragen, Pfeile unten', 'Strg+Z', '', 'piece', 'zurück undo redo'],
    ['Eintragungen sichern oder übernehmen', 'Stücktitel', '', 'topic:piece:written', 'piece', 'export import backup annotationen'],
    ['Alle Eintragungen löschen', 'Stücktitel', '', 'topic:piece:written', 'piece', 'annotationen entfernen'],
  ]],
  ['Noten', [
    ['Datei öffnen', 'Regal, oder ins Fenster ziehen', 'O', 'open', 'host', 'pdf musicxml midi laden'],
    ['Kopierte MusicXML einfügen', 'Regal', 'Strg+V', '', 'host', 'chatgpt ki chat zwischenablage noten text paste'],
    ['Takte, die nicht aufgehen', 'Stücktitel, wenn es welche gibt', '', '', 'score host', 'taktlänge fehler prüfen musicxml falsch'],
    ['Liedtext mit Akkorden einfügen', 'Regal, oben: „Liedtext mit Akkorden“', 'Strg+V', 'chords', 'host', 'akkorde songtext lied chords tabs transponieren kapo kapodaster mitlaufen kopieren gitarre'],
    ['Lied als Klaviernoten oder Liedblatt', 'Pult, oben, wenn ein Lied offen ist', '', 'song', 'song', 'tonart transponieren begleitung gebrochen viertel griffe text vorspielen'],
    ['Mehrere Stücke einlesen', 'Regal, über der Liste: „Stücke einlesen“', '', '', 'host server', 'nebenbei hintergrund warteschlange mehrere stapel erkennen parallel'],
    ['Freie Stücke', 'Regal: Freie Stücke', '', 'free', 'host', 'bibliothek klassik kostenlos gemeinfrei mutopia bach beethoven chopin noten holen'],
    ['Stück suchen', 'Regal, Suchfeld', '', 'search', 'host', 'finden titel liste sortieren'],
    ['Umbenennen, in eine Mappe legen', 'Regal, drei Punkte am Stück', '', '', 'host', 'ordnen ordner verschieben titel name'],
    ['Stück löschen oder zurückholen', 'Regal, drei Punkte am Stück, Papierkorb', '', '', 'host', 'entfernen weg wiederherstellen'],
    ['Anderes Stück öffnen', 'oben links im Pult', '', 'pieces', 'tablet mayopen', 'regal suchen mappe wechseln'],
    ['Zurück ins Regal', 'oben links im Pult', '', 'close', 'piece host', 'schließen startseite anderes stück'],
    ['Noten einlesen', 'Haupttaste, wenn nur das Bild da ist', '', 'read', 'pdf host', 'erkennen omr audiveris homr teil auszug band album einzelnes stück'],
    ['Prüfen und verbessern', 'Pult: Prüfen', '', 'read', 'pdf host', 'korrigieren fehler claude takte nachbessern'],
    ['Noten zur PDF dazulegen', 'Stücktitel', '', 'topic:piece:score', 'pdf host', 'musicxml midi verbinden'],
    ['Seitenanfänge', 'Stücktitel', '', 'topic:piece:pages', 'pdf host', 'seitenzuordnung takte seite beginnt lernen'],
    ['Noten-Ordner', 'Zahnrad', '', 'topic:app:folder', 'host server', 'bibliothek verzeichnis'],
  ]],
  ['Leggio', [
    ['Tablet darf Stücke öffnen', 'Zahnrad', '', 'topic:app:tablet', 'host server', 'regal auswählen fernbedienung freigabe'],
    ['Tablet verbinden', 'Zahnrad', '', 'topic:app:tablet', 'host server', 'qr code koppeln wlan freigabe'],
    ['Ton aus dem Tablet', 'Zuhören einstellen', '', 'listenSetup', 'score', 'lautsprecher klang vorspielen simulator ausgabe'],
    ['Bildschirm bleibt an, Akku', 'Zahnrad', '', 'topic:app:screen', '', 'wachhalten ausgehen dunkel schlafen standby ladegerät strom'],
    ['Blatt hell, sepia oder dunkel', 'Zahnrad', '', 'topic:app:sheet', '', 'farbe nacht thema papier'],
    ['Sprache', 'Zahnrad', '', 'topic:app:lang', '', 'language english englisch deutsch german'],
    ['Vollbild', 'Zahnrad', 'V', 'fullscreen', '', 'ganzer bildschirm'],
    ['Taktrahmen und Fehlersuche', 'Zahnrad', 'D', 'topic:app:debug', '', 'debug kasten'],
    ['Diese Liste', 'Zahnrad', '?', '', '', 'hilfe tasten kürzel'],
  ]],
];

/**
 * @param {{list:HTMLElement, search:HTMLInputElement}} els
 * @param {{go:(action:string) => void, is:(what:string) => boolean}} app  `is`: piece | pdf | score | host | tablet | mayopen | server
 */
export function createWhere({ list, search }, app) {
  function render() {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    list.textContent = '';
    for (const [group, all] of ORTE) {
      const rows = all.map(([name, place, key, action, is, more]) => [tr(name), tr(place), tr(key), action, is, tr(more)]);
      const hits = rows.filter(([name, place, key, , is, more]) => {
        // Was dieses Gerät nie kann, steht nicht da; was nur gerade fehlt (kein Stück offen), schon
        if (is.split(' ').some((x) => (x === 'host' || x === 'server' || x === 'tablet') && !app.is(x))) return false;
        const text = `${name} ${place} ${key} ${more}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
      if (!hits.length) continue;
      const h = document.createElement('h3');
      h.textContent = tr(group);
      list.append(h);
      for (const [name, place, key, action, is] of hits) {
        const can = !!action && is.split(' ').every((x) => !x || app.is(x));
        const row = document.createElement(can ? 'button' : 'div');
        row.className = can ? 'where-row' : 'where-row still';
        if (can) row.onclick = () => app.go(action);
        for (const [tag, t] of [['span', name], ['span', place], ['kbd', key]]) { const e = document.createElement(tag); e.textContent = t; row.append(e); }
        list.append(row);
      }
    }
    if (!list.childElementCount) { const p = document.createElement('p'); p.className = 'say'; p.textContent = tr('Nichts gefunden.'); list.append(p); }
  }
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); if (search.value) { search.value = ''; render(); } else search.blur(); }
    else if (e.key === 'Enter') list.querySelector('button')?.click();
  });
  return { render };
}
