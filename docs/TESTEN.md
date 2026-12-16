# Leggio testen (Windows)

Kurzanleitung für den ersten echten Test am eigenen Rechner und Klavier. Bisher ist vieles nur
synthetisch oder mit Attrappen getestet. Genau das soll dieser Test ändern.

## 1. Installation (einmalig)

| Was | Wofür | Wie |
|---|---|---|
| **Node.js LTS** | Pflicht für die Werkstatt (Audiveris, KI). Python reicht nur für den Blattwender. | nodejs.org oder `winget install OpenJS.NodeJS.LTS` |
| **Chrome oder Edge** | Web MIDI und Mikrofon | meist vorhanden |
| **Audiveris 5.x** (64 Bit) | PDF → MusicXML | Installer von github.com/Audiveris/audiveris/releases oder `winget install audiveris.org.Audiveris`. Neuere Installer bringen ihr eigenes Java mit. Falls Audiveris beim Start über Java klagt: Java 21 (z. B. Temurin) nachinstallieren. |
| **Claude-API-Schlüssel** (optional) | KI-Prüfung und KI-Abschrift | console.anthropic.com → API Keys. Etwas Guthaben aufladen. Der Schlüssel wird später in der Werkstatt unter „Einstellungen“ eingetragen und liegt dann in `%APPDATA%\Leggio\config.json`. |

Danach: Repo als ZIP laden oder klonen, `start.bat` doppelklicken. Beim ersten Start mit Node wird
das Claude-Paket installiert (braucht Internet, dauert kurz). Der Browser öffnet
`http://localhost:8765/`.

## 2. Testplan

Bitte bei jedem Teil notieren: **was gemacht, was erwartet, was passiert**, plus Screenshot und
bei Fehlern die Browser-Konsole (F12 → Konsole) bzw. das Fenster von `start.bat`.

### A. Blattwender mit Demo und Simulator (5 Min, ohne Klavier)
„Demo laden“ → Eingabe **Simulator** → Enter. Erwartung: Markierung läuft mit, blättert kurz vor
Seitenende. Wenn das nicht geht, liegt es nicht am Klavier.

### B. Blattwender mit Mikrofon am Klavier
Demo-Stück (oder eigenes Stück mit MusicXML) laden, Eingabe **Mikrofon**, Mikro erlauben, Enter,
spielen. Darauf achten:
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

### E. Werkstatt mit eigenem PDF (das Wichtigste)
Menü → „Werkstatt: Noten aus PDF erkennen …“. Oben rechts sollte „Audiveris bereit“ stehen.
Falls nicht: Einstellungen → Pfad zur `Audiveris.exe` (meist `C:\Program Files\Audiveris\Audiveris.exe`).

Bitte **drei Sorten** PDF testen, je eins:
1. sauberer Verlagsdruck oder Notensatzprogramm,
2. Scan (IMSLP oder Kopie),
3. Real-Book- bzw. Handschrift-Stil (Notenbild-Stil „Real-Book“ wählen, sonst auch „Mit KI abschreiben“).

Ablauf: PDF laden → „Mit Audiveris erkennen“ (10–60 s pro Seite) → Overlay ansehen (Blinken mit
**B**) → Taktgerüst prüfen (Takte, Wiederholungen, Volten) → Prüfliste mit **N** durchgehen →
optional „KI-Prüfung: Diese Seite“ → korrigieren → „Speichern und in Leggio öffnen“ → spielen.

Darauf achten:
- Sitzen die Taktkästen richtig (Seite ↔ Takt)? Wie viele Fehler stehen in der Prüfliste, und sind es echte?
- Fehler, die **nicht** gemeldet werden (Stichprobe mit Blinken).
- KI-Prüfung: Sind die Meldungen richtig? Wie stimmen die angezeigten Kosten?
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
- Gestartet mit Python statt Node: Die Werkstatt meldet dann, dass der Server fehlt. Node installieren und `start.bat` neu starten.
- Firefox: kein Web MIDI. Chrome oder Edge nehmen.
- Mikro-Erlaubnis gilt nur für `localhost`. Bei „blockiert“: Schloss-Symbol in der Adressleiste.
- Audiveris-Ordner oder PDF-Pfade mit `%`, `!` oder `"` werden aus Sicherheitsgründen abgelehnt.
- Schiefe Scans (über etwa 0,5°) lassen die Pixelprüfung viele Fehlalarme melden. Vorher begradigen.
