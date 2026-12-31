# Leggio testen (Windows)

Kurzanleitung für den ersten echten Test am eigenen Rechner und Klavier. Bisher ist vieles nur
synthetisch oder mit Attrappen getestet. Genau das soll dieser Test ändern. Die wichtigsten Wege laufen bei jeder
Änderung schon von selbst in Firefox und Edge unter Windows ([Browser-Tests](ARCHITECTURE.md#browser-tests)); was dort
fehlt, ist alles Echte: Klavier, Mikrofon, Audiveris, Tablet und deine Ohren.

## 1. Installation (einmalig)

| Was | Wofür | Wie |
|---|---|---|
| **Node.js LTS** | Pflicht für „Noten einlesen“ (Audiveris, KI) und den Noten-Ordner. Python reicht nur für den Blattwender. | nodejs.org oder `winget install OpenJS.NodeJS.LTS` |
| **Firefox, Chrome oder Edge** | Firefox kennt keine Wahl des Ausgabegeräts, MIDI ist dort unerprobt | meist vorhanden |
| **Audiveris 5.x** (64 Bit) | PDF → MusicXML | Installer von github.com/Audiveris/audiveris/releases oder `winget install audiveris.org.Audiveris`. Neuere Installer bringen ihr eigenes Java mit. Falls Audiveris beim Start über Java klagt: Java 21 (z. B. Temurin) nachinstallieren. |
| **homr** (optional, für Scans) | Scan → MusicXML, liest Scans deutlich besser als Audiveris | Braucht Python 3.11 bis 3.13 und rund 500 MB, siehe unten. |
| **Claude-API-Schlüssel** (optional) | KI-Prüfung und KI-Abschrift | console.anthropic.com → API Keys. Etwas Guthaben aufladen. Der Schlüssel wird später in „Noten einlesen“ unter „Einstellungen“ eingetragen und liegt dann in `%APPDATA%\Leggio\config.json`. |

homr einrichten (Eingabeaufforderung, `3.11` durch die eigene Python-Version ersetzen):
```
py -3.11 -m venv %USERPROFILE%\homr-venv
%USERPROFILE%\homr-venv\Scripts\pip install "homr[cpu]"
%USERPROFILE%\homr-venv\Scripts\homr --init
```
In diesem Ordner findet Leggio homr von selbst. Liegt es woanders, zeigt die Umgebungsvariable `HOMR` auf den Ordner.

Danach: Repo als ZIP laden oder klonen, `start.bat` doppelklicken. Beim ersten Start mit Node wird
das Claude-Paket installiert (braucht Internet, dauert kurz). Der Browser öffnet
`http://localhost:8765/`. Die Startseite ist das Regal mit den Stücken aus dem **Noten-Ordner**
(Standard `Dokumente\Leggio`, änderbar hinter dem Zahnrad → Noten-Ordner). Am besten ein paar eigene
PDFs (und .mid) auf die Startseite ziehen oder dort hineinkopieren.

## 2. Testplan

Bitte bei jedem Teil notieren: **was gemacht, was erwartet, was passiert**, plus Screenshot und
bei Fehlern die Browser-Konsole (F12 → Konsole) bzw. das Fenster von `start.bat`.

### A. Blattwender mit Demo und Vorspielen (5 Min, ohne Klavier)
Im Regal die Karte „Demo mit PDF“ öffnen → **Vorspielen** (P). Erwartung: Leggio spielt hörbar, die Markierung
läuft mit und blättert kurz vor Seitenende. Darauf achten:
- **Ton:** Klang (Flügel, E-Piano, Einfach), Lautstärke und Lautsprecher (z. B. Kopfhörer) stehen hinter der Taste „Klang“
  und wirken ohne Neustart. Knackt oder stottert es?
- **Tempo:** auf das Tempo im Pult tippen und ändern. Folgt die Markierung, blättert sie trotzdem rechtzeitig?
- **Laut und leise:** ein Stück mit p, f und Gabeln abspielen. Ist der Unterschied zu groß, zu klein? Klingt Staccato zu kurz, das Pedal
  verwaschen? Stimmt das Zeichen im Pult mit den Noten überein? Schon eingelesene Stücke dafür einmal neu bis „Übernehmen“ durchgehen.
  Abschalten: „Klang“ → „Laut und leise“.
- **Gebrochene Akkorde:** Stück mit Wellenlinien neu bis „Übernehmen“ durchgehen und abspielen. Zu schnell, zu langsam, fehlt eine?
- **Sprünge:** Stück mit D.S. al Coda einlesen. Stimmt in Schritt 4 die Reihenfolge? Ab dem Takt vor dem Sprung abspielen: springt die Markierung und blättert Leggio?
- **Gedruckte Akkorde:** Leadsheet-PDF einlesen. Steht jeder Akkord auf der richtigen Zählzeit? Im Takt-Editor (**E**) einen ändern, einen
  dazusetzen, danach im Notenpult **C** drücken.
- **Akkorde mitspielen:** ein Leadsheet mit Akkordnamen abspielen und unter „Klang“ → „Begleitung, wenn nur Akkordnamen dastehen“ die drei Arten
  vergleichen. Zu laut, zu leise, passt der Rhythmus?
- **Begleitung für eingefügte Lieder:** Lied öffnen → „Tonart“ → die Begleitungen durchprobieren, mit und ohne „Zählzeit mitklingen“.
  Ist der Klick zu laut, passt ein Muster nicht zum Lied?
- **Lebendig spielen:** dasselbe Stück mit und ohne abspielen („Klang“ → „Lebendig“). Ist die Melodie zu deutlich, zu
  schwach, an einer Stelle die falsche Stimme betont?
- **Swing:** aufs Tempo tippen → Swing „Achtel“, dazu „Leicht“, „Triole“ oder „Hart“, dann vorspielen lassen. Klingt es richtig?
  Steht „Swing“ in den Noten, ist es schon gewählt.
- **Tempowechsel:** ein Stück mit „rit.“ oder Fermate vorspielen lassen. Klingt das Bremsen natürlich, zu stark, zu
  schwach, hört es an der richtigen Stelle auf? Aufs Tempo tippen → „Tempowechsel mitspielen“ aus: gleichmäßig.
- **Durchgang:** „Hier bin ich“ (H) → einen Takt der Wiederholung antippen → „2. Durchgang“, auch während
  Leggio vorspielt: Es spielt dort weiter. „Klang“ → „Ohne Wiederholungen“: jeder Abschnitt nur einmal.
Wenn das nicht geht, liegt es nicht am Klavier.

- **Üben:** „Üben“ → „Nur hier üben“ (B), dann Takt 5 und Takt 8 antippen, dann „Vorspielen“: Leggio wiederholt die Stelle, die
  Markierung bleibt darin. „Spielen“ wählen, am Klavier weit weg weiterspielen: es kommt eine Nachfrage statt eines Sprungs.

- **Probelauf:** „Klang“ → „Probelauf“ → falsche Töne und falschen Rhythmus einstellen → „Probelauf starten“. Findet Leggio trotzdem die
  richtige Stelle?
- **Mit der Kamera blättern:** „Umblättern“ → „Mit der Kamera“ (ohne eingelesene Noten öffnet „Umblättern“ sie gleich).
  Blättert das Schnellen nach rechts und links zuverlässig? Dann ein Stück spielen, ohne blättern zu wollen: Wie oft blättert es
  von selbst, und was hast du da gemacht? Beides auch bei wenig Licht, mit Brille und mit „Zwinkern“.

### A0. Klavier lernen und Freie Stücke
- **Klavier lernen:** im Regal links „Klavier lernen“ → „Anfangen“ → erst vorspielen lassen, dann „Selbst spielen“ am Klavier. Erscheint nach dem
  letzten Takt „Durchgespielt! Weiter?“, auch wenn du dich verspielst oder neu ansetzt? Am besten jemanden probieren lassen, der noch nie
  gespielt hat: Welche Erklärung reicht nicht?
- **Freie Stücke:** ein Stück öffnen und abspielen. Läuft die Markierung richtig, stimmt die Stufe (leicht, mittelschwer, schwer)?

### A1. Das Pult
Die Leiste mit allen Tasten, neu gegliedert Ende Dezember 2026. Bitte einmal ohne Anleitung versuchen und notieren, wo du suchst:
- Ein Stück aus dem Regal öffnen, zuhören lassen, einen Fingersatz schreiben, zurück ins Regal. Ist immer klar, was als
  Nächstes dran ist?
- **Ruhe:** Am Laptop bleibt beim Zuhören nach ein paar Sekunden nur die Stelle stehen, aber nie, solange die Maus über dem
  Pult steht. Am Tablet bleibt das Pult, bis du in die Noten tippst. Kommt es zurück, wenn du die Maus bewegst oder in die Mitte tippst? Die Noten dürfen dabei nicht rücken.
- **Ansicht, Umblättern, Mikrofon, Klang:** Weißt du vor dem Drücken, was dahinter steht? Musst du irgendwo rollen?
- Auf die **Taktzahl** tippen und eine Zahl eingeben, auf das **Tempo** tippen und es ändern.
- Hinter dem **Stücktitel** steht, was zum Stück gehört, hinter dem **Zahnrad**, was für Leggio gilt. Suchst du etwas auf
  der falschen Seite?
- **Metronom** (Taste M): Welcher der fünf Klänge (Taste „Klang“) gefällt dir, sind sie etwa gleich laut? Hörst du den Klick beim Spielen gut, auch vom Tablet? Zuhören und Metronom zusammen einschalten und nichts spielen: Die Stelle darf nicht loslaufen.
- **Aufbau** (Taste ?): Findet die Suche, was du suchst, mit deinem Wort dafür?
- **Englisch** (Zahnrad, „Sprache“): Klingt etwas hölzern, passt ein Wort nicht auf seine Taste, bleibt irgendwo Deutsch
  stehen? „Noten einlesen“ und das Tablet haben ihre englische Fassung auch.

### A2. Noten-Ordner und PDF-Ansicht
Regal, am besten mit Kopien von Noten:
- Eine PDF auf die Startseite ziehen. Beim ersten Mal erklärt ein Fenster, wohin die Kopie kommt. Ist das verständlich?
  „Nur ansehen“ legt nichts ab. Danach mehrere Dateien auf einmal ziehen, auch eine PDF mit gleichnamiger MusicXML.
- Leggio neben ein anderes Fenster legen und dort eine MusicXML in den Noten-Ordner speichern: Sie soll nach ein paar
  Sekunden mit der Meldung „Neu im Regal“ erscheinen.
- ChatGPT einen Song als MusicXML abschreiben lassen, den Text kopieren und im Regal Strg+V drücken. Sind Takte rot
  markiert: Stimmt dort wirklich etwas nicht?
- Drei Punkte am Stück: umbenennen, in eine neue Mappe legen, „Im Ordner zeigen“. Der Explorer soll die Datei
  markieren (auf echtem Windows noch ungetestet), Fingersätze und Noten sollen am Stück bleiben.
- Löschen: Kommt immer erst die Rückfrage? Danach im Papierkorb „Zurück ins Regal“.
- Fingersätze eintragen, zwei Sekunden warten, dann dasselbe Stück aus dem Noten-Ordner in einem anderen Browser
  (Edge statt Firefox) öffnen: Sie sollen auch dort stehen, mit dem Hinweis, dass sie aus dem Noten-Ordner kommen.
- Eine PDF umbenennen oder löschen, während sie in einem anderen Programm offen ist: Es soll eine Meldung kommen und
  nichts verloren gehen.

Erscheinen die Stücke aus dem Noten-Ordner, das zuletzt geöffnete groß vorn? „nur Bild“ und „Einlesen“ heißt noch
ohne Noten, „mit Noten“ heißt, es liegt eine gleichnamige .musicxml daneben. Eine PDF
öffnen und zoomen: Strg+Mausrad, Bild↓/Leertaste (scrollt erst, blättert dann). Darauf achten:
Bleibt die Stelle beim Zoomen erhalten? Ist der Text bei starkem Zoom scharf, bleibt die Seite
nie leer? Wird es auf einem großen Monitor träge?

### A3. Spielansicht: Takte, Zeilen, Tempo, Notizen
PDF mit MusicXML öffnen (Demo PDF-Modus oder ein eingelesenes Stück). Beim ersten Öffnen werden die
Takte im Notenbild gesucht (dauert pro Seite etwa eine Sekunde, danach gespeichert).
- **D** drückt die Fehlersuche ein: rote Taktrahmen mit Nummern, blaue Systembänder, grüner Kopf
  (Schlüssel + Tonart), unten links eine Infotafel. Stimmen die Nummern mit dem Druck überein?
- **H** und auf einen Takt klicken: wird genau dieser Takt markiert? Die Infotafel zeigt, was getroffen wurde.
- **Ansicht** im Pult: **Höhe** (die ganze Seite, auf breiten Bildschirmen bis zu drei Seiten
  nebeneinander), **Breite** (scrollt beim Spielen mit), **Zeilen** (Takte neu
  umbrochen, so viele wie in die Breite passen; Notengröße mit + und −). Vorspielen lassen
  und schauen, ob die Ansicht rechtzeitig mitkommt. In **Zeilen** ein Stück mit kurzen Wiederholungen (Türkischer Marsch):
  Passt eine Wiederholung ganz auf den Bildschirm, bleibt sie stehen, bis sie zweimal gespielt ist.
- **Zeilen**, vergrößert, bis zwei oder drei Takte in eine Zeile passen (am besten am Handy): Schlüssel stehen nur am
  Zeilenanfang, außer wo sie wirklich wechseln. Haltebögen enden am Zeilenende und beginnen in der nächsten Zeile neu.
  Bei Scans können alte Schlüssel stehen bleiben.
- Tempo im Pult: Bezugsnote wählen (♪, ♪., ♩, ♩. …) und Zahl eintippen (Pfeiltasten ±1, Umschalt ±5).
  Wird pro Stück gespeichert.
- **Dynamik, Pedal, Zeichen, Text** (unter „Eintragen“): das Zeichen wählen (jedes trägt seinen Namen), dann in die Noten klicken. Fingersätze (**G**, Ziffern 1–5) sind so groß wie gedruckte.
- **Fingersätze vorschlagen:** unter „Eintragen → Fingersatz“ auf „Vorschlagen“. Stehen die blassen Ziffern dort, wo man sich selbst eine
  hinschreiben würde, gerade bei Jazz und Arrangements? Sind sie spielbar, an der richtigen Note und nie auf Gedrucktem? Eine antippen, dann eine andere Ziffer wählen: Ändern sich die Nachbarn sinnvoll?
  „Alle übernehmen“ trägt alles Sichtbare ein, ein Rückgängig nimmt es wieder weg. Auch mit einem Stück, in dem schon Fingersätze gedruckt sind.
- **Begriffe** (Ansicht → „Begriffe“ oder **W**): Sind die Wörter im Blatt markiert? Eines antippen: Stimmt die Erklärung, hilft sie
  beim Spielen? „dolce“ oder „langsamer“ suchen. Bei einem Scan liest Leggio erst die Seiten, etwa zwei Sekunden je Seite. Mit dem
  Stift „rit.“ in Druckbuchstaben schreiben und „Begriffe“ neu öffnen: Wird es erkannt? Welche Wörter fehlen?
  „Anhören“ in der Karte: Passt das Beispiel zum Begriff, vor allem bei Stimmungen wie „dolce“ oder „agitato“?
- **Seitenanfänge** (Stücktitel antippen) zeigt, ob die Takte gefunden wurden; nur wenn nicht, muss man dort etwas eintragen.

### A4. Tablet als Notenpult
Laptop und Tablet ins selbe WLAN. Am Laptop im Regal „Tablet verbinden“: Der QR-Code soll sofort dastehen. Fragt die
Windows-Firewall, **private Netzwerke** zulassen. QR-Code mit der Tablet-Kamera scannen (oder Adresse und
Code von Hand eingeben), am Laptop ein Stück öffnen. Darauf achten:
- Läuft die Markierung auf dem Tablet gleichmäßig mit, blättert es rechtzeitig (hoch und quer halten)?
- **Bleibt der Bildschirm an?** Bildschirm-Timeout kurz stellen (30 Sekunden), Tablet vom Ladegerät nehmen, fünf Minuten nichts
  berühren, die Sonne im Pult bleibt ohne roten Punkt. Falls er ausgeht: Sonne antippen, die Uhrzeit dort, Modell, Browser und Version notieren.
- Tablet mit der Seitentaste ausschalten, am Laptop ein paar Seiten weiterspielen, wieder einschalten: Steht sofort die richtige Seite da?
- Fingersatz auf dem Tablet setzen: erscheint er am Laptop? „Hier bin ich“ und Zuhören/Stopp vom Tablet aus.
- **Ton aus dem Tablet:** „Klang“ → „Ton aus dem Tablet“, dann „Vorspielen“. Ist der Rhythmus sauber, passt die
  Markierung zum Ton? Auch mit Bluetooth-Kopfhörer oder -Box am Tablet. Knackt es oder fehlen Töne?
- **Vom Tablet aus steuern:** „Vorspielen“, „Von vorn“ und „Zuhören“ am Tablet. Dann am Laptop das Mikrofon abziehen: Steht es am Tablet, und
  hört Leggio nach dem Anstecken und „Zuhören“ wieder zu?
- **Stücke am Tablet öffnen:** Am Laptop Zahnrad → „Tablet darf Stücke öffnen“. Findest du am Tablet deine Stücke, geht das richtige auf?
- **Noten fotografieren:** Am Tablet „Noten fotografieren“, eine Seite schräg und eine im aufgeschlagenen Buch. Geht die Kamera auf, sitzt der Rand,
  werden die Zeilen gerade? Danach einen falsch gelesenen Takt über den Stücktitel „genauer scannen“: Findet Leggio ihn, stimmt er danach?
  Alles davon bleibt im Noten-Ordner unter `.leggio/scans`. Falsche Takte danach unter „Prüfen“ verbessern, dann zeigt die Auswertung, was falsch gelesen war.
- WLAN am Tablet kurz aus und wieder an: Anzeige „getrennt“, danach geht es von selbst weiter.
- **Im WLAN eines Repeaters:** QR-Code dort neu scannen. Klappt es nicht, „Das Tablet findet den Laptop nicht?“ öffnen, die IP-Adresse des
  Tablets eintippen und das Ergebnis notieren. Danach dasselbe mit dem „Mobilen Hotspot“ von Windows.

Seite lädt nicht: siehe [TABLET.md](TABLET.md#wenn-die-seite-nicht-lädt).

### A5. Wischen und Schreiben auf dem Tablet
Bisher nur mit nachgebildetem Touchscreen geprüft, nicht auf einem echten Gerät. Am besten mit einem gescannten PDF testen.
- **Wischen:** Folgt die Seite dem Finger ohne Ruckeln? Kommt je die leere Seite vor der fertigen?
- **Tippen:** links/rechts am Rand blättert, in der Mitte tritt das Pult zurück oder kommt wieder. Wischen lässt es stehen.
- **Liegen lassen:** Finger knapp eine halbe Sekunde still auf eine Note: Takt und Linie erscheinen, schieben zielt, loslassen springt hin.
  „Anhören“ in der kleinen Karte spielt eine Taktlänge ab dort. Kommt es zu früh (beim Wischen, Blättern, mit aufliegender Hand) oder zu spät?
  Trifft es die richtige Note? Dasselbe bei laufendem „Zuhören“ am Laptop: Die Stelle darf beim Anhören nicht weiterspringen.
- **Zwei Finger:** zoomen und verschieben. Wird das Bild nach dem Loslassen scharf?
- **Stift** (Werkzeug „Stift“): Stift oder Marker, Farbe, Dicke wählen und schreiben. Hängt die Linie hinterher?
- **S Pen**, falls vorhanden: Er schreibt sofort, auch bei „Spielen“ und „Üben“. Hinterlässt der aufliegende Handballen Striche?
  Radiert die Seitentaste? Danach wischen Finger nur noch; das lässt sich bei „Stift“ umstellen („Es schreibt“).
- **Pult:** Ist bei jedem Werkzeug die ganze Seite zu sehen, hoch und quer? Sind die Tasten groß genug für den Finger?
- **Fingersatz, Notiz:** kurz tippen setzt, auch dicht neben Vorhandenem. Finger kurz liegen lassen: Eine Lupe zeigt die
  Stelle, schieben zielt, loslassen setzt. Kommt die Lupe zu früh (beim Tippen) oder zu spät?
- **Ändern** (unter „Eintragen“): Nur hier fasst man Vorhandenes an. Antippen zeigt A−, A+ und Löschen, ziehen
  verschiebt. Trifft man die richtige, wenn zwei dicht beieinander liegen?
- **Radierer, Rückgängig:** unter „Eintragen“.
Zurückmelden: Tablet-Modell, Browser, Stück (Scan oder Druck).

### B. Blattwender mit Mikrofon am Klavier
Im Pult **„Mikrofon“** → ggf. **Mikrofon erlauben** → Gerät wählen →
**Testen** und ein paar Töne spielen (Pegel und erkannte Töne erscheinen). Dann Demo-Stück (oder
eigenes Stück mit MusicXML) laden, Enter, spielen. Darauf achten:
- Bewegt sich der Pegel? Folgt die Markierung? Ab wann verliert sie dich (schnelle Läufe, Pedal, leise Stellen)?
- Blättert sie zu früh, zu spät oder gar nicht? „Umblättern“ → **Wie früh** und „Mikrofon“ → **Empfindlichkeit** ausprobieren.
- Fängt sie sich nach einem Verspieler oder wenn du mittendrin neu anfängst? Wenn nicht: **H** und den Takt anklicken.
- Stört Sprechen oder ein Metronom im Raum?
Zurückmelden: Instrument (E-Piano über Lautsprecher oder Flügel), Mikro (Laptop oder extern),
Stück, und wo es hakt (Taktnummer).

### C. Blattwender mit MIDI (E-Piano per USB)
E-Piano per USB anschließen, **vor** dem Browser einschalten, dann „Mikrofon“ → **E-Piano (MIDI)**. Die Taste heißt danach „E-Piano“. Darauf achten:
Wird das Gerät erkannt? Kommen Töne an? Funktioniert das Haltepedal? Was passiert beim Aus- und
Einstecken während der Sitzung? Sollte deutlich stabiler folgen als das Mikrofon.

### Das Tablet hört selbst zu
Am Tablet in Chrome „Mikrofon“ → „Wer hört dir zu?“ → „Dieses Tablet“, den Schritten folgen, dann „Zuhören“ und spielen.
Darauf achten: Folgt die Anzeige so gut wie mit dem Laptop, auch bei leisen Stellen und im Bass? Steht unter „Empfindlichkeit“ ein
Hinweis, dass Android den Ton filtert? Laptop in ein anderes Zimmer stellen oder das WLAN kurz ausschalten: Läuft es weiter?

### D. Eigene MIDI-Datei
PDF **und** passende .mid zusammen ins Fenster ziehen (oder nur die .mid). Darauf achten: Stimmen
Tonart und Taktart? Sind rechte und linke Hand sinnvoll getrennt? Notenwerte sind geschätzt, daher
ist eine krumme Notation okay. Entscheidend ist, ob das Mitlesen beim Spielen funktioniert.

### E. Noten einlesen mit eigenem PDF (das Wichtigste)
Im Regal unter einer PDF „Einlesen“ klicken.
Hinter dem Zahnrad sollte „Audiveris bereit“ stehen, für Scans auch „homr bereit“.
Falls nicht: dort den Pfad zur `Audiveris.exe` (meist `C:\Program Files\Audiveris\Audiveris.exe`).

Bitte **drei Sorten** PDF testen, je eins:
1. sauberer Verlagsdruck oder Notensatzprogramm,
2. Scan (IMSLP oder Kopie); mit homr steht über der gelben Taste „homr liest die Noten …“,
3. Real-Book- bzw. Handschrift-Stil („Was für Noten sind das?“ auf „Handschrift, Real Book“ stellen, dann bietet die gelbe Taste „Von Claude abschreiben lassen“ an).

Ablauf: immer der gelben Taste nach. „Noten erkennen“ (sauberer Druck: Sekunden für das ganze Stück, sonst 10–60 s pro Seite) → „… Takte nach der PDF korrigieren“, wenn
Leggio das anbietet → Prüfliste mit **N** durchgehen (Blinken mit **B**, Zoom mit −/+ bzw. Tasten W und 0) →
freiwillig „Claude prüfen lassen“, „Diese Seite“ → „Weiter: Übernehmen“ → Spielreihenfolge mit dem Druck vergleichen (falsch? „Nein, ändern“) → Tempo ansehen →
„In Leggio öffnen“ → spielen. Danach liegt `<name>.musicxml` neben der PDF im
Noten-Ordner, und im Regal steht jetzt „mit Noten“. Nachbessern: Stück öffnen → „Prüfen“.
Von vorn: in Schritt 2 „Neu erkennen“.

Darauf achten:
- Sitzen die Taktkästen richtig (Seite ↔ Takt)? Achtung bei Klaviersatz mit langen Notenhälsen:
  Hälse können als falsche Taktstriche erkannt werden (bekanntes Problem, siehe Screenshot-Review). Wie viele Fehler stehen in der Prüfliste, und sind es echte?
- Fehler, die **nicht** gemeldet werden (Stichprobe mit Blinken).
- KI-Prüfung: Sind die Meldungen richtig? Wie stimmen die angezeigten Kosten?
- Übersicht der Vorschläge: Stimmen die als „Sicher“ eingestuften wirklich? Bitte die ersten 20 bis 30 trotzdem
  gegen den Druck halten; ein falscher „sicherer“ Vorschlag ist die wichtigste Rückmeldung.
- Takt bearbeiten (Taste **E**): eine Pause ergänzen, einen Notenwert ändern, einen Akkordton setzen.
  Stimmen die Vorschläge mit „passt“? Ein falsches „passt“ ist die wichtigste Rückmeldung. Auch am Tablet mit Finger und Stift.
- Korrekturvorschläge (kommen nach der KI-Prüfung von selbst): Zeigen die Bilder wirklich
  denselben Takt? Stimmt „Nach der Korrektur“ mit dem Druck überein? Einen Vorschlag mit **Enter**
  bestätigen, mit **Strg+Z** zurücknehmen, einen ablehnen. Danach die MusicXML im Noten-Ordner prüfen.
- Einmal Gründlichkeit „mittel“ und einmal „niedrig“ auf derselben Seite: Wie viele Vorschläge stimmen?
- Wie lange brauchst du pro Seite bis „passt“?

Zurückmelden: pro PDF Seitenzahl, Audiveris-Laufzeit, Prüfliste (offen, echt, falsch), was
nicht erkannt wurde, gern den Prüfbericht (Knopf „Prüfbericht ↓“) und das Audiveris-Protokoll bei Fehlern.

### F0. Leseprobe (optional, Kommandozeile)
Hält fest, wie Leggio deine Noten liest, und zeigt nach einem Update, ob sich etwas geändert hat. Im Leggio-Ordner:
```
npm run leseprobe -- --ordner D:\Noten --merken
npm run leseprobe
```
Zurückmelden: alles, was als „SCHLECHTER“ oder „andere Noten“ erscheint. Die Noten selbst bleiben auf deinem Rechner.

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
