# Leggio – Architektur & Schnittstellen

Reine Browser-App (ES-Module, kein Build-Schritt), lokal ausgeliefert über einen Mini-Server
(`start.bat` / `start.sh`). Mikrofon und Web MIDI brauchen einen *secure context*; `http://localhost`
zählt dazu. Läuft in Firefox, Chrome und Edge unter Windows.

```
 Mikrofon ──► AudioNoteDetector ─┐
                                 ├─► NoteBus (NoteEvent) ──► ScoreFollower ──► PageTurner ──► Viewer (PDF | MusicXML)
 Web MIDI ──► MidiInput ─────────┤                              ▲                                   ▲
 Simulator (Partitur abspielen) ─┘                         Score-Modell ◄── MusicXML-Parser         │
                                                                                     Annotationen ──┘
```

Kernidee: **Audio wird auf dieselben MIDI-artigen Note-Events abgebildet wie echtes MIDI.** Der
Follower kennt nur `NoteEvent`s und weiß über `source`/`confidence`, wie sehr er ihnen trauen darf.

## Verzeichnisse

| Pfad | Inhalt | Verantwortlich |
|---|---|---|
| `src/core/bus.js` | `NoteBus` (Event-Verteiler), Typen | Kern |
| `src/input/midi.js` | Web MIDI → NoteEvents | Pipeline |
| `src/input/audio.js` | Mikrofon → AudioNoteDetector → NoteEvents | Pipeline |
| `src/input/detector.js` | `AudioNoteDetector`, rein rechnend, in Node testbar | Pipeline |
| `src/input/simulator.js` | spielt ein Score-Modell als NoteEvents ab (Tempo, Fehler) | Pipeline |
| `src/score/dynamics.js` | Laut und leise, Akzente, Staccato, Pedal für den Simulator | Following |
| `src/score/backing.js` | Leadsheets: Bass und Griffe aus den Akkordnamen | Following |
| `src/score/expression.js` | Lebendig spielen: kleine Zugaben, wo nichts gedruckt ist | Following |
| `src/score/swing.js` | Swing: Angaben lesen, Zeitachse für den Simulator | Following |
| `src/score/tempomap.js` | Tempowechsel und Fermaten → Zeitachse für den Simulator | Following |
| `src/score/passes.js` | Durchgänge eines Takts, Ablauf ohne Wiederholungen | Following |
| `src/score/musicxml.js` | MusicXML-Text → Score-Modell | Following |
| `src/score/playorder.js` | Spielreihenfolge: Klammern und gedruckte Sprünge deuten, Wiederholungen auffalten | Following |
| `src/score/capella.js` | capella-Datei (`.capx`, CapXML) → MusicXML-Text; ohne DOM. Takte, Haltebögen und Wiederholungen werden dabei erschlossen, weil capella Zeilen statt Takte speichert. Offen: Ob die Tonhöhe unter einer Oktavlinie (`octaveClef`) schon versetzt ist, war an keiner echten Datei zu prüfen | Import |
| `src/score/midifile.js`, `src/score/writer.js` | MIDI-Datei → neutrale Noten → MusicXML | Import |
| `src/omr/*` | Werkstatt: Notenlinien-/Taktstrich-Erkennung, Takt↔Seite, Overlay, Pixel-Abgleich, Edits, IndexedDB | Import |
| `einlesen.html`, `werkstatt.css` | Werkstatt-Oberfläche (Details: `docs/WERKSTATT.md`) | Import |
| `tools/api.mjs`, `tools/audiveris.mjs`, `tools/homr.mjs`, `tools/prompts.mjs` | lokale API: Audiveris- und homr-Jobs, Claude-Prüfung/-Abschrift, Konfiguration | Import |
| `src/score/chords.js` | ein Akkord als Daten: lesen, transponieren, benennen (B oder H), Töne mit Rolle, Lage auf der Tastatur; ohne DOM | alle |
| `src/score/harmony.js` | Akkorde aus den Noten rechnen, Notentext für Claude, dessen Antwort lesen und verbinden; ohne DOM | UI |
| `src/ui/chords.js`, `src/view/chordband.js`, `src/ui/chordcard.js`, `griffkarte.css`, `tools/akkordfrage.mjs` | Akkorde in der Notenansicht: Ablauf und Deck, Namen auf dem Blatt, Griffkarte, Frage an Claude | UI |
| `src/score/fingering.js`, `fingerspots.js`, `fingering.weights.js` | Fingersätze vorschlagen: Hände, Anschläge, beste Folge; welche Stellen es wert sind; Gewichte (Quellen: `docs/FINGERSATZ-QUELLEN.md`); ohne DOM | UI |
| `src/ui/fingers.js`, `src/view/fingerghosts.js` | Fingersätze vorschlagen: was schon dasteht, blasse Ziffern auf dem Blatt, übernehmen | UI |
| `src/chords/*`, `akkorde.html`, `akkorde.css` | kopierter Liedtext mit Akkorden: Zeilen sortieren (`sheet.js`), Längen und Tonart (`song.js`), Klaviernoten daraus (`piano.js`), Begleitmuster (`grooves.js`), Ablage im Browser (`store.js`), Liedblatt (`page.js`) | UI |
| `src/edit/*`, `bearbeiten.html`, `bearbeiten.css` | importierte Noten ohne PDF Takt für Takt ändern (siehe „Noten ohne PDF bearbeiten“) | UI |
| `src/score/rows.js`, `src/score/excerpt.js` | Notenzeilen auflisten und weglassen; der Anfang oder ein Takt als eigene Partitur; ohne DOM | alle |
| `src/follow/follower.js` | `ScoreFollower` | Following |
| `src/follow/hands.js` | `HandFollower`: ein `ScoreFollower` je Hand und Stimme, gemeldet wird, wer am besten passt (docs/MITHOEREN.md, „Eine Hand, eine Stimme“) | Following |
| `src/follow/practice.js` | `PracticeLog`, `hardPlaces`, `Drill`: mitzählen, wo es beim Üben hakt (docs/MITHOEREN.md, „Schwere Stellen“) | Following |
| `src/turn/pageturner.js` | Blätterlogik (Seiten-Mapping, Vorlauf, Halten bei Unsicherheit) | Following |
| `src/turn/face*.js`, `src/ui/facecam.js` | Blättern mit der Kamera: Kopf schnellen, zwinkern | UI |
| `src/view/*` | PDF-Ansicht (pdf.js), MusicXML-Ansicht (OSMD), Layout | UI |
| `src/remote/*`, `tools/tablet.mjs` | Tablet im Heimnetz: Abgleich, Verbindung, eigener Server (Details: `docs/TABLET.md`) | Tablet |
| `tools/scanlog.mjs`, `tools/testscans.mjs` | Scans vom Tablet zum Auswerten aufheben und auswerten (`docs/FOTOS.md`, „Test-Scans“) | Tablet, Regal |
| `src/scan/*`, `src/ui/kamera.js`, `src/remote/scans.js` | Noten mit dem Tablet fotografieren: Blatt finden und geradeziehen, PDF daraus, einen Takt genauer scannen (Details: `docs/FOTOS.md`) | Tablet |
| `src/annot/*` | Fingersätze, Notizen, Stift-Striche, Rückgängig, Speicherung, Sicherung im Noten-Ordner | UI |
| `src/ui/pult.js` | das Pult: was die eine Leiste gerade zeigt, Schublade (Mikrofon, Klang, Stimmen, Probelauf, Kamera), Seiten hinter Stücktitel und Zahnrad | UI |
| `src/score/voices.js`, `src/score/sublines.js`, `src/ui/voicepanel.js`, `src/view/voiceveil.js` | einzelne Stimmen lauter, leiser, stumm, hervorgehoben oder ausgeblendet: Namen und Klang, Reiter „Stimmen“, Schleier im Blatt | UI |
| `src/ui/ruhe.js` | wann das Pult beim Spielen zurücktritt (Maus: Zeit, Finger: Tippen) | UI |
| `src/score/glossary.js`, `src/score/terms.js`, `src/score/termsound.js`, `src/omr/scanwords.js`, `src/view/scantext.js`, `src/ui/terms.js` | Begriffe: Wörterbuch, Anweisungen erkennen und suchen, Wörter im Scan finden, lesen, Deck und Karte | Noten/UI |
| `src/ui/hardplaces.js` | „Schwere Stellen“: Liste im Pult, eine Stelle wiederholen; markiert mit `src/view/hardmark.js` | UI |
| `src/ui/wo.js` | „Aufbau“: Verzeichnis aller Funktionen mit Ort und Taste | UI |
| `src/score/incoming.js` | MusicXML aus eingefügtem Text lösen, Takte finden, die nicht aufgehen | UI |
| `src/library.js` | Regal, Daten: Dateien aus dem Noten-Ordner und Stücke im Browser zu einer Liste, Ablegen, Papierkorb | UI |
| `src/ui/regal.js` | Regal, Oberfläche (Startseite): Suche, Mappen, Liste, Menü am Stück, Rückfragen | UI |
| `src/game/falling.js`, `src/ui/falling.js`, `src/ui/fallbuehne.js`, `src/ui/glut.js`, `src/ui/schlicht.js`, `src/ui/fallteile.js`, `src/ui/fallfarben.js`, `fallend.css` | „Fallende Tasten“: Noten → Bahn mit Zeiten und was als getroffen gilt (ohne DOM); Karte, Bedienung und Ablauf. Hört über einen eigenen `NoteBus`, das normale Zuhören ist solange aus. `falling.js` beschreibt je Bild nur, was wo liegt (`sceneAt`); `fallbuehne.js` verteilt das auf Ebenen: Die Bahn ist in Kacheln vorgemalt und wird nur verschoben, je Bild neu gemalt werden bloß Schein, Tastenlicht und was obenauf liegt. Die Maler sind `glut.js` (Glut und Rauch: Schein, Funken, Rauch aus vorgemalten Bildern) oder `schlicht.js` (Klassisch), Gemeinsames steht in `fallteile.js`. Ein neuer Stil ist ein weiterer Maler mit denselben Funktionen wie `schlicht.js`. `fallfarben.js` leitet aus einer Farbe je Hand alle Töne ab. Ruckelt es, fallen zuerst Rauch und Auflösung weg, dann Schein und Funken. „Wie am Klavier“: Tasten in echter Breite, von Hand eingestellt und je Gerät gemerkt | UI |
| `src/learn/*`, `src/ui/lessons.js` | Klavier lernen: Schritte (`course.js`), Kurzschrift → MusicXML (`notation.js`), Erklärung und Ende eines Schritts; Verzeichnis der freien Stücke (`free.js`) | UI |
| `samples/frei/` | freie Stücke: je `<id>.pdf` und `<id>.mxl`, Herkunft in `HERKUNFT.md` | UI |
| `tools/library.mjs` | Noten-Ordner auf der Platte: auflisten, neue Dateien, verschieben, `.leggio/papierkorb/` | Server |
| `src/i18n.js`, `src/i18n.en.js`, `tools/texte.mjs` | Sprache: Deutsch im Code, englisches Wörterbuch, Prüfung auf Lücken | alle |
| `src/app.js`, `index.html`, `styles.css` | Verdrahtung, Oberfläche | UI |
| `test/*.test.mjs` | `node --test` | alle |
| `tools/kernprobe.mjs`, `test/kernprobe.json` | Kern-Probe, siehe unten | Test |
| `test/browser/`, `playwright.config.mjs`, `.github/workflows/test.yml` | Browser-Tests, siehe unten | alle |

Rechenmodule (`detector`, `musicxml`, `follower`, `pageturner`, `simulator`) dürfen **keine** DOM-APIs
außer `DOMParser`-Ersatz nutzen: `musicxml.js` bekommt einen eigenen kleinen XML-Parser oder nimmt einen
injizierten Parser, damit er in Node läuft.

### Regal und Noten-Ordner

Der Noten-Ordner ist der eine Ort für Stücke, eine Mappe ist ein Unterordner. Ein Stück ist eine PDF samt gleichnamiger
Dateien daneben; Umbenennen, Verschieben und Löschen (`/api/library/move`, `/api/library/trash`) fassen sie zusammen an.
Geht dabei etwas schief, liegt danach alles wieder am alten Platz, und nichts wird überschrieben („Titel (2).pdf“).

Eintragungen und eingelesene Noten hängen am SHA-256 der PDF, nicht am Namen. Darum bleibt ein Stück auch dann eines,
wenn die Datei im Explorer umbenannt wurde. Beim Umbenennen im Regal zieht `libPath` (auch in `origin`) mit.

Gelöschtes liegt in `<Noten-Ordner>/.leggio/papierkorb/<id>/` mit `info.json`; nach 30 Tagen räumt das Regal es
weg. Eintragungen gehen erst beim endgültigen Löschen, und nur, wenn dieselbe PDF nirgends mehr steht. Stücke, die
nur im Browser liegen, merkt sich der Papierkorb in `leggio.trash`. Das Tablet kann keine Dateien ändern.

Solange das Regal zu sehen ist, liest es alle 3 s die Dateiliste und meldet, was von außen dazugekommen ist (`arrivals`);
was Leggio selbst ablegt, läuft über `shelf.store` und wird nicht gemeldet. Strg+V im Regal nimmt Dateien und MusicXML,
auch mit Chat-Text drumherum (`src/score/incoming.js`), und geht dann denselben Weg wie Hineingezogenes. Beim Öffnen einer
MusicXML ohne PDF rechnet `offBars` die Taktlängen nach. Ob schon gemeldet oder ausgeschaltet, steht je Notendatei in
`leggio.taktlaengen`.

Vorschaubilder entstehen beim Ansehen, eines nach dem anderen, und halten bis zum Neuladen der Seite. Bei einer PDF ist es
die erste Seite. Noten ohne PDF setzt `src/view/xmlcover.js` mit OSMD, aber nur die ersten 32 Takte: Ein ganzes Stück
hielte das Regal sekundenlang an. Wurden die Noten in Leggio bearbeitet, zeigt das Bild diese Fassung.

### Klavier lernen und Freie Stücke

Beide sind eigene Seiten im Regal (`extra` in `src/ui/regal.js`), keine Mappen: Der Noten-Ordner bleibt unberührt.

**Kurs.** Ein Schritt ist ein kurzes Stück in Kurzschrift. Welche Töne neu sind, rechnet `freshNotes` aus allen Schritten davor;
sie stehen auf der Klaviatur der Erklärung und tragen im Blatt beim ersten Mal ihren Namen. Gespielt wird mit der normalen
Verfolgung. `Through` bekommt dieselben Takte wie „Schwere Stellen“ und meldet das Ende, wenn jeder Takt einmal klang.
Erledigtes steht in `leggio.kurs`; vom Simulator Gespieltes zählt nicht. Gesperrt ist nichts, jeder Schritt lässt sich öffnen.

**Freies Stück dazunehmen.** Nur Ausgaben, die selbst Public Domain sind: Dass der Komponist lange tot ist, reicht nicht. PDF einlesen,
gegen die MIDI-Datei der Ausgabe vergleichen, Abweichungen am Druck klären, `<id>.pdf` und `<id>.mxl` ablegen, Zeile in
`src/learn/free.js` und in `HERKUNFT.md`. `test/kurs.test.mjs` prüft, dass alles zusammenpasst.

### Eintragungen sichern (`src/annot/backup.js`)

Gearbeitet wird auf dem Stand im Browser. Eine Kopie je Stück liegt unter
`<Noten-Ordner>/.leggio/eintragungen/<SHA-256 der Noten>.json`, Zugriff über `/api/library/annotations`. `leggio.gesichert`
hält je Stück fest, bei welchem Stand beide zuletzt gleich waren:

| Seitdem geändert | Was passiert |
|---|---|
| nur der Browser | in den Ordner schreiben, 1,5 s nach dem Speichern oder beim nächsten Start |
| nur der Ordner (anderer Browser, anderer Rechner) | beim Öffnen übernehmen |
| beide oder unbekannt | zusammenlegen: Einträge beider Seiten bleiben, bei Widerspruch gilt der Browser |

Der Server schreibt nur, wenn im Ordner noch der erwartete Stand liegt (sonst 409, dann noch einmal von vorn). Beim
endgültigen Löschen eines Stücks verschwindet auch die Kopie. Das Tablet sichert nicht selbst, seine Änderungen
laufen über den Laptop. Eingelesene Noten, die noch nicht neben der PDF liegen, sind nicht dabei.

## Browser-Tests

GitHub Actions startet bei jedem Pull Request und auf `main`: `npm test` unter Windows und Linux, `start.bat` auf einem
frischen Windows und `test/browser/` in Firefox und Edge unter Windows. Benutzt wird das installierte Firefox (Playwright
steuert es über WebDriver BiDi, `channel: 'moz-firefox'`), bei 1440×780 und 200 %.

- Jeder Test bekommt seinen eigenen Server mit eigenem Noten-Ordner, Pfad mit Umlaut und Leerzeichen (`buehne.mjs`).
- Audiveris ist nachgestellt (`audiveris-attrappe.mjs`): Es kennt nur die PDFs aus `samples/` und liefert deren Noten mit
  zwei eingebauten Fehlern. Unter Windows läuft es als `.cmd`, also über denselben Weg wie `Audiveris.bat`.
- Ein Test scheitert auch, wenn die Seite unterwegs etwas in die Konsole warnt.
- Die Windows-Rechner haben keine Tonausgabe, Firefox bleibt dort stumm (`LEGGIO_STUMM=1` erwartet den Hinweis darauf).
  Deshalb läuft Firefox zusätzlich unter Linux mit einer Tonausgabe, die niemand hört.
- Scheitert etwas, hängen Bilder der Seite drei Tage am Lauf.
- Gelesen und gespielt werden nur die eigenen Demo-Stücke. Geschützte Noten gehören nie in einen Test.

Am eigenen Rechner: `npm ci`, dann `npm run test:browser -- --project=firefox`. Liegt Firefox woanders, zeigt
`LEGGIO_FIREFOX` auf das Programm (für Chromium statt Edge `LEGGIO_CHROMIUM`).

## Kern-Probe

`npm run kernprobe` beantwortet nach jeder Änderung am Kern zwei Fragen: Liest Leggio noch dieselben Noten, und folgt es noch
genauso gut?

- **Lesen:** je Stück ein Abdruck jedes Takts (Töne, Zeiten, Dauern, Notenzeile) und der Ablauf mit Wiederholungen. Jede
  Abweichung wird mit Stück und Takt genannt.
- **Folgen:** simuliertes Üben (`tools/uebung.mjs`) in mehreren Spielweisen: alles, nur rechts, nur links, nur die erste
  Stimme, nur die Begleitung, wechselnd. Je Spielweise steht da, wie viel Prozent der Zeit Leggio mehr als einen Takt daneben
  steht. 1,5 Punkte schlechter im Mittel gelten als Rückschritt, einzelne Stücke ab 15 Punkten werden genannt.

Die Stücke aus `samples/` liest auch `npm test`, verfolgt werden dort nur die drei Demo-Stücke. Ihr Stand liegt in
`test/kernprobe.json`; neue nimmt `-- --merken` auf. Eigene Noten kommen mit `-- --ordner <ordner>[,<ordner>…]` dazu; der
Ordner wird gemerkt, der Stand bleibt in `.leggio/` auf dem Rechner. Gelesen werden alle Dateien, verfolgt jedes dritte freie
Stück und 16 gleichmäßig verteilte eigene (`--stuecke`). Rund 900 Dateien dauern so eine halbe Minute.

Ist eine Änderung gewollt, macht `-- --merken` das heutige Ergebnis zum neuen Stand. In `test/kernprobe.json` steht je Stück
eine Zeile, git zeigt also, was sich geändert hat. Der Vergleich sagt nur „anders als vorher“, nicht „richtig“: Fälle mit
bekannter Lösung stehen in `test/musicxml.test.mjs`.

## Verträge

### NoteEvent

```js
{
  type: 'on' | 'off',
  pitch: 0..127,          // MIDI-Notennummer
  velocity: 0..127,
  time: number,           // ms, gleiche Uhr für alle Quellen (performance.now() im Browser)
  source: 'midi' | 'audio' | 'sim',
  confidence: 0..1        // MIDI/Sim = 1, Audio = Detektor-Schätzung
}
```

### NoteBus (`src/core/bus.js`)

`bus.emit(ev)`, `bus.subscribe(fn) → unsubscribe`. Zusätzlich frei benannte Kanäle über
`bus.on(name, fn)` / `bus.fire(name, payload)` (z.B. `'position'`, `'turn'`, `'level'`).

### Score-Modell (`parseMusicXML(text) → Score`)

```js
{
  title: string,
  divisionsNote: 'beats are quarter notes',
  measures: [               // in Notenschrift-Reihenfolge
    { index, number: '12', startBeat, beats, timeSig: [3, 4] }
  ],
  events: [                 // Anschlagsgruppen (alle Töne, die gleichzeitig angeschlagen werden), geschrieben
    { id, measureIndex, beatInMeasure, writtenBeat, pitches: [60, 64, 67],
      lens: [1, 1, 3],     // Länge je Ton in Vierteln, Haltebögen zusammengezählt; nur fürs Abspielen
      graces: [[61]],      // Vorschläge davor, je Eintrag ein Akkord; fehlt ohne Vorschlag
      rolls: [{ pitches: [60, 64, 67], down: false }], // gebrochene Akkorde in Spielfolge; fehlt ohne Wellenlinie
      lines: ['0/1', …],   // je Ton Stimme/Notenzeile
      touch: [null, { accent, share }, …], // je Ton Akzent und Staccato; fehlt ohne
      ornaments: [null, { kind: 'trill', up, down }, …] } // je Ton Triller, Doppelschlag, Mordent mit den Nachbartönen; fehlt ohne
  ],
  performance: [            // gespielte Reihenfolge, Wiederholungen/Volta/D.C. aufgefaltet
    { eventId, perfBeat, measureIndex }
  ],
  tempoMarks: [             // Tempowechsel und Fermaten am notierten Ort, siehe tempomap.js
    { measureIndex, beat, kind: 'bpm' | 'ramp' | 'step' | 'reset' | 'first' | 'hold' | 'section', … }
  ],
  dynamicMarks: [           // p, f, Gabeln, cresc., Pedal am notierten Ort, siehe dynamics.js
    { measureIndex, beat, part, staff, level? | accent? | way? | kind: 'pedal' | 'touch' | 'corda', until? }
  ],
  swingMarks: [             // „Swing“, „Straight“, <swing> am notierten Ort, siehe swing.js
    { measureIndex, beat, style: 'straight' | 'eighth' | '16th', ratio? }
  ],
  tempoBpm: 100             // aus <sound tempo> oder Standard
}
```

Gebundene Folgenoten (Haltebögen) erzeugen **keinen** neuen Anschlag. Pausen erzeugen keine Events.

### Tempowechsel (`src/score/tempomap.js`)

`tempoWarp(score)` gibt `null` (Tempo überall gleich) oder `{ at, factorAt, barEnd }`; `at(perfBeat)` sind gespielte Schläge
im Stücktempo. Alles ist ein Verhältnis zum Stücktempo und hängt am notierten Takt, gilt also in jedem Durchgang gleich.

| Zeichen | Regel (Richtwerte, kein Notenstandard) |
|---|---|
| rit., rall. … | bremst auf 80 % (poco 88, molto 65), am Stückende auf 65 % (80, 50) |
| accel. … | auf 120 % (110, 135) |
| ritenuto | sofort statt allmählich |
| Ende ohne „a tempo“ | nächster Einschnitt binnen 4 Takten (Fermate, Doppelstrich, Wiederholung, Schluss), sonst 2 Takte; gestrichelte Linie geht vor |
| Fermate | halbe Notenlänge länger, mindestens 1, höchstens 2 Viertel; über mehrere Stimmen einmal |
| Tempostufen direkt neben dem Wort | gelten statt des Richtwerts (Notenprogramme schreiben sie versteckt mit) |

**Tonlängen und Vorschläge:** Der Simulator hält jeden Ton so lang wie notiert (`events[].lens`, Haltebögen zusammengezählt), auch wenn
andere Stimmen weiterspielen. Vorschläge (`events[].graces`) klingen je 90 ms kurz vor dem Schlag. Der Follower
wertet die Längen nur für Triller aus; Vorschläge und Verzierungen kennt er als Töne, bei denen es nicht weitergeht (docs/MITHOEREN.md).

Gebrochene Akkorde (`events[].rolls`) beginnen vor dem Schlag, der letzte Ton trifft ihn, die Töne liegen 65 ms auseinander. Gemessen an
1404 gebrochenen Akkorden aus 28 Stücken in (n)ASAP: Abstand im Mittel (Median) 68 ms, der letzte Ton liegt 15 ms neben dem Schlag, 88 % der
Schritte gehen aufwärts. Reicht die Zeit seit dem letzten Anschlag nicht, rückt alles auf höchstens die Hälfte davon zusammen. Gleiche
`number` in beiden Zeilen heißt eine Linie durch beide Hände; sonst bricht jede Zeile für sich. Der Follower wertet auch das nicht aus.

**Verzierungen** (`events[].ornaments`): Ein Triller wechselt rund alle 75 ms mit dem oberen Nachbarn der Tonart, solange die Note dauert.
Der Hauptton zählt als Anschlag, die übrigen gehen wie Vorschläge ohne `perfIndex` an den Follower. Tremolo spielt der Simulator nicht aus.

**Wörter zum Anschlag** (`readTouchWord`): „staccato“, „portato“, „marcato“, „legato“ gelten ab ihrer Stelle für die Zeile, höchstens
8 Takte, mit „sempre“ bis zum nächsten solchen Wort oder Doppelstrich. „una corda“ und „con sordina“ gelten bis „tre corde“. „con pedale“ ohne
eingezeichnete Pedale bleibt ohne Wirkung, weil niemand sagt, wo gewechselt wird. Aus einer PDF kommen die Wörter beim Einlesen in die MusicXML
(`loudsigns.js`), bei schon eingelesenen Stücken erst nach einem neuen „Übernehmen“.

Der Follower benutzt die Tempoerwartung bewusst nicht: Gemessen an 14 Trainingsstücken (rund 4185 simulierte Minuten je Spieler) brachte
die Erwartung nichts Messbares; in einem härteren Test blätterte er für Spieler, die die Zeichen übergehen, ungenauer.

### Laut und leise (`src/score/dynamics.js`)

`dynamicsOf(score)` gibt `null` (nichts notiert) oder je Ton `velocity`, `share`, `held`: Anschlagstärke, klingender Anteil, Länge samt Pedal.
Ohne Zeichen hat jeder Ton dieselbe Stärke, der Simulator streut sie nicht.

Was gilt, ist zu sehen: `signs(ev)` und `accents(ev)` liefern die Anzeige im Pult (`#loudNow`, auch bei ausgeblendetem Pult),
`loudnessOf(score)` die Liste in den Einstellungen. Beide lesen dieselben Zeichen wie der Klang.

| Zeichen | Regel (Richtwerte) |
|---|---|
| ppp, pp, p, mp, mf, f, ff, fff | 28, 40, 52, 66, 80, 96, 110, 120; ohne Zeichen 80 |
| Gabel, cresc., dim. | gleichmäßig zum folgenden Zeichen, sonst eine Stufe (15), zusammen höchstens 30 vom letzten Zeichen weg |
| sf, Akzent, marcato | nur dieser Anschlag, 24, 14, 22 stärker; fp: f, danach p |
| Staccato, Portato, Staccatissimo | 50, 75, 30 % der Länge |
| zwei Notenzeilen | ein Zeichen gilt für beide, zwei an derselben Stelle je für ihre |

Anschlagzeiten ändern sich nicht, der Follower merkt also nichts davon. `flat: true` schaltet alles ab.

### Lebendig spielen (`src/score/expression.js`)

Ab Werk aus (`simVoicing`), denn es ändert die Lautstärke auch dort, wo in den Noten nichts steht.

`expressionOf(score)(ev, i)` ist eine kleine Zugabe zur Anschlagstärke aus `dynamics.js`, höchstens +10 und -4. Dazu streut der Simulator
die Töne um wenige Millisekunden (`FINGER_MS`), aus einer eigenen Zufallsfolge, damit Spielfehler gleich bleiben.

| Ton | Zugabe |
|---|---|
| Oberstimme | +6, dazu bis ±4, je nachdem wie hoch sie gegen ihre Umgebung liegt |
| zweite Stimme unter einem gehaltenen Ton, innere Töne | 0, -2 |
| tiefster Ton der übrigen Zeilen, andere Töne dort | -4, -2 |
| nur eine Zeile; oben fast immer derselbe Ton und unten Bewegung | nichts, die Melodie ist nicht sicher |

Gemessen an (n)ASAP (Klavieraufnahmen, Note für Note der Partitur zugeordnet; nicht im Repo, CC BY-NC-SA), 104 Stücke mit 179 Einspielungen,
fast nur Klassik: Der oberste Ton ist im Mittel 11 Stufen lauter als die linke Hand und 8 lauter als die übrige rechte. In 83 % der Takte
ist die obere Linie die lautere. Die Zahlen oben stammen aus der einen Hälfte der Stücke. An der anderen steigt der Zusammenhang mit der
gespielten Lautstärke von 0,36 (nur gedruckte Zeichen) auf 0,47. Betonte Taktanfänge ließen sich nicht nachweisen und fehlen deshalb.

### Akkorde mitspielen (`src/score/backing.js`)

In einem Leadsheet stehen über der Melodie nur Akkordnamen. `backingOf(score, printedChords(extractNotes(xml)), pattern)` macht daraus
Anschläge `{ beat, end, written, pitches }` in der Spielfolge, `null` heißt: nichts zu tun.

- Links der Basston (e bis dis'), rechts höchstens vier Töne um a, in der Umkehrung mit dem kürzesten Weg vom vorigen Griff.
- `held`: ein Anschlag je Akkord und Takt; `beats`: der Griff auf jede Zählzeit (6/8 in punktierten Vierteln); `broken`: Achtel nacheinander.
- Nichts wird doppelt gespielt: Hat mehr als ein Viertel der Takte eine zweite Zeile oder Akkorde aus drei Tönen, gibt es keine Begleitung.
  Sonst schweigt sie in Takten mit zweiter Zeile und unter einzelnen ausgeschriebenen Akkorden. Nach N.C. ist Pause.
- Der Simulator plant sie nach der Melodie (`opts.backing`), mit Tempo, Swing und p/f der Stelle. Einen Ton, den die Melodie hält, lässt er weg.
- Diese Töne tragen `backing: true` und gehen nur an `opts.onBacking`, nie an den Bus: Follower und Anzeige merken nichts davon.
- Der Anschlagrhythmus ist eine Auslegung. Rhythmusstriche und Wiederholungszeichen über den Noten liest Leggio nicht.

### Stimmen (`src/score/voices.js`)

Eine Stimme ist eine Notenzeile (`„Stimme/Zeile“` wie in `events[].lines`): am Klavier jede Hand, im Quartett jedes Instrument. Die Wahl
steht im Dokument des Stücks, `voices: { mute: ['0/2'], front: ['0/1'], hide: [], level: { '0/2': 60 } }`, und geht auch vom Tablet aus.

- **Zwei Stimmen in einer Zeile** (`src/score/sublines.js`) zählen einzeln, wenn beide in mindestens einem Drittel der Takte Töne haben:
  `0/1.1` oben, `0/1.2` unten. Zwei Zeilen mit je zwei einstimmigen Stimmen heißen Sopran, Alt, Tenor, Bass; steht dort in einem Takt nur ein
  Hals, gehört der obere Ton der oberen Stimme und ein einzelner beiden. `events[].lines` nennt weiter die ganze Zeile, die braucht der
  Follower. Eine Wahl für die ganze Zeile gilt für beide (`fitVoices`). Ausblenden und Blässe im Blatt gehen nur je Zeile.
- **Lautstärke** in Prozent, 100 = wie gedruckt, 5 bis 150. Sie wird zum Faktor für die Anschlagstärke; 50 % sind am Flügel 6 dB leiser.
- **Stumm** fehlt nur im Klang. Der Simulator plant die Töne weiter und markiert sie mit `mute: true`, denn der Follower braucht sie,
  damit die Stelle auch durch lange Pausen läuft. Wer Töne hörbar macht, muss `mute` auslassen (`app.js`, `SoundFeed`).
- **Hervorgehoben** stellt die Regler, die niemand bewegt hat: die Stimme auf 125 %, den Rest auf 60 %. Schweigt die hervorgehobene Stimme
  selbst, bleiben die anderen, wie sie sind (`levelOf`).
- **Derselbe Ton in zwei Stimmen:** `events[].shared[i]` nennt alle Besitzer mit ihrer Länge (`null` = nur `lines[i]`). In 15
  Quartettsätzen betrifft das 3,6 % der Töne. Er klingt, solange eine davon zu hören ist. `graceLines` sagt, zu wem ein Vorschlag gehört.
- **Namen** stehen in `score.parts` (`name`, `staves`, `clef`). Vier namenlose Stimmen mit den Schlüsseln G G C F gelten als Streichquartett.
- **Im Blatt** legt `src/view/voiceveil.js` einen Schleier über die anderen Zeilen, aber nur in Systemen, die so viele Zeilen haben wie das
  Stück Stimmen. Sonst (weggelassene leere Zeilen) ist unklar, welche welche ist; der Reiter sagt, wie viele das betrifft.
- **Ausgeblendet** fehlt die Zeile im eigenen Notensatz (`XmlView.setHidden`, über die Sichtbarkeit in OSMD), der Klang bleibt. Die
  MusicXML ändert sich nicht, sonst verschöben sich die Zeilennummern. In der PDF gibt es das nicht, sie ist ein festes Bild.
  Eine Zeile bleibt immer stehen (`hiddenLines`).
- Mehr als sechs Stimmen (`MOST_VOICES`): kein Reiter. Für Orchester fehlt die Zuordnung der Zeilen und ein Reiter, der nicht rollt.

### Begleitmuster für eingefügte Lieder (`src/chords/grooves.js`)

`songToMusicXML` schreibt die Begleitung als Klaviernoten. Welche, bestimmt `entry.pattern`: `held` (ab Werk, einmal je Akkord), `beats`,
`alternate` (Wechselbass), `bossa`, `broken`.

- Ein Muster ist eine Tabelle aus Schlag, Länge, Stärke und Rolle (`bass`, `fifth`, `grip`, `upper`, `top`, 0 bis 3). Tonhöhen stehen nie darin,
  deshalb klingt nur, was zum Akkord gehört. `test/muster.test.mjs` prüft das für alle Muster, viele Akkorde und Längen.
- Wechselt der Akkord dort, wo das Muster schweigt, kommen Bass und Griff dazu. Auf dem Wechsel ersetzt der Basston die Quinte.
- Die Stärke steht als `dynamics` an der Note und kommt als `events[].vels` zurück. Nur Lieder spielen danach (`ownVelocity`), in anderen
  Stücken gelten weiter die gedruckten Zeichen.
- `opts.count` im Simulator: ein Klick je Zählzeit, nur an `onBacking`. `countsIn(entry)`: ohne eigene Wahl an, solange `held` gilt.
- Lieder stehen immer im 4/4-Takt.

### Swing (`src/score/swing.js`)

`swingWarp(score, doc.swing)` gibt `null` (alles gerade) oder `{ at }`: der Schlag, auf dem eine Stelle der Spielfolge klingt. Danach
rechnet `tempoWarp`. `ratio` ist der Anteil der ersten Note am Paar (0,6 leicht, 2/3 triolisch, 0,75 hart).

- Angaben: `<sound><swing>`, Wörter („Swing“, „Shuffle“, „Straight 8ths“) und als `<metronome>` gezeichnete Noten. Sie gelten ab ihrer Stelle.
- `doc.swing = { style?, ratio? }` ist die eigene Wahl für das Stück. Ohne `style` gelten die Noten, auch mit Wechseln mitten im Stück.
- Sechzehntel im Achtelpaar dehnen sich mit. Geschriebene Triolen bleiben stehen, ein Achtel dagegen fällt höchstens auf ihren dritten
  Ton. Bei Sextolen, Quintolen und Zweiunddreißigsteln bleibt das Paar gerade. Im 6/8-Takt swingen nur Sechzehntel.
- Der Follower weiß nichts vom Swing. Gemessen an 38 Trainingsstücken mit simulierten Spielfehlern bei ♩ = 210: höchstens einen Anschlag
  daneben in 99,82 % (gerade), 99,77 % (triolisch) und 99,71 % (hart), mit simuliertem Mikrofon 99,30, 99,18 und 99,04 %.

### ScoreFollower (`src/follow/follower.js`)

```js
const f = new ScoreFollower(score, opts?)
f.reset(perfIndex = 0)
f.onNote(noteEvent)   // nur 'on' ist relevant
f.tick(timeMs)        // regelmäßig aufrufen (z.B. 20 Hz); Zeitmodell, Verlust erkennen
f.state  // { perfIndex, eventId, measureIndex, perfBeat, confidence: 0..1, tempoBpm, lost: bool, waiting: bool, suggestion, timeMs }
         // waiting: länger still als erwartet, die Stelle bleibt gemerkt; lost: die gehörten Töne passen nirgends
f.onPosition(fn)      // Callback bei jeder Zustandsänderung
f.setExpected?        // optional
f.jumpTo(perfIndex)   // manuelle Korrektur durch den Nutzer
f.setMode('hier'|'ueben'|'frei')      // wie leicht die Stelle springt, siehe docs/MITHOEREN.md
f.setRange(von, bis) / f.setRange(null) // nur diese notierten Takte
f.setView(von, bis, vonHand)          // sichtbare notierte Takte (Hinweis)
f.suggestion, f.refuseSuggestion()    // zurückgehaltener weiter Sprung (perfIndex oder -1)
f.distribution()                      // Wahrscheinlichkeit je notiertem Takt
```

Die App benutzt `HandFollower` (`src/follow/hands.js`) mit denselben Methoden. Sein `state` hat dazu `lines`: die Notenzeilen,
die gerade gespielt werden (`['0/2']`), oder null für alle. Alle Stellen darin sind Stellen im ganzen Stück.

Anforderungen: robust gegen falsche/fehlende/zusätzliche Töne, Tempoänderungen, Pausen, Neuanfang an
anderer Stelle (Üben!), Wiederholungen. Bei Unsicherheit lieber stehen bleiben als springen.
Audio-Events (niedrigere confidence, Oktavfehler, Obertöne) müssen ebenfalls funktionieren.

### PageTurner (`src/turn/pageturner.js`)

```js
const t = new PageTurner(score, pageMap, { leadBeats: 2, minConfidence: 0.6 })
// pageMap: [{ page: 1, firstMeasureIndex: 0 }, { page: 2, firstMeasureIndex: 9 }, ...]  (Seitenzahl 1-basiert)
t.update(followerState) → { page, reason } | null   // null = nichts tun
```

Regel: Liegt die nächste gespielte Stelle auf einer anderen Seite (auch rückwärts bei Wiederholungen)
und fehlen bis dahin ≤ `leadBeats` Schläge (bei geschätztem Tempo), wird geblättert – nur bei
`confidence ≥ minConfidence` und nicht `lost`. Nie zu früh. Manuelles Blättern hat Vorrang (Sperre
einige Sekunden). Bei Zwei-Seiten-Ansicht zählt das Seitenpaar.

### Blättern mit der Kamera (`src/turn/facegestures.js`)

`facecamera.js` öffnet die Kamera und schickt höchstens 20 Bilder je Sekunde an `face.worker.js`. Der Worker findet das Gesicht
(MediaPipe Face Landmarker 1.5.0) und gibt nur vier Zahlen zurück: Drehung, Nicken, Lidspalte rechts und links. `FaceGestures.see(face, now)`
macht daraus −1, 0 oder 1, und die App ruft `manualTurn`. Danach hält sich das automatische Blättern zurück wie nach dem Pedal.

- **Kopf:** Ausschlag ab 18° (Mitte der Empfindlichkeit) gegen die gelernte Ruhehaltung und zurück in höchstens 1 s. Ausgelöst wird bei der
  halben Rückkehr: Ein ruhiger Blick zur Seite zählt so nicht. Geht es dabei stark nach unten, war es ein Blick auf die Tasten.
- **Zwinkern:** eine Lidspalte deutlich kleiner als die andere, jede gegen die eigenen offenen Augen gemessen, 180 ms lang. Das andere Auge
  darf bis auf 45 % mitkneifen; am echten Gesicht ging Zwinkern vorher oft unter, links mehr als rechts. Die Lidspalten kommen aus den Landmarken: Die
  fertigen Werte `eyeBlinkLeft/Right` des Modells zeigen ein einzelnes geschlossenes Auge zu schwach (0,2 statt 0,5 bei beiden).
- Die Kamera geht nie von selbst an, auch nicht nach einem Neustart. Verliert sie das Gesicht, wird das Zeichen im Pult rot, auch in Ruhe.
- **`vendor/mediapipe/`:** Programm und Modell liegen gepackt (`.gz`) bei, der Worker packt sie aus. Zum Erneuern aus `@mediapipe/tasks-vision`
  `vision_bundle.mjs`, `wasm/vision_wasm_module_internal.*`, `LICENSE`, `NOTICE` nehmen, das Modell ist `face_landmarker/float16/1`. Gerechnet wird
  auf dem Prozessor, aber Bilder nimmt die Bibliothek nur über WebGL an. Ohne WebGL sagt Leggio das.
- **Gemessen** an einem gerenderten Kopf (`test/fixtures/kopf/`), nicht an Menschen: rund 19 ms je Bild am Desktop. Ungemessen: Licht im Konzert,
  Brille, echtes Spielen, Tablet.

### AudioNoteDetector (`src/input/detector.js`)

```js
const d = new AudioNoteDetector({ sampleRate, onEvent, minPitch: 21, maxPitch: 108 })
d.process(float32Samples)     // beliebige Blockgrößen, intern gepuffert
d.setExpected(pitches[])      // optional: Hinweis vom Follower (informierte Transkription)
d.setSensitivity(0..1)
d.onLevel?                    // für Pegelanzeige
```

Erzeugt NoteEvents (`source: 'audio'`) aus polyphonem Klavierklang: Onset-Erkennung (spektraler
Fluss) + Tonhöhenschätzung (harmonische Summen/Salienz über einer log-frequenten Darstellung).

### Annotationen

Gespeichert getrennt von den Noten, als JSON (Export/Import) und automatisch in `localStorage`, Schlüssel
= Hash der Notendatei.

```js
{ version: 1, file: { name, hash }, pageMap: [...], items: [
  { id, kind: 'finger', value: '1'..'5', anchor: { mode: 'pdf', page, x, y } },   // x,y relativ 0..1
  { id, kind: 'text', value: 'cresc.', anchor: { mode: 'xml', measureIndex, beat, dx, dy }, size: 1.2 },  // size optional
  { id, kind: 'ink', value: '', anchor, tool: 'pen'|'marker', color: 'red'|'blue'|'green'|'ink', size, points: [x, y, druck, …] }
] }
```

`points` sind ganze Zahlen relativ zum Anker, in Zehnteln einer Einheit; eine Einheit ist 1/1000 der Seitenbreite
(PDF) bzw. 1/10 Linienabstand (MusicXML), Druck 0..100. `locateAnchor().unit` sagt, wie viele Pixel das gerade sind.

Bei Stücken mit PDF sind Eintragungen immer im Druck verankert, auch wenn sie in „Gesetzt“ entstehen. `src/score/printanchor.js`
rechnet hin und zurück: waagerecht über den Schlag im Takt, senkrecht über den Abstand zu den Notenzeilen. Was über oder unter allen
Noten steht (etwa am Titel), ist in „Gesetzt“ nicht zu sehen. Takte ohne Kasten im Druck nehmen dort nichts an.

Alle Änderungen gehen durch `AnnotationManager._add/_change/_drop`. Daran hängen Speichern, Rückgängig
(`src/annot/history.js`, nach `id`, nicht nach Position) und der Abgleich mit dem Tablet.

### Pult (`src/ui/pult.js`)

Eine Leiste für Laptop und Tablet. `pult.js` entscheidet nur, was zu sehen ist, und schreibt es als Attribut an den
`<body>`; `styles.css` blendet danach ein und aus. Was die Tasten bewirken, steht in `app.js`.

| Attribut | Werte |
|---|---|
| `data-activity` | `play` · `practice` · `write`, abgeleitet aus Werkzeug und Mithören-Stufe (`activity()` in `app.js`) |
| `data-deck` | `home` · `listen` · `write` · `jump` · `tempo` · `turning` · `view` · `chords` · `terms` · `song` · `range` · `hard` · `more`, dazu `setup` (nur hochkant): Mitte des Pults |
| `data-main` | `listen` · `done` · `back` · `read`: die Haupttaste, immer an derselben Stelle |

- **Eine Tätigkeit ist kein eigener Zustand.** Spielen ist die Stufe `hier`, Üben `ueben` oder `frei`, Eintragen ein
  Werkzeug, das schreibt. So bleiben Laptop und Tablet gleich, ohne dass etwas Neues übertragen wird. Ein Übebereich gilt
  nur beim Üben: „Spielen“ hebt ihn auf, ein neuer Bereich schaltet auf „Üben“.
- **Gedrückt** heißt `aria-pressed="true"`, nicht `.active`.
- **Vorspielen, Zuhören, Probelauf** sind drei Tasten, keine Einstellung: Zuhören nimmt immer Mikrofon oder MIDI. Vorspielen
  (`startListening('sim', true)`) und Probelauf (`'sim'`, mit Fehlern) laufen beide über den Simulator.
- **Kein Menü rollt am Laptop**, solange das Fenster 780 px hoch ist. `test/browser/menues.spec.mjs` prüft das bei 1440×780 in beiden Sprachen. Passt etwas Neues
  nicht mehr hin, gehört es an einen anderen Ort oder in ein `<details>`, nicht unten dran.

**Wohin mit einer neuen Funktion?** Die erste Zeile, die passt:

| Frage | Ort |
|---|---|
| Braucht man es mit den Händen am Klavier? | Pult, bei „Spielen“ oder „Üben“ |
| Schreibt es etwas in die Noten? | „Eintragen“: als Werkzeug, oder als Zeile im Werkzeug, zu dem es gehört |
| Wie sieht das Blatt aus? | Pult „Ansicht“ |
| Wann und wodurch wird geblättert? | Pult „Umblättern“; was mehr Platz braucht (Kamera), öffnet von dort die Schublade |
| Wie hört Leggio zu? | Schublade „Mikrofon“ |
| Wie klingt es, wenn Leggio spielt? | Schublade „Klang“, für einzelne Stimmen „Stimmen“; wie schnell und mit welchem Swing: aufs Tempo tippen |
| Gilt es nur für dieses Stück und ist selten? | hinter dem Stücktitel, „Dieses Stück“ |
| Gilt es überall und ist selten? | Zahnrad, „Allgemein“ oder „Tablet“ |

Dazu immer eine Zeile in `ORTE` (`src/ui/wo.js`), sonst findet „Aufbau“ sie nicht. Der Name sagt, was die Taste tut, nicht wie
es heißt („Vorspielen“, nicht „Simulator“); wer ihn beim ersten Lesen nicht versteht, braucht eine zweite Zeile (`<small>`).

- „Noten einlesen“ sieht gleich aus, ist aber eine eigene Seite: Aussehen in `werkstatt.css`, Schritte und Haupttaste in
  `src/omr/steps.js` (siehe [WERKSTATT.md](WERKSTATT.md), „Die Oberfläche“).

### Sprache (`src/i18n.js`)

Deutsch steht im Code und ist zugleich der Schlüssel. `src/i18n.en.js` kennt zu jedem Text den englischen.

- **Neuer Text im Code:** `` tr`Takt ${n} gibt es nicht.` `` oder `tr('Fertig')`, dazu eine Zeile in `src/i18n.en.js`
  (`'Takt {0} gibt es nicht.': 'There is no bar {0}.'`). Einzahl und Mehrzahl sind zwei Sätze. Konstanten markiert
  `marked(…)`, angezeigt werden sie mit `tr(…)`.
- **Neuer Text im HTML:** nur die Zeile im Wörterbuch. `translatePage` übersetzt beim Start und beim Umschalten.
- **Fertige Meldungen** (vom Server, aus Lesern und Workern) bleiben deutsch und gehen beim Anzeigen durch `said(…)`.
- **Umschalten im Betrieb:** Wer Text selbst ins DOM schreibt, schreibt ihn in `onLang(…)` neu.
- **Prompts** bleiben, wie sie sind; auf Englisch bittet `inLanguage` (`tools/prompts.mjs`) Claude um englische Antworten.
- `node tools/texte.mjs` zeigt Lücken, `npm test` schlägt fehl, solange es welche gibt.

### Ansicht und Gesten (`src/view/`)

Ziel: Der Hauptthread bleibt frei, solange jemand wischt, schreibt oder spielt.

- **Seiten zeichnen:** `pdfhost.js` öffnet die PDF in einem eigenen Worker, in dem pdf.js komplett läuft. Heraus kommen
  fertige `ImageBitmap`s. Der eingebaute Weg von pdf.js reicht nicht: Dekodierte Scans laufen dort über den
  Hauptthread. Ohne `OffscreenCanvas` im Worker zeichnet dieselbe Klasse (`pdfpages.js`) im Hauptthread.
- **Seite, Zeilen, Gesetzt:** Bei Stücken mit PDF ist `S.pdf` immer die `PdfView`, `S.view` und `S.kind` meinen, was gerade zu sehen
  ist. In „Gesetzt“ liegt eine `XmlView` darüber, die `PdfView` schläft (`setAsleep`): Sie behält ihre Bilder und baut erst beim
  Aufwachen neu. Was das Stück betrifft (Takte suchen, Tablet, Einlesen), fragt `S.pdf`, was die Anzeige betrifft, `S.view`. Gemerkt je Stück
  und Gerät. Erfindet das Leseprogramm eine Notenzeile mit Tönen in weniger als einem Zehntel der Takte, wird sie beim ersten Mal ausgeblendet
  (`doc.voices.hide`) und das gesagt.
- **Zuschnitt:** `doc.crop` hält je Seite einen Rahmen in Seitenanteilen (`src/score/crop.js`, Oberfläche `src/ui/zuschnitt.js`), abgeglichen
  mit dem Tablet und gesichert. Die Seite behält ihre volle Größe und liegt verschoben in `.pdf-crop`, darum bleiben alle Koordinaten gültig.
  Für „Zeilen“ begrenzt `cropLayout` die Bänder; `S.layout` bleibt unverändert.
- **Zeilen umbrechen:** `breakRows` (layout.js) verteilt die Takte über das ganze Stück, statt jede Zeile vollzustopfen: möglichst
  gleich viele je Zeile, volle Zeilen enden an derselben Kante. Dafür weicht die Notengröße je Zeile etwas vom Zoom ab (`scale`),
  dazu kommen höchstens 8 % in der Breite (`stretch`). Größen in einer Zeile deshalb immer über `_rowPageSize(seite, row)` rechnen.
- **Was gehört zu welcher Zeile:** `rowink.js` entscheidet je Zeichen zwischen zwei Systemen; Fremdes wird übermalt (`bands[k].wipe`),
  Schrift über einem Umbruch bleibt ganz (`words`). Ändert sich daran etwas, `CUT_VERSION` erhöhen; beim Ausprobieren steht das
  alte Ergebnis sonst noch im versteckten Ordner `.leggio`.
- **Papier:** Mit dem Schalter „Papier und Holz“ (anfangs aus) liegt über jedem Blatt halb durchsichtig ein Papierkorn (`--grain`), darunter Holz (`--desk`); beide Kacheln zeichnet
  `tools/papier.mjs`. Bewusst ohne `mix-blend-mode`, damit Wischen flüssig bleibt. Graues oder vergilbtes Papier in Scans macht
  `whiten.js` beim Zeichnen weiß (Seite ÷ gemessene Papierfarbe, auch Schatten am Falz). Gelesen wird weiter aus der PDF selbst.
- **Decoder:** `vendor/pdfjs/wasm/` (JBIG2, JPEG 2000, Farbprofile). Ohne sie bleiben viele gescannte PDFs weiß. Muss zur
  pdf.js-Version passen; beim Aktualisieren mit austauschen.
- **Blättern:** `pager.js` legt alle Seiten in einen Scroll-Container mit `scroll-snap`. Wischen macht der Browser
  selbst, ohne JavaScript pro Bild. `onUserSettle` meldet, wenn jemand von Hand geblättert hat.
- **Vorrat:** Aktuelle Seite scharf, Nachbarn vorgezeichnet, weitere als kleine Vorschau. Obergrenze `CACHE_PIXELS`.
- **Zeilen schneiden:** Die Ansicht „Zeilen“ setzt Ausschnitte der gedruckten Seite neu zusammen (`flowRows`). Damit das nicht
  nach Schere aussieht, sucht `score/rowcut.js` einmal je Layout die Schnittstellen und legt sie als `layout.cut` daneben:
  - Schlüssel und Vorzeichen eines alten Zeilenanfangs fallen mitten in der neuen Zeile weg. Sie bleiben (`keep`), wenn sich
    Schlüssel oder Tonart dort ändern oder wenn Text darüber sich nicht verschieben lässt.
  - Vor einer Zeile steht der Schlüssel, der dort gilt (`from`), auch nach einem Wechsel mitten im System.
  - Stehen die Notenzeilen zweier Systeme verschieden weit auseinander, wird das engere an einer freien Stelle gestreckt
    (`splits`), damit die Linien durchlaufen. Seitenhöhe ↔ Zeilenhöhe rechnen deshalb nur `cellY` und `cellV` um.
  - Bögen über einen Taktstrich lässt pdf.js beim Zeichnen weg (`operationsFilter`), `score/rowbows.js` zieht sie neu: ganz, wenn
    beide Enden in einer Zeile stehen, sonst als zwei Hälften mit Platz davor. Dasselbe gilt für Bögen im Takt, durch die gestreckt wird.
  - Wiederholungszeichen, Doppel- und Schlussstrich am Ende einer gedruckten Zeile bleiben ganz (`ends`), auch wenn die Taktkästen
    schon am ersten Strich enden.
  - Text über dem ersten System fällt je Wort weg oder bleibt ganz (`score/rowink.js`), damit von „♩. = 46“ nicht nur das „=“ steht.
  - Die gedruckte Überschrift wird nicht mit ausgeschnitten. Titel und Komponist kommen aus den Noten (`PdfView.heading`) und stehen
    über der ersten Zeile. Ohne verknüpfte Noten gibt es keine Überschrift.

**Haltepunkte beim Blättern** (`src/view/stops.js`): Weiter und zurück, Mitlaufen und Springen halten in der Zeilenansicht immer genau an einem Zeilenanfang, nie bei einem festen Anteil der Bildschirmhöhe. Vorwärts kommt die erste Zeile nach oben, die noch nicht ganz zu sehen war. Beim Mitlaufen kommt die gespielte Zeile nach oben. Springt eine Wiederholung bald in eine Zeile darüber zurück und passt alles dazwischen auf den Bildschirm, bleibt ihr Anfang oben (`followStop`). Mit dem Finger rastet es per `scroll-snap` ein (nur bei Touch). Auf hoch gezoomten einzelnen Seiten gelten dieselben Haltepunkte, nur am Seitenende nicht: Dort endet das Scrollen am Blattrand.

  Grundlage sind die Zeichen der PDF (`omr/pdfglyphs.js`). Bei Scans gibt es keine: Dort wird der Kopf im Bild gesucht, was nicht
  überall gelingt, und Bögen bleiben, wie sie gedruckt sind. Ändert sich das Ergebnis der Suche, `CUT_VERSION` erhöhen.
- **Markierung beim Spielen:** Noten stehen nicht im Verhältnis ihrer Dauer im Takt. `omr/beatspots.js` richtet die Einsätze einmal
  je Layout an den gedruckten Köpfen aus (`layout.spots`), `beatX` rechnet danach Schlag → Stelle. Ohne sie läuft die Linie gleichmäßig
  durch den Takt. Sie gleitet nur vorwärts im selben Takt, beim Taktwechsel springt sie. Beginnt ein Takt mit Pause oder Haltebogen,
  wechselt sie zur gezählten Zeit hinein (`placeAt`). Ändert sich das Ergebnis der Suche, `SPOTS_VERSION` erhöhen.
- **Eigener Notensatz (`xmlview.js`):** Die Markierung reicht je Zeile so weit, dass ihre Kante unter der tiefsten und über der höchsten
  Note frei bleibt (`_reach`), die Welle unter schweren Stellen ebenso. Die letzte Zeile bekommt Takte im Schnitt so breit wie die
  Zeilen darüber und füllt die Zeile, wenn nur noch wenig fehlt (`lastLineStretch`).
- **Takte suchen:** `analysis.js` rechnet in einem Worker und wartet, solange Seiten zu zeichnen sind.
  Taktstriche richten sich wie beim Einlesen nach den Linien der PDF (`omr/printbars.js`). Ändert sich die Suche, `BARS_VERSION` erhöhen:
  Ältere Layouts werden dann beim Öffnen einmal neu gesucht und nur ersetzt, wenn in jeder Zeile Kästen und Takte zusammenpassen. Von
  Hand gerichtete Kästen bleiben (`pickLayout`).
- **Ganze Seite:** „Höhe“, „Breite“ und die Seitenzahl setzen den Zoom auf 100 %. Hochkant und quer haben je einen eigenen Zoom (`pdfZoomTall`, `pdfZoom`), damit nach dem Drehen nichts abgeschnitten ist. Knapp über 100 % rastet er ein (`snapZoom`). Hochkant am Tablet macht das geöffnete Menü „Ansicht“ das Blatt kleiner, statt es zu verdecken.
- **Gesten:** `gestures.js` regelt Stift gegen Finger gegen Handballen, Zwei-Finger-Zoom und Radierer.
- **Liegen lassen (400 ms, Finger, Maus, Stift):** `onAim` zeigt auf den nächstgelegenen Anschlag, schieben zielt, loslassen setzt die Stelle wie
  „Hier bin ich“. Wischen, zweiter Finger und ein dazukommender Stift brechen ab; bewegt sich der Stift danach, schreibt er. Kurzes Tippen bleibt,
  wie es ist. „Anhören“ in der Karte spielt eine Taktlänge, höchstens 6 s (`src/input/snippet.js`), an dem Gerät, das man berührt; das Mikrofon
  wird so lange nicht beachtet, vom Tablet aus über die Nachricht `hush`.
- **Setzen und Auswählen sind getrennt:** Bei Fingersatz und Notiz setzen Finger und Stift immer neu, eine Ziffer genau
  auf einer Ziffer ersetzt sie. Vorhandenes greift nur das Werkzeug „Ändern“ (`AnnotationManager.grab`, nimmt die
  nächstgelegene Annotation). Die Maus trifft genau und darf Vorhandenes in jedem Werkzeug anfassen. Bleibt der Finger
  beim Setzen liegen, zeigt `loupe.js` die Stelle vergrößert.
- **Das Pult verdeckt und verschiebt keine Noten:** `#stage` steht fest neben (hochkant: über) `#pult`. In Ruhe werden
  seine Tasten unsichtbar, der Platz bleibt frei. Wann das geschieht, entscheidet `src/ui/ruhe.js`: mit der Maus nach 2,5 s,
  aber nie unter dem Zeiger; mit Finger und Stift nur durch Tippen in die Noten. Nur die Schublade macht `#stage` schmaler, solange sie offen ist.
- **Kein secure context voraussetzen:** Das Tablet lädt die Seite über `http://192.168…`. Dort fehlen u. a.
  `getCoalescedEvents`, `crypto.randomUUID` und Wake Lock.

## Akkorde zu den Noten

Ab Werk aus (`settings.chords`), Taste **C** oder Pult „Ansicht → Akkorde“. Es gibt drei Quellen, in dieser Reihenfolge:

1. **Gedruckt:** `<harmony>` in der MusicXML, sobald es mindestens zwei und einer je acht Takte sind (sonst sind es Verleser).
   In der MusicXML-Ansicht stehen sie nur einmal da: `replaceChords()` blendet die Namen von OSMD aus, solange die antippbaren
   sie ersetzen (N.C. und Unlesbares bleiben), und die stehen ab Werk ebenfalls oben (`chordPlacePrinted`, getrennt von
   `chordPlace`). In einer PDF lässt sich der Druck nicht ausblenden, dort stehen beide.
   Sie kommen beim Einlesen aus der PDF (`src/omr/chordsigns.js`) oder von Hand aus dem Takt-Editor.
2. **Claude:** auf Knopfdruck ein Aufruf für das ganze Stück (`POST /api/chords`, Sonnet 5.6, Noten als Text, kein Bild). Der
   Knopf nennt vorher die geschätzten Kosten, die Meldung danach die echten.
3. **Gerechnet:** `findChords` in `src/score/harmony.js`, sofort und offline.

```js
fund = { from: { measureIndex, beat }, to: { measureIndex, beat },   // beat in Vierteln ab Taktanfang
         chord,                                                      // wie in src/score/chords.js
         sure }                                                      // false = gepunktet anzeigen
doc.chords = { model, off, bars: [[kennung, [beat, name], …] | null] }  // Claudes Antwort je Takt; off = Rechnung zeigen
```

- **Gerechnetes wird nie gespeichert,** Claudes Antwort schon, denn sie hat Geld gekostet. Die Kennung (`barKeys`) hängt an den
  Noten des Takts: Ändert sich eine, gilt für diesen Takt wieder die Rechnung, und der Knopf erscheint erneut.
- **`sure`** heißt bei der Rechnung: Alle vier Gewichtssätze nennen denselben Grundton. Bei Claude: Die Rechnung nennt denselben.
- **`chordLines()`** ist der Vertrag mit den Ansichten (`Line` in `src/view/chordband.js`): Jede nennt ihre Zeilen, die Takte
  darin und mit `hit()`, wo schon etwas gedruckt ist. Danach sucht `laneFor` je Zeile
  eine Höhe für alle Namen und Linien, möglichst frei von Noten. Einzelne Namen rücken nie. Wird es eng, schreibt das Band
  schmaler; wo auch das nicht passt, bleibt ein Strich, der beim Zeigen oder Antippen seinen Namen nennt.
- **Bunt** (`chordTint`, ab Werk aus): je Grundton ein Farbton (`hueOf`), Moll dunkler. Sicher oder unsicher zeigt nie die Farbe.
- **Die Griffkarte** (`createChordCard`) kennt weder Noten noch Ansicht und lässt sich auf anderen Seiten verwenden. Bei einer
  Umkehrung liegt deren Ton ganz unten (`gripOf`); mit „Linke Hand spielt … dazu“ kommt der Bass dazu, dann ist nur die rechte
  Hand umgekehrt. „Anhören“ spielt erst gebrochen, dann zusammen.

Gemessen im Dezember 2026, Anteil der Zeit mit richtigem Grundton:

| Stücke | Regeln von Hand | Mehrheit nach Hill-Climb (eingebaut) | Sonnet 5.6 allein |
|---|---|---|---|
| 3 zurückgehaltene Bach-Choräle | 72 % | 91 % | 94 % |
| 4 schwere erzeugte Stücke | 80 % | 77 % | 100 % |
| 2 Klavierarrangements, Maßstab ist Claudes eigene Deutung | 85 % / 80 % | 81 % / 80 % | 100 % / 95 % |

- Der Hill-Climb hilft bei Chorälen, sonst nicht. Bei den Arrangements ist der Vergleich zu freundlich für Claude.
- Sind sich alle vier Gewichtssätze einig, stimmt der Grundton zu 97 % (erzeugt), 94 % (Choräle), 89 % (Arrangements), sonst zu
  52, 77 und 46 %. Nennen Rechnung und Claude denselben, stimmt er zu 99 %, sonst hat Claude zu 90 % recht.
- Vorschläge der Rechnung im Prompt machten Claude nicht besser, deshalb bekommt es nur die Noten.
- Der Wortlaut in `tools/akkordfrage.mjs` ist nach der Messung leicht zusammengezogen, die Antwort als JSON kam dazu. Diese
  Fassung lief noch nicht gegen die echte API.

## Noten ohne PDF bearbeiten

**Prüfen** führt bei einer MusicXML oder MIDI ohne PDF auf `bearbeiten.html?stueck=<Hash>`. Das Fenster „Takt bearbeiten“ ist
dasselbe wie beim Einlesen (`src/omr/editor.js`, dort `engraved: true`); die Seite holt Fenster und Symbole aus `einlesen.html`.

- **Bild:** Statt eines Drucks setzt `src/edit/engrave.js` den Takt nach jeder Änderung neu (`measureAlone` + OSMD). Wo eine Note
  liegt, sagt der Satz selbst. Vergleiche mit dem Druck, Vorschläge und „Nicht geprüft“ entfallen, übrig bleibt die Taktlänge.
  Halte- und Bindebögen zeichnet der Editor, auch die über den Taktstrich.
- **Ablage:** `src/omr/store.js` unter dem Hash der Datei: `original` und, sobald etwas geändert ist, `xml`. Die Datei im
  Noten-Ordner bleibt, wie sie ist. Weil der Hash bleibt, bleiben auch Eintragungen; „Wie in der Datei“ geht jederzeit.
  `loadScore` nimmt `xml`, wenn es da ist. Die Änderungen liegen nur in diesem Browser, „Als Datei sichern“ gibt sie heraus.
- **Leere Zeilen:** Notenprogramme blenden leere Zeilen aus und schreiben `print-object="no"` in die Datei, OSMD zeigt sie
  trotzdem. `dropHiddenRows` nimmt sie beim Öffnen heraus, aber nur, wenn darin keine Note steht. Was für das ganze Stück gilt
  (Tempo, Sprünge, Wiederholungen), wandert in die oberste Zeile, die bleibt.
- Nicht für Lieder aus „Liedtext mit Akkorden“ und den Klavierkurs, nicht am Tablet.

## Fingersätze vorschlagen

Pult „Eintragen → Fingersatz → Vorschlagen“, bei jedem Stück anfangs aus. Blasse Ziffern stehen nur an den Stellen, auf die es
ankommt: wo die Hand umgreift oder schon an den nächsten Griff denken muss. Antippen macht daraus eine gewöhnliche Eintragung (`kind: 'finger'`), die nächste Ziffer ändert sie.

- **Vorschläge werden nie gespeichert** und ändern nichts, was schon dasteht. Eigene Ziffern, `<fingering>` in der MusicXML und
  gedruckte Ziffern einer PDF (`printedFingers()`, Notenschriften mit SMuFL, LilyPond und gewöhnlicher Text) sind für die Rechnung
  fest: Ihre Noten bekommen keinen Vorschlag, die Nachbarn richten sich danach. In Scans sieht Leggio gedruckte Ziffern nur als
  Schwärze; es schreibt nicht darüber, rechnet aber auch nicht mit ihnen.
- **Zuordnung nach Lage:** `matchDigits` gibt jede Ziffer dem nächsten Anschlag, je Seite. Von mehreren Ziffern an einem Akkord ist nur
  bekannt, dass diese Finger beteiligt sind. Wäre ein Vorschlag an seinem Platz einer anderen Note zuzuordnen, bleibt er weg.
- **`noteSpace(mi)`** ist der Vertrag mit den Ansichten: Notenlinien, Lage der Schläge, `hit()` für Gedrucktes, Umrechnung in Anker.
- **Hände** (`hands`): obere Zeile rechts, untere links; wechselt eine Stimme mitten im Takt die Zeile, bleibt sie in ihrer Hand. Bei
  mehreren Instrumenten zählt das letzte mit zwei Zeilen. Vorschlagsnoten rechnen mit, bekommen aber keine Ziffer.
- **Welche Stellen** (`spots` in `src/score/fingerspots.js`): `suggest` nennt neben dem besten Griff (`fingers`) auch den, den die Hand
  nähme, die nicht weiterliest (`obvious`), wie viel bequemer der zunächst wäre (`surprise`) und was er hinterher kostet (`loss`). Dazu
  kommen Lagenwechsel, Unter- und Übersetzen, neuer Akkord und ob die Figur schon da war. Die Gewichte sind daran gelernt, zu welchen
  Noten Herausgeber überhaupt eine Ziffer drucken. Feste Regeln: Liegt die Hand schon richtig, steht nichts da, und was mit denselben
  Tönen und Fingern schon kam, steht kein zweites Mal da. Kostet der naheliegende Finger viel, nennt ihn das Pult nach dem Antippen
  („statt 2 für den Anschluss“).

**Rechnung** (`suggest`): ein lineares CRF je Hand. Zustand ist die Fingerlage eines Anschlags (aufsteigende Finger, liegende Töne
eingeschlossen), bewertet werden die Lage selbst mit ihrer Umgebung, zwei aufeinander folgende und bei Einzeltönen die übernächste.
Viterbi liefert die beste Folge, Vorwärts-Rückwärts die Sicherheit; unter 60 % ist die Ziffer blasser. Die linke Hand wird gespiegelt und
nutzt dieselben Gewichte. Ein langes Stück braucht wenige Zehntelsekunden, alles bleibt offline.

**Tonleitern** (`scaleHints`): In einem Lauf ab sieben Tönen, der zu einer Dur- oder harmonischen Molltonleiter passt, bekommt der Finger aus
der Klavierschule einen Zuschlag. Ohne ihn griff das Modell Leitern mit schwarzen Tasten oft unüblich.

**Messung** (26.12.2026): Gelernt aus 127 freien Mutopia-Ausgaben mit 23.952 gedruckten Ziffern, dazu Tonleiter-, Arpeggio-, Griff- und
Oktavtabellen (`docs/FINGERSATZ-QUELLEN.md`). „Treffer“ heißt: derselbe Finger wie im Druck.

| Prüfung | Treffer |
|---|---|
| Kreuzprobe beim Entwickeln (ganze Stücke ausgelassen) | 70,8 %, im Mittel je Sammlung 63,6 % |
| Zurückgehaltene Stücke, einmal am Ende gemessen (5.211 Ziffern) | 67,5 %, im Mittel je Sammlung 66,4 % |
| davon kräftige Ziffern (Sicherheit ab 60 %, 3.957) | 77,4 % |
| davon blassere Ziffern (1.254) | 36,4 % |
| Auf denselben 2.157 Tönen: Leggio / pianoplayer 3.0.2 | 73,9 % / 36,7 % |

Leicht: Diabelli op. 149 (85 %), Hanon (78 %). Schwer: Chopin op. 10 (52 %), Schumann op. 15 (54 %). Eine Abweichung ist nicht
immer ein Fehler, oft gehen mehrere Fingersätze. Der gedruckte ist hier trotzdem der einzige Maßstab.
Nicht geholfen haben: Gewicht je Quelle, weiter entfernte Nachbarnoten, die Nachbartöne eines ganzen Laufs.

**Messung der Auswahl** (26.12.2026, Stimmen mit Ziffern an 3 bis 35 % der Anschläge): Leggio zeigt etwa an jedem zehnten Anschlag eine
Ziffer. In 198 Stimmen (Kreuzprobe) stehen dort 2,7-mal so oft gedruckte Ziffern wie im Schnitt, in 44 zurückgehaltenen 2,1-mal. Wo
beide eine setzen, ist es zu 77 % derselbe Finger. An von Hand eingetragenen Ziffern einer Debussy-Arabesque (147 Stellen, ein Spieler):
1,8-mal so oft, derselbe Finger in knapp der Hälfte der Fälle. Für Jazz und Arrangements gibt es keine freien Fingersätze zum Messen.

## Begriffe

Pult „Ansicht → Begriffe“ (Taste W): Welche Spielanweisungen stehen im Stück, was heißen sie, wie spielt man sie? Solange das
Deck offen ist, sind sie im Blatt markiert und antippbar. Alles läuft auf dem Gerät: kein Netz, keine KI.

- **Wörterbuch** (`src/score/glossary.js`): eigene Texte, deutsch und englisch nebeneinander in einer Zeile. Deshalb gehen sie
  nicht durch `tr`. Ein neues Wort ist eine neue Zeile; `test/begriffe.test.mjs` prüft beide Sprachen und doppelte Schreibweisen.
- **`readTerm`** erklärt eine Wendung aus ihren Teilen, der längste Name zuerst. Wörter mit der Kennung „w“ kommen auch in Titeln
  und Liedtexten vor und zählen nur, wenn der ganze Text eine Anweisung ist. „Piano“ allein ist das Instrument.
- **Woher die Fundstellen kommen:** Schrift und Notenzeichen der PDF (`PdfPages.terms`), bei Seiten ohne Notenschrift das Bild,
  dazu die eigenen Notizen und Stiftstriche. Die MusicXML ergänzt nur, was sonst fehlt, etwa Gabeln; ohne PDF ist sie die Quelle.
- **Scans:** `textSpots` sucht Flecken, die nach einer Zeile Schrift aussehen, `textSheet` legt sie auf ein weißes Blatt, Tesseract
  (`vendor/tesseract`, italienische Daten) liest es, und `readScanned` berichtigt mit dem Wörterbuch. Was es nicht kennt, fällt weg.
  Die ganze Seite auf einmal dauerte 6 bis 18 Sekunden und brachte vor allem Unsinn aus den Noten. Farbiges wird getrennt gelesen
  und gilt als Handschrift. Gedruckte p und f meldet die Texterkennung nicht, dafür verliest sie sich zu oft.
- **Gespeichert** wird nur aus Bildern Gelesenes (`doc.words`, geht auch ans Tablet). Ändert sich die Suche, `WORDS_VERSION` erhöhen.

Gemessen im Dezember 2026 an 7 PDFs aus Notensatzprogrammen und 8 Stücken von Mutopia: praktisch jede gedruckte Anweisung erkannt.
Eine gescannte, von Hand beschriftete Arabesque (5 Seiten, etwa 8 Sekunden im Browser): fast alle der rund 29 gedruckten Wörter,
von rund 14 handschriftlichen etwa die Hälfte. Druckbuchstaben gehen, Schreibschrift nicht. Echte Stiftstriche vom Tablet sind ungetestet.

**Anhören:** `exampleOf(ids)` in `src/score/termsound.js` spielt eine selbst geschriebene Phrase so, wie der Begriff es verlangt, bei
Vergleichen erst ohne, dann mit. 236 der Einträge haben ein Beispiel; Sprünge („D. C.“), Handangaben und Bandwörter ohne eigenen Klang nicht.
Tempo und Lautstärke darin sind Richtwerte, Stimmungen wie „dolce“ eine Möglichkeit von vielen. `playNotes` (synth.js) plant alle Töne auf
einmal auf der Uhr des Klangs. Mit dem Simulator hat das nichts zu tun; solange Leggio zuhört oder spielt, bleibt das Beispiel aus.

## Liedtext mit Akkorden

- Eine kopierte Songseite wird zuerst nach festen Regeln sortiert: `labelLines` gibt jeder Zeile eine Art (Akkorde, Text, Abschnitt,
  Tabulatur, weg …), `buildSong` baut daraus das Lied. Zweifelhafte Zeilen bleiben sichtbar und gestreift stehen.
- Claude (Haiku, `POST /api/song`) wird nur auf Knopfdruck gefragt und liefert nur Zeilenarten, nie Text. Der Liedtext stammt also
  immer aus der Zwischenablage.
- Lieder liegen im `localStorage` des Browsers, nicht im Noten-Ordner und nicht im Repo. Tests nutzen nur selbst geschriebene Texte.
- Keine Anbindung an eine Songseite und kein automatisches Abrufen: Leggio sieht nur, was eingefügt wurde.
- `N.C.` („kein Akkord“) ist ein Akkord ohne Töne: Er hat eine Länge, die Begleitung schweigt.
- Zwei Darstellungen, umschaltbar oben im Pult. **Klaviernoten**: `songToMusicXML` macht aus dem Lied eine MusicXML, die das Notenpult
  wie jedes Stück öffnet (`index.html?lied=<id>`, `openSong` in `app.js`). Mithören, Üben, Eintragen, Klang und Akkordgriffe
  kommen von dort. **Liedblatt** (`akkorde.html?lied=<id>`): der Text mit den Akkorden, jeder Griff einmal oben.
- Eine Melodie steht in keinem kopierten Text und wird nicht erfunden: links der Bass, rechts der Griff (`handsOf`, überall
  derselbe), darunter der Text ab dem Akkord, bei dem er steht. Die Zeit einzelner Silben ist unbekannt. Was vor dem ersten
  Akkord einer Zeile steht, gilt als Auftakt und steht unter den letzten zwei Schlägen davor.
- Die Noten werden bei jedem Öffnen neu gebildet. Eintragungen hängen an einem Hash der Lied-ID, nicht am Inhalt, und überstehen
  so eine andere Tonart. Die MusicXML geht nicht in den Noten-Ordner; ein gekoppeltes Tablet zeigt sie, solange sie offen ist,
  und nennt den Titel, wenn es Stücke öffnen darf.
