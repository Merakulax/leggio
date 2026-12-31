# Eval-Korpus der Notenerkennung (Train/Holdout)

`npm run korpus` lädt Noten mit geprüfter Referenz aus frei lizenzierten Quellen, setzt daraus
zusätzlich saubere und „gescannte“ Fassungen mit Verovio und legt alles als zwei fertige
Benchmark-Ordner ab: **train** zum Tunen (Hill-Climb) und **holdout** nur für die Abschlussmessung.

```bat
npm install
npm run korpus
node tools/benchmark.mjs .leggio\korpus\train
node tools/benchmark.mjs .leggio\korpus\holdout
```

Die Daten liegen in `.leggio\korpus\` (nicht im Repository, steht in `.gitignore`), Downloads in
`.leggio\korpus-cache\`. Ein zweiter Lauf braucht kein Netz mehr.

## Was entsteht

```
.leggio/korpus/
  train/stuecke/<slug>.pdf | .musicxml | .json
  holdout/stuecke/<slug>.pdf | .musicxml | .json
  manifest.json     alle Stücke mit Split, Herkunft, Lizenz, Reihenfolge
  HERKUNFT.md       Herkunfts- und Lizenzliste je Quelle und je Stück
```

Ein **Ursprungsstück** (`basis`) bringt bis zu drei Stücke mit:

| Variante | Bild | `stil` |
| --- | --- | --- |
| `original-scan` / `original-druck` | das Bild aus der Quelle (echter Scan bzw. MuseScore-Satz der Vorlage) | scan / engraved |
| `verovio-druck` | aus der Referenz mit Verovio gesetzt, verlustfrei 300 dpi | engraved |
| `verovio-mittel` (Standard), `verovio-leicht`, `verovio-stark` | derselbe Satz mit künstlichen Scan-Störungen | scan |

Jede `<slug>.json` hat die Felder des Startsatzes (`kategorie`, `stil`, `notiz`) und dazu:
`split`, `basis`, `werk`, `variante`, `reihenfolge`, `herkunft` {`quelle`, `url`, `lizenz`, `lizenzUrl`,
`nurLokal`, `imslp`} und bei gerenderten Fassungen `render` {`version`, `layoutSeed`, `profil`,
`stoerSeed`, `treueF1`}.

**Reihenfolge:** `reihenfolge` ist ein Hash von `basis` (alle Varianten gleich). Wer nur N Stücke
messen will, sortiert nach `reihenfolge` und nimmt die ersten N – das sind bei jedem Lauf dieselben.

## Train und Holdout

- Geteilt wird nach **Werk** (`werk`, sonst `basis`): Alle Varianten eines Stücks und dasselbe Lied aus
  zwei Quellen (OLiMPiC und OpenScore Lieder, gleiche MuseScore-ID) landen immer im selben Split.
- Ein Werk ist Holdout, wenn es in `tools/korpus/holdout.txt` steht **oder** `SHA-256("leggio-korpus-1|<werk>")`
  unter 0,2 liegt. Die Regel hängt nur vom Werk ab, der Holdout verschiebt sich also nicht, wenn der
  Korpus wächst. `holdout.txt` hält die Zuordnung zusätzlich fest: 296 von 1 472 Werken (20,1 %), erzeugt
  aus den vollständigen Verzeichnissen aller drei Quellen. Neue Werke: `--holdout-festschreiben`.
- **Hill-Climb:** nur mit `train` tunen; `holdout` erst zur Abschlussmessung, nie zum Auswählen.

## Quellen

Aufgenommen (Lizenz am 17.12.2026 an den Dateien selbst nachgesehen):

| Quelle (`--quellen`) | Inhalt | Lizenz (Beleg) | Standard | Werkzeug |
| --- | --- | --- | --- | --- |
| `olimpic-scanned` | 200 Lieder aus OpenScore Lieder, **echte IMSLP-Scans**, nur der Klavierpart: 2 931 von Hand ausgeschnittene Systeme, je Originalseite untereinander auf eine A4-Seite gestellt; Referenz = OLiMPiC-MusicXML je System, aneinandergehängt | **CC BY-SA 4.0** ([README „Licenses“](https://github.com/ufal/olimpic-icdar24#licenses), LICENSE im Archiv); Notentext CC0 | ja | – (225 MB Download von GitHub-Releases, SHA-256 geprüft) |
| `openscore-lieder` | rund 1 350 Lieder (Gesang + Klavier), nach IMSLP-Vorlagen abgeschrieben und korrekturgelesen; nur Sätze mit Klavier, ≤ 4 Seiten | **CC0 1.0** ([LICENSE.txt](https://github.com/OpenScore/Lieder/blob/main/LICENSE.txt)) | ja | MuseScore 3.6.2 (`MSCORE`) für den Druck mit den Seitenumbrüchen der Vorlage; **ohne MuseScore** werden die MusicXML-Exporte aus dem Repo genommen und nur die Verovio-Fassungen gesetzt |
| `craigsapp-klavier` | Joplin (Erstdrucke) und Mozart-Sonaten (Alte Mozart-Ausgabe 1878): **Scan genau der Ausgabe**, gegen die die Humdrum-Kodierung gelesen wurde; ≤ 4 Seiten | **CC BY-NC-SA 4.0** ([joplin/LICENSE.txt](https://github.com/craigsapp/joplin/blob/master/LICENSE.txt), [mozart-piano-sonatas/LICENSE.txt](https://github.com/craigsapp/mozart-piano-sonatas/blob/master/LICENSE.txt)) | **nein**, nur mit `--quellen …,craigsapp-klavier`; im Manifest `nurLokal` | Python mit music21 (`MUSIC21_PYTHON`); Umwandlung wird gegen die Anschläge im **kern geprüft |

Geprüft und (noch) nicht aufgenommen:

| Kandidat | Grund |
| --- | --- |
| OLiMPiC synthetisch (MuseScore-Renders, 17 945 Systeme, CC BY-SA 4.0) | nur als 1,16-GB-Archiv; dieselben Lieder setzt `openscore-lieder` selbst |
| OpenScore String Quartets (CC0) | kein Klavier; ginge mit demselben Adapter-Muster |
| PDMX (MuseScore-Community, PDF + MusicXML, CC BY 4.0 / PD) | Zenodo aus dem Container gesperrt, 12 % Lizenzkonflikte, nicht korrekturgelesen |
| musescore.com | Nutzungsbedingungen: kein Skript-Download |
| IMSLP-Scans zu OpenScore Lieder | imslp.org aus dem Container gesperrt, kein Massen-Download; Link je Stück steht in `herkunft.imslp` (Handarbeit wie beim Startsatz) |
| GrandStaff / Camera-GrandStaff / FP-GrandStaff | nur synthetische Einzelsysteme bzw. Seiten, Hosts (Hugging Face, grfia) gesperrt, Lizenz nicht an der Quelle belegt |
| Sheet Music Benchmark SMB (469 Klavierseiten, echte Scans) | CC BY-NC 4.0 mit Zugangsbedingungen auf Hugging Face, nur **kern; nur von Hand |
| LEGATO IMSLP-Piano-Scores (32 Seiten, CC BY 4.0) | Hugging Face mit Zugangsbedingungen; Kandidat für einen Holdout per Hand |
| Polish Scores / humdrum-polish-scores | Kodierungen CC BY 4.0, Scans nur auf Anfrage bzw. gesperrtem Host |
| PrIMuS / Camera-PrIMuS | einstimmige Incipits, kein Klavier, Lizenz unklar |
| DeepScores V1/V2 | nur Symbol-Boxen, keine Noten-Referenz |
| DoReMi | Lizenz unklar (keine Lizenzdatei) |
| ASAP, DCML-Korpora | CC BY-NC-SA, kein passendes Bild (nur MuseScore-/Verovio-Satz möglich) |
| Sapp: Beethoven-Sonaten, Chopin-Préludes | keine Lizenzangabe |
| Mutopia | keine MusicXML-Referenz (LilyPond exportiert keine) |
| MirrorMind Public Shelf | keine Lizenzdatei; bleibt beim Startsatz (`--vorbereiten`), nur lokal |

## Gerenderte Fassungen

`tools/korpus/render.mjs` setzt die Referenz mit Verovio (Layout und Notenschrift je Stück per Seed:
Leipzig, Bravura, Leland, Gootville) und stört sie mit `tools/korpus/stoerung.mjs`:

| Profil | Schräglage | Verzerrung | Linienbrüche | Binarisierung | Unschärfe σ | Rauschen σ | JPEG |
| --- | --- | --- | --- | --- | --- | --- | --- |
| leicht | 0,3–0,6° | – | – | – | 0,35–0,55 | 2–4 | 80–88 |
| mittel | 0,6–1,2° | Trapez, Wölbung bis 3 px | 4–8 % | – | 0,55–0,8 | 5–8 | 62–74 |
| stark | 1,2–2,0° | Trapez, Wölbung bis 7 px | 8–14 % | jede 2. Seite | 0,8–1,05 | 8–12 | 46–58 |

Dazu fleckiges Papier, Helligkeitsverlauf, ungleichmäßige Tinte, Staub. Alles deterministisch.

**Treue-Prüfung:** Verovio liest MusicXML nicht fehlerfrei (Triolen auf Pausen, Stimmwechsel per
`<backup>` …). Darum wird vor jedem Satz geprüft, ob Verovio die Referenz wirklich zeichnet (aus
Verovios MEI zurückübersetzt, nur Noten, die im SVG stehen; Noten-F1 und Notenwerte ≥ 0,995,
Vorschläge/Fingersätze ≥ 0,95). Fällt ein Stück durch, gibt es dafür keine gerenderte Fassung. Bei
140 Testreferenzen fielen 4 durch. Was die Prüfung nicht sieht: Kollisionen, falsch platzierte
Vorschläge/Fingersätze innerhalb eines Takts, Bögen, Dynamik, Text.

## Einrichten (Windows)

1. `npm install` im Leggio-Ordner (neu: optionale Abhängigkeit `verovio` 6.4.1, LGPL-3.0).
2. Optional MuseScore 3.6.2 für den Lieder-Druck mit Original-Seitenumbrüchen
   ([Release](https://github.com/musescore/MuseScore/releases/tag/v3.6.2), geht neben MuseScore 4):
   `setx MSCORE "C:\Program Files\MuseScore 3\bin\MuseScore3.exe"`. MuseScore 4 geht auch, setzt aber neu
   (andere Seitenaufteilung).
3. Optional für `craigsapp-klavier`: `py -3.12 -m venv %LOCALAPPDATA%\music21-venv`,
   `%LOCALAPPDATA%\music21-venv\Scripts\pip install music21`,
   `setx MUSIC21_PYTHON %LOCALAPPDATA%\music21-venv\Scripts\python.exe`.
4. Neues Terminal, dann `npm run korpus` (bzw. mit `--quellen olimpic-scanned,openscore-lieder,craigsapp-klavier`).

## Optionen

| Option | Wirkung |
| --- | --- |
| `--liste` | Quellen mit Lizenz und Werkzeugbedarf zeigen |
| `--quellen a,b` / `alle` | Standard: alle mit freier Lizenz (`olimpic-scanned`, `openscore-lieder`) |
| `--max 40` / `alle` | höchstens so viele Ursprungsstücke je Quelle (Reihenfolge je Quelle fest) |
| `--max-seiten 4` | längere Stücke überspringen (Verovio setzt großzügiger: gerenderte Fassungen bis 1,5 × so viele Seiten) |
| `--render sauber,mittel` | Render-Profile (`sauber`, `leicht`, `mittel`, `stark`) oder `aus` |
| `--neu` | `train/`, `holdout/` und `manifest.json` vorher leeren (sonst ergänzt ein Lauf den Korpus) |
| `--ziel`, `--cache` | andere Ordner |
| `--holdout-festschreiben` | neue Holdout-Werke in `tools/korpus/holdout.txt` eintragen |

Eine Quelle ist ein Modul `tools/korpus/quellen/<id>.mjs` mit `export const quelle = {id, titel, kurz,
url, lizenz, lizenzUrl, lizenzGeprueft, standard, stil, hinweis}` und `export async function* holen(ctx)`,
das `{basis, werk?, variante, titel, komponist, url, musicxml, pdf? | bilder?, imslp?}` liefert; neue
Quellen in `QUELLEN` in `tools/korpus.mjs` eintragen.

## Ehrlich: Grenzen und was ungetestet ist (Stand 31.12.2026)

- **Stichnoten** (`<cue/>`) und unsichtbare Noten werden in der Referenz zu unsichtbaren Pausen: Sie
  werden nicht gespielt und sollen nicht als Erkennungsfehler zählen.
- **OLiMPiC sind keine echten Seiten:** Gesangszeile fehlt, Systeme stehen dichter und links bündig,
  an den Rändern hängen Textreste, selten Teile der Gesangszeile. Gut zum Vergleichen (A gegen B),
  als absolute Qualität vorsichtig lesen.
- **Schräglage:** Am 17.12. fand die Notenzeilen-Erkennung der App auf `verovio-mittel` (0,6–1,2°) und
  auf Joplin-Scans keine Systeme. Mit dem heutigen Stand (neue Takterkennung, Fax-Dekoder in
  `tools/bench/render.mjs`) findet sie auf je 4 Stücken jeder Quelle und Variante dieselbe Zahl Systeme
  wie auf dem sauberen Satz.
- **homr** ist laut seiner eigenen LICENSE_FAQ auf OpenScore Lieder (und PDMX) trainiert. Für homr sind
  `olimpic-scanned` und `openscore-lieder` also kein unabhängiger Test (Probelauf: F1 1,000 und 0,997).
  Unabhängig sind die Sapp-Scans; die Verovio-Fassungen zeigen dieselben Lieder nur in anderem Satz.
- **Nicht getestet:** alles unter Windows (Schriften im Canvas, MuseScore-Aufruf, music21-Aufruf),
  Audiveris auf Korpus-Stücken, MuseScore 4 unter Windows.
- OpenScore-Verzeichnis: 12 Lieder fehlen im GitHub-Spiegel (z. B. „Der Lindenbaum“), 106 weitere aus
  `scores.yaml` liegen dort gar nicht.
