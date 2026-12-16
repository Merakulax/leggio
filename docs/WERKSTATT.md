# Werkstatt: aus PDF und MIDI werden prüfbare Noten

Leggio braucht für das automatische Blättern die Noten als Daten (MusicXML): Welche Töne kommen in
welchem Takt, und welcher Takt steht auf welcher Seite? Die meisten Noten liegen aber nur als PDF vor.
Die Werkstatt (`werkstatt.html`, im Menü „Werkstatt: Noten aus PDF erkennen …“) macht daraus geprüfte
Noten und bindet sie an genau diese PDF.

## Kurz zu den Fragen vorab

**Steckt in einer PDF heimlich die MusicXML?** Nein. Notensatzprogramme (MuseScore, Dorico, Sibelius,
Finale) erzeugen die PDF *aus* ihren Daten, schreiben diese aber nicht hinein. Eine PDF enthält nur
Zeichenanweisungen: „Zeichne Glyphe ♩ an Position x, y“. Bei solchen *digital erzeugten* PDFs (gleichmäßiges,
gestochen scharfes Notenbild, Text markierbar) sind die Notenköpfe immerhin Schrift-Glyphen mit exakter
Lage – das ist eine mögliche spätere Abkürzung (siehe „Nächste Schritte“). Bei Scans gibt es nur Pixel.

**Ist MIDI eine Art MusicXML?** Nein, aber nützlich. MIDI speichert *Ereignisse* (Taste gedrückt, Taste
losgelassen, Tempo, Taktart) – keine Notenschrift: keine Notenwerte, keine Vorzeichen-Schreibweise,
keine Systeme oder Seiten. Für das Mitverfolgen reichen die Ereignisse. Leggio wandelt MIDI deshalb in
eine *quantisierte* MusicXML um (Sechzehntelraster, Tonart geschätzt). Die Tonhöhen stimmen, Rhythmen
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
                                 Prüfliste: übernehmen / korrigieren / als passend markieren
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

### 2. Noten beschaffen
- **Audiveris** (Open Source, Java, aktuell 5.11) wird lokal im Stapelbetrieb aufgerufen:
  `Audiveris -batch -transcribe -export -output <ordner> -- noten.pdf`. Die Werkstatt findet es
  in den üblichen Installationsordnern oder über den Pfad in den Einstellungen.
  Für viele PDFs auf einmal: `node tools/omr-batch.mjs <ordner> [--jazz]` (legt `.musicxml` neben
  jede PDF; danach PDF + MusicXML zusammen in die Werkstatt ziehen und prüfen).
- **Vorhandene MusicXML oder MIDI** zur PDF legen.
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

### 4. KI-Prüfung (Validator)
Pro System gehen drei Dinge an Claude: der Original-Ausschnitt, derselbe Ausschnitt mit Overlay und
die erkannten Noten als kompakter Text (`T. 12 | Zeile 1: D5/4 [G4 B4 D5]/2 …`). Die Antwort ist
strukturiertes JSON (Takt, Zeile, Art, Schwere, Lage im Bild, „erkannt“ vs. „im Bild“). Treffer zur
selben Note wie die Pixelprüfung werden zu einem Eintrag zusammengeführt („Pixel + KI“); bei
Tonhöhenfehlern gibt es einen „Übernehmen“-Knopf.

- Modell wählbar: **Sonnet 5.5** (Standard), Haiku 5.5 (sehr billig, liest schlechter), Opus 5.5
  (genauer, teurer). Kosten werden vorab geschätzt und mitgezählt; Größenordnung mit Sonnet:
  ~1 Cent pro System, eine typische Klavierseite (5–6 Systeme) ~5 Cent.
- „nur Systeme mit Pixel-Auffälligkeiten“ spart Geld, übersieht aber Rhythmusfehler, die die
  Pixelprüfung nicht sehen kann.
- Der Schlüssel liegt nur lokal in der Einstellungsdatei des Benutzers, außerhalb des
  Programmordners (Windows `%APPDATA%\Leggio\config.json`, macOS `~/Library/Application Support/Leggio/`,
  Linux `~/.config/leggio/`, Rechte 600), oder kommt aus `ANTHROPIC_API_KEY` bzw. `ant auth login`.
  Aufgerufen wird die API vom lokalen Node-Server, nicht vom Browser. Der Server antwortet nur auf
  `localhost`, verlangt den Kopf `X-Leggio: 1` und lehnt fremde Origins ab.
- Mit dem Python-Ersatzserver (ohne Node) gibt es keine Werkstatt-API und keinen Pfadschutz; er
  liefert den ganzen Programmordner aus (inkl. `.git`). Schlüssel liegen dort aber nicht mehr.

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
| Gestochener Notensatz (Verlag, Notensatzprogramm) | Audiveris, Standard-Font Bravura | Standard-Prompt | Audiveris → Pixelprüfung → KI nur bei Auffälligkeiten |
| Älterer Scan (IMSLP, Kopie) | Audiveris | Prompt ignoriert Scan-Artefakte | wie oben; sehr schiefe Scans vorher begradigen |
| Real-Book-/Handschrift-Stil (Lead Sheet) | Audiveris mit Font *FinaleJazz* (geringe Erwartung) | Prompt kennt Akkordsymbole, Slashes, Volten | **KI-Abschrift** → Overlay → KI-Prüfung |

Zum Real Book: Audiveris unterstützt seit 5.3 die Notenfonts Finale Jazz und Jazz Perc; echte
Handschrift kann es aber kaum. Die Forschung ist hier noch jung (ISMIR 2025, „Optical Music
Recognition of Jazz Lead Sheets“: ~12 % Fehler pro Symbol selbst mit eigens trainiertem Modell;
Akkordsymbole erkennt laut Autoren noch kein OMR-System). Deshalb der KI-Weg. Bei bekannten
Standards ist es oft schneller, eine vorhandene digitale Fassung (MusicXML/MIDI) zu nehmen und
nur das Overlay prüfen zu lassen – genau das kann die Werkstatt auch.

## Ehrliche Grenzen

- **Audiveris ist hier nur gegen eine Attrappe getestet.** In dieser Entwicklungsumgebung ließ sich
  Audiveris nicht herunterladen. Aufrufformat und Ausgabe folgen dem Audiveris-Handbuch; der erste
  echte Lauf auf deinem Rechner ist der eigentliche Test. Falls Audiveris unter Windows anders heißt
  oder liegt: Pfad in den Werkstatt-Einstellungen eintragen.
- **Die Claude-Aufrufe sind ohne echten Schlüssel getestet** (Antworten simuliert). Schema und
  Ablauf stimmen; wie gut Sonnet Notenbilder liest, zeigt erst der echte Betrieb. Erwartung:
  Tonhöhen und fehlende Noten gut, dichte Akkorde und Rhythmen schwächer.
- **Pixelprüfung** sieht nur Notenköpfe auf der richtigen Höhe. Rhythmen, Bindebögen, Pausen und
  Vorzeichen prüft sie nicht. Hohle Köpfe (Halbe/Ganze) in engen Akkorden werden bewusst nachsichtig
  bewertet, um Fehlalarme zu vermeiden.
- **Takterkennung** setzt halbwegs gerade Notenlinien voraus (Schräglage > ~1° stört), und die
  Taktzuordnung geht von „ein Takt der Partitur = ein Kasten auf der Seite“ aus. Ausgeschriebene
  Mehrtaktpausen, Auftakte über den Zeilenumbruch oder Coda-Sprünge im Layout können die Zuordnung
  verschieben – die Werkstatt meldet die Abweichung, korrigiert wird per „Kasten ignorieren/verbinden“.
- **MIDI-Import**: eine Stimme pro System, keine Triolen, Tonart geschätzt. Gut fürs Blättern, nicht
  zum Ausdrucken.
- **KI-Abschrift** rundet Triolen auf das Sechzehntelraster, Slash-Notation wird zu Pausen.
- Die Werkstatt braucht den **Node-Server** (start.bat mit Node.js); der Python-Notbehelf liefert
  nur statische Dateien. start.bat installiert beim ersten Start einmal das Claude-SDK (`npm install`).

## Nächste Schritte (Ideen)

1. **Vektor-PDFs direkt lesen**: Bei digital erzeugten PDFs liefert pdf.js die Notenkopf-Glyphen
   (SMuFL-Fonts wie Bravura/Leland) mit exakter Lage. Damit wären Kopfpositionen sicher statt
   geschätzt – für die Pixelprüfung und als Alternative zu Audiveris bei sauberen PDFs.
2. **Weitere OMR-Backends** neben Audiveris, z. B. *homr* (Python, Transformer, gut bei Fotos);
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
| `werkstatt.html`, `werkstatt.css`, `src/omr/studio.js` | Oberfläche und Ablauf |
| `src/omr/staffdetect.js` | Notenlinien, Systeme, Taktstriche, Tonhöhe↔Höhe, Kopf-Nachweis |
| `src/omr/notes.js` | MusicXML → Noten mit Lage, Beschriftungen, Textfassung für die KI |
| `src/omr/geometry.js` | Takte ↔ Kästen, Noten platzieren, Pixelprüfung, Seitenzuordnung |
| `src/omr/overlay.js` | Geisterköpfe zeichnen, Klicktreffer |
| `src/omr/edit.js` | Korrekturen in die MusicXML schreiben |
| `src/omr/transcription.js` | KI-Abschrift (JSON) → MusicXML |
| `src/omr/store.js` | Ablage im Browser (IndexedDB) |
| `src/score/midifile.js`, `src/score/writer.js` | MIDI lesen, MusicXML schreiben (inkl. Akkordsymbole) |
| `tools/api.mjs`, `tools/prompts.mjs`, `tools/audiveris.mjs` | lokale API, Prompts/Schemata, Audiveris-Aufruf |
| `tools/omr-batch.mjs` | viele PDFs auf einmal erkennen |
| `test/midi-import.test.mjs`, `test/omr.test.mjs` | Tests (synthetische Notenseite, MIDI, Schreiber, Korrekturen) |
