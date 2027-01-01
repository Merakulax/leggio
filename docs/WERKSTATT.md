# Noten einlesen (früher „Werkstatt“): aus einer PDF werden prüfbare Noten

> Seit Dezember 2026 heißt die Seite **„Noten einlesen“** (`einlesen.html`; `werkstatt.html` leitet weiter).
> Code und Speicher behalten intern den alten Namen (`studio.js`, `werkstatt.css`, IndexedDB `leggio-omr`).
> Ablauf in der Oberfläche: 1. PDF → 2. Erkennen → 3. Prüfen → 4. Übernehmen, siehe „Die Oberfläche“.
> Stammt die PDF aus dem Noten-Ordner, wird die MusicXML beim Übernehmen daneben gelegt.

Leggio braucht für das automatische Blättern die Noten als Daten (MusicXML): Welche Töne kommen in
welchem Takt, und welcher Takt steht auf welcher Seite? Die meisten Noten liegen aber nur als PDF vor.
Die Seite „Noten einlesen“ (im Regal unter der PDF, bei offenem Stück unter „Prüfen“) macht daraus geprüfte
Noten und bindet sie an genau diese PDF.

## Die Oberfläche

Sie sieht aus wie das Pult: links eine Leiste, darin eine gelbe Haupttaste, darunter die vier Schritte. **Zu sehen ist
immer nur der Schritt, der dran ist**, das Wichtigste zuerst. Einzelheiten öffnen sich rechts und gehen mit Esc zu.

| Schritt | Was man dort wissen und tun muss | Einen Klick weiter |
|---|---|---|
| 1 PDF | PDF öffnen oder hineinziehen; bei langen PDFs: Welches Stück? | Nur ein Stück daraus einlesen |
| 2 Erkennen | Was für Noten sind das? Beim Scan ohne Claude: Was kommt darin vor? Dann erkennen | Erkennung einstellen (Leser, Audiveris-Schalter, Vorabscan), Andere Wege (eigene MusicXML oder MIDI, KI-Abschrift für Handschrift), Protokoll |
| 3 Prüfen | Wie viele Stellen sind offen, und die nächste davon | Claude prüfen lassen, So wurde verglichen (Pixel-Abgleich), Ansicht und Tasten |
| 4 Übernehmen | Stimmen Spielreihenfolge und Tempo? Dann in Leggio öffnen | Nein, ändern (Wiederholungen und Sprünge), Taktgerüst mit allen Eckdaten, Als Datei sichern (MusicXML, Prüfbericht) |

Die Haupttaste bietet den nächsten sinnvollen Handgriff an. Beim Prüfen ist das, falls nicht schon von selbst geschehen, zuerst „… Takte nach der PDF
korrigieren“ (kostenlos), dann die Übersicht der Vorschläge von Claude, dann eine offene Stelle nach der anderen und
zuletzt „Weiter: Übernehmen“. Was sie wann anbietet, welcher Schritt offen steht und welcher einen Haken bekommt, regelt allein
`src/omr/steps.js`. **Neue Funktion?** Sie gehört in den Schritt, in dem man sie braucht. Muss man sie dort nicht jedes
Mal sehen, kommt sie rechts in eine Seite (`data-side` in `einlesen.html`).

**Erklärtexte** stehen nur beim ersten Mal da (`data-once` in `einlesen.html`, `learned` in `studio.js`). Das Zahnrad holt sie
mit „Erklärungen immer zeigen, nicht nur beim ersten Mal“ zurück.

**Läuft etwas länger** (erkennen, prüfen, Vorschläge, Abschrift), steht in der Leiste groß, was gerade passiert und wie lange
schon: `startRun`, `runPart` und `endRun` in `studio.js`. Die Ziffern kommen aus der Old Standard TT, dort sind alle gleich
breit, und die Uhr hat eine feste Breite. So springt beim Zählen nichts.

**Notenzeichen in Knöpfen** (♯ ♭ ♮ 𝄆 𝄇) sind SVG-Symbole (`#n-…` in `einlesen.html`), keine Buchstaben. Als Schrift
sitzen sie in jedem Browser anders hoch.

### Ein Stück aus einer großen PDF

Ab 13 Seiten fragt Leggio zuerst, welches Stück gemeint ist (`PICK_FROM` in `studio.js`). Bei kürzeren PDFs steht die Auswahl
als Taste bereit, und Schritt 2 weist darauf hin, wenn mehrere Stücke darin zu stehen scheinen. Man klickt die erste und die
letzte Zeile an, nimmt einen Vorschlag aus der Liste rechts oder gibt Seitenzahlen ein (`src/omr/picker.js`).

- **Ergebnis ist eine eigene kleine PDF**, nicht ein Verweis auf Seiten der großen. Eintragungen, Noten, Regal und Tablet
  hängen an „eine PDF, ein Stück“. Sie liegt als `Band/Titel.pdf` neben `Band.pdf` im Noten-Ordner, überschrieben wird nie. Der
  Eintrag im Browser merkt sich unter `origin`, woher sie kommt. Dasselbe Stück noch einmal gewählt öffnet das schon geholte.
- **Mitten auf der Seite** bekommt die Seite eine CropBox (`src/omr/cutpdf.js`). Der Rest der Seite steckt weiter in der
  Datei, ist aber unsichtbar; `pdfglyphs.js` überliest Zeichen außerhalb. pdf.js kopiert die Seiten (`extractPages`), die CropBox
  ergänzt Leggio selbst und verlässt sich dabei auf die Schreibweise von pdf.js. Nach einem Update zeigt `test/pieces.test.mjs`,
  ob das noch passt.
- **Vorschläge** (`src/omr/pieces.js`) kommen ohne KI aus Überschriften, eingerückten ersten Zeilen und den Lesezeichen der PDF.
  Gemessen: 60 von 60 Anfängen in einem selbst gesetzten Album (39 Seiten, viele mitten auf der Seite, 12 s), 10 von 10 in
  einer künstlich verrauschten Scan-Fassung davon, 9 von 9 in 35 Seiten echter Joplin-Scans, jeweils ohne Fehltreffer.
  Scans haben keinen Text, dort fehlt der Titel. Nicht gefunden werden Anfänge im Scan ohne Einrückung.

### Mehrere Stücke nebenbei einlesen

Zieht man mehrere PDFs ins Regal, fragt Leggio, welche davon es einlesen soll. Für Stücke, die schon ohne Noten im Regal stehen,
gibt es über der Liste „… Stücke einlesen“. Danach kann man spielen oder andere Stücke prüfen; das Regal zeigt den Stand.

- **Zwei Stücke gleichzeitig**, unter 12 GB Arbeitsspeicher eins (`AT_ONCE` in `tools/api.mjs`). „Noten erkennen“ von Hand
  wartet nicht auf die Liste. Gemessen auf 4 Kernen: „Clair de lune“ (4 Seiten) und „Für Elise“ zusammen 55 s.
- **Das Lesen läuft im Server** und geht weiter, wenn Leggio im Browser zu ist. Ergebnisse warten dort bis zu sieben Tage. Startet
  der Server neu, gibt Leggio den Auftrag noch einmal.
- **Der Rest läuft im Browser**, mit demselben Code wie von Hand: „Noten einlesen“ in einem unsichtbaren Rahmen (`src/omr/queue.js`,
  `readAside` in `studio.js`). Beim Zuhören und Vorspielen ruht das. Der Abgleich mit der PDF hält das Fenster einige
  Sekunden an und wartet deshalb, bis kein Stück mehr offen ist; im Regal steht so lange „gleich fertig“.
- **Übersprungen** und mit „braucht dich“ markiert werden PDFs ohne Notenlinien und solche, in denen vermutlich mehrere Stücke stehen.
  Noten, die es schon gibt, überschreibt Leggio dabei nie.
- **Nicht genommen:** der Audiveris-Schalter `Book.processAllStubsInParallel`. Er halbiert die Zeit, aber Seiten kommen sich in
  5.11 beim Zwischenspeichern in die Quere: In fünf Läufen fielen jedes Mal Zeichen weg, einer brach ab.

**Noch einmal erkennen.** Ist ein Stück schon eingelesen, öffnet sich der gespeicherte Stand. „Neu erkennen“ in Schritt 2
liest die PDF von vorn, zum Beispiel mit anderen Schaltern. Stecken schon Korrekturen im Stück, fragt Leggio vorher. Der alte Stand
bleibt, bis die neuen Noten da sind; bricht die Erkennung ab, ist nichts verloren. Frisch Erkanntes liegt sofort im
Browser. Die MusicXML im Noten-Ordner ändert erst eine Korrektur oder das Übernehmen.

**Server weg?** Ist `start.bat` zu, sagt die Seite das und fragt alle drei Sekunden nach, bis der Server wieder da ist. Neu
laden muss man nicht. Eine laufende Erkennung wartet mit; hat der Server neu gestartet und kennt sie nicht mehr, sagt Leggio das.

## Kurz zu den Fragen vorab

**Steckt in einer PDF heimlich die MusicXML?** Nein. Notensatzprogramme (MuseScore, Dorico, Sibelius,
Finale) erzeugen die PDF *aus* ihren Daten, schreiben diese aber nicht hinein. Eine PDF enthält nur
Zeichenanweisungen: „Zeichne Glyphe ♩ an Position x, y“. Bei solchen *digital erzeugten* PDFs (gleichmäßiges,
gestochen scharfes Notenbild, Text markierbar) sind die Notenköpfe immerhin Schrift-Glyphen mit exakter
Lage. Leggio liest sie und prüft damit die Erkennung (siehe „Notenzeichen aus der PDF“). Bei Scans gibt es nur Pixel.

**Ist MIDI eine Art MusicXML?** Nein, aber nützlich. MIDI speichert *Ereignisse* (Taste gedrückt, Taste
losgelassen, Tempo, Taktart) – keine Notenschrift: keine Notenwerte, keine Vorzeichen-Schreibweise,
keine Systeme oder Seiten. Für das Mitverfolgen reichen die Ereignisse. Leggio wandelt MIDI deshalb in
eine *quantisierte* MusicXML um (Sechzehntelraster, Tonart geschätzt). Gehaltene Töne bekommen eine eigene Stimme. Die Tonhöhen stimmen, Rhythmen
und Schreibweise sind geschätzt. MIDI-Dateien kann man jetzt direkt in Leggio ziehen oder in der
Werkstatt zur PDF legen.

**Woher MusicXML bekommen?** musescore.com (Download als MusicXML), OpenScore/IMSLP (gemeinfreie Werke
teilweise als MusicXML/MuseScore), Notensatzprogramme exportieren MusicXML. Für den Rest: erkennen
lassen (unten).

## Ablauf

```
 PDF ──► Seiten rastern (pdf.js) ──► Notenlinien, Systeme, Taktstriche finden (staffdetect.js)
                                                          │
 Noten beschaffen:                                        ▼
   a) Audiveris (OMR, lokal)        ─┐        Takte ↔ Taktkästen zuordnen (geometry.js)
   b) vorhandene MusicXML / MIDI     ├──► MusicXML ──►  Geisterköpfe auf die Seite legen
   c) KI-Abschrift (Handschrift)    ─┘                  + Pixelprüfung je Note (kostenlos)
                                                          │
                                                          ▼
                                          KI-Prüfung je System (Claude, optional, kostet)
                                                          │
                                                          ▼
                       Korrekturvorschlag je fehlerhaftem Takt (Claude liest den Takt neu) + lokale Prüfung
                                                          │
                                                          ▼
                                 Prüfliste: bestätigen / ablehnen / selbst korrigieren / „passt“
                                                          │
                                                          ▼
                     Speichern (IndexedDB, Schlüssel = SHA-256 der PDF) ──► Leggio verbindet beim
                     nächsten Öffnen derselben PDF automatisch Noten + Seitenzuordnung
```

### 1. Seite verstehen – ohne KI
`src/omr/staffdetect.js` sucht per Zeilenprojektion je fünf gleichabständige Linien (Notenzeile),
gruppiert Zeilen über den Akkoladenstrich zu Systemen und findet Taktstriche (Spalten, die über die
volle Zeilenhöhe schwarz sind und keinen Notenkopf daneben haben – sonst wäre es ein Hals). Am
Demo-PDF dauert das ~10–30 ms pro Seite.

**Hälse statt Taktstriche:** In Klaviersystemen können zwei übereinanderliegende Hälse (Köpfe auf
Hilfslinien unter den Zeilen) über alle fünf Linien reichen und wie ein Taktstrich aussehen. Darum wird je
Strich geprüft, ob er durch den Zwischenraum zwischen den Zeilen läuft (`through`). Zeichnet die Ausgabe
mindestens zwei solche durchgehenden Striche im System, gelten nicht durchgehende als Hals. Bei Strichen,
die nicht durchlaufen, sucht der Hals-Test zusätzlich Köpfe bis drei Linienabstände über/unter der Zeile.
Bleiben trotzdem mehr Kästen als Takte im System, wählt `chooseBoxes` (geometry.js) die Striche, deren
Abstände am besten zu den Taktbreiten der Quelle (`<measure width>`) passen.

**Farbe:** Gelesen wird ein Graubild, auch homr und Claude bekommen es so. Gezeigt wird die Seite in den
Farben der PDF, damit eigene Eintragungen (Fingersätze, Pedal) erkennbar bleiben: auf dem Blatt, in den Bildern der
Vorschläge und im Takt-Editor. `src/omr/pagecolor.js` hält dafür Helligkeit und Farbanteile, und nur
für Seiten mit Farbe. Aus dem Bild zum Lesen verschwinden farbige Eintragungen (`withoutColor` in
`staffdetect.js`), sonst liest homr sie als Noten. Ist mehr als 40 % der dunklen Pixel farbig, gilt der Druck
selbst als farbig und alles bleibt. Schwarz oder grau Geschriebenes bleibt im Lesebild.

### 2. Noten beschaffen
- **Direkt aus der PDF** (`src/omr/printengine.js`): In einer PDF aus einem Notensatzprogramm stehen Notenlinien, Taktstriche und jedes
  Zeichen mit genauer Lage. Leggio liest sie selbst, ohne Audiveris und homr und in Sekunden:
  Notenzeilen und Systeme aus den Linien (`printstaves.js`), Taktstriche (`printbars.js`), eine leere Partitur mit genau den gedruckten Takten
  (`printskeleton.js`), Taktart, Tonart und Schlüssel (`printhead.js`), dann jeder Takt für sich (`printread.js`).
  - **Leggio rät nicht.** Geht ein Takt nicht auf oder bleibt ein gedrucktes Zeichen unerklärt, steht er in der Prüfliste. Offen bleibt auch, was zwar
    aufgeht, aber unwahrscheinlich aussieht: ein Takt, der länger ist als die Taktart, und zwei Stimmen gleicher Halsrichtung, die sich überschneiden.
  - **Leere Takte füllt ein Leseprogramm**, wenn eines installiert ist und mehr als ein halbes Prozent der Takte offen ist (`borrowMeasures`). Diese Takte
    bleiben zur Prüfung stehen. Passt dessen Lesung insgesamt besser zum Druck, gilt sie ganz.
  - **Gehaltene Brechungen** (jeder Ton des Laufs trägt einen zweiten Hals und klingt bis zum Ende der Gruppe weiter) werden zu Lauf und liegenden
    Tönen (`heldBreaks`). Eine **klein gestochene Kadenz** hinter dem letzten gewöhnlichen Zeichen, ab acht Noten, ist keine Verzierung: Ihre Noten
    zählen mit gedrucktem Wert, und der Takt wird um sie länger.
  - **Taktnummern** sind die gedruckten: Der Auftakt ist 0, geteilte Takte zählen einmal, und die Zahlen am Zeilenanfang haben das letzte Wort
    (`numberBars`). Weitere Sätze zählen weiter, sonst gäbe es jede Nummer mehrmals.
  - Stehen Notenzeilen oder Taktstriche nicht sicher in der PDF (Scan, ungewohnter Satz), liest wie bisher Audiveris oder homr.
  - Gemessen an 169 Stücken aus vielen Notenprogrammen, die meisten davon nie zuvor gesehen: siehe „Leseprobe“ unten.
- **Audiveris** (Open Source, Java, aktuell 5.11) wird lokal im Stapelbetrieb aufgerufen:
  `Audiveris -batch -transcribe -export -output <ordner> -- noten.pdf`. Die Werkstatt findet es
  in den üblichen Installationsordnern oder über den Pfad in den Einstellungen.
  Für viele PDFs auf einmal: `node tools/omr-batch.mjs <ordner> [--jazz]` (legt `.musicxml` neben
  jede PDF; danach PDF + MusicXML zusammen in die Werkstatt ziehen und prüfen).
  Stürzt Audiveris auf einer Seite ab, exportiert es von sich aus gar nichts. Leggio ruft es dann ein zweites Mal auf
  dem gespeicherten Buch (`.omr`) auf: Die fertigen Seiten bleiben, die abgestürzte geht an der Absturzstelle weiter.
  Klappt auch das nicht, nennt die Meldung Seite und Ursache.
- **homr** (Open Source, Python, neuronales Netz) liest **Scans**, wenn es installiert ist (`tools/homr.mjs`, Einrichtung in
  [TESTEN.md](TESTEN.md)). Als Scan gilt eine PDF ohne lesbare Notenzeichen. Exportierte PDFs liest Leggio selbst (siehe oben);
  wo das nicht geht, liest Audiveris, und Leggio berichtigt danach nach der PDF. Wer liest, lässt sich je Stück unter „Erkennung einstellen“ umstellen.
  Der Browser schickt die Seitenbilder, die Leggio selbst auswertet (`/api/homr`); homr liest sie nacheinander,
  `mergePages` verbindet die Seiten. Findet homr auf einer Seite keine Noten, auf der Leggio Notenlinien sieht,
  bricht die Erkennung mit der Seitenzahl ab, statt Takte wegzulassen.
  Einzelne Takte lässt homr trotzdem mitunter still weg, meist den ersten einer Zeile; mit ihm fehlen Schlüssel und Vorzeichen,
  und die ganze Zeile steht falsch da. Zeilen, in denen Leggio im Bild mehr Takte zählt oder die als einzige der Seite in einer
  anderen Tonart stehen, bekommt homr deshalb noch einmal allein, erst in voller Größe, dann auf 90 % (`tools/reread.mjs`).
  Übernommen wird das nur, wenn es den Grund beseitigt. Gemessen: Mondscheinsonate, 1. Satz, 69 statt 67 von 69 Takten, gefundene
  Töne 85,7 → 96,0 %; Arabesque 1 und 2 je ein fehlender Takt zurück; fünf andere Stücke unverändert. Je Zeile kostet es 2 bis 5 Sekunden. Der Vorabscan entfällt, homr hat keine Schalter.
  Gemessen an der ersten Seite von 48 Trainingsstücken: Bei Scans stimmen mit homr 83 % der Takte, mit Audiveris 18 %
  ab Werk und 29 % mit angepassten Einstellungen. Ein Teil dieser Stücke stammt aus den Liedern, mit denen homr
  trainiert wurde, bei neuen Noten kann der Abstand also kleiner sein. homr liest keine Oktavierungslinien (8va) und keine
  Metronomangaben.
- **Audiveris und homr zusammen** (`src/omr/secondreader.js`): Stehen nach Audiveris weniger als 80 % der gedruckten Takte genau so
  in der Partitur, wie Leggio sie aus der PDF liest, liest auch homr, und Leggio behält die Lesung mit dem größeren Anteil. Scheitert
  Audiveris ganz, liest homr allein. Immer beide laufen zu lassen lohnt nicht, denn homr braucht je Seite rund eine halbe Minute
  auf allen Kernen. Das gilt nur für PDFs mit lesbaren Notenzeichen, denn bei Scans fehlt der Maßstab, und nur, wenn unter
  „Erkennung einstellen“ kein Leser gewählt ist. Abbrechen behält die erste Lesung. Beim Einlesen nebenbei gilt dasselbe; wer das Stück
  inzwischen bearbeitet hat, behält seinen Stand. Gemessen: Brahms op. 51/1 1 → 51 von 51 Takten ganz richtig, bei Schubert D 810 bleibt
  Audiveris (homr erfand dort rund 100 Takte). Alle anderen Teststücke, auch 8 für Klavier, liegen über der Schwelle und werden so schnell gelesen wie
  bisher. homr kennt keine Sätze: Gewinnt es bei einer PDF mit mehreren, gelten sie als ein Stück.
- **Erkennungs-Schalter (Vorabscan):** Audiveris sucht manche Zeichen nur, wenn ein „Processing
  switch“ an ist; ab Werk aus sind u. a. *Small heads* und *Small beams* (Vorschlags- und
  Stichnoten), *Fingerings*, *Tremolos*, *Cross heads*, *Chord names*. Darum fehlten z. B.
  Vorschlags-Sechzehntel durchgehend. Ist ein Claude-Schlüssel hinterlegt, schaut Claude (Standard:
  Haiku 5.5, einstellbar) bei Scans von selbst nach, bevor Audiveris liest. Wer das bei privaten oder
  geschützten Noten nicht will, schaltet es unter „Erkennung einstellen“ ab. Hat Claude nicht geschaut
  (kein Schlüssel, abgeschaltet, Fehler), fragt der Kasten „Hier hilft dein Blick“ in Schritt 2 den
  Menschen; seine Häkchen sind dieselben Schalter. Claude bekommt bis zu 4 Seiten,
  in Streifen von höchstens 1100 px Höhe bei voller Analysebreite, damit kleine Köpfe nicht weggerechnet
  werden, und meldet je Merkmal vorhanden/Konfidenz/Fundstelle (`/api/prescan`, `tools/prescan.mjs`).
  Eingeschaltet wird bei Konfidenz „mittel“ oder „hoch“; „unsicher“ steht nur als Hinweis da. Die Schalter stehen in
  Schritt 2 unter „Erkennung einstellen“, mit Herkunft (Claude / Standard / von Hand) und Begründung,
  und lassen sich ankreuzen; Handänderungen und Ergebnis werden je PDF im Browser gemerkt. War der
  Vorabscan einmal da, klappt sein Kasten zu: Was er gefunden hat, zeigen dann die Häkchen.
  Übergeben werden alle verwalteten Schalter ausdrücklich:
  `-constant org.audiveris.omr.sheet.ProcessingSwitches.smallHeads=true` (geprüft am
  Audiveris-Quelltext: `ProcessingSwitch.java`/`ProcessingSwitches.java`; gilt nur für den Lauf).
  Kosten mit Haiku: rund 20 000 Eingabe-Token je PDF, also etwa 0,1 Cent.
  **Messung (17.12.2026, 12 synthetische Testseiten mit bekannten Merkmalen, Verovio-Satz):**
  Haiku 5.5 effort low 32/36 Fälle exakt (3 Läufe), kein Fehlalarm, einmal seltenen Fingersatz
  verpasst; Haiku effort medium 11/12; Sonnet 5.5 effort low 11/12 bei etwa 20-fachen Kosten.
  Alle Modelle verpassen „Triolen ohne gedruckte 3“ – dieser Schalter wird praktisch nur von Hand
  gesetzt. Darum Standard: Haiku, effort medium. Echte Scans sind noch nicht gemessen.
  Stapelbetrieb: `node tools/omr-batch.mjs <ordner> --on=smallHeads,smallBeams`.
  Messung der Erkennung: `node tools/eval-prescan.mjs <ordner> [--model …] [--effort …] [--runs N]`.
  Vorschlagsnoten aus Audiveris erscheinen danach auch im Overlay (kleine Geisterköpfe links vor der
  Hauptnote) und im Text für die KI-Prüfung als `Vorschlag(E5/16 F#5/16)`. Die Pixelprüfung meldet
  bei ihnen nur „gefunden“ oder „unsicher“, nie einen Fehler, und sie zählen nicht für den Taktstatus.
- **Vorhandene MusicXML, capella-Datei (`.capx`) oder MIDI** zur PDF legen.

Löschen lässt sich ein Stück im Regal hinter den drei Punkten. Nach einer Rückfrage wandern PDF und MusicXML aus dem
Noten-Ordner in den Papierkorb. Erst beim endgültigen Löschen oder nach 30 Tagen vergisst Leggio auch Noten,
Korrekturen, Eintragungen und Schalter dazu.
- **KI-Abschrift (experimentell)**: Claude liest jedes System als Bild und gibt Noten, Taktgrenzen
  und Akkordsymbole als JSON zurück (`/api/transcribe`), daraus wird MusicXML. Gedacht für
  Handschrift-Stil, bei dem klassische OMR scheitert.

### 3. Abgleich und Overlay („die beiden aufeinanderlegen“)
Statt die erkannte MusicXML neu zu setzen (dann stimmen Zeilenumbrüche und Abstände nie mit der PDF
überein), legt die Werkstatt jede erkannte Note **dorthin, wo sie in der PDF stehen müsste**:
Takt *n* → *n*-ter Taktkasten, Tonhöhe + Schlüssel → Höhe auf den gefundenen Linien, Einsatz →
waagerechte Lage (aus `default-x` der Quelle oder nach einem Spaltenmodell wie im Notenstich).
So entsteht ein halbtransparenter „Geister“-Notensatz direkt über dem Original. Regler für die
Deckkraft, „Blinken“ (B) zeigt abwechselnd Original und Erkennung.

**Pixelprüfung**: Für jeden Geisterkopf wird geprüft, ob an dieser Stelle wirklich ein gedruckter
Kopf ist und ob er eine Stufe höher/tiefer besser passt. Das findet die typischen OMR-Fehler
(Stufe daneben, falsche Oktave, Note an falscher Stelle) sofort und kostenlos. Ergebnis am
Demo-Menuett: 0 Fehlalarme bei korrekter MusicXML, 3 von 3 absichtlich eingebauten Fehlern markiert.
Nebenprodukt: die **Seitenzuordnung** (welcher Takt auf welcher Seite) ergibt sich automatisch –
am Demo identisch mit der Referenz.

**Fehlerverdacht**: Taktlängen, Pixelprüfung, übersehene Köpfe, Vorzeichen und Haltebögen ergeben je Takt eine
Zahl. Verdächtige Takte stehen in der Liste, auch wenn keine Prüfung eine einzelne Stelle nennen kann. Trefferquote und
Grenzen: [VERDACHT.md](VERDACHT.md).

**Taktlängen-Prüfung** (Regel, `src/score/rhythmcheck.js`): Jeder Takt muss rhythmisch aufgehen.
Eine Stimme, die in 3/4 mehr als drei Viertel enthält, hat einen falsch gelesenen Notenwert, Punkt
oder eine Triole. Das sieht die Pixelprüfung nicht. Gemeldet wird:

| Meldung | Schwere | Bedeutung |
|---|---|---|
| zu lang | hoch (im Schlusstakt niedrig) | eine Stimme oder ein `<forward>` endet hinter dem Taktende |
| zu kurz | mittel | kein Part füllt den Takt, und es gibt keine Erklärung |
| Stimme zu kurz | mittel | eine Stimme, die sonst fast jeden Takt füllt (höchstens 5 % Ausnahmen, mind. 1), ist hier kürzer |
| leer | mittel | weder Noten noch Pausen im Takt |
| Lücke in Stimme | niedrig | Loch mitten in einer Stimme ohne Pause |

Jede Stimme wird gegen die Taktart ihres eigenen Parts geprüft. Ein `<time>` nach den ersten Noten
eines Takts (Vorankündigung am Zeilenende) gilt erst ab dem nächsten Takt.

Nicht gemeldet werden erklärbare Teiltakte: Auftakt, Schlusstakt, zwei benachbarte Teiltakte, die
zusammen einen Takt ergeben (jeder Takt nur einmal, nie mit Auftakt oder Schlusstakt), `implicit="yes"`
und Teiltakte direkt an Wiederholungen oder Volten (Strich rechts am Vortakt oder links am Folgetakt).
Ein Doppelstrich allein erklärt nur etwas, wenn ein anderer Teiltakt den fehlenden Rest hat; sonst fehlt eine Note.
Gemessen an den 137 geprüften Stücken der MirrorMind Public Shelf (6 547 Takte, siehe Prüfstand
unten): 1,0 % der Takte bekommen eine Meldung, obwohl die Noten stimmen (fast alle „Stimme zu kurz“
und zwei Rezitativ-Takte bei Schumann). Von künstlich eingebauten Rhythmusfehlern findet die Prüfung
93 % (Notenwert doppelt 98 %, halb 92 %, Punkt dazu 99 %, Punkt weg 89 %, Note fehlt 89 %). Fehler,
die sich im Takt ausgleichen (zwei Notenwerte vertauscht), findet sie nicht.

**Triolen ohne gedruckte 3 in Scans** (`src/omr/scanfix.js`, `scanrhythm.js`): homr liest sie als gewöhnliche Achtel. Der Takt
wird zu lang, und damit es ungefähr passt, erfindet homr Pausen, liest Noten doppelt, zerlegt eine Zeile in Stimmen oder
schließt auf eine neue Taktart (5/4, 11/8). Nach dem Erkennen mit homr, und einmal beim Öffnen eines gespeicherten Scans,
setzt Leggio solche Takte neu zusammen: Je Stimme entstehen alle Lesungen, die den Takt genau füllen, jeder Eingriff kostet etwas
(`COST`), und es gewinnt die billigste, bei der untereinander Gedrucktes zugleich klingt. Gesucht wird nur in Takten, die nicht
aufgehen oder in denen das nicht stimmt. Übernommen wird nur, was danach ganz zum Bild passt und keine fast gleich gute zweite
Lesung hat (`ACCEPT`), und nur, wenn mindestens drei Takte des Stücks neue Triolen bekommen. Ein zu langer Takt, der mit wenig
Eingriff genau aufgeht, wird auch ohne Triolen berichtigt: Zu lang ist nie richtig (in der Scanprobe 31 von 31 Takten falsch). 3/8, 6/8 und Ähnliches bleiben außen
vor, ebenso Takte, an denen schon jemand gearbeitet hat oder zu denen ein Vorschlag von Claude offen ist. Das dauert je Stück etwa 5 bis 10 Sekunden; Strg+Z nimmt alles zurück.

Gemessen gegen die MIDI-Dateien von Mutopia, jeweils homr allein und danach. „Abstände“ = richtige Zeit zwischen zwei Anschlägen:

| Stück | Abstände | Takte ohne Abweichung |
|---|---|---|
| Debussy, Arabesque 1, Scan (Durand) mit blauen Eintragungen | 74,6 → 95,2 % | 43 → 66 von 107 |
| dieselbe, sauberer Druck | 91,0 → 95,1 % | 68 → 80 von 107 |
| Debussy, Arabesque 2 (nicht zum Einstellen benutzt) | 91,7 → 98,0 % | 79 → 89 von 110 |
| Clair de lune, Für Elise, Mondschein 2, op. 49/2, Erlkönig (nicht zum Einstellen benutzt) | unverändert | unverändert |

Eine Figur darf dabei zwischen den Zeilen wechseln (`crossings`): Sie wird dann als eine Folge gelesen, neben der die übrigen Stimmen
der Zeile liegen. Offen bleiben im Scan vor allem Takte mit übersehenem Schlüssel oder mehreren wechselnden Stimmen.
Die Zahlen enthalten das Nachlesen einzelner Zeilen (oben bei homr); die Mondscheinsonate, 1. Satz, gewinnt nur dadurch (49 → 54 von 69).

**Zeichen am Bild nachprüfen** (`restoreMarks` in `src/omr/scanmarks.js`): Danach vergleicht Leggio in homrs Lesung, was homr auf
Scans oft falsch macht und im Bild eindeutig ist. Alles zusammen ist einmal Strg+Z.
- **Haltebögen am Taktstrich und am Zeilenende**, die homr verliert (`tieArc`, für lange flache Bögen `longArc`). Innerhalb eines
  Takts bleibt es bei der Lesung, dort sind Bögen zwischen gleichen Tönen meist Bindebögen (20 falsch, 8 richtig).
- **8va ohne Strichlinie**: homr erfindet sie oder lässt sie zu spät enden, dann steht der Rest der Zeile eine Oktave zu hoch.
  `dashChains` verbindet die Striche auch auf schiefen Scans. Steht nur am Ende etwas Gestricheltes, war es die Wellenlinie eines Trillers.
- **Vorzeichen**: Nur wenn das Netz ein anderes Zeichen über 99 % sicher sieht (12 von 12 richtig). Darunter hatte homr fast immer
  recht, und wo das Netz gar kein Zeichen sieht, ebenfalls. **Doppelkreuze** liest homr meist als Auflöser; gesucht wird das kleine
  Kreuz nur vor Tönen, die in der Tonart ein Kreuz haben und als aufgelöst gelesen sind.
- **Oktaven**: mehrere Anschläge, die um dieselbe Oktave neben den gedruckten Köpfen liegen.

Schon beim Lesen (`joinStaves` in `tools/reread.mjs`): Übersieht homr die Klammer, stehen rechte und linke Hand als eigene Zeilen
hintereinander. Stimmt die Zahl der Notenzeilen mit dem Bild überein, kommen sie wieder untereinander. Davor nimmt `dropGhosts` Zeilen weg, die
homr aus der durchscheinenden Rückseite erfunden hat.

**Scanprobe** (`npm run scanprobe`, `tools/scanprobe.mjs`): liest echte Scans auf demselben Weg wie die App und zählt Takte ohne jede
Abweichung. Ohne Angabe nimmt sie die Trainings-Scans des Korpus (docs/KORPUS.md), mit `-- --ordner <Ordner>` eigene Paare aus PDF und
MusicXML; `--ohne` lässt die Berichtigung am Bild weg. homrs Antworten bleiben je Bild gespeichert. Ein Drittel der Stücke ist nach
dem Namen Kontrollgruppe: Davon zeigt sie nur Summen, einzelne Takte daraus sieht man nie an.

Stand 26.12.2026, 57 Klavierstücke mit echten Scans (Joplin, Beethoven, Chopin, Haydn, Mozart, Scarlatti und Liedbegleitungen),
Takte ohne Abweichung, jeweils ohne und mit dieser Stufe:

| Stücke | vorher | nachher |
|---|---|---|
| 40 gezeigte (daran sind die Regeln entstanden) | 2924 von 3524 (83,0 %), 61 Takte zu viel | 3024 (85,8 %), 40 zu viel |
| 17 der Kontrollgruppe | 1081 von 1270 (85,1 %) | 1098 (86,5 %) |

Besser wurden 28 Stücke, je eins in beiden Gruppen verlor einen Takt. Die 25 Scans aus den Ausgaben von Craig Sapp (GitHub, craigsapp)
stehen unter CC BY-NC-SA und liegen darum nicht im Repo. Offen, nach Häufigkeit: übersehene oder erfundene Vorzeichen ohne klares
Zeichen im Bild, Haltebögen innerhalb eines Takts, verschobene Einsätze bei mehreren Stimmen, Tremolo zwischen zwei Noten (homr zählt
beide voll). Verworfen: jede Seite bei 90 % ein zweites Mal lesen. Selbst wenn man immer die bessere Lesart träfe, wären es auf
10 Stücken nur 28 von 1048 Takten mehr, erkennbar davon 7, bei doppelter Zeit.

**Spielreihenfolge** (`playRuns` in `src/score/skeleton.js`): Schritt 4 fragt vor dem Übernehmen, ob die Spielreihenfolge
mit dem Druck übereinstimmt. Sie steht dort in Worten („Takt 1 bis 20“, „noch einmal Takt 5 bis zum Schluss“), und über den
Takten im Blatt hängen Schilder an jedem Wiederholungszeichen, jeder Klammer und jedem Sprung. „Nein, ändern“ (oder ein Klick auf
ein Schild) öffnet rechts den Takt: Wiederholung beginnt oder endet hier, wie oft, 1. bis 3. Klammer, Segno, Coda, D.C., D.S.,
Fine. Jede Änderung steht sofort in der MusicXML (`writeSigns` in `src/omr/signs.js`, in allen Stimmen) und lässt sich
zurücknehmen. Fehlt einem Zeichen sein Gegenstück, etwa das Ende zu einer Wiederholung, sagt Leggio das (`looseSigns`).

Bei PDFs aus einem Notensatzprogramm trägt Leggio Klammern (`printedEndings`), Segno, Coda, D.S. und D.C. (`printedJumps`) nach
dem Erkennen selbst ein, einmal je Stück und nur, wenn jeder Sprung sein Ziel hat (`takePrinted`). Strg+Z nimmt es zurück, was
man selbst setzt, bleibt. Nach einem D.S. oder D.C. gilt die übliche Lesart: Wiederholungen nicht noch einmal, gleich die letzte Klammer.
Sprünge stehen oft nur als Wort im Druck („D.C. al Fine“, „To Coda“, „(to Outro)“ und „(Outro)“) und fehlen nach dem Erkennen.
Steht so ein Wort im Text der PDF und würde es die Reihenfolge ändern, nennt Schritt 4 die Stelle und baut den Sprung auf
Wunsch ein (`printedJumps`). Ein „To Coda“ ohne D.C. und D.S. gilt beim letzten Mal in der Wiederholung, die es umschließt
(`unfoldSteps` in `src/score/playorder.js`): „Takt 1 bis 20“, „noch einmal Takt 5 bis 12“, „Coda: Takt 21 bis zum Schluss“.

Auch ohne Nachfrage ergänzt `src/score/playorder.js` beim Lesen jeder MusicXML, was sich eindeutig ergibt (Fälle mit Lösung in
`test/playorder.test.mjs`):
- **Klammern:** eine „1.“ ohne „2.“, eine Klammer ohne Anfang oder Ende, eine zu kurz gezeichnete „1.“, eine „2.“, in der gleich
  die nächste Wiederholung beginnt. Kein Takt fällt dabei aus dem Ablauf.
- **Sprünge, die nur gedruckt dastehen** (ohne `<sound>`): „D.C.“, „D.S.“, „Fine“, „To Coda“, Segno, Coda. Steht das Wort bis zu
  zwei Takte vor dem Ende des Abschnitts, gilt es erst dort. Nach „Menuetto D.C.“ ohne „Fine“ endet das Stück vor dem Trio.
- **Im Zweifel nichts:** ein D.S. ohne Segno und ein D.C. nach einem Wechsel der Taktart (vielleicht ein neuer Satz) bleiben ohne
  Wirkung, bis man sie in Schritt 4 setzt. Was falsch gedeutet ist, lässt sich dort abschalten.

Verglichen mit vorher ändert sich der Ablauf bei 17 von 934 Dateien (music21-Korpus, LilyPond-Testreihe, Trainingsstücke),
einzeln durchgesehen. In 7 davon fielen bisher Takte ganz aus.

**Tempo** steht in Schritt 4 unter der Spielreihenfolge, mit Notenwert und Zahl. Es kommt aus der MusicXML oder, wenn dort nichts
steht, aus dem Text der PDF („♩ = 120“, `tempoFromText` in `src/score/tempo.js`). Eine Änderung landet als Metronomangabe in der
MusicXML und gilt danach auch beim Spielen.

**Taktgerüst** (`src/score/skeleton.js`): Unter „Taktgerüst“ stehen alle Eckdaten: Zahl der Takte und Auftakt, Taktart- und Tonartwechsel, Wiederholungen, Volten,
D.C./D.S./Fine/Coda, die daraus folgende Spielreihenfolge und welche Takte auf welchem System
liegen; Takte ohne Platz im PDF unterbrechen ein System sichtbar. Ohne PDF-Zuordnung kommen die
Systeme aus den Umbrüchen der MusicXML. Ein Klick auf einen Eintrag springt an die Stelle. „Ja, stimmt“ hält die
Bestätigung fest. Ändert sich danach eine dieser Eckdaten (etwa weil ein Wiederholungszeichen
korrigiert wurde), verfällt die Bestätigung und Schritt 4 fragt wieder. Das ist wichtig fürs
Blättern: Der Blattwender folgt der Spielreihenfolge, ein fehlendes `:‖` lässt ihn falsch springen.

Beide Ideen stammen aus dem Prüfprozess der
[MirrorMind Public Shelf](https://github.com/AICoevolution/mirrormind-public-shelf): dort wird aus
dem Druck zuerst ein Taktgerüst festgehalten (Taktzahl, Taktart, Auftakt, Wiederholungen mit
Bild-Beleg), danach jeder Takt auf seine Länge geprüft, und erst dann werden Noten verglichen.

#### Notenzeichen aus der PDF

PDFs aus Notensatzprogrammen enthalten Köpfe, Vorzeichen und Schlüssel als Zeichen mit genauer Lage. Leggio
liest sie beim Öffnen (`src/omr/pdfglyphs.js`) und gleicht jede Note damit ab (`src/omr/printcheck.js`), ohne KI:

- **Taktart, Tonart und Schlüssel am Zeilenanfang** kommen zuerst (`src/omr/printhead.js`). Liest Audiveris sie falsch,
  passt sonst kaum eine Note zum Druck, der Abgleich fällt aus, und jeder Takt ginge an Claude. Ein Tonartwechsel mitten in der
  Zeile fällt weg, wenn im Druck keiner steht: Audiveris hält ein ♯ vor der ersten Note gern für eine Tonart.
- **Vorzeichen und Schlüssel** ergeben die gedruckte Tonhöhe, auch bei übersehenen Schlüsselwechseln. Ein
  Vorzeichen gilt für den Ton bis zum Taktende, nicht für die Höhe in der Zeile: Hinter einem Schlüsselwechsel liegt dort ein anderer Ton.
- **Ganze Takte** liest `src/omr/printread.js` aus Hälsen, Balken, Fähnchen, Punkten, Pausen, N-tolen-Ziffern,
  Haltebögen und 8va-Linien. Die Zählzeiten stehen nicht in der PDF und werden gesucht. Nur wenn der Takt dabei
  aufgeht und jeder Kopf untergebracht ist, gilt die Lesung; sonst bleibt der Takt bei den einzelnen Prüfungen.
  Kleine Noten am normalen Balken (etwa „l.h.“) zählen voll mit, Vorschläge mit eigenem dünnerem Balken nicht.
- **Von selbst** trägt Leggio das nach dem Erkennen und beim Öffnen eines gespeicherten Stands ein, noch vor Claude
  (`correctByItself` in `studio.js`, `src/omr/printapply.js`). Ein Strg+Z nimmt alles zurück; danach und bei
  selbst geladener MusicXML bleibt es beim Knopf „N Takte nach der PDF korrigieren“. Beides schreibt
  auch Lage neuer Noten und Umfang der 8va. Ausgenommen sind von Hand geänderte Takte, solche mit „Takt passt“ und
  Einträge mit „Kein Fehler“. Bindebögen kommen aus der PDF; bei geändertem Rhythmus werden Balken nach
  Zählzeiten neu gesetzt, Balken über beide Zeilen gehen verloren.
- **Taktzählung zuerst** (`src/omr/printmeasures.js`): Jeder gedruckte Takt bekommt genau einen Takt der Partitur. Audiveris übersieht
  Taktstriche, verschluckt Takte oder zählt Schlüssel und Taktart vor einem Wiederholungszeichen als Takt; danach passt keine Note mehr.
  Korrekturen, Häkchen und Vorschläge ziehen mit um. Fiele dabei ein von Hand bearbeiteter Takt weg, bleibt alles, wie es ist.
  Gezählt wird nur, wenn jede Zeile sicher feststeht. Zeichnungen und Titelbilder zwischen den Notenseiten, deren Schraffuren wie kurze
  Notenzeilen aussehen, fallen deshalb vorher weg (`dropPictures` in `printbars.js`); eine eingelegte gescannte Notenseite bleibt.
- **Quartett und Orchester**: Audiveris lässt in einer einzelnen Stimme mitunter einen Takt weg; er kommt vor allem anderen als Pause zurück
  (`evenParts` in `printmeasures.js`), sonst stünde die Stimme verschoben und der Abgleich fiele ganz aus. In einem Scan bleibt die Pause stehen.
  Die Tonart gilt je Stimme, weil Klarinetten und Hörner eine andere Vorzeichnung haben (`staffFifths`), auch bei Wechseln in der Zeile. Tremolostriche sind keine Balken; die
  Note behält ihren Wert, das Tremolo selbst steht nicht in der Lesung. Gemessen an sechs Orchestersätzen (Ausschnitte, 11 bis 20 Zeilen): 135 von 135
  Takten stimmen in allen Zeilen, vorher 105. Zehn Streichquartette: 617 von 717, vorher 464; offen ist vor allem, was Audiveris gar nicht erkennt.
- **Mehrere Sätze in einer PDF** (`src/omr/movements.js`): Audiveris schreibt je Satz eine eigene Datei. Leggio hängt sie aneinander und zählt die Takte durch.
  Stimmen, die in einem Satz schweigen, bekommen dort Pausen. Am Satzanfang steht `id="satz-2"` am Takt: Wiederholungen und Da capo bleiben in
  ihrem Satz, und die gedruckten Taktzahlen dürfen neu anfangen. homr kennt keine Sätze, dort fehlt diese Angabe. Gemessen an zwei ganzen Quartetten:
  Mozart KV 157 (3 Sätze) 377 von 378, Haydn op. 64 Nr. 5 (4 Sätze) 461 von 464 Takten ganz richtig, vorher kam nur der erste Satz an.
- **PDFs von macOS** ziehen alle fünf Notenlinien in einem Pfad; `pdfglyphs.js` zerlegt ihn.
- **LilyPond** (`src/omr/lilypond.js`; die meisten freien Noten, etwa von Mutopia): Die Zeichencodes sind in jeder Datei andere, nur die
  Namen in der eingebetteten Schrift sagen, was ein Zeichen ist. LilyPond zeichnet vieles doppelt, Hälse als Rechtecke, Taktstriche und
  Balken in Stücken; das wird zuerst vereinheitlicht. „8va“ und Triolenziffern sind dort gewöhnlicher Text.
- **Zeichen an der Form erkennen** (`src/omr/glyphshape.js`, `shapemarks.js`, `fontoutline.js`): Zuerst zählt der Name eines Zeichens in der
  Schrift, dann sein Code (SMuFL, Unicode, Sonata). Was beide nicht verraten, sagt der Umriss, verglichen mit 18 freien Notenschriften.
  So sind unbekannte Notenschriften lesbar und PDFs, in denen die Zeichen nur gefüllte Pfade sind (abcm2ps, Verovio im Browser, in Kurven
  gewandelter Satz). Maßstab sind die fünf Notenlinien der Seite, ohne sie wird nichts gedeutet. Weil ein „o“ im Liedtext wie eine Halbe
  aussieht, muss sich eine Schrift erst als Notenschrift ausweisen: durch bekannte Codes oder durch Köpfe, Vorzeichen und Schlüssel, die
  richtig auf den Linien sitzen. Gefüllte Pfade zählen nur auf Seiten ohne Notenschrift.
  Gemessen mit verdeckten Namen und Codes auf 715 Seiten: In Schriften ohne eigene Vorlage (Opus, Reprise, Helsinki; Maestro nur
  über das freie Finale Maestro) stimmen 99,9 % der Köpfe, 99,6 % der Vorzeichen, 99,7 % der Schlüssel und Pausen, 99,1 % der
  Fähnchen und 99,0 % der Punkte. Schwach bleiben dort Akzente (Reprise), Fermaten, Segno, Coda und Ziffern.
  Die Vorlagen (`glyphshapes.data.js`) erzeugt `tools/zeichenformen.mjs`; hinein dürfen nur Schriften unter der SIL Open Font License.
- **N-tolen ohne Ziffer** (`src/omr/hiddentuplets.js`): Nur wenn ein Takt mit den gedruckten Werten nicht aufgeht, probiert Leggio, ob gleiche
  Gruppen Triolen (im 6/8, 9/8, 12/8 Duolen) sind. Es muss genau aufgehen, und was untereinander steht, muss zugleich klingen.
  Gemessen an acht Sätzen von Beethoven und Debussy: 803 von 814 Takten ganz aus der PDF, der Rest ist als offen markiert.
- **Vollständigkeit** (`src/omr/printcover.js`): Alle übrigen Prüfungen gehen von dem aus, was gelesen wurde, und finden nur Falsches.
  Hier geht es vom Druck aus: Jedes Zeichen muss beim Lesen gebraucht worden sein oder einen bekannten anderen Zweck haben. Bleibt eines
  übrig, ist der Takt offen („Unvollständig“), ebenso jeder Takt, der sich nicht ganz lesen lässt. Unbekannte Zeichen einer Notenschrift
  gelten nie als Beiwerk (`nameGlyph`), und Hälse oder Hilfslinien ohne Kopf verraten Köpfe, die Leggio gar nicht sieht. Dazu kommen die
  gedruckten Taktzahlen am Zeilenanfang. Anlass war eine zweite Stimme in kleinen Köpfen aus einer anderen Schrift, die niemand vermisste.
- **Leadsheets** (`src/omr/printlayers.js`): Rhythmusstriche über der Zeile samt Hälsen, Balken und Pausen gehören zur Begleitung, Striche in der
  Zeile sind Zeit ohne Töne, Wiederholungszeichen in der Zeile holen die Noten der Takte davor.
- **Läufe ohne Notenwerte** (`bareRun` in `src/omr/printread.js`): In freien Teilen („tempo rubato“) stehen manchmal nur Köpfe, ohne Hals und Balken.
  Ab drei in Folge gelten sie als Sechzehntel, wenn im Takt alles nacheinander klingt. Das ist eine Annahme, die Zusammenfassung nennt sie. Geht der Takt damit nicht auf, ist er so lang
  wie sein Inhalt: In der MusicXML steht dort ein unsichtbares `<senza-misura/>`, im nächsten gewöhnlichen Takt wieder die Taktart. Wiederholungszeichen
  übernehmen auch die Länge. Anlass: „All Was Well“, vorher 29 von 131 Takten offen, danach keiner.
- **Einzeln gemeldet** werden gedruckte Köpfe ohne Note, Noten ohne Kopf, Noten unter einer 8va, die noch in
  Druckhöhe eingetragen sind, und Töne, bei denen ein Haltebogen über den Taktstrich entscheidet.
- **Wellenlinien** vor gebrochenen Akkorden (`src/omr/arpsigns.js`) kommen beim Schritt „Übernehmen“ dazu. Von 140 in
  drei Sibelius-PDFs trug Audiveris 84 ein, danach stehen alle 140 an ihrem Akkord. Enthält die PDF keine bekannten Wellenzeichen, bleibt, was Audiveris erkannt hat.
- **Lautstärkezeichen, Gabeln, Akzente und Staccato** (`src/omr/loudsigns.js`) richten sich gleich nach dem Erkennen nach der PDF:
  Was nicht gedruckt ist, fällt weg, was fehlt, kommt dazu. Audiveris erfindet mitunter ein p und übersieht Akzente. Das gilt nur für
  Seiten, deren Noten aus einer bekannten Notenschrift stammen. Akzente über Rhythmusstrichen gehören zur Begleitung und zählen nicht.
- **Akkordsymbole** (`src/omr/chordsigns.js`) kommen gleich nach dem Einlesen dazu, denn weder Audiveris noch homr liefert sie:
  je Name ein `<harmony>` auf der Zählzeit, über der er steht, notfalls ohne Note darunter. Takte mit von Hand geänderten
  Akkorden bleiben. Gelesen werden die Akkordschriften von Sibelius und gewöhnlicher Text, wenn fast nur Akkorde darin stehen.
  Gemessen an zwei Leadsheet-Seiten (Sibelius, Reprise): alle 80 Akkorde; drei Klavierstücke ohne Akkorde: keiner erfunden.
- **Notenlinien und Taktstriche** (`src/omr/printbars.js`) richten sich nach den Linien der PDF, wenn sie dort als Linien
  stehen. In handschriftlichem Notensatz hält das Bild sonst Hälse und Vorzeichen für Taktstriche.
- **Tempowörter, Metronomangaben und Fermaten** (`src/omr/temposigns.js`) kommen beim Schritt „Übernehmen“ in die
  MusicXML, weil Audiveris Wörter wie „rit.“ oder „a tempo“ weglässt: als `<words>` im gedruckten Wortlaut vor der Note,
  an der sie stehen, spätere Metronomangaben mit `<sound tempo>`, eine gestrichelte Linie dahinter als `<dashes>`.
  Fermaten, die nicht gedruckt sind (oft eine verlesene N-tolen-Klammer), fallen weg. Wie stark ein „rit.“ bremst, steht nicht darin.
  „Swing“, „Shuffle“ und „Straight“ kommen ebenso hinein, dazu `<sound><swing>` für andere Programme.
- **Claude** wird nur noch nach Takten gefragt, die sich nicht vollständig aus der PDF lesen lassen. Offene Vorschläge
  zu Takten, in denen Partitur und PDF übereinstimmen, fallen weg. Sehen mindestens 60 % der Takte falsch aus, warnt Leggio vor dem Lauf.
- **Der Vorabscan** läuft hier nicht. Seine Vorschläge für kleine Köpfe und Balken gelten nicht: Audiveris hält damit
  Taktart-Ziffern für Vorschlagsnoten und verliert Schlüssel und Takte. Von Hand lassen sie sich weiter einschalten.

Ist dieser Abgleich möglich, ersetzt er die Pixelprüfung der Köpfe und Vorzeichen in der Prüfliste. Gelesen
werden Schriften mit SMuFL-Belegung (Bravura, Leland …) und mit der alten Sonata-Belegung (Opus, Reprise, Maestro,
Petrucci). Bei Scans, in Pfade umgewandelten Noten oder anderen Schriften bleibt es bei der Pixelprüfung.
Dort lässt sich nicht nachzählen, ob etwas fehlt; die Zusammenfassung sagt das ausdrücklich.
Gemessen an zwölf Leadsheets eines Bandes (Sibelius, Reprise): 1.376 Takte, davon 1.346 vollständig gelesen; die 29 Takte freies Spiel in „All Was Well“ liest Leggio seither auch. Offen bleibt einer, in dem fünf Schläge in einem 4/4-Takt stehen. Macht man die kleinen Köpfe zur Probe unbekannt, fallen 134 von 136 Takten auf.
Gemessen bisher an vier Sibelius-PDFs (Opus): alle 43, 25, 53 und 34 Takte vollständig gelesen, je rund 0,1 s.
Dazu eine Finale-PDF (Maestro, über PDFCreator gedruckt): alle 57 Takte. Enthält eine PDF gar keine lesbaren Bögen,
bleiben die Halte- und Bindebögen der Erkennung stehen.

Die Übersicht der Vorschläge lässt sich als eine Datei exportieren, alle oder nur die kritischen
(`src/omr/proposalexport.js`): Bilder, Prüfungen, Änderungen und die Lesungen als JSON samt MusicXML.

### 4. KI-Prüfung (Validator)
In der Oberfläche: Schritt 3, „Claude prüfen lassen“. Pro System gehen drei Dinge an Claude: der Original-Ausschnitt, derselbe Ausschnitt mit Overlay und
die erkannten Noten als kompakter Text (`T. 12 | Zeile 1: D5/4 [G4 B4 D5]/2 …`). Die Antwort ist
strukturiertes JSON (Takt, Zeile, Art, Schwere, Lage im Bild, „erkannt“ vs. „im Bild“). Treffer zur
selben Note wie die Pixelprüfung werden zu einem Eintrag zusammengeführt („Pixel + KI“); bei
Tonhöhenfehlern gibt es einen „Übernehmen“-Knopf.

- Standard ist **Sonnet 5.6**, zum Prüfen, zum Korrigieren und für die KI-Abschrift. Prüf- und
  Korrekturmodell sind getrennt wählbar: Opus 5.6 ist stärker und kostet das Doppelte, Haiku 5.5 ist
  sehr billig, liest aber schlechter. Gründlichkeit **mittel** (Standard) oder **niedrig** (billiger, schneller). Kosten
  werden vorab geschätzt und mitgezählt; die Schätzung ist noch nicht an echten Läufen geeicht.
- Opus 5.6 setzt voraus, dass Anthropic Anfragen 30 Tage aufbewahren darf. Ist für den API-Zugang
  „Zero Data Retention“ vereinbart, lehnt die API ab; dann bei Sonnet 5.6 bleiben.
- „nur Zeilen, in denen noch etwas offen ist“ (Standard) lässt aus, was schon aus der PDF feststeht. Bei Scans
  gehen Zeilen mit Verdacht oder offenem Befund an Claude; ausgeglichene Notenwert-Fehler findet nur die volle Prüfung.
- Falsche Taktlängen bekommt Claude als Tatsache mitgeteilt. Sagt es trotzdem „passt“, bleibt der Befund offen.
- Der Schlüssel liegt nur lokal in der Einstellungsdatei des Benutzers, außerhalb des
  Programmordners (Windows `%APPDATA%\Leggio\config.json`, macOS `~/Library/Application Support/Leggio/`,
  Linux `~/.config/leggio/`, Rechte 600), oder kommt aus `ANTHROPIC_API_KEY` bzw. `ant auth login`.
  Aufgerufen wird die API vom lokalen Node-Server, nicht vom Browser. Der Server antwortet nur auf
  `localhost`, verlangt den Kopf `X-Leggio: 1` und lehnt fremde Origins ab.
- Mit dem Python-Ersatzserver (ohne Node) gibt es keine Werkstatt-API und keinen Pfadschutz; er
  liefert den ganzen Programmordner aus (inkl. `.git`). Schlüssel liegen dort aber nicht mehr.

#### Korrekturvorschläge
Für Takte mit offenem Befund (von Claude, Pixel- oder Taktlängen-Prüfung) liest Claude den Takt neu ab.
Das passiert nach der KI-Prüfung von selbst (abschaltbar) oder über „Nur Korrekturen vorschlagen“. Claude
bekommt den Ausschnitt mit blauen Marken an den Taktgrenzen, die bisherigen Noten und den Befund,
und liefert den ganzen Takt als „Lesung“ (Schema in `src/score/takt.js`).

Kommt die PDF aus einem Notensatzprogramm, bekommt Claude die gedruckten Köpfe, Werte und Hälse des Takts als feste Vorgabe (`inkText`) und
muss nur noch ordnen, was wann klingt. Danach zählt Leggio nach: Passt der Vorschlag schlechter zum Druck als der jetzige Stand, verwirft es ihn.

**Was Claude bekommt.** Drei Bilder, frisch aus der PDF gezeichnet (`sharpBand` in `src/omr/studio.js`, dreimal so fein wie
das Seitenbild): den Takt mit etwas vom Nachbartakt, denselben Ausschnitt mit der jetzigen Lesung und die ganze Notenzeile in
Farbe, in der Tonartwechsel, Schlüssel und Bögen von nebenan zu sehen sind. Dazu die Nachbartakte in derselben Schreibweise und
gezielte Fragen (`src/omr/askabout.js`): Steht zwischen zwei gleichen Tönen am Taktstrich ein Haltebogen? Bei Scans auch die
Vorzeichen, die das lokale Netz deutlich liest. Claude nennt außerdem die gedruckte Tonart; weicht sie von der Datei ab, steht
das als Frage auf der Karte. Mit echten Antworten ist diese Fassung noch nicht gemessen. Rund 8000 Token hinein, grob 5 Cent je
Takt mit Sonnet 5.6 (Ausgabe geschätzt).

**An der MusicXML ändert sich nichts, bevor der Vorschlag bestätigt ist.** Die Karte in der Prüfliste zeigt:
- drei Bilder untereinander: „Gedruckt“ (der Ausschnitt der Seite, geänderte Stellen eingekreist), „Jetzt gelesen“
  und „Claudes Vorschlag“. Die beiden letzten setzt `src/omr/proofview.js` frisch als Noten, damit man Noten mit Noten
  vergleicht; was sich ändert, ist rot und grün hinterlegt. Beide lassen sich anhören,
- Claudes Begründung und darunter die offenen Fragen, jede mit einem Blick auf den Druck zu beantworten
  (`src/omr/proof.js`): „a' wird neu gehalten statt angeschlagen. Steht dort ein Haltebogen von der Note davor?“,
- die Änderungen in Worten („Zeile 1, Zählzeit 1: fis'' statt h'“),
- zum Aufklappen die Taktlängen und die lokalen Prüfungen: Gehört der Ausschnitt laut Claude und laut Pixelvergleich zu
  diesem Takt? Geht die Taktlänge auf? Liegen danach alle Notenköpfe auf dem Druck?

Widerspricht etwas (Stufe „Passt nicht“), heißt der Knopf „Trotzdem übernehmen“ und Enter bestätigt nicht. Nach jeder
Bestätigung wird gespeichert (Browser und `<name>.musicxml` im Noten-Ordner), Strg+Z nimmt sie samt
Datei zurück. Das Protokoll (vorher, nachher, Modell, Warnungen) steht im Prüfbericht.

**Übersicht.** Liegen mehrere Vorschläge vor, öffnet sich ein Fenster mit allen auf einmal, je einer pro Zeile mit
denselben drei Bildern nebeneinander, die dringenden zuerst. Jeder ist eingestuft (`trust` in `src/omr/correct.js`):

| Stufe | Bedeutung |
|---|---|
| Passt zum Druck | Alle Prüfungen bestanden, Taktlänge und Köpfe gehen auf, keine Frage offen |
| Kurz ansehen | Mindestens eine Frage ist offen: Haltebogen dazu oder weg, Vorzeichen nur aus der Tonart, Kopf ohne Note, entfallener Akkordton, Vorschlagsnoten, neuer Rhythmus ohne besser passende Köpfe, Claude nicht ganz sicher |
| Passt nicht | Eine Prüfung widerspricht, oder das Netz für Vorzeichen liest im Druck deutlich ein anderes Zeichen |

Claudes Selbsteinschätzung kann nur herabstufen. „Die passenden übernehmen“ schreibt sie in einem Schritt, „Alle
übernehmen“ auch die übrigen; ein Strg+Z nimmt alle zurück. „Alle neu fragen“ schickt alle offenen Takte noch einmal an Claude, nach Rückfrage mit Kosten. Gemessen an einem Scan (Arabesque 1, 21 Vorschläge, Sonnet
5.6, gegen die Mutopia-Ausgabe und den Druck): 17 stimmen, bei zweien ist nur ein Haltebogen falsch, zwei sind schlechter
als vorher. Von diesen vier landet einer unter „Passt nicht“, die drei anderen unter „Kurz ansehen“ mit der richtigen Frage;
alle „Passt zum Druck“ stimmen. Die Regeln sind an genau diesen Takten entstanden, das ist also **keine Trefferquote**. Stufe und Entscheidung (übernommen, abgelehnt,
bearbeitet) stehen im Prüfbericht unter `corrections`; daraus lässt sich später eine echte Quote rechnen.

**Taktlänge sehen.** Geht ein Takt nicht auf, steht rechts oben am Taktkasten in Rot, wie viel fehlt
(`−3/20`) oder zu viel ist (`+1/8`). Ein Klick in den Takt zeigt unten den Längenstreifen, auf den
Vorschlagskarten steht er unter „Taktlängen“: eine Reihe je Stimme, jede Note und Pause so
breit wie ihr Wert, Lücken gestrichelt, Überstand rot, Triolen und Quintolen mit ihrer Zahl. „frei“ heißt,
dass eine Nebenstimme früher endet, ohne dass die Prüfung das für einen Fehler hält
(`src/omr/rhythmstrip.js`, `lengthMark` in `src/score/rhythmcheck.js`).

**Gruppen über beide Zeilen.** Wechselt eine Quintole zwischen den Zeilen, braucht jede Zeile Pausen für die
Töne der anderen, gedruckt sind sie nicht. Fehlt nur die letzte und ist die Lücke eindeutig, ergänzt Leggio
sie (`completeTuplets`) und stuft den Vorschlag auf „Kurz ansehen“. Schlüsselwechsel und 8va-Linien bleiben beim
Neuschreiben eines Takts vor derselben Note, auch wenn sich Notenwerte davor ändern.

**Takt bearbeiten** (E, Doppelklick auf den Takt oder „Bearbeiten“ am Vorschlag): Der Takt erscheint groß aus dem
Druck, die gelesenen Noten liegen farbig darauf. Unter dem Bild steht, was noch nicht zum Druck passt (Köpfe ohne
Note, Noten ohne Kopf, andere Vorzeichen, falsche Taktlänge, verschobene Einsätze); ein Klick darauf wählt die
Stellen aus. Rechts stehen berechnete **Reparaturvorschläge**, ganz ohne KI:

- „passt“ heißt, dass Druck und Rechnung den Vorschlag stützen. „Die … passenden übernehmen“ setzt sie gesammelt.
- „unsicher“ ist nur eine Idee und **oft falsch**. Zeigen mit der Maus gibt eine Vorschau, Klick übernimmt.

Sind alle Stimmen gleich viel zu kurz, fehlt die Zeit an einer einzigen Stelle. Dann gilt jeder Vorschlag für alle
Stimmen zugleich, und unter dem Bild steht „Dem Takt fehlt …“. Ein klein gedruckter Kopf mitten in einer Gruppe (etwa
„l.h.“) zählt mit, wenn er so weit weg steht wie die Noten daneben. Wurde er als Vorschlagsnote gelesen, gibt der
Vorschlag ihm seinen Wert und rückt alles danach nach hinten (`smallNoteRepairs`).

Von Hand geht es so:

| Eingabe | Wirkung |
|---|---|
| Kopf anklicken, Rahmen ziehen, ←/→ | auswählen; Umschalt erweitert, Strg+A nimmt alle Noten |
| 1 bis 7, `.` | Notenwert von 64tel bis Ganze; ein Punkt, zwei Punkte, keiner |
| `0` | Pause daraus machen; bei Pausen: ausblenden oder zeigen (Füllpause, steht nicht im Druck) |
| ↑/↓, mit Umschalt | eine Stufe, eine Oktave (oder den Kopf senkrecht ziehen) |
| ausgewählten oder roten Kopf waagerecht ziehen | nur die Lage im Bild ändern, Ton und Zählzeit bleiben; rastet auf einem freien gedruckten Kopf ein |
| `T` | Haltebogen zur nächsten Note, auch über den Taktstrich; noch einmal nimmt ihn weg |
| `S` | Bindebogen vom ersten zum letzten ausgewählten Ton; bei nur einem Ton bis in den nächsten Takt. Noch einmal nimmt ihn weg |
| `N`, Entf | Note ins Bild setzen, löschen |
| orangen Kopf anklicken | gedruckte, nicht gelesene Note ergänzen; steht dieselbe Note rot daneben, rückt sie dorthin |
| Strg+Z, Strg+Y | zurück, wieder vor |
| Leertaste | Takt anhören, noch einmal hält an; während einer Vorschau klingt der Vorschlag |
| Enter, Umschalt+Enter | übernehmen, übernehmen und weiter zum nächsten Takt |

N-tolen, Vorzeichen, Schlüssel, 8va und 8vb, Vorschlagsnoten und Stimmen haben Knöpfe. „Vorschlagsnote“ nimmt der Auswahl ihre
eigene Zeit, noch ein Klick gibt sie zurück; „Stimme“ legt sie in eine andere Stimme derselben Zeile. 8va gilt für die
ausgewählten Noten: Die Köpfe bleiben, die Töne klingen eine Oktave höher; noch ein Klick nimmt die Linie weg. Geschrieben wird erst beim Übernehmen.

**Lage der Noten im Bild.** Bei exportierten PDFs nimmt `layoutNotes` die Köpfe aus den Zeichen der Datei, auch die hohlen.
Früher suchte es sie im Bild: Hinter Schlüssel, Vorzeichnung oder Taktart konnte ein Kreuz als Kopf gelten, und eine lange
Note lag daneben, obwohl sie richtig gelesen war. Bei Scans bleibt es bei der Bildsuche. Von Hand verschobene Noten tragen
in der MusicXML `relative-x="0"` neben `default-x` (`src/omr/places.js`) und werden nicht mehr gesucht.

**Anhören und Blinken.** „Anhören“ spielt den Takt, wie er gerade im Editor steht, „Vorher“ den Stand der Partitur; was
klingt, leuchtet im Bild und im Streifen auf. Gespielt wird die Lesung selbst (`src/omr/listen.js`) im Stücktempo, ohne
Umweg über die MusicXML. Beim Zeigen auf einen Reparaturvorschlag blinken die Noten, die er ändert, in Blau und
entfallende in Rot. Auf einer Vorschlagskarte von Claude blinken alle geänderten Noten beim Auswählen kurz, auf dem Blatt
und im Bild „Nach der Korrektur“; Zeigen oder Tippen auf eine Zeile wie „c statt cis“ lässt nur diese Note blinken. Dort
spielen „Jetzt“ und „Korrigiert“ beide Fassungen.

**Bögen.** Das Overlay, die Vergleichsbilder und der Takt-Editor zeichnen Haltebögen (dick) und Bindebögen (dünner).
Reicht ein Bogen in den Nachbartakt, läuft er über den Taktrand hinaus. Rot gestrichelt ist ein Haltebogen ohne zweites
Ende; in „Jetzt in der Partitur“ heißt rot gestrichelt „fehlt“ und rot „zu viel“, in „Nach der Korrektur“ ist blau neu.
Wer einen Haltebogen über den Taktstrich setzt oder wegnimmt, ändert den Nachbartakt mit (`src/omr/bows.js`). Bei
exportierten PDFs liest `printread.js` alle Bögen aus der Datei: Was zwei gleiche Töne verbindet, ist ein Haltebogen, der
Rest sind Bindebögen. „… nach der PDF korrigieren“ setzt fehlende und entfernt solche, die nicht gedruckt sind. Steht in
einem Takt ein Bogen, der sich nicht zuordnen lässt, bleiben seine Bindebögen, wie sie sind. Erprobt nur an einer Sibelius-PDF.

Code: Fenster `src/omr/editor.js`, Änderungen an der Lesung `readingedit.js`, Vorschläge `repairs.js`, Abgleich für die
Zeile unter dem Bild `editcheck.js`, Schlüssel in der MusicXML `clefmarks.js`. Was gedruckt ist, sammelt
`editfacts.js`: bei exportierten PDFs, deren Zeichen lesbar sind, Köpfe, Vorzeichen und Schlüssel genau aus der Datei
(`glyphmarks.js`), sonst aus dem Bild (`printmarks.js`). Bögen, Pausen, Hälse und 8va-Linien kommen immer aus dem Bild.
`node tools/reparaturen.mjs <ordner>` misst die Vorschläge der Bildsuche an Stücken mit bekannter MusicXML.

Grenzen: Eine fehlende zweite Stimme und fehlende Vorschlagsnoten werden oft nicht vorgeschlagen, Pausen und Bögen
nicht geprüft. Ändern sich Rhythmus oder Notenzahl, wird der Takt neu geschrieben. Bindebögen
bleiben dann an ihren Noten, Balken werden nach Zählzeiten neu gesetzt; Balken über beide Zeilen gehen verloren.
Ein Bindebogen über mehrere Takte lässt sich zeigen und entfernen, neu setzen nur bis in den nächsten Takt. Vorzeichnung, Taktart, Taktstriche lassen
sich hier nicht ändern.

**Akkorde von Hand:** Über den Stimmen steht im Editor die Reihe „Akkorde“. Freie Stelle antippen setzt einen Namen (`Am7`,
`F#m7b5`, `Bb/D`, `N.C.`), ein Name lässt sich antippen und ändern, leer lassen entfernt ihn. Enter übernimmt, Esc bricht ab.

### 5. Korrigieren und übernehmen
Geisterkopf anklicken → ↑/↓ eine Stufe, Umschalt+↑/↓ Halbton, Entf löschen, Enter „Takt passt“,
N nächste offene Stelle, Strg+Z rückgängig. Falsche Taktkästen (z. B. Kopfbereich vor einem
Wiederholungszeichen, falsch erkannter Taktstrich) lassen sich ignorieren oder verbinden; die
Zuordnung rückt dann nach. „Speichern und in Leggio öffnen“ legt PDF, MusicXML, Seitenzuordnung und
Prüfstand im Browser ab. Öffnet man später dieselbe PDF in Leggio, werden Noten und Seitenzuordnung
von selbst verbunden. Zusätzlich: MusicXML herunterladen, Prüfbericht als JSON.

## Notenbild-Stile

| Stil | OMR | KI-Prüfung | Empfehlung |
|---|---|---|---|
| Sauberer Druck (Verlag, Notensatzprogramm) | Audiveris, Standard-Font Bravura | Standard-Prompt | Audiveris → Pixelprüfung → KI nur bei Auffälligkeiten |
| Scan oder Kopie (IMSLP) | homr, sonst Audiveris | Prompt ignoriert Scan-Artefakte | wie oben; sehr schiefe Scans vorher begradigen |
| Handschrift, Real Book (Lead Sheet) | Audiveris mit Font *FinaleJazz* (geringe Erwartung) | Prompt kennt Akkordsymbole, Slashes, Volten | **KI-Abschrift** → Overlay → KI-Prüfung |

Ein Leadsheet als PDF aus einem Notensatzprogramm ist keine Handschrift, auch wenn es so aussieht: Noten und Akkorde stehen
als Zeichen in der Datei und werden daraus gelesen (siehe oben). Das Folgende gilt für Scans.

Zum Real Book: Audiveris unterstützt seit 5.3 die Notenfonts Finale Jazz und Jazz Perc; echte
Handschrift kann es aber kaum. Die Forschung ist hier noch jung (ISMIR 2025, „Optical Music
Recognition of Jazz Lead Sheets“: ~12 % Fehler pro Symbol selbst mit eigens trainiertem Modell;
Akkordsymbole erkennt laut Autoren noch kein OMR-System). Deshalb der KI-Weg. Bei bekannten
Standards ist es oft schneller, eine vorhandene digitale Fassung (MusicXML/MIDI) zu nehmen und
nur das Overlay prüfen zu lassen – genau das kann die Werkstatt auch.

## Leseprobe: Liest Leggio noch wie beim letzten Mal?

```
npm run leseprobe                                   alle mitgelieferten Stücke, dazu die gemerkten eigenen Ordner
npm run leseprobe -- --ordner D:\Noten --merken      eigenen Ordner aufnehmen (mehrere mit Komma)
npm run leseprobe -- --stueck elise                 nur Stücke, deren Name das enthält
npm run leseprobe -- --gruende                      zählt, warum Takte offen bleiben
```

`tools/leseprobe.mjs` liest jede PDF direkt und vergleicht mit dem gemerkten Stand: je Takt die Noten und ob Leggio ihn für verstanden hält,
dazu Spielreihenfolge und Zeichen. Ein Takt, der verstanden war und jetzt offen ist oder anders klingt, wird genannt; das Kommando endet dann mit Fehler.
Ist die Änderung gewollt, macht `--merken` sie zum neuen Stand. Liegt eine Notendatei gleichen Namens neben der PDF, steht dabei, ob die neue Lesung
zu ihr passt. 40 Stücke mit 2070 Takten dauern rund 8 Sekunden.

Der Stand der mitgelieferten Stücke (`test/leseprobe.json`) wird bei jedem `npm test` geprüft. Eigene Noten bleiben auf dem Rechner, ihr Stand liegt in
`.leggio/leseprobe.json` und kommt nicht ins Git. **Vor jeder Änderung am Einlesen** den eigenen Ordner merken, danach noch einmal laufen lassen.

Messstand (26.12.2026), direkt aus der PDF, ohne Leseprogramm. „Ganz richtig“ heißt: jeder Ton, Einsatz und jede Dauer in allen Zeilen wie in der
Notendatei des Herausgebers; „still falsch“ heißt: falsch, ohne dass Leggio den Takt zur Prüfung vorlegt.

| Stücke | ganz richtig | still falsch |
|---|---|---|
| Klassik aus dem Notensatz, zum Nachstellen benutzt | 97,1 % | 0,2 % |
| Klassik aus dem Notensatz, zur Kontrolle zurückgehalten | 95,4 % | 1,4 % |
| dieselben Stücke mit Audiveris und Abgleich (vorher) | 44,8 % | 1,7 % |
| 37 freie Klavierstücke (`samples/frei`) | 1810 von 1818 vergleichbaren Takten, 7 von 2036 offen | |

Schwächer sind Musterseiten der Notenprogramme mit absichtlich seltenen Zeichen (rund 80 % ganz richtig, kein Takt still falsch) und Lieder
(zurückgehaltene Stücke 84 % ganz richtig, 8 % still falsch).

## Prüfstand mit geprüften Referenznoten

`tools/pruefstand.mjs` misst die Werkstatt an Noten, deren Richtigkeit feststeht: den 137 von Hand
gegen den Druck geprüften Klavierstücken der MirrorMind Public Shelf (Burgmüller Op. 100,
Schumann Op. 15/68, Clementi, Bach, Grieg Op. 12, Mendelssohn …).

```
node tools/pruefstand.mjs holen [--komponist f-burgm-ller] [--max 10]
node tools/pruefstand.mjs regeln          # Fehlalarme der Taktlängen-Prüfung bei korrekten Noten
node tools/pruefstand.mjs selbsttest      # künstliche Rhythmusfehler einbauen, Trefferquote messen
node tools/pruefstand.mjs vergleich       # erkannte Noten gegen Referenz: Takte, Noten, F1
```

`holen` legt die Referenzen unter `.leggio/pruefstand/referenz/` ab (nicht im Git) und ergänzt
`quellen.csv` um den IMSLP-Link der gedruckten Vorlage (ein gefilterter Lauf ergänzt, statt zu
überschreiben). Slugs und Pfade aus dem fremden Katalog werden geprüft, Links nur als http(s)
übernommen, CSV-Zellen gegen Formeln abgesichert. Kandidaten dürfen `.musicxml`, `.xml` oder `.mxl` sein. Für einen echten Audiveris-Test:

1. PDF laut `quellen.csv` von IMSLP laden, auf die Seiten des Stücks kürzen (die IMSLP-Dateien
   enthalten oft den ganzen Band) und als `.leggio/pruefstand/pdf/<slug>.pdf` speichern.
2. `node tools/omr-batch.mjs .leggio/pruefstand/pdf` (legt `<slug>.musicxml` daneben).
3. `node tools/pruefstand.mjs vergleich --json bericht.json`.

`vergleich` ordnet die Takte per dynamischer Programmierung zu (ein fehlender Takt verschiebt nicht
den Rest) und zählt Noten als „exakt“ (Tonhöhe und Einsatz) oder „nur Tonhöhe“ (Rhythmus falsch
gelesen). Die Logik steckt in `src/score/compare.js`.

**Lizenz:** Das MirrorMind-Repo hat keine Lizenzdatei und bittet um Nennung („MusicXML digitised and
verified against the printed source by AICoevolution“). Die Werke sind gemeinfrei, die Abschriften
rechtlich nicht eindeutig. Deshalb lädt der Prüfstand sie nur lokal und Leggio liefert sie nicht
mit. Wer sie weitergeben will, fragt AICoevolution vorher nach einer Lizenz (z. B. CC BY).

## Ehrliche Grenzen

- **Audiveris** ist hier mit der echten Version 5.11 unter Linux gelaufen, die Tests nutzen eine Attrappe. Falls es
  unter Windows anders heißt oder liegt: Pfad in den Werkstatt-Einstellungen eintragen.
- **Die Claude-Aufrufe sind ohne echten Schlüssel getestet** (Antworten simuliert). Schema und
  Ablauf stimmen; wie gut Sonnet 5.6 Notenbilder liest und
  wie oft die Korrekturvorschläge stimmen, zeigt erst der echte Betrieb. Erwartung:
  Tonhöhen und fehlende Noten gut, dichte Akkorde und Rhythmen schwächer.
- **Regel- und KI-Befunde**: Eine KI-Prüfung ohne Befund hakt nur Pixel-Meldungen ab, nie
  Taktlängen-Meldungen. Diese schließt nur „Takt passt“ (Enter) oder ein Klick in der Prüfliste.
- **Pixelprüfung** sieht nur Notenköpfe auf der richtigen Höhe. Rhythmen, Bindebögen, Pausen und
  Vorzeichen prüft sie nicht. Rhythmen fängt teilweise die Taktlängen-Prüfung (siehe oben). Hohle Köpfe (Halbe/Ganze) in engen Akkorden werden bewusst nachsichtig
  bewertet, um Fehlalarme zu vermeiden.
- **Takterkennung** folgt schiefen und gewellten Notenlinien bis etwa 4° (Messwerte:
  [TAKTERKENNUNG.md](TAKTERKENNUNG.md)). Die Taktzuordnung geht von „ein Takt der Partitur = ein Kasten auf der Seite“ aus. Ausgeschriebene
  Mehrtaktpausen, Auftakte über den Zeilenumbruch oder Coda-Sprünge im Layout können die Zuordnung
  verschieben – die Werkstatt meldet die Abweichung, korrigiert wird per „Kasten ignorieren/verbinden“.
- **MIDI-Import**: eine Stimme pro System, keine Triolen, Tonart geschätzt. Gut fürs Blättern, nicht
  zum Ausdrucken.
- **KI-Abschrift** rundet Triolen auf das Sechzehntelraster, Slash-Notation wird zu Pausen.
- Die Werkstatt braucht den **Node-Server** (start.bat mit Node.js); der Python-Notbehelf liefert
  nur statische Dateien. start.bat installiert beim ersten Start einmal das Claude-SDK (`npm install`).

## Nächste Schritte (Ideen)

1. **Was beim direkten Lesen noch fehlt**: Kadenzen in kleinen Noten, Triolen über beide Zeilen mit Pausen, ausgeblendete leere
   Zeilen, Brevis. Eine einzige Zeile mit unsicheren Taktstrichen schickt heute das ganze Stück zum Leseprogramm.
2. **Weitere OMR-Backends** neben Audiveris und homr;
   das Backend-Interface (`/api/omr`) ist dafür schon getrennt.
3. **Lernende Zuordnung**: dynamische Programmierung statt „Kasten für Kasten“, damit eine
   Abweichung nicht alle folgenden Takte verschiebt.
4. **Stapel-Prüfung**: `omr-batch` plus Pixelprüfung im Node-Prozess (braucht einen PDF-Rasterer),
   dann nur noch die auffälligen Stücke von Hand ansehen.
5. **Korrekturen zurückspielen**: häufige Audiveris-Fehler pro Verlag/Stil sammeln und als
   Hinweise in den Prompt geben.

## Dateien

| Pfad | Inhalt |
|---|---|
| `einlesen.html`, `werkstatt.css`, `src/omr/studio.js` | Oberfläche und Ablauf |
| `src/omr/queue.js`, `src/ui/nebenbei.js` | Stücke nebenbei einlesen: Liste, Ablauf, Anzeige im Regal |
| `src/omr/steps.js` | die vier Schritte: was offen steht, was fertig ist, was die Haupttaste tut |
| `src/omr/staffdetect.js` | Notenlinien, Systeme, Taktstriche, Tonhöhe↔Höhe, Kopf-Nachweis |
| `src/omr/scanfix.js`, `src/omr/scanrhythm.js` | Triolen ohne gedruckte 3 in Scans: Takte auswählen, Rhythmus neu zusammensetzen |
| `src/omr/scanmarks.js` | Haltebögen, 8va und Vorzeichen in Scans am Bild berichtigen |
| `tools/scanprobe.mjs` | echte Scans einlesen und mit geprüften Noten vergleichen |
| `src/omr/pagecolor.js` | Farbe der Seite neben dem Graubild, nur für die Anzeige |
| `src/omr/notes.js` | MusicXML → Noten mit Lage, Beschriftungen, Textfassung für die KI |
| `src/omr/geometry.js` | Takte ↔ Kästen, Noten platzieren, Pixelprüfung, Seitenzuordnung |
| `src/omr/inkcheck.js`, `accnet.js` | Gegenprobe: übersehene Köpfe, Vorzeichen im Bild |
| `src/omr/suspicion.js` | Fehlerverdacht je Takt, siehe [VERDACHT.md](VERDACHT.md) |
| `src/omr/overlay.js` | Geisterköpfe zeichnen, Klicktreffer |
| `src/omr/edit.js` | Korrekturen in die MusicXML schreiben |
| `src/omr/pdfglyphs.js`, `src/omr/printcheck.js` | Notenzeichen aus der PDF lesen und mit der Partitur abgleichen |
| `src/omr/glyphshape.js`, `src/omr/shapemarks.js`, `src/omr/fontoutline.js` | Notenzeichen an der Form erkennen; Umrisse und Namen aus der eingebetteten Schrift |
| `src/omr/lilypond.js`, `src/omr/hiddentuplets.js` | Schrift und Satzweise von LilyPond; Triolen und Duolen ohne Ziffer |
| `src/omr/printengine.js`, `src/omr/printstaves.js`, `src/omr/printskeleton.js` | exportierte PDF ohne Leseprogramm lesen: Ablauf, Notenzeilen, leere Partitur |
| `src/omr/printhead.js` | Taktart, Tonart und Schlüssel am Zeilenanfang aus der PDF |
| `src/omr/temposigns.js` | Tempowörter, Metronomangaben und Fermaten aus der PDF in die MusicXML schreiben |
| `src/omr/arpsigns.js` | Wellenlinien vor gebrochenen Akkorden aus der PDF in die MusicXML schreiben |
| `src/omr/loudsigns.js` | Lautstärkezeichen, Gabeln, Akzente und Staccato der MusicXML nach der PDF richten |
| `src/omr/pedalsigns.js` | Haltepedal aus der PDF: „Ped.“ und Stern, Pedallinien |
| `src/omr/chordsigns.js` | Akkordsymbole aus der PDF in die MusicXML schreiben, Akkorde eines Takts ändern |
| `src/omr/printmeasures.js` | Takte der Partitur den gedruckten Takten zuordnen, Korrekturen mit umziehen |
| `src/omr/movements.js` | mehrere Sätze zu einer Partitur zusammenfügen |
| `src/omr/printlayers.js` | Zeichen den Systemen zuordnen, Begleitstriche und Wiederholungszeichen erkennen |
| `src/omr/printcover.js` | Vollständigkeit: gedruckte Zeichen, die niemand gebraucht hat, und gedruckte Taktzahlen |
| `src/omr/printbars.js` | Notenlinien, Zeilenende und Taktstriche nach den Linien der PDF richten |
| `src/omr/correct.js` | Korrekturvorschlag: anwenden, Unterschied in Worten, lokale Prüfungen |
| `src/score/takt.js` | „Lesung“ eines Takts (JSON) prüfen und in die MusicXML schreiben |
| `src/omr/transcription.js` | KI-Abschrift (JSON) → MusicXML |
| `src/omr/store.js` | Ablage im Browser (IndexedDB) |
| `src/score/midifile.js`, `src/score/writer.js` | MIDI lesen, MusicXML schreiben (inkl. Akkordsymbole) |
| `tools/api.mjs`, `tools/prompts.mjs`, `tools/audiveris.mjs`, `tools/homr.mjs` | lokale API, Prompts/Schemata, Aufruf von Audiveris und homr |
| `tools/reread.mjs`, `tools/graypng.mjs` | Zeilen, in denen homr etwas übersehen hat, einzeln nachlesen; Ausschnitte aus Seitenbildern |
| `tools/omr-batch.mjs` | viele PDFs auf einmal erkennen |
| `tools/prescan.mjs`, `src/omr/prescan.js`, `tools/eval-prescan.mjs` | Vorabscan: Merkmale → Audiveris-Schalter, Seitenstreifen, Messstand |
| `src/score/rhythmcheck.js` | Taktlängen-Prüfung |
| `src/score/skeleton.js` | Taktgerüst (Eckdaten, Spielreihenfolge in Worten, Takte je System) |
| `src/omr/signs.js` | Wiederholungen, Klammern, Sprünge und Tempo in der MusicXML ändern |
| `tools/leseprobe.mjs`, `test/leseprobe.json` | feste Vergleichsprobe über alle Stücke |
| `src/score/compare.js`, `tools/pruefstand.mjs` | Vergleich mit Referenznoten, Prüfstand |
| `test/pruefung.test.mjs` | Tests für Taktlängen, Taktgerüst und Vergleich |
| `test/printengine.test.mjs`, `test/helfer/stichel.mjs` | Tests für das direkte Lesen; ein kleiner Notenstecher setzt die Seiten dafür |
| `test/signs.test.mjs` | Tests für Wiederholungen, Klammern, Sprünge und Tempo |
| `test/correct.test.mjs`, `test/takt.test.mjs` | Tests für Korrekturvorschläge und Takt-Lesung |
| `test/midi-import.test.mjs`, `test/omr.test.mjs` | Tests (synthetische Notenseite, MIDI, Schreiber, Korrekturen) |
