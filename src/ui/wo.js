/**
 * Leggio – „Aufbau“: jede Funktion mit ihrem Ort und Tastenkürzel, durchsuchbar. Ein Klick führt hin.
 *
 * Neue Funktion? Hier eine Zeile dazu, dann ist sie auffindbar. `is` begrenzt sie: piece (Noten sind offen), pdf (Seiten sind zu sehen), paper (Stück mit PDF),
 * score (mit Noten im Sinn von MusicXML), host (Laptop), tablet, mayopen (Tablet darf Stücke öffnen), mayadd (Tablet darf Noten hinzufügen), server (Leggio läuft über Node), song (eingefügtes Lied),
 * voices (zwei bis sechs Stimmen).
 */

import { tr } from '../i18n.js';

/** [Gruppe, [Name, Ort, Taste, wohin der Klick führt, `is`, weitere Suchwörter][]][]; Texte für src/i18n.en.js wie überall. */
export const ORTE = [
  ['Spielen und Üben', [
    ['Zuhören starten und stoppen', 'gelbe Taste', 'Enter', 'listen', 'score', 'mithören mikrofon stopp'],
    ['Vorspielen lassen', 'Leiste: Vorspielen', 'P', 'play', 'score', 'abspielen anhören simulator stopp'],
    ['An den Anfang springen', 'Leiste: Von vorn', '', 'start', 'score', 'start neu beginnen'],
    ['Sagen, wo du bist, zu Takt springen', 'auf den Takt tippen', 'T, H', 'jump', 'piece', 'hier bin ich position stelle seite gehe zu'],
    ['Zu einer Stelle springen und kurz hineinhören', 'Finger auf der Stelle liegen lassen', '', '', 'score', 'lange drücken halten anhören vorspielen takt töne nachhören hier bin ich zeiger'],
    ['Nur einen Bereich üben', 'Üben: Nur hier üben', 'B', 'range', 'score', 'übebereich schleife loop takte'],
    ['Schwere Stellen üben', 'Üben: Schwere Stellen', '', 'hard', 'score', 'schwierig lernen lernmodus fehler stocken hängen bleiben wiederholen langsam'],
    ['Fallende Tasten: die Noten als Spiel', 'Üben: Fallende Tasten', 'F', 'falling', 'score', 'game spielerisch spielmodus herunterfallen runterfließen klaviatur punkte sterne serie synthesia'],
    ['Klavier lernen, Kurs für den Anfang', 'Regal: Klavier lernen', '', 'course', 'host', 'anfänger einsteiger tutorial lernen schritte leichte stücke notenlesen unterricht'],
    ['Klavier lernen, Kurs für den Anfang', 'Stücke: Klavier lernen', '', 'course', 'tablet mayopen', 'anfänger einsteiger tutorial lernen schritte leichte stücke notenlesen unterricht'],
    ['Schwere Stellen aller Stücke', 'Stücke: Schwere Stellen', '', 'hardall', 'tablet mayopen', 'schwierig lernen lernmodus fehler stocken hängen bleiben wiederholen üben'],
    ['Tempo und Bezugsnote', 'auf das Tempo tippen', '', 'tempo', 'score', 'bpm metronom achtel punktiert schneller langsamer ritardando fermate tempowechsel'],
    ['Swing und Spielweise', 'auf das Tempo tippen', '', 'tempo', 'score', 'swing shuffle jazz gerade triolisch ternär sechzehntel spielweise groove'],
    ['Ohne Wiederholungen spielen', 'Stücktitel', '', 'topic:piece:repeats', 'score', 'klammer da capo'],
    ['Durchgang wählen', 'fragt „Hier bin ich“', '', '', 'score', 'wiederholung mal'],
    ['Blättern', 'Pfeile, Pedal, Wischen', '← →', '', 'piece', 'umblättern fußpedal seite'],
  ]],
  ['Einstellen', [
    ['Seiten nebeneinander', 'Ansicht', '', 'view', 'pdf', 'doppelseite zwei drei'],
    ['Ganze Höhe, ganze Breite', 'Ansicht', '', 'view', 'pdf', 'größe einpassen'],
    ['Seite, Zeilen oder gesetzte Noten', 'Ansicht: Blatt', '', 'view', 'paper score', 'modus umschalten foto scan notensatz gesetzt umbrechen druck original'],
    ['Seiten zuschneiden', 'Stücktitel', '', 'topic:piece:crop', 'paper', 'rand abschneiden foto ränder rahmen crop beschneiden tisch'],
    ['Größer und kleiner', 'Ansicht', '+ −', 'view', 'piece', 'zoom strg mausrad zwei finger'],
    ['Blatt hell, sepia oder dunkel, Papier', 'Ansicht', '', 'view', 'piece', 'farbe nacht thema papier'],
    ['Takt markieren', 'Ansicht', '', 'view', 'score', 'markierung hervorheben'],
    ['Akkorde anzeigen, Griffe', 'Ansicht: Akkorde', 'C', 'harmony', 'score', 'akkord akkordnamen harmonie umkehrung griff klaviatur chords band'],
    ['Was Wörter und Zeichen heißen', 'Ansicht: Begriffe', 'W', 'terms', 'piece', 'begriffe wörterbuch glossar bedeutung italienisch übersetzen spielanweisung ritardando dolce legato erklären lexikon suchen handschrift'],
    ['Von selbst umblättern, wie früh', 'Umblättern', '', 'turning', 'score', 'automatisch blättern vorlauf schläge'],
    ['Mit der Kamera blättern', 'Umblättern', '', 'drawer:camera', 'piece', 'gesicht auge kopf drehen nicken zwinkern geste konzert freihändig'],
    ['Mikrofon oder E-Piano', 'Mikrofon', '', 'drawer:mic', 'score host', 'eingabe midi klavier gerät pegel test empfindlichkeit zuhören einstellen'],
    ['Tablet hört selbst zu', 'Mikrofon', '', 'drawer:mic', 'score tablet', 'eingabe laptop empfindlichkeit zuhören einstellen'],
    ['Schneller mitspringen', 'Mikrofon', '', 'drawer:mic', 'score', 'folgen stufe springen mithören'],
    ['Klang und Lautstärke', 'Klang', '', 'drawer:sound', 'score host', 'flügel e-piano ausgabe lautsprecher laut leise dynamik forte crescendo pedal lebendig'],
    ['Begleitung zu Akkordnamen', 'Klang', '', 'drawer:sound', 'score host', 'leadsheet griff gebrochen akkorde mitspielen'],
    ['Stimmen lauter, leiser, stumm oder ausblenden', 'Klang: Stimmen', '', 'drawer:voices', 'voices', 'instrument hand linke rechte allein begleiten muten solo quartett streicher mitspielen verstecken entfernen leere notenzeile weglassen lautstärke sopran alt tenor bass chor'],
    ['Ton aus dem Tablet', 'Klang', '', 'drawer:sound', 'score', 'lautsprecher vorspielen ausgabe'],
    ['Mithören ohne Klavier ausprobieren', 'Mikrofon: Probelauf', '', 'drawer:trial', 'score host', 'simulator simulieren testen spielfehler fehler falsche töne rhythmus pausen'],
  ]],
  ['Eintragen', [
    ['Fingersatz', 'Eintragen: Fingersatz', 'G', 'tool:finger', 'piece', 'finger zahl ziffer'],
    ['Fingersätze vorschlagen lassen', 'Eintragen: Fingersatz', '', 'tool:finger', 'score', 'automatisch vorschlag finger übernehmen wichtige umgreifen berechnen'],
    ['Lautstärke: p, f, cresc.', 'Eintragen: Dynamik', 'N', 'tool:text:dyn', 'piece', 'dynamik forte piano crescendo diminuendo notiz stempel'],
    ['Pedal treten und loslassen', 'Eintragen: Pedal', '', 'tool:text:pedal', 'piece', 'stempel notiz'],
    ['Atem, Vorzeichen, Kreis', 'Eintragen: Zeichen', '', 'tool:text:sign', 'piece', 'kreuz be auflösen achtung symbol stempel notiz'],
    ['Text, Zählhilfe, linke und rechte Hand', 'Eintragen: Text', '', 'tool:text:word', 'piece', 'schreiben annotieren notiz zählen'],
    ['Stift und Marker', 'Eintragen: Stift', 'S', 'tool:ink', 'piece', 'zeichnen freihand farbe breite'],
    ['Eintrag ändern, verschieben', 'Eintragen: Ändern', 'A', 'tool:select', 'piece', 'löschen größe bearbeiten annotation auswählen'],
    ['Radieren', 'Eintragen: Radieren', 'R', 'tool:erase', 'piece', 'löschen weg radierer radiergummi'],
    ['Rückgängig, wiederholen', 'Eintragen, Pfeile unten', 'Strg+Z', '', 'piece', 'zurück undo redo'],
    ['Eintragungen sichern oder löschen', 'Stücktitel', '', 'topic:piece:written', 'piece', 'export import backup annotationen entfernen alle'],
  ]],
  ['Noten', [
    ['Datei öffnen', 'Regal, oder ins Fenster ziehen', 'O', 'open', 'host', 'pdf musicxml capella capx midi laden'],
    ['Kopierte MusicXML einfügen', 'Regal', 'Strg+V', '', 'host', 'chatgpt ki chat zwischenablage noten text paste'],
    ['Freie Stücke', 'Regal: Freie Stücke', '', 'free', 'host', 'bibliothek klassik kostenlos gemeinfrei mutopia bach beethoven chopin noten holen'],
    ['Freie Stücke', 'Stücke: Freie Stücke', '', 'free', 'tablet mayopen', 'bibliothek klassik kostenlos gemeinfrei mutopia bach beethoven chopin noten holen'],
    ['Liedtext mit Akkorden einfügen', 'Regal, oben', 'Strg+V', 'chords', 'host', 'akkorde songtext lied chords tabs transponieren kapo kapodaster mitlaufen kopieren gitarre'],
    ['Lied als Klaviernoten oder Liedblatt', 'Leiste, oben', '', 'song', 'song', 'tonart transponieren begleitung gebrochen viertel griffe text vorspielen'],
    ['Noten einlesen', 'gelbe Taste, wenn nur das Bild da ist', '', 'read', 'pdf host', 'erkennen omr audiveris homr teil auszug band album einzelnes stück'],
    ['Mehrere Stücke einlesen', 'Regal, über der Liste', '', '', 'host server', 'nebenbei hintergrund warteschlange mehrere stapel erkennen parallel'],
    ['Prüfen und verbessern', 'Leiste: Prüfen', '', 'read', 'pdf host', 'korrigieren fehler claude takte nachbessern'],
    ['Noten ohne PDF ändern', 'Leiste: Prüfen', '', 'read', 'score host', 'musicxml importiert bearbeiten editor korrigieren takt ton falsch takte'],
    ['Takte, die nicht aufgehen', 'Stücktitel, wenn es welche gibt', '', '', 'score host', 'taktlänge fehler prüfen musicxml falsch'],
    ['Seitenanfänge', 'Stücktitel', '', 'topic:piece:pages', 'pdf host', 'seitenzuordnung takte seite beginnt lernen'],
    ['Noten zur PDF dazulegen', 'Stücktitel', '', 'topic:piece:score', 'pdf host', 'musicxml capella capx midi verbinden'],
    ['Noten mit dem Tablet fotografieren', 'Stücke: Noten fotografieren', '', 'photo', 'tablet mayadd', 'kamera foto scannen abfotografieren einscannen papier importieren hinzufügen ecken geraderücken'],
    ['Einen Takt genauer scannen', 'Stücktitel', '', 'barscan', 'tablet mayadd score pdf', 'kamera foto nah verfeinern falsch erkannt korrigieren neu lesen'],
    ['Stück suchen', 'Regal, Suchfeld', '', 'search', 'host', 'finden titel liste sortieren'],
    ['Stück suchen', 'Stücke, Suchfeld', '', 'search', 'tablet mayopen', 'finden titel liste sortieren'],
    ['Umbenennen, in Mappe legen', 'Regal, drei Punkte', '', '', 'host', 'ordnen ordner verschieben titel name'],
    ['Stück löschen, zurückholen', 'Regal, drei Punkte', '', '', 'host', 'entfernen weg wiederherstellen papierkorb'],
    ['Anderes Stück öffnen', 'oben links, wenn der Laptop es erlaubt', '', 'pieces', 'tablet mayopen', 'regal suchen mappe wechseln'],
    ['Zurück ins Regal', 'oben links', '', 'close', 'piece host', 'schließen startseite anderes stück'],
  ]],
  ['Leggio', [
    ['Tablet verbinden', 'Zahnrad: Tablet', '', 'topic:tablet:pair', 'host server', 'qr code koppeln wlan freigabe'],
    ['Tablet darf Stücke öffnen', 'Zahnrad: Tablet', '', 'topic:tablet:shelf', 'host server', 'regal auswählen fernbedienung freigabe'],
    ['Tablet darf Noten hinzufügen', 'Zahnrad: Tablet', '', 'topic:tablet:shelf', 'host server', 'kamera foto fotografieren scannen freigabe'],
    ['Scans zum Auswerten aufheben', 'Zahnrad: Tablet', '', 'topic:tablet:shelf', 'host server', 'test protokoll originalfoto geometrie fehler'],
    ['Sprache, Akkordnamen mit H oder B', 'Zahnrad: Allgemein', '', 'topic:app:lang', '', 'language english englisch deutsch german'],
    ['Bildschirm bleibt an, Akku', 'Zahnrad: Allgemein', '', 'topic:app:screen', '', 'wachhalten ausgehen dunkel schlafen standby ladegerät strom'],
    ['Vollbild', 'Zahnrad: Allgemein', 'V', 'fullscreen', '', 'ganzer bildschirm'],
    ['Noten-Ordner', 'Zahnrad: Allgemein', '', 'topic:app:folder', 'host server', 'bibliothek verzeichnis'],
    ['Taktrahmen und Fehlersuche', 'Zahnrad: Allgemein', 'D', 'topic:app:debug', '', 'debug kasten'],
    ['Diese Liste', 'Zahnrad: Aufbau', '?', '', '', 'hilfe tasten kürzel wo ist was'],
  ]],
];

/** Hochkant liegen diese vier hinter „Einstellen“. */
const BEHIND_SETUP = /^(Ansicht|Umblättern|Mikrofon|Klang)\b/;

/**
 * @param {{list:HTMLElement, search:HTMLInputElement}} els
 * @param {{go:(action:string) => void, is:(what:string) => boolean}} app  `is`: piece | pdf | score | host | tablet | mayopen | server
 */
export function createWhere({ list, search }, app) {
  function render() {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const tall = matchMedia('(max-aspect-ratio: 1/1)').matches;
    list.textContent = '';
    for (const [group, all] of ORTE) {
      const rows = all.map(([name, place, key, action, is, more]) => [tr(name), tall && BEHIND_SETUP.test(place) ? `${tr('Einstellen')} › ${tr(place)}` : tr(place), tr(key), action, is, tr(more)]);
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
