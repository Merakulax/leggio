# Leggio 🎹

Lokaler Noten-Viewer für Windows mit **automatischem Blattwender**: Die App hört beim Klavierspielen über
das **Mikrofon** (oder per **MIDI**) zu, verfolgt die Stelle in den Noten (Score Following) und blättert
kurz vor Seitenende selbst um. Fingersätze (1–5) und Notizen lassen sich direkt auf die Noten setzen.

Prototyp, entstanden in einer Nacht. Läuft komplett offline im Browser. Nur für die optionale KI-Prüfung beim Noten-Einlesen wird ein npm-Paket installiert (`start.bat` erledigt das).

![Spielansicht: links das Pult, daneben die Noten](docs/screenshots/12-pult-spielen.png)

## Starten (Windows)

1. Ordner herunterladen/entpacken.
2. `start.bat` doppelklicken. Braucht **Node.js** *oder* **Python** (eins von beiden reicht).
3. Der Browser öffnet `http://localhost:8765/`. Automatisch getestet werden Firefox und Edge. In Firefox lässt
   sich das Ausgabegerät für den Ton nicht wählen, und MIDI ist dort unerprobt.

Ausführlicher Testplan (Installation, Klavier, MIDI, Noten einlesen): [docs/TESTEN.md](docs/TESTEN.md)

Ohne Klavier ausprobieren: im Regal die Karte „Demo mit PDF“ öffnen → **Vorspielen** (P). Leggio spielt die Noten hörbar, zeigt
die Stelle und blättert um. Klang, Lautstärke und Lautsprecher stehen hinter der Taste „Klang“.

**Das Pult:** Alle Tasten stehen in einer Leiste, am Laptop und quer gehaltenen Tablet links, hochkant unten. Darin wählst
du, was du gerade tust: **Spielen**, **Üben**, **Eintragen** oder **Prüfen** (eingelesene Noten nachbessern). Die Mitte
zeigt nur die Tasten dafür, darunter vier zum Einstellen: **Ansicht**, **Umblättern**, **Mikrofon** und **Klang**. Tippe auf die Taktzahl, um zu einem Takt zu springen, und auf das Tempo, um es zu ändern.
Beim Zuhören bleibt nach ein paar Sekunden nur die Stelle stehen; Maus bewegen oder in die Mitte tippen holt das Pult
zurück. Die Noten verdeckt und verschiebt es dabei nie. Seltenes steht hinter dem Stücktitel (gilt für das Stück) und
dem Zahnrad (gilt für Leggio). Dort findet **„Aufbau“** (Taste ?) jede Funktion. Oben links geht es immer zurück ins
Regal.

**Sprache:** Deutsch oder Englisch, umschaltbar hinter dem Zahnrad. Beim ersten Start gilt die Sprache des Browsers, am
Tablet die des Tablets.

**Regal:** Die Startseite zeigt alle PDFs/MusicXML/MIDI aus dem Noten-Ordner `Dokumente\Leggio` (änderbar hinter dem
Zahnrad): oben die zuletzt geöffneten, darunter alle, mit Suche. Eine Datei auf die Startseite ziehen legt eine Kopie in
diesen Ordner; beim ersten Mal erklärt Leggio das und fragt. Kopierte MusicXML, etwa aus einem KI-Chat, nimmt Strg+V.
Was ein anderes Programm in den Ordner speichert, erscheint nach ein paar Sekunden von selbst. Gehen in einer MusicXML
Takte nicht auf, sind sie im Blatt markiert, die Liste steht hinter dem Stücktitel. Eine **Mappe** ist ein Unterordner. Hinter den drei Punkten
am Stück stehen Umbenennen, In Mappe legen, Im Ordner zeigen und Löschen. Das ändert die echten Dateien, MusicXML neben
der PDF inbegriffen. Vor dem Löschen fragt Leggio immer; Gelöschtes bleibt 30 Tage im Papierkorb. Eingelesene Noten
landen als `.musicxml` neben der PDF. Fingersätze und Notizen sichert Leggio dort mit, im versteckten Unterordner
`.leggio`. Sind die Browserdaten einmal gelöscht, kommen sie beim Öffnen des Stücks von dort zurück.

![Regal: links Suche und Mappen, oben das Feld zum Hineinziehen und die zuletzt gespielten, darunter alle Stücke](docs/screenshots/13-regal.png)

**Tablet als Notenpult:** Auf dem Laptop im Regal „Tablet verbinden“ drücken und den QR-Code mit der Tablet-Kamera scannen. Das Tablet zeigt die Noten im Browser, markiert die Stelle und blättert mit; Mikrofon
und Verfolgung bleiben am Laptop. Braucht Node.js und dasselbe WLAN. Details: [docs/TABLET.md](docs/TABLET.md)

## Was geht

| Funktion | Stand |
|---|---|
| PDF per Drag & Drop oder Öffnen-Dialog, eine bis drei Seiten nebeneinander, ganze Höhe/Breite oder neu umbrochene Zeilen | ✅ |
| MusicXML / .mxl, neu gesetzt mit OpenSheetMusicDisplay, **Takt-Zoom** (1–8 Takte pro Zeile + Zoom) | ✅ |
| **capella-Dateien (.capx)** hineinziehen, öffnen oder in den Noten-Ordner legen; Leggio wandelt sie beim Öffnen um, die Datei selbst bleibt unverändert (das alte `.cap` geht nicht) | ✅ |
| Touch: wischen, mit zwei Fingern zoomen, mit Stift oder Finger schreiben, radieren, rückgängig | ✅ gebaut, auf echtem Tablet ungetestet |
| **Klavier lernen**: Kurs in 16 Schritten vom ersten Ton bis „Stille Nacht“ mit beiden Händen; je Schritt eine kurze Erklärung mit den neuen Tasten, Leggio hört zu und bietet am Ende den nächsten an | ✅ gebaut, mit echten Anfängern ungetestet |
| **Freie Stücke**: gemeinfreie Klaviermusik in drei Stufen, mit Druck und Noten zum Mitlaufen, ohne Internet | ✅ |
| PDF **und** MusicXML zusammen laden: PDF wird angezeigt, MusicXML steuert die Verfolgung | ✅ |
| Eingang **Mikrofon** → eigene polyphone Noten-Erkennung → MIDI-artige Note-Events | ✅ (nur mit synthetischem Klang getestet) |
| Eingang **MIDI** (Web MIDI, Hot-Plug, Sustain-Pedal) | ✅ (gebaut, mangels Gerät nicht live getestet) |
| Score Following: Tempo, Verspieler, Pausen, Wiederholungen/Volten/D.C., Neuanfang an beliebiger Stelle | ✅ |
| **Vorspielen mit Tempowechseln**: neue Metronomzahlen, rit., accel., a tempo, Fermaten; abschaltbar beim Tempo | ✅ |
| **Vorspielen, laut und leise**: p, f, Gabeln, cresc./dim., Akzente, Staccato und Pedal, wie sie in den Noten stehen; das Pult zeigt, welches Zeichen gerade gilt. Ohne Zeichen klingt alles gleich laut. Abschaltbar unter „Klang“ | ✅ |
| **Lebendig spielen** (ab Werk aus): Oberstimme tritt etwas hervor, Anschläge nicht maschinengenau, auch wo keine Zeichen stehen | ✅ |
| **Akkorde mitspielen**: Stehen über der Melodie nur Akkordnamen (Leadsheet), spielt Leggio Bass und Griff dazu, leiser und abschaltbar | ✅ |
| **Einzelne Stimmen** (Klang → Stimmen): je Hand oder Instrument, auch zwei Stimmen in einer Zeile (Sopran, Alt, Tenor, Bass), eine eigene Lautstärke, stumm beim Vorspielen oder hervorgehoben, dann lauter und im Blatt kräftig, während die anderen blasser werden; „Ich spiele selbst“ macht beides. Ohne PDF, im eigenen Notensatz, lassen sich Zeilen auch ausblenden. Für Klavier und bis zu sechs Stimmen, noch nicht für Orchester | ✅ |
| **Gebrochene Akkorde** (Wellenlinie) beim Vorspielen von unten nach oben; fehlende Wellenlinien kommen aus der PDF | ✅ |
| **Swing beim Vorspielen**: Achtel oder Sechzehntel, leicht, triolisch oder hart; aus den Noten oder je Stück gewählt (aufs Tempo tippen) | ✅ |
| Blättern ~2 Schläge vor Seitenende (einstellbar), hält bei Unsicherheit, auch Rückwärts-Blättern bei Wiederholungen | ✅ |
| Manuell blättern: Pfeiltasten, Bild↑↓, Leertaste, Klick, **Bluetooth-Pedal** | ✅ |
| **Mit der Kamera blättern**: Kopf kurz zur Seite schnellen oder zwinkern, auch ohne eingelesene Noten; die Bilder bleiben auf dem Gerät | ✅ (nur an einem gerenderten Kopf gemessen, siehe `docs/ARCHITECTURE.md`) |
| Fingersätze 1–5 und Textnotizen setzen, ziehen, bearbeiten, löschen; Autosave + JSON-Export | ✅ |
| **Fingersätze vorschlagen** (Eintragen → Fingersatz → Vorschlagen): blasse Ziffern, wo die Hand umgreift oder schon an den nächsten Griff denken muss, antippen übernimmt; Eigenes und Gedrucktes bleibt stehen, der Rest richtet sich danach; offline, mit eingelesenen Noten | ✅ gleicher Finger wie im Druck: 67 % an zurückgehaltenen Stücken, kräftige Ziffern 77 % |
| PDF: Seite ↔ Takt-Zuordnung von Hand oder per **Lernmodus** (einmal spielen und selbst blättern) | ✅ |
| Blatt hell / sepia / dunkel, wahlweise mit Papierkorn; graue Scans werden aufgehellt, das Pult tritt beim Spielen zurück | ✅ |
| **MIDI-Dateien** (.mid) laden: werden in MusicXML umgewandelt (Tonart geschätzt, 16tel-Raster) | ✅ |
| **Noten einlesen** (`einlesen.html`, früher „Werkstatt“): PDF → MusicXML, bei sauberem Druck direkt aus der PDF in Sekunden, sonst per Audiveris, Scans per homr, durchsichtiges Overlay über der PDF-Seite, Pixel-Abgleich, optional Prüfung durch Claude (eigener API-Key), Korrektur per Tastatur | ✅ gebaut, Audiveris und Claude-API live ungetestet, siehe [docs/WERKSTATT.md](docs/WERKSTATT.md) |
| **Importierte Noten bearbeiten** (Prüfen bei MusicXML ohne PDF): jeden Takt groß ansehen, anhören und ändern; die Datei bleibt unverändert, die geänderte Fassung lässt sich sichern | ✅ |
| **Akkorde zu den Noten** (ab Werk aus, Taste C): Namen über, zwischen oder unter den Zeilen, antippen zeigt den Griff mit Umkehrungen; sofort gerechnet, auf Wunsch genauer per Claude mit Kosten vorab (eigener API-Key) | ✅ erste Fassung, Claude-Weg nur mit nachgestellter Antwort getestet |
| **Liedtext mit Akkorden** (`akkorde.html`): kopierte Songseite einfügen, daraus Klaviernoten (Bass, Griff, Text) im Notenpult mit allem, was dort geht, oder ein schlichtes Liedblatt mit jedem Griff einmal; transponieren, mitlaufen; unklare Zeilen auf Wunsch per Claude (eigener API-Key) | ✅ erste Fassung, Claude-Weg nur mit nachgestellter Antwort getestet |
| **Tablet im Heimnetz**: gleiche Noten, eigene Ansicht, Zuhören / „Hier bin ich“ / Annotationen / Tempo auch vom Tablet | ✅ gebaut, auf echtem Tablet ungetestet |
| **Noten fotografieren** mit der Kamera des Tablets: Blatt finden, geradeziehen, am Laptop einlesen; einen falsch gelesenen Takt aus der Nähe nachscannen ([docs/FOTOS.md](docs/FOTOS.md)) | ✅ gebaut, nur an künstlichen Fotos getestet |
| Taktweises Weiterschieben statt Seitenblättern | ❌ später (Logik `lineTurnTarget` ist vorbereitet) |

### Wichtig für den PDF-Modus

Die App kann Noten **nur verfolgen, wenn eine MusicXML- oder MIDI-Datei des Stücks vorliegt**. Aus einem PDF
macht **Noten einlesen** (im Regal „Einlesen“ unter der PDF) eine geprüfte MusicXML samt
Seitenzuordnung. Ohne Einlesen: PDF und MusicXML zusammen ins Fenster ziehen → Stücktitel antippen → unter „Seitenanfänge“ für
jede Seite den ersten Takt eintragen, *oder* Lernmodus: einmal durchspielen und im letzten Takt jeder Seite
selbst umblättern. Die Zuordnung wird mit den Annotationen gespeichert.

## Tastenkürzel

| Taste | Aktion |
|---|---|
| → Bild↓ Leertaste | weiterblättern (auch Bluetooth-Pedal) |
| ← Bild↑ | zurückblättern |
| Enter | Zuhören starten/stoppen |
| P | vorspielen lassen/anhalten |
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

## Messwerte (synthetisch!)

Score Following, simulierte Aufführungen (`node tools/eval-follower.mjs`), Anteil der Zeitpunkte mit
richtigem Takt (±1):

| Szenario | Menuett / Rondo |
|---|---|
| sauber gespielt, Rubato, Tempo 0,6–1,6× | 100 % / 100 % |
| 10 % falsche + fehlende + zusätzliche Töne | 100 % / 100 % |
| audio-ähnlich (Oktavfehler, Akkordlücken) | 99,9 % / 100 % |
| 5 s Pause | 100 % / 100 % |
| 8 Takte zurück springen (Üben) | 97,3 % / 97,0 % |
| Einstieg mitten im Stück (Takt 17) | 99,1 % / 82,2 %* |

\* Im Rondo ist Takt 17 notengleich mit Takt 1; die App bleibt dort, bis sich die Musik unterscheidet.
Bei 140 simulierten Seitenwechseln pro Szenario: kein Blättern verpasst, keins zu viel, keins zu früh.

Noten-Erkennung aus Audio (`node tools/eval-detector.mjs`, eigener Klavier-Synth): Demo-Menuett
88 % Präzision / 90 % Trefferquote, mit Rückmeldung des Followers 92 % / 96 %. Im Browser End-to-End
getestet: synthetisches Menuett über ein virtuelles Mikrofon, Follower folgt mit 92–100 % Sicherheit,
blättert korrekt um.

**Ehrlich:** Alles Audio ist bisher synthetisch. Ein echtes E-Piano über ein Laptop-Mikrofon im Zimmer
wird schlechter abschneiden (Raum, Lautsprecher, Lüfter, Sprache erzeugt falsche Töne). Der erste echte
Test entscheidet, wo nachgeschärft werden muss. Regler „Empfindlichkeit“ unter „Mikrofon“.

## Entwicklung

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

Laufzeit-Abhängigkeiten: `vendor/` (pdf.js, Apache-2.0, mit Bilddecodern aus PDFium, OpenJPEG und qcms, Lizenzen in `vendor/pdfjs/wasm/`; OpenSheetMusicDisplay, BSD-3-Clause; qrcode-generator, MIT; Texterkennung Tesseract mit tesseract.js, Apache-2.0, siehe `vendor/tesseract/HERKUNFT.md`; MediaPipe Face Landmarker, Apache-2.0, siehe `vendor/mediapipe/`; Flügelaufnahmen Salamander Grand Piano V3 von Alexander Holm, CC BY 3.0, gekürzt, siehe `vendor/salamander/LICENSE.txt`; Schriften Instrument Sans, Old Standard TT und Noto Music, SIL OFL 1.1, Lizenzen in `vendor/fonts/`).
Die Zeichenformen `src/omr/glyphshapes.data.js` sind aus freien Notenschriften abgeleitet und stehen wie diese unter der SIL OFL 1.1 (Schriften und Urheber im Kopf der Datei).
Die Fingersatz-Gewichte `src/score/fingering.weights.js` stehen unter CC BY-SA 4.0, weil sie aus Mutopia-Ausgaben gelernt sind (Quellen: `docs/FINGERSATZ-QUELLEN.md`).
Dazu serverseitig `@anthropic-ai/sdk` (nur für die optionale KI-Prüfung; `start.bat` installiert es). Demo-Stücke in `samples/` sind eigene Kompositionen, die freien Stücke in `samples/frei/` Public-Domain-Ausgaben vom Mutopia Project (Nummern und Quellen: `samples/frei/HERKUNFT.md`). Die Sätze des Klavierkurses (`src/learn/course.js`) sind eigens geschrieben und CC0.

## Bekannte Grenzen

- Ohne MusicXML/MIDI keine Verfolgung. Aus PDFs kommt MusicXML über „Noten einlesen“ (sauberer Druck ohne weiteres Programm, sonst Audiveris lokal, für Scans besser homr).
- Im PDF-Modus keine Takt-Markierung auf der Seite, nur ein Balken; Takt-Positionen im PDF sind unbekannt.
- Notengleiche Passagen sind nicht unterscheidbar, bis die Musik abweicht.
- Verzierungen, Triller, Vorschläge werden beim Mitlesen nicht ausgeschrieben (gelten als Zusatztöne); die Simulation spielt Triller, Doppelschläge und Praller.
- Swing gibt es nur beim Vorspielen, nicht beim Anhören einzelner Takte im Takt-Editor. Andere Rhythmusmuster (Bossa, Reggae …) gibt es nicht.
- Wellenlinien liest Leggio nur aus PDFs mit Sibelius- oder SMuFL-Schrift sicher, sonst zählt, was Audiveris erkennt. Beim Anhören einzelner Takte im Takt-Editor klingen die Akkorde weiter zugleich.
- Tempowechsel gibt es nur beim Vorspielen. Wie stark ein „rit.“ bremst, ist ein Richtwert (`src/score/tempomap.js`). Wie laut ein f ist, ist ebenso ein Richtwert (`src/score/dynamics.js`). „Lebendig spielen“ hält die oberste Zeile für die Melodie; liegt sie links und oben bewegt sich trotzdem etwas, stimmt die Betonung nicht. Lautstärkezeichen kommen aus der MusicXML und werden bei PDFs aus Notensatzprogrammen mit dem Druck abgeglichen; auf Scans fehlt, was die Notenerkennung überliest. Bögen spielt er nicht, Tempowörter ohne Zahl („Andante“) ändern nichts.
- „Ohne Wiederholungen“ (hinter dem Stücktitel und unter „Klang“, gilt pro Stück) lässt Wiederholungszeichen aus und nimmt die letzte Klammer; D.C./D.S. wird weiter gespielt.
- Verschachtelte Wiederholungen nicht unterstützt; D.C./D.S. nur an Taktgrenzen.
- Sprache im Raum erzeugt falsche Töne.
