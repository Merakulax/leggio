# Noten fotografieren: was dahintersteckt

Bedienung: [TABLET.md](TABLET.md#noten-fotografieren). Hier steht, wie aus einem schiefen Foto eine lesbare Seite wird, wie ein einzelner Takt
nachgescannt wird und was davon gemessen ist.

## Vom Foto zur Seite (`src/scan/flatten.js`)

1. **Blatt finden** (`findPage`): die größte helle, wenig bunte Fläche mit vier geraden Kanten. Ist nichts eindeutig (weiches Licht, Noten auch
   außerhalb), gilt das ganze Foto. Lieber kein Rand als ein falscher; von Hand geht es mit „Ecken anpassen“.
2. **Entzerren**: aus den vier Ecken Perspektive und Seitenverhältnis (aus der Brennweite, die sich daraus ergibt).
3. **An den Notenlinien geradeziehen**: Schieflage, Wölbung am Buchfalz und Reste der Perspektive verraten die Notenzeilen selbst.
4. **Licht ausgleichen** (`whiten`): Schatten weg, Papier weiß. Die Schwelle ist knapp (0,98 des Papiers): Mit 0,93 verschwanden im Schatten
   auf verrauschten Fotos die Notenlinien ganzer Zeilen. Vorher weichzeichnen machte es schlechter.

Das läuft auf dem Tablet in einem Worker. Danach macht der Laptop aus den JPEGs eine PDF (`imagepdf.js`), und die geht den gewöhnlichen Weg von
„Noten einlesen“.

## Einen Takt genauer scannen (`closeup.js`, `refine.js`)

1. Die Druckerschwärze der Zeile auf der Seite und auf dem Nahfoto werden gegeneinander geschoben, bis sie übereinanderliegen. Passt nichts klar,
   sagt Leggio das, statt zu raten.
2. homr bekommt den Streifen vom Foto. Fehlt darauf der Zeilenanfang, kommen Schlüssel und Vorzeichen von der Seite. Wechselt der Schlüssel mitten in
   der Zeile, kommen auch die Takte davor mit. Übersieht homr auf der unscharfen Seite ein Vorzeichen, gilt die Tonart des Stücks.
3. Das Blatt für homr ist mindestens 1800 × 1200 Pixel: Auf 600 × 450 fand es auch klare Zeilen nicht.
4. Zählt homr die Takte anders oder passen die Töne besser zu den Takten daneben, wird nichts vorgeschlagen.

Geändert wird erst nach dem Vergleich am Tablet.

## Messstand (27.12.2026)

**Alles an künstlichen Fotos** (`tools/fotosim.mjs`: schräg gehalten, gewölbt, Schatten, Unschärfe, Rauschen) aus freien Einseitern. Echte Fotos und ein
echtes Tablet sind ungetestet.

`npm run fotoprobe -- --lage schraeg,buch`, vier Stücke, 115 Takte, 8-Megapixel-Fotos, gelesen von homr:

| | fehlerfreie Takte |
|---|---|
| die gedruckte PDF selbst | 96,5 % |
| schräg fotografiert, unverändert → geradegezogen | 90,4 % → 95,7 % |
| aus dem aufgeschlagenen Buch, unverändert → geradegezogen | 91,3 % → 94,8 % |

`npm run nahprobe -- --breite 1300`, fünf Stücke, die ganze Seite absichtlich schlecht (1,7 Megapixel, unscharf, verrauscht), dann jeden falsch
gelesenen Takt aus der Nähe: **3 von 16** stimmten danach. Bei 6 war der Takt auf der schlechten Seite gar nicht verortet, bei 5 fand oder las Leggio ihn auf
dem Nahfoto nicht und sagte das, bei 2 kam wieder etwas Falsches heraus. Von 15 richtigen Takten wurde keiner schlechter. Mit 1700 Pixeln Breite blieben in vier Stücken
nur 3 von 88 Takten falsch, und davon half das Nahfoto bei keinem. Das Nachscannen hilft also bei einzelnen unscharfen Stellen (ein übersehenes Vorzeichen, ein Ton
daneben), eine schlechte Seite rettet es nicht: Dann hilft ein neues Foto der ganzen Seite mehr.

## Test-Scans (`tools/scanlog.mjs`)

Ist am Laptop „Scans zum Auswerten aufheben“ an (ab Werk, hinter dem Zahnrad unter „Tablet“), entsteht im Noten-Ordner je Scan ein Ordner
`.leggio/scans/<Zeit>_<Kennung>/`:

| Datei | Inhalt |
|---|---|
| `foto-1.jpg` … | Originalfotos vom Tablet, unverändert, auch verworfene |
| `tablet.json` | je Foto Größe, Drehung und jeder Versuch: gefundene oder von Hand gesetzte Ecken, warum kein Blatt gefunden wurde, Schieflage, Wölbung, Notenzeilen, Schärfe, Dauer, Hinweis |
| `gerade-1.jpg` …, `datei.pdf` | was zum Laptop ging |
| `laptop.json` | Ablauf am Laptop mit Zeiten, Fehler, ob ein neu gelesener Takt angenommen wurde |
| `gelesen.musicxml`, `eintrag.json` | ganze Seiten: die Noten, wie zuerst gelesen, und Lage der Takte, Verdachtsstellen |
| `seite-1.png`, `takte.json`, `vorher.musicxml`, `streifen-1.png`, `streifen-1.musicxml` | einzelner Takt: Seite, Kästen und Noten vorher, der Streifen für homr und seine Lesung |

Das Original folgt erst nach dem Scan und hält ihn nicht auf; geht das WLAN dabei weg, fehlt es. Ab 5 GB hebt Leggio nichts Neues mehr auf, gelöscht wird nichts von selbst.
Die Bilder können geschützte Noten und in den Fotodaten den Aufnahmeort enthalten: **nie ins Repo.**

`npm run testscans -- <Noten-Ordner>/.leggio/scans --noten <Noten-Ordner> --neu` fasst alles zusammen: `--neu` lässt den jetzigen Code das Blatt noch einmal suchen und
vergleicht mit den Ecken von Hand, `--noten` zeigt, welche Takte seit dem Einlesen verbessert wurden.

## Grenzen

- Nachscannen geht nur bei Takten, deren Kasten Leggio auf der Seite gefunden hat. Auf sehr schlechten Fotos fehlt er oft: dann die ganze Seite neu fotografieren.
- Dichte Akkorde bis weit über die Zeile hinaus lassen die Notenlinien auf Nahfotos manchmal unerkannt.
- homr liest im Nahfoto dieselben Stellen falsch, die es auch im sauberen Druck falsch liest.
