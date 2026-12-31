<h1 align="center"><img src="icons/leggio.svg" width="96" alt=""><br>Leggio</h1>

<p align="center">Ein digitales Notenpult fürs Klavier. Es hört zu und blättert für dich um.<br>
Kostenlos und ohne Konto. Läuft auf deinem eigenen Rechner.</p>

<p align="center"><img src="docs/leggio-vorstellung.webp" width="860" alt="Acht Folien stellen Leggio vor: umblättern, PDFs lesen, üben, Akkorde, freie Stücke, Tablet, kostenlos"></p>

<p align="center"><a href="#ausprobieren">Ausprobieren</a> · <a href="#was-leggio-kann">Funktionen</a> · <a href="#offene-to-dos">Offene To-dos</a></p>

**In English:** Leggio is a free sheet music stand for pianists. It listens through the microphone or MIDI, follows your
place in the score and turns the page for you. It also reads PDF scores, suggests fingerings, shows chords and mirrors to a
tablet. It runs locally in your browser on Windows, macOS or Linux, in English or German. Still a prototype: following a
real piano through a microphone has not been tested yet.

## Was Leggio kann

### Spielen, ohne die Hände von den Tasten zu nehmen

Leggio hört über das **Mikrofon** oder per **MIDI** zu, markiert den Takt, in dem du gerade bist, und blättert etwa zwei Schläge
vor dem Seitenende um. Bei Wiederholungen blättert es auch zurück. Bei falschen Tönen und Pausen soll es die Stelle
behalten, und ist es sich unsicher, blättert es lieber nicht. Von Hand geht es immer: Tasten, Wischen, Bluetooth-Pedal oder eine
kurze Kopfbewegung vor der Kamera.

![Spielansicht: links das Pult, daneben zwei Seiten der Arabesque, der gespielte Takt ist markiert](docs/screenshots/12-pult-spielen.png)

### Üben

Zwei Takte antippen, und Leggio bleibt in diesem Bereich. Beim Üben zählt es mit, wo du neu ansetzt oder zögerst, und
wiederholt diese **schweren Stellen** mit dir. Es merkt, wenn du nur eine Hand spielst. Zum Anhören spielt es das Stück mit
Flügelklang vor, laut und leise wie in den Noten, und jede Stimme lässt sich leiser stellen oder stummschalten.

### Fallende Tasten

Mit der Taste `F` wird das Stück zum Spiel: Die Noten fallen auf eine Klaviatur, und Leggio wartet, bis du richtig spielst. Es hört
über Mikrofon oder E-Piano zu, oder du tippst die Tasten auf dem Bildschirm. Das geht auch mit Liedern, die du mit Strg+V einfügst.
Aussehen, Effekte und Farben kannst du wählen. An einem echten Klavier, E-Piano oder Tablet ist das Spiel noch nicht getestet.

![Fallende Tasten: farbige Balken fallen auf eine Klaviatur, getroffene Tasten glühen, die nächste ist beschriftet](docs/screenshots/19-fallende-tasten.png)

### Klavier lernen und freie Stücke

Ein kleiner Kurs führt in 16 Schritten vom ersten Ton bis „Stille Nacht“ mit beiden Händen. Dazu liegen 37 gemeinfreie
Klavierstücke bereit, von Petzolds Menuett bis zu Debussys Arabesque.

![Klavier lernen: die ersten Schritte für die rechte Hand, die linke Hand und beide Hände](docs/screenshots/15-klavier-lernen.png)

### Eigene Noten einlesen

Damit Leggio mitlesen kann, muss es die Noten kennen, nicht nur ihr Bild. Saubere PDFs aus einem Notensatzprogramm liest es in
Sekunden selbst. Für Scans nutzt es die freien Programme homr oder Audiveris, die du dazu installierst. Danach vergleicht es das Ergebnis mit dem
Druck und legt dir unsichere Takte zur Prüfung vor. Wer mag, lässt schwierige Takte von Claude prüfen; das kostet etwas und
braucht einen eigenen Schlüssel. Anleitung: [docs/WERKSTATT.md](docs/WERKSTATT.md)

![Noten einlesen: erkannte Notenköpfe liegen grün über dem Druck, keine Stelle ist mehr offen](docs/screenshots/16-einlesen.png)

### Eintragen und verstehen

Fingersätze, Zeichen, Text und Stift direkt aufs Blatt, auf Wunsch schlägt Leggio **Fingersätze** vor. Es schreibt **Akkorde** an die Noten und
zeigt sie als Griff. Spielanweisungen wie „stringendo“ erklärt es auf Antippen.

![Für Elise mit Akkordnamen, darüber die Karte mit dem Griff für a-Moll](docs/screenshots/17-akkorde.png)

### Tablet als Notenpult

<img src="docs/screenshots/18-tablet.png" width="300" align="right" alt="Leggio hochkant auf dem Tablet, die Tasten stehen unten">

Im Regal „Tablet verbinden“ drücken und den QR-Code scannen. Das Tablet zeigt die Noten im Browser, markiert die Stelle und
blättert mit, während der Laptop im Raum steht und zuhört. Es braucht nur dasselbe WLAN, kein Konto und keine App. Übertragen wird kein
Bildschirmvideo, deshalb bleiben die Noten scharf.

Mehr dazu: [docs/TABLET.md](docs/TABLET.md)

<br clear="right">

### Regal

Die Startseite zeigt alle Noten aus einem gewöhnlichen Ordner (`Dokumente\Leggio`). Dateien ziehst du einfach hinein: PDF, MusicXML, MIDI
oder capella (`.capx`). Mappen sind Unterordner, Gelöschtes bleibt 30 Tage im Papierkorb.

![Regal: links Suche, Kurs und freie Stücke, rechts die eigenen Stücke](docs/screenshots/13-regal.png)

## Ausprobieren

1. [Leggio herunterladen](https://github.com/Merakulax/leggio/archive/refs/heads/main.zip) und entpacken.
2. [Node.js](https://nodejs.org) installieren, falls es noch fehlt.
3. `start.bat` doppelklicken (macOS und Linux: `./start.sh`). Der Browser öffnet `http://localhost:8765/`.
4. Links **„Freie Stücke“** öffnen, ein Stück wählen und **„Vorspielen“** drücken. Leggio spielt, markiert die Stelle und blättert
   um, auch ohne Klavier.
5. Am Klavier: **„Zuhören“** drücken und losspielen.

Automatisch getestet werden Firefox und Edge unter Windows. Mit Python statt Node.js läuft nur der Blattwender, ohne Einlesen, Noten-Ordner und Tablet. Der
ausführliche Testplan steht in [docs/TESTEN.md](docs/TESTEN.md).

**Was bleibt auf deinem Rechner?** Noten, Eintragungen, Mikrofon- und Kamerabild. Nur wenn du einen eigenen Claude-Schlüssel hinterlegst, gehen
Notenausschnitte an Anthropic. Beim Erkennen von Scans passiert das dann von selbst, solange du es nicht abschaltest.

## Wie weit ist es?

Leggio ist ein Prototyp, an dem gerade viel passiert (Stand: 28. Dezember 2026). Das ist gemessen, das nicht:

| Was | Ergebnis | Wie gemessen |
|---|---|---|
| Stelle in den Noten finden, mit 10 % falschen, fehlenden und zusätzlichen Tönen | 100 % der Zeit höchstens einen Takt daneben | simuliertes Spiel, zwei Demo-Stücke |
| Beim Üben acht Takte zurückspringen | 97 % | ebenso |
| Töne über das Mikrofon erkennen | 89 % richtig, 90 % gefunden | künstlicher Klavierklang, Demo-Menuett |
| Saubere Klavier-PDF einlesen | 95 % der Takte ganz richtig | zurückgehaltene Stücke |
| Alte Scans einlesen | 86,5 % der Takte fehlerfrei | 17 zurückgehaltene Scans |
| Tablet im WLAN: Anzeige, Mitblättern, Kopfbewegung | funktioniert | am echten Tablet benutzt, nicht gemessen |
| **Echtes Klavier über Mikrofon oder MIDI** | **noch offen** | – |

Der erste Test am echten Klavier entscheidet, wo nachgeschärft werden muss. Raumklang, Lüfter und Sprache machen es schwerer als jede
Simulation. Mehr Zahlen: [Mithören](docs/MITHOEREN.md), [Einlesen](docs/WERKSTATT.md).

## Offene To-dos

**Als Nächstes: raus aus der Simulation**

- [ ] Am echten Klavier testen: Mikrofon im Zimmer, laute und sehr leise Stellen
- [ ] MIDI mit einem echten E-Piano testen
- [ ] Das Tablet selbst zuhören lassen: Mikrofonqualität, Sprachfilter von Android, Akku
- [ ] Zwinkern und Kopfbewegung mit Brille und bei Konzertlicht prüfen
- [ ] „Fallende Tasten“ am echten Klavier, am E-Piano und am Tablet spielen
- [ ] Den Klavierkurs mit echten Anfängern ausprobieren

**Mitlesen**

- [ ] Lange Triller und Tremolo, bei denen die Stelle kurz verrutscht
- [ ] Leadsheets, zu denen man eine eigene Begleitung spielt
- [ ] Verschachtelte Wiederholungen und solche mitten im Takt

**Noten einlesen**

- [ ] Scans: unklare Vorzeichen, Haltebögen im Takt, verschobene Einsätze bei mehreren Stimmen
- [ ] Schiefe Scans gerade drehen
- [ ] Orchesterpartituren, in denen leere Zeilen weggelassen sind
- [ ] Messen, ob Claude mit den schärferen Bildern besser korrigiert

**Tablet und Handy**

- [ ] Entscheiden, ob Leggio auch ganz ohne Laptop laufen soll. Zuhören und Blättern klappen in einer Probe schon, es fehlen der Start ohne Netz und
      ein Weg, Stücke auf dem Gerät zu behalten

**Projekt**

- [ ] Lizenz festlegen und `LICENSE`-Datei ergänzen

**Ideen für später**

- [ ] Digitalpianos und Flügel mit eingebauter Elektronik ansteuern, nicht nur abhören
- [ ] Freies Spiel aufnehmen und als Noten ausgeben
- [ ] Tonart eines Stücks bestimmen und anzeigen
- [ ] Orchester: einzelne Instrumente stummschalten und hervorheben

Fehler gefunden oder eine Idee? [Schreib ein Issue](https://github.com/Merakulax/leggio/issues). Besonders hilfreich sind Berichte vom echten Klavier.

## Nachschlagen

<details>
<summary><b>Alle Funktionen und ihr Stand</b></summary>

| Funktion | Stand |
|---|---|
| PDF per Drag & Drop oder Öffnen-Dialog, eine bis drei Seiten nebeneinander, ganze Höhe/Breite oder neu umbrochene Zeilen | ✅ |
| MusicXML / .mxl, neu gesetzt mit OpenSheetMusicDisplay, **Takt-Zoom** (1–8 Takte pro Zeile + Zoom) | ✅ |
| **capella-Dateien (.capx)** hineinziehen, öffnen oder in den Noten-Ordner legen; Leggio wandelt sie beim Öffnen um, die Datei selbst bleibt unverändert (das alte `.cap` geht nicht) | ✅ |
| Touch: wischen, mit zwei Fingern zoomen, mit Stift oder Finger schreiben, radieren, rückgängig | ✅ am Tablet benutzt, mit Stift ungetestet |
| **Klavier lernen**: Kurs in 16 Schritten vom ersten Ton bis „Stille Nacht“ mit beiden Händen; je Schritt eine kurze Erklärung mit den neuen Tasten, Leggio hört zu und bietet am Ende den nächsten an | ✅ gebaut, mit echten Anfängern ungetestet |
| **Fallende Tasten** (`F`): Noten fallen auf eine Klaviatur, Leggio wartet auf den richtigen Griff; auch mit eingefügten Liedern, Aussehen wählbar | ✅ gebaut, an Klavier, E-Piano und Tablet ungetestet |
| **Freie Stücke**: gemeinfreie Klaviermusik in drei Stufen, mit Druck und Noten zum Mitlaufen, ohne Internet | ✅ |
| PDF **und** MusicXML zusammen laden: PDF wird angezeigt, MusicXML steuert die Verfolgung | ✅ |
| Eingang **Mikrofon** → eigene polyphone Noten-Erkennung → MIDI-artige Note-Events | ✅ mit künstlichem Klang und aufgenommenen Einzeltönen getestet, am echten Klavier noch nicht |
| Eingang **MIDI** (Web MIDI, Hot-Plug, Sustain-Pedal) | ✅ (gebaut, mangels Gerät nicht live getestet) |
| Score Following: Tempo, Verspieler, Pausen, Wiederholungen/Volten/D.C., Neuanfang an beliebiger Stelle | ✅ |
| **Metronom** (`M`), auch ohne Stück und allein am Tablet: Tempo eingeben, tippen oder vom Stück übernehmen, im Lauf ändern; fünf Klänge, beim Zuhören ein heller, den das Mikrofon überhört | ✅ am echten Klavier und Tablet ungetestet |
| **Vorspielen mit Tempowechseln**: neue Metronomzahlen, rit., accel., a tempo, Fermaten; abschaltbar beim Tempo | ✅ |
| **Vorspielen, laut und leise**: p, f, Gabeln, cresc./dim., Akzente, Staccato und Pedal, wie sie in den Noten stehen; das Pult zeigt, welches Zeichen gerade gilt. Ohne Zeichen klingt alles gleich laut. Abschaltbar unter „Klang“ | ✅ |
| **Lebendig spielen** (ab Werk aus): Oberstimme tritt etwas hervor, Anschläge nicht maschinengenau, auch wo keine Zeichen stehen | ✅ |
| **Akkorde mitspielen**: Stehen über der Melodie nur Akkordnamen (Leadsheet), spielt Leggio Bass und Griff dazu, leiser und abschaltbar | ✅ |
| **Einzelne Stimmen** (Klang → Stimmen): je Hand oder Instrument, auch zwei Stimmen in einer Zeile (Sopran, Alt, Tenor, Bass), eine eigene Lautstärke, stumm beim Vorspielen oder hervorgehoben, dann lauter und im Blatt kräftig, während die anderen blasser werden; „Ich spiele selbst“ macht beides. Ohne PDF, im eigenen Notensatz, lassen sich Zeilen auch ausblenden. Für Klavier und bis zu sechs Stimmen, noch nicht für Orchester | ✅ |
| **Gebrochene Akkorde** (Wellenlinie) beim Vorspielen von unten nach oben; fehlende Wellenlinien kommen aus der PDF | ✅ |
| **Swing beim Vorspielen**: Achtel oder Sechzehntel, leicht, triolisch oder hart; aus den Noten oder je Stück gewählt (aufs Tempo tippen) | ✅ |
| Blättern ~2 Schläge vor Seitenende (einstellbar), hält bei Unsicherheit, auch Rückwärts-Blättern bei Wiederholungen | ✅ |
| Manuell blättern: Pfeiltasten, Bild↑↓, Leertaste, Klick, **Bluetooth-Pedal** | ✅ |
| **Mit der Kamera blättern**: Kopf kurz zur Seite schnellen oder zwinkern, auch ohne eingelesene Noten; die Bilder bleiben auf dem Gerät | ✅ am echten Tablet geht die Kopfbewegung gut; Zwinkern wurde oft übersehen, die Nachbesserung ist dort noch ungeprüft |
| Fingersätze 1–5 und Textnotizen setzen, ziehen, bearbeiten, löschen; Autosave + JSON-Export | ✅ |
| **Fingersätze vorschlagen** (Eintragen → Fingersatz → Vorschlagen): blasse Ziffern, wo die Hand umgreift oder schon an den nächsten Griff denken muss, antippen übernimmt; Eigenes und Gedrucktes bleibt stehen, der Rest richtet sich danach; offline, mit eingelesenen Noten | ✅ gleicher Finger wie im Druck: 67 % an zurückgehaltenen Stücken, kräftige Ziffern 77 % |
| PDF: Seite ↔ Takt-Zuordnung von Hand oder per **Lernmodus** (einmal spielen und selbst blättern) | ✅ |
| Blatt hell / sepia / dunkel, wahlweise mit Papierkorn; graue Scans werden aufgehellt, das Pult tritt beim Spielen zurück | ✅ |
| **MIDI-Dateien** (.mid) laden: werden in MusicXML umgewandelt (Tonart geschätzt, 16tel-Raster) | ✅ |
| **Noten einlesen** (`einlesen.html`, früher „Werkstatt“): PDF → MusicXML, bei sauberem Druck direkt aus der PDF in Sekunden, sonst per Audiveris, Scans per homr, durchsichtiges Overlay über der PDF-Seite, Pixel-Abgleich, optional Prüfung durch Claude (eigener API-Key), Korrektur per Tastatur | ✅ Messwerte unten, siehe [docs/WERKSTATT.md](docs/WERKSTATT.md) |
| **Importierte Noten bearbeiten** (Prüfen bei MusicXML ohne PDF): jeden Takt groß ansehen, anhören und ändern; die Datei bleibt unverändert, die geänderte Fassung lässt sich sichern | ✅ |
| **Akkorde zu den Noten** (ab Werk aus, Taste C): Namen über, zwischen oder unter den Zeilen, antippen zeigt den Griff mit Umkehrungen; sofort gerechnet, auf Wunsch genauer per Claude mit Kosten vorab (eigener API-Key) | ✅ erste Fassung, Claude-Weg nur mit nachgestellter Antwort getestet |
| **Liedtext mit Akkorden** (`akkorde.html`): kopierte Songseite einfügen, daraus Klaviernoten (Bass, Griff, Text) im Notenpult mit allem, was dort geht, oder ein schlichtes Liedblatt mit jedem Griff einmal; transponieren, mitlaufen; unklare Zeilen auf Wunsch per Claude (eigener API-Key) | ✅ erste Fassung, Claude-Weg nur mit nachgestellter Antwort getestet |
| **Tablet im Heimnetz**: gleiche Noten, eigene Ansicht, Zuhören / „Hier bin ich“ / Annotationen / Tempo auch vom Tablet | ✅ am echten Tablet ausprobiert, siehe [docs/TABLET.md](docs/TABLET.md) |
| **Dein Regal am Tablet**: Vorschaubilder, zuletzt Gespieltes, Sortierung, Klavierkurs und schwere Stellen aller Stücke (Schalter am Laptop, anfangs aus) | ✅ gebaut, am echten Tablet ungetestet |
| **Noten fotografieren** mit der Kamera des Tablets: Blatt finden, geradeziehen, am Laptop einlesen; einen falsch gelesenen Takt aus der Nähe nachscannen ([docs/FOTOS.md](docs/FOTOS.md)) | ✅ gebaut, nur an künstlichen Fotos getestet |

</details>

<details>
<summary><b>Tastenkürzel</b></summary>

| Taste | Aktion |
|---|---|
| → Bild↓ Leertaste | weiterblättern (auch Bluetooth-Pedal) |
| ← Bild↑ | zurückblättern |
| Enter | Zuhören starten/stoppen |
| P | vorspielen lassen/anhalten |
| M | Metronom an/aus |
| H | „Hier bin ich“: Takt anklicken, Zuhören und Vorspielen springen dorthin; kommt der Takt mehrfach vor, den Durchgang wählen |
| T, dann die Zahl | zu einem Takt springen |
| B | Nur hier üben: ersten und letzten Takt antippen |
| C | Akkorde zeigen oder ausblenden; ist einer offen, blättern ← → zum Nachbarn |
| G oder 1–5 | Fingersatz setzen |
| N | Dynamik, Pedal, Zeichen oder Text setzen |
| S / R | Stift / Radierer |
| A | Ändern: vorhandene Annotationen verschieben, ändern, löschen |
| Strg+Z / Strg+Y | Annotation rückgängig / wiederholen |
| Entf / Rechtsklick | Annotation löschen |
| + / − | größer / kleiner |
| Esc | zurück: Taste, Schublade oder Seite schließen, Eintragen beenden |
| V / E / O / ? | Vollbild / Einstellungen / Datei öffnen / Aufbau |

</details>

<details>
<summary><b>Bekannte Grenzen</b></summary>

- Ohne MusicXML/MIDI keine Verfolgung. Aus PDFs kommt MusicXML über „Noten einlesen“ (sauberer Druck ohne weiteres Programm, sonst Audiveris lokal, für Scans besser homr).
- Im PDF markiert Leggio den Takt nur, wenn es die Takte auf der Seite findet. Auf schwierigen Scans gelingt das nicht immer.
- Notengleiche Passagen sind nicht unterscheidbar, bis die Musik abweicht.
- Verzierungen, Triller, Vorschläge werden beim Mitlesen nicht ausgeschrieben (gelten als Zusatztöne); die Simulation spielt Triller, Doppelschläge und Praller.
- Swing gibt es nur beim Vorspielen, nicht beim Anhören einzelner Takte im Takt-Editor. Andere Rhythmusmuster (Bossa, Reggae …) gibt es nicht.
- Wellenlinien liest Leggio nur aus PDFs mit Sibelius- oder SMuFL-Schrift sicher, sonst zählt, was Audiveris erkennt. Beim Anhören einzelner Takte im Takt-Editor klingen die Akkorde weiter zugleich.
- Tempowechsel gibt es nur beim Vorspielen. Wie stark ein „rit.“ bremst, ist ein Richtwert (`src/score/tempomap.js`). Wie laut ein f ist, ist ebenso ein Richtwert (`src/score/dynamics.js`). „Lebendig spielen“ hält die oberste Zeile für die Melodie; liegt sie links und oben bewegt sich trotzdem etwas, stimmt die Betonung nicht. Lautstärkezeichen kommen aus der MusicXML und werden bei PDFs aus Notensatzprogrammen mit dem Druck abgeglichen; auf Scans fehlt, was die Notenerkennung überliest. Bögen spielt er nicht, Tempowörter ohne Zahl („Andante“) ändern nichts.
- „Ohne Wiederholungen“ (hinter dem Stücktitel und unter „Klang“, gilt pro Stück) lässt Wiederholungszeichen aus und nimmt die letzte Klammer; D.C./D.S. wird weiter gespielt.
- Verschachtelte Wiederholungen nicht unterstützt; D.C./D.S. nur an Taktgrenzen.
- Sprache im Raum erzeugt falsche Töne.

</details>

<details>
<summary><b>Eine PDF ohne Einlesen benutzen</b></summary>

Leggio kann Noten **nur verfolgen, wenn eine MusicXML- oder MIDI-Datei des Stücks vorliegt**. Hast du beides, zieh PDF und MusicXML
zusammen ins Fenster. Findet Leggio die Takte auf den Seiten nicht selbst: Stücktitel antippen → unter „Seitenanfänge“ für jede Seite den ersten Takt eintragen, *oder* Lernmodus: einmal
durchspielen und im letzten Takt jeder Seite selbst umblättern. Die Zuordnung wird mit den Eintragungen gespeichert.

</details>

## Wie es funktioniert

```
Mikrofon ─► AudioNoteDetector ─┐
MIDI ──────► MidiInput ────────┼─► NoteBus ─► ScoreFollower ─► PageTurner ─► Ansicht (PDF | MusicXML)
Simulator ─────────────────────┘                  ▲
                                      MusicXML-Parser (Wiederholungen aufgefaltet)
```

- **Audio wird auf MIDI-artige Note-Events abgebildet.** Der Follower sieht nur Events mit Tonhöhe, Zeit und
  `confidence` und weiß nicht, ob sie vom Mikrofon oder vom MIDI-Kabel kommen.
- **Noten-Erkennung** (`src/input/detector.js`): eigene FFT, Halbton-Filterbank, Anschlagserkennung über
  spektralen Fluss, Tonhöhen über harmonische Summen mit Unterdrückung von Obertönen. Der Follower meldet
  die als Nächstes erwarteten Töne zurück (informierte Erkennung), das verbessert Akkorde und Bass deutlich.
  Latenz ~110 ms (Bass ~200 ms), CPU ~2–3 % eines Kerns.
- **Score Following** (`src/follow/follower.js`): Wahrscheinlichkeitsverteilung über alle Stellen, die jeder Ton
  fortschreibt; toleriert falsche, fehlende und zusätzliche Töne sowie Oktavfehler. Die Stelle springt erst, wenn das Ziel
  klar wahrscheinlicher ist, je weiter weg, desto klarer. Einstellbar („Spielen“, „Üben“, „Schneller mitspringen“, Übebereich),
  Messwerte: [docs/MITHOEREN.md](docs/MITHOEREN.md). Tempo wird laufend geschätzt.
  Übst du nur eine Hand oder eine Stimme, merkt Leggio das von selbst (`src/follow/hands.js`).
- **Schwere Stellen** (`src/follow/practice.js`): zählt beim Üben je Takt mit, wo du neu ansetzt oder zögerst, markiert die
  Stellen im Blatt und wiederholt sie mit dir, bis sie dreimal ohne Stocken gehen.
- **Blätterlogik** (`src/turn/pageturner.js`): blättert, wenn die nächste gespielte Stelle auf einer anderen
  Seite liegt und weniger als *Vorlauf* Schläge fehlen; nie bei geringer Sicherheit; nach manuellem
  Blättern 4 s Sperre.

Details und Schnittstellen: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Open-Source-Vergleich:
[docs/RECHERCHE.md](docs/RECHERCHE.md).

## Entwicklung

Reines JavaScript ohne Build-Schritt.

```sh
node tools/serve.mjs          # Server auf :8765
npm test                      # Tests (node --test)
npm run test:browser -- --project=firefox  # Browser-Tests (oder edge), siehe docs/ARCHITECTURE.md
npm run kernprobe             # liest und folgt der Kern noch wie beim letzten Stand? Eigene Noten: -- --ordner <ordner>
node tools/omr-batch.mjs <ordner> [--jazz]  # PDFs stapelweise mit Audiveris erkennen
node tools/pruefstand.mjs holen|regeln|selbsttest|vergleich  # Noten-Einlesen an geprüften Referenznoten messen
node tools/eval-follower.mjs  # Follower-Metriken
node tools/eval-uebung.mjs    # wie oft die Verfolgung beim Üben falsch springt
node tools/eval-schwer.mjs    # ob beim Üben die richtigen schweren Stellen gefunden werden
node tools/eval-detector.mjs  # Detektor-Metriken
node tools/make-samples.mjs   # Demo-Stücke neu erzeugen
node tools/texte.mjs          # Texte ohne englische Übersetzung finden
```

## Lizenzen und Herkunft

Laufzeit-Abhängigkeiten: `vendor/` (pdf.js, Apache-2.0, mit Bilddecodern aus PDFium, OpenJPEG und qcms, Lizenzen in `vendor/pdfjs/wasm/`; OpenSheetMusicDisplay, BSD-3-Clause; qrcode-generator, MIT; Texterkennung Tesseract mit tesseract.js, Apache-2.0, siehe `vendor/tesseract/HERKUNFT.md`; MediaPipe Face Landmarker, Apache-2.0, siehe `vendor/mediapipe/`; Flügelaufnahmen Salamander Grand Piano V3 von Alexander Holm, CC BY 3.0, gekürzt, siehe `vendor/salamander/LICENSE.txt`; Schriften Instrument Sans, Old Standard TT und Noto Music, SIL OFL 1.1, Lizenzen in `vendor/fonts/`).
Die Zeichenformen `src/omr/glyphshapes.data.js` sind aus freien Notenschriften abgeleitet und stehen wie diese unter der SIL OFL 1.1 (Schriften und Urheber im Kopf der Datei).
Die Fingersatz-Gewichte `src/score/fingering.weights.js` stehen unter CC BY-SA 4.0, weil sie aus Mutopia-Ausgaben gelernt sind (Quellen: `docs/FINGERSATZ-QUELLEN.md`).
Dazu serverseitig `@anthropic-ai/sdk` (nur für die optionale KI-Prüfung; `start.bat` installiert es). 
Demo-Stücke in `samples/` sind eigene Kompositionen, die freien Stücke in `samples/frei/` Public-Domain-Ausgaben vom Mutopia Project (Nummern und Quellen: `samples/frei/HERKUNFT.md`). Die Sätze des Klavierkurses (`src/learn/course.js`) sind eigens geschrieben und CC0.

Vorstellung oben: Bilder aus der App mit den Mutopia-Ausgaben 1777 (Debussy, Arabesque Nr. 1), 931 (Beethoven, Für Elise) und 794
(Brahms, Walzer As-Dur), alle Public Domain. Die Musik spielt Leggio dabei selbst vor.
