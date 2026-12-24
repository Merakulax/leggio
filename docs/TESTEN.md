# Leggio testen (Windows)

Kurzanleitung für den ersten echten Test am eigenen Rechner und Klavier. Bisher ist vieles nur
synthetisch oder mit Attrappen getestet. Genau das soll dieser Test ändern.

## 1. Installation (einmalig)

| Was | Wofür | Wie |
|---|---|---|
| **Node.js LTS** | Pflicht für „Noten einlesen“ (Audiveris, KI) und den Noten-Ordner. Python reicht nur für den Blattwender. | nodejs.org oder `winget install OpenJS.NodeJS.LTS` |
| **Chrome oder Edge** | Web MIDI und Mikrofon | meist vorhanden |
| **Audiveris 5.x** (64 Bit) | PDF → MusicXML | Installer von github.com/Audiveris/audiveris/releases oder `winget install audiveris.org.Audiveris`. Neuere Installer bringen ihr eigenes Java mit. Falls Audiveris beim Start über Java klagt: Java 21 (z. B. Temurin) nachinstallieren. |
| **Claude-API-Schlüssel** (optional) | KI-Prüfung und KI-Abschrift | console.anthropic.com → API Keys. Etwas Guthaben aufladen. Der Schlüssel wird später in „Noten einlesen“ unter „Einstellungen“ eingetragen und liegt dann in `%APPDATA%\Leggio\config.json`. |

Danach: Repo als ZIP laden oder klonen, `start.bat` doppelklicken. Beim ersten Start mit Node wird
das Claude-Paket installiert (braucht Internet, dauert kurz). Der Browser öffnet
`http://localhost:8765/`. Die Startseite zeigt „Zuletzt geöffnet“ und den **Noten-Ordner**
(Standard `Dokumente\Leggio`, änderbar unter Einstellungen → Noten-Ordner). Am besten ein paar eigene
PDFs (und .mid) dort hineinkopieren.

## 2. Testplan

Bitte bei jedem Teil notieren: **was gemacht, was erwartet, was passiert**, plus Screenshot und
bei Fehlern die Browser-Konsole (F12 → Konsole) bzw. das Fenster von `start.bat`.

### A. Blattwender mit Demo und Simulator (5 Min, ohne Klavier)
„Demo laden“ → Eingabe **Simulator** → Enter. Erwartung: Der Simulator spielt hörbar, die Markierung
läuft mit und blättert kurz vor Seitenende. Darauf achten:
- **Ton:** Lautsprecher-Knopf neben dem Tempo-Regler schaltet den Ton ohne Neustart. Lautstärke und
  Ausgabegerät (z. B. Kopfhörer) stehen unter Einstellungen → Simulator. Knackt oder stottert es?
- **Tempo:** Regler in der Statusleiste ziehen. Folgt die Markierung, blättert sie trotzdem rechtzeitig?
- **Durchgang:** „Hier bin ich“ (H) → einen Takt der Wiederholung antippen → „2. Durchgang“, auch während der
  Simulator läuft: Er spielt dort weiter. Menü → „Ohne Wiederholungen spielen“: jeder Abschnitt nur einmal.
Wenn das nicht geht, liegt es nicht am Klavier.

- **Mithören:** Knopf neben „Simulator“ (B) → „Takt 5 bis 8“ eintragen: der Simulator wiederholt die Stelle, die Markierung
  bleibt darin. „Bleib hier“ wählen, am Klavier weit weg weiterspielen: es kommt eine Nachfrage statt eines Sprungs.

### A2. Noten-Ordner und PDF-Ansicht
Startseite: Erscheinen die Dateien aus dem Noten-Ordner? Neben jeder PDF steht „einlesen“ (noch
ohne Noten) oder „nachbessern“ (es liegt schon eine gleichnamige .musicxml daneben). Eine PDF
öffnen und zoomen: Strg+Mausrad, Bild↓/Leertaste (scrollt erst, blättert dann). Darauf achten:
Bleibt die Stelle beim Zoomen erhalten? Ist der Text bei starkem Zoom scharf, bleibt die Seite
nie leer? Wird es auf einem großen Monitor träge?

### A3. Spielansicht: Takte, Zeilen, Tempo, Notizen
PDF mit MusicXML öffnen (Demo PDF-Modus oder ein eingelesenes Stück). Beim ersten Öffnen werden die
Takte im Notenbild gesucht (dauert pro Seite etwa eine Sekunde, danach gespeichert).
- **D** drückt die Fehlersuche ein: rote Taktrahmen mit Nummern, blaue Systembänder, grüner Kopf
  (Schlüssel + Tonart), unten links eine Infotafel. Stimmen die Nummern mit dem Druck überein?
- **H** und auf einen Takt klicken: wird genau dieser Takt markiert? Die Infotafel zeigt, was getroffen wurde.
- Darstellung oben rechts: **Seiten · auf Höhe** (auf breiten Bildschirmen bis zu drei Seiten
  nebeneinander), **Seiten · auf Breite** (scrollt beim Spielen mit), **Zeilen** (Takte neu
  umbrochen, so viele wie in die Breite passen; Notengröße mit + und −). Mit dem Simulator abspielen
  und schauen, ob die Ansicht rechtzeitig mitkommt.
- Tempo unten: Bezugsnote wählen (♪, ♪., ♩, ♩. …) und Zahl eintippen (Pfeiltasten ±1, Umschalt ±5).
  Wird pro Stück gespeichert.
- **Notiz**: in der Leiste unter den Werkzeugen die Art wählen (Text, p/mf/f…, Ped./✱, ’, Kreis, ♯♭♮,
  r.H./l.H., Zählhilfe), dann in die Noten klicken. Fingersätze (**G**, Ziffern 1–5) sind so groß wie gedruckte.
- **Seiten ↔ Takte** zeigt, ob die Takte gefunden wurden; nur wenn nicht, muss man dort etwas eintragen.

### A4. Tablet als Notenpult
Laptop und Tablet ins selbe WLAN. Am Laptop „Tablet verbinden …“ → „Fürs Tablet freigeben“; fragt die
Windows-Firewall, **private Netzwerke** zulassen. QR-Code mit der Tablet-Kamera scannen (oder Adresse und
Code von Hand eingeben), am Laptop ein Stück öffnen. Darauf achten:
- Läuft die Markierung auf dem Tablet gleichmäßig mit, blättert es rechtzeitig (hoch und quer halten)?
- **Bleibt der Bildschirm an?** Zehn Minuten nichts berühren. Falls nicht: Modell, Browser und Version notieren.
- Fingersatz auf dem Tablet setzen: erscheint er am Laptop? „Hier bin ich“ und Zuhören/Stopp vom Tablet aus.
- WLAN am Tablet kurz aus und wieder an: Anzeige „getrennt“, danach geht es von selbst weiter.
Seite lädt nicht: siehe [TABLET.md](TABLET.md#wenn-die-seite-nicht-lädt).

### A5. Wischen und Schreiben auf dem Tablet
Bisher nur mit nachgebildetem Touchscreen geprüft, nicht auf einem echten Gerät. Am besten mit einem gescannten PDF testen.
- **Wischen:** Folgt die Seite dem Finger ohne Ruckeln? Kommt je die leere Seite vor der fertigen?
- **Tippen:** links/rechts am Rand blättert, in der Mitte erscheinen und verschwinden die Leisten.
- **Zwei Finger:** zoomen und verschieben. Wird das Bild nach dem Loslassen scharf?
- **Stift** (Werkzeug „Stift“): Stift oder Marker, Farbe, Dicke wählen und schreiben. Hängt die Linie hinterher?
- **S Pen**, falls vorhanden: Er schreibt sofort, auch bei „Ansehen“. Hinterlässt der aufliegende Handballen Striche?
  Radiert die Seitentaste? Danach wischen Finger nur noch; das lässt sich in der Stift-Leiste umstellen.
- **Leisten:** Ist bei jedem Werkzeug die erste Notenzeile ganz zu sehen, hoch und quer?
- **Fingersatz, Notiz:** kurz tippen setzt, auch dicht neben Vorhandenem. Finger kurz liegen lassen: Eine Lupe zeigt die
  Stelle, schieben zielt, loslassen setzt. Kommt die Lupe zu früh (beim Tippen) oder zu spät?
- **Auswählen** (unten in der Leiste): Nur hier fasst man Vorhandenes an. Antippen zeigt A−, A+ und Löschen, ziehen
  verschiebt. Trifft man die richtige, wenn zwei dicht beieinander liegen?
- **Radierer, Rückgängig:** über die Leiste.
Zurückmelden: Tablet-Modell, Browser, Stück (Scan oder Druck).

### B. Blattwender mit Mikrofon am Klavier
Unten links auf die Eingabe klicken → **Mikrofon** → ggf. **Mikrofon erlauben** → Gerät wählen →
**Testen** und ein paar Töne spielen (Pegel und erkannte Töne erscheinen). Dann Demo-Stück (oder
eigenes Stück mit MusicXML) laden, Enter, spielen. Darauf achten:
- Bewegt sich der Pegel? Folgt die Markierung? Ab wann verliert sie dich (schnelle Läufe, Pedal, leise Stellen)?
- Blättert sie zu früh, zu spät oder gar nicht? Einstellungen (E): **Vorlauf** und **Empfindlichkeit** ausprobieren.
- Fängt sie sich nach einem Verspieler oder wenn du mittendrin neu anfängst? Wenn nicht: **H** und den Takt anklicken.
- Stört Sprechen oder ein Metronom im Raum?
Zurückmelden: Instrument (E-Piano über Lautsprecher oder Flügel), Mikro (Laptop oder extern),
Stück, und wo es hakt (Taktnummer).

### C. Blattwender mit MIDI (E-Piano per USB)
E-Piano per USB anschließen, **vor** dem Browser einschalten, Eingabe **MIDI**. Darauf achten:
Wird das Gerät erkannt? Kommen Töne an? Funktioniert das Haltepedal? Was passiert beim Aus- und
Einstecken während der Sitzung? Sollte deutlich stabiler folgen als das Mikrofon.

### D. Eigene MIDI-Datei
PDF **und** passende .mid zusammen ins Fenster ziehen (oder nur die .mid). Darauf achten: Stimmen
Tonart und Taktart? Sind rechte und linke Hand sinnvoll getrennt? Notenwerte sind geschätzt, daher
ist eine krumme Notation okay. Entscheidend ist, ob das Mitlesen beim Spielen funktioniert.

### E. Noten einlesen mit eigenem PDF (das Wichtigste)
Auf der Startseite neben einer PDF „einlesen“ klicken (oder Menü → „Noten einlesen (PDF erkennen) …“).
Oben rechts sollte „Audiveris bereit“ stehen.
Falls nicht: Einstellungen → Pfad zur `Audiveris.exe` (meist `C:\Program Files\Audiveris\Audiveris.exe`).

Bitte **drei Sorten** PDF testen, je eins:
1. sauberer Verlagsdruck oder Notensatzprogramm,
2. Scan (IMSLP oder Kopie),
3. Real-Book- bzw. Handschrift-Stil („Notenbild“ auf Real-Book stellen, notfalls „Handschrift: von Claude abschreiben lassen“).

Ablauf: „Noten erkennen (Audiveris)“ (10–60 s pro Seite) → Overlay ansehen (Blinken mit **B**,
Zoom mit „Seite“/„Breite“/−/+ bzw. Tasten W und 0) → Taktgerüst prüfen (Takte, Wiederholungen,
Volten) → Prüfliste mit **N** durchgehen → optional KI-Prüfung „Diese Seite“ → korrigieren →
„Speichern und in Leggio öffnen“ → spielen. Danach liegt `<name>.musicxml` neben der PDF im
Noten-Ordner, und auf der Startseite steht jetzt „nachbessern“.

Darauf achten:
- Sitzen die Taktkästen richtig (Seite ↔ Takt)? Achtung bei Klaviersatz mit langen Notenhälsen:
  Hälse können als falsche Taktstriche erkannt werden (bekanntes Problem, siehe Screenshot-Review). Wie viele Fehler stehen in der Prüfliste, und sind es echte?
- Fehler, die **nicht** gemeldet werden (Stichprobe mit Blinken).
- KI-Prüfung: Sind die Meldungen richtig? Wie stimmen die angezeigten Kosten?
- Übersicht der Vorschläge: Stimmen die als „Sicher“ eingestuften wirklich? Bitte die ersten 20 bis 30 trotzdem
  gegen den Druck halten; ein falscher „sicherer“ Vorschlag ist die wichtigste Rückmeldung.
- Takt bearbeiten (Taste **E**): eine Pause ergänzen, einen Notenwert ändern, einen Akkordton setzen.
- Korrekturvorschläge (kommen nach der KI-Prüfung von selbst): Zeigen die drei Bilder wirklich
  denselben Takt? Stimmt „Nach der Korrektur“ mit dem Druck überein? Einen Vorschlag mit **Enter**
  bestätigen, mit **Strg+Z** zurücknehmen, einen ablehnen. Danach die MusicXML im Noten-Ordner prüfen.
- Einmal Gründlichkeit „mittel“ und einmal „niedrig“ auf derselben Seite: Wie viele Vorschläge stimmen?
- Wie lange brauchst du pro Seite bis „passt“?

Zurückmelden: pro PDF Seitenzahl, Audiveris-Laufzeit, Prüfliste (offen, echt, falsch), was
nicht erkannt wurde, gern den Prüfbericht (Knopf „Prüfbericht ↓“) und das Audiveris-Protokoll bei Fehlern.

### F. Prüfstand (optional, Kommandozeile)
Misst Audiveris an 137 geprüften Klavierstücken (Details in `docs/WERKSTATT.md`). In einem Terminal
im Leggio-Ordner:
```
node tools/pruefstand.mjs holen --max 10
node tools/pruefstand.mjs regeln
node tools/pruefstand.mjs selbsttest
```
Für den echten OMR-Vergleich die PDFs laut `.leggio/pruefstand/quellen.csv` von IMSLP laden, als
`.leggio/pruefstand/pdf/<slug>.pdf` ablegen, dann
`node tools/omr-batch.mjs .leggio/pruefstand/pdf` und `node tools/pruefstand.mjs vergleich`.
Zurückmelden: die Ausgabe von `vergleich`.

## 3. Bekannte Stolpersteine
- Gestartet mit Python statt Node: „Noten einlesen“ zeigt dann „Server fehlt“, und der Noten-Ordner bleibt leer. Node installieren und `start.bat` neu starten.
- Firefox: kein Web MIDI. Chrome oder Edge nehmen.
- Mikro-Erlaubnis gilt nur für `localhost`. Bei „blockiert“: Schloss-Symbol in der Adressleiste.
- Audiveris-Ordner oder PDF-Pfade mit `%`, `!` oder `"` werden aus Sicherheitsgründen abgelehnt.
- Schiefe und gewellte Scans werden bis etwa 4° mitverfolgt. Stärker gedrehte Seiten vorher begradigen.
