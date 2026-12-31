# Benchmark der Notenerkennung (A/B/C)

Ein Befehl misst, wie gut die Einlese-Kette auf echten PDFs ist, gegen geprüfte Referenznoten:

| Teil | Frage | Varianten / Prüfungen |
| --- | --- | --- |
| **A** | Wie gut ist Audiveris mit Werkseinstellungen? | `A` |
| **B** | Bringen die Erkennungsschalter aus PR 7 (Vorschlagsnoten, Fingersatz …) etwas, und schaden sie woanders? | `B-orakel`: Schalter, die laut Referenz passen (= perfekter Vorabscan) · `B-vorabscan`: Schalter aus dem Claude-Vorabscan (braucht PR 7) · `B-alle`: Vorschlags-/Fingersatz-/Tremolo-Schalter immer an |
| **C** | Wie viele *echte* Audiveris-Fehler finden die Prüfungen, und wie oft melden sie Unsinn? | Regel (Taktlängen), Pixel, Verdacht (alle kostenlosen Hinweise verbunden, [VERDACHT.md](VERDACHT.md)), KI (wie in der App), Kombinationen; optional „KI gezielt“, homr-Abgleich, Schiedsrichter |

Ergebnis ist ein Bericht `bericht.html` (dazu `bericht.md` und `ergebnis.json`) mit Noten-F1 je Variante,
Vorschlagsnoten-/Fingersatz-Treffern, und für C je Prüfung: *gefunden* (Recall), *treffsicher*
(Precision) und *Fehlalarm-Quote* (markierte korrekte Takte), aufgeschlüsselt nach Fehlerart, plus
eine Liste der fehlerhaften Takte zum Nachsehen.

## Einmal einrichten (Windows)

1. Den Branch dieses PRs holen und im Leggio-Ordner `npm install` ausführen. Neu sind drei optionale
   Pakete: `pdfjs-dist` und `@napi-rs/canvas` (PDF-Seiten in Node rendern, für Pixel-, KI- und
   Vorabscan-Schritte) sowie `pdf-lib` (Seiten aus IMSLP-Heften schneiden).
2. Audiveris und der Claude-Zugang werden wie in „Noten einlesen“ gefunden (Einstellungen in
   `%APPDATA%\Leggio\config.json` oder Umgebungsvariablen `AUDIVERIS`, `ANTHROPIC_API_KEY`).
3. Optional **homr** (zweite Notenerkennung, lokal, kostenlos; Python 3.11–3.13):
   ```bat
   py -3.12 -m venv %LOCALAPPDATA%\homr-venv
   %LOCALAPPDATA%\homr-venv\Scripts\pip install "homr[cpu]"
   %LOCALAPPDATA%\homr-venv\Scripts\homr --init
   ```
   `homr --init` lädt rund 230 MB Modelle in die venv (darum eine eigene). Leggio findet
   sie in diesem Ordner von selbst. Ohne homr laufen alle anderen Teile trotzdem.

## Ablauf

```bat
npm run benchmark -- --demo
```
Selbsttest ohne Audiveris und ohne Kosten (Menuett aus `samples/`, „Audiveris-Ausgabe“ = Referenz
mit eingebauten Fehlern, KI simuliert). Prüft nur, ob alles zusammenspielt. Mit `--demo --homr` läuft
zusätzlich echtes homr über die Demo-Seiten (prüft die homr-Installation, ca. 30 s).

```bat
npm run benchmark -- --vorbereiten
```
Legt in `.leggio\benchmark\stuecke\` die empfohlene Auswahl an: je Stück die geprüfte Referenz
(MirrorMind Public Shelf) und eine `<slug>.json`, dazu `.leggio\benchmark\PDFS-HOLEN.md` mit den Links.

**Welche PDFs bereitlegen** (9 Stücke, 6 IMSLP-Hefte bzw. 3 saubere Drucke):

| Stück | Art | Warum | PDF |
| --- | --- | --- | --- |
| Burgmüller, La candeur op. 100/1 | IMSLP-Scan | viel Fingersatz | IMSLP 57501 (ganzes Heft) |
| Burgmüller, Pastorale op. 100/3 | IMSLP-Scan | Vorschlagsnoten, 6/8 | dasselbe Heft |
| Burgmüller, Courant limpide op. 100/7 | IMSLP-Scan | durchgehend Triolen | dasselbe Heft |
| Schumann, Träumerei op. 15/7 | IMSLP-Scan | Vorschläge, Mehrstimmigkeit | IMSLP 289791 |
| Grieg, Volksweise op. 12/5 | IMSLP-Scan | viele Vorschläge, Triolen | IMSLP 27335 |
| Mendelssohn, Confidence op. 19/4 | IMSLP-Scan | sehr viel Fingersatz | IMSLP 305606 |
| Pastorale, La candeur, Courant limpide `…-druck` | sauberer Druck | derselbe Notentext ohne Scan-Rauschen | Projektdateien `leggio/benchmark-druck/` |

- **IMSLP-Scans:** Der Link in `PDFS-HOLEN.md` führt zu genau der Ausgabe, gegen die die Referenz
  geprüft wurde. Ganze Datei laden, unter dem genannten Namen (`imslp-57501.pdf` …) in
  `.leggio\benchmark\quellen\` legen und in der `<slug>.json` bei `"seiten"` die PDF-Seiten des Stücks
  eintragen (Seitenzahl im PDF-Betrachter), z. B. `"seiten": "4-5"`. Der Benchmark schneidet die
  Seiten selbst; drei Burgmüller-Stücke teilen sich ein Heft.
- **Druck:** Die drei PDFs aus den Projektdateien unverändert nach `stuecke\` legen. Sie sind aus der
  Referenz mit OSMD gesetzt – sauberer Satz, aber kein Verlagsdruck. Eigene Verlags-PDFs gehen nur
  mit passender, geprüfter MusicXML (`<slug>.pdf` + `<slug>.musicxml`).

```bat
npm run benchmark
```
Läuft alles: A, B-orakel, B-alle, B-vorabscan (nur mit PR 7), homr (wenn installiert), dann C auf A.
Am Ende steht der Pfad zum Bericht (`.leggio\benchmark\berichte\<zeit>\bericht.html`).

- **Dauer:** Audiveris braucht je Stück und Variante etwa 1–3 Minuten, bei 9 Stücken und 3–4
  Varianten also rund eine Stunde. Ergebnisse werden in `laeufe\` zwischengespeichert; ein zweiter
  Lauf (z. B. mit anderem KI-Modell) braucht Audiveris nicht noch einmal (`--neu` erzwingt es).
- **Kosten:** Vor den KI-Schritten steht eine Schätzung; `--max-kosten` (Standard 5 $) bricht ab, wenn
  sie erreicht ist. KI-Prüfung aller Systeme mit Sonnet: grob 1–2 $ für die 9 Stücke, Vorabscan mit
  Haiku unter 1 Cent je Stück. Ohne KI: `--ki aus`.

## Mehr Stücke: Eval-Korpus

`npm run korpus` legt unter `.leggio\korpus\train` und `.leggio\korpus\holdout` zwei weitere
Benchmark-Ordner an (OLiMPiC-Scans, OpenScore Lieder, gerenderte Fassungen mit Scan-Störungen; fester
Holdout). Aufruf dann `node tools/benchmark.mjs .leggio\korpus\train`. Details, Quellen und Lizenzen:
[docs/KORPUS.md](KORPUS.md).

## Optionen

| Option | Wirkung |
| --- | --- |
| `--varianten A,B-orakel,B-alle,B-vorabscan,homr` | nur diese Varianten |
| `--nur slug1,slug2` | nur diese Stücke |
| `--ki <modell\|aus>` | Modell der KI-Prüfung in C, Standard `claude-sonnet-5-6` |
| `--ki-modus alle\|verdaechtig` | alle Systeme (misst den echten Recall, Standard) oder nur verdächtige wie in der App |
| `--ki-gezielt [modell]` | Erweiterung: verdächtige Takte (Regel/Pixel/Verdacht/homr) mit Takt-Ausschnitt (Systemkopf + Takt, höher aufgelöst) und den Befunden im Prompt prüfen lassen |
| `--schiedsrichter [modell]` | Erweiterung: wo Audiveris und homr sich in einem Takt widersprechen, entscheidet ein Vision-Modell anhand des Takt-Ausschnitts |
| `--vorabscan-modell <m>` | Modell für B-vorabscan, Standard `claude-haiku-5-5` |
| `--c-auf A,B-orakel` | Teil C auf weitere Varianten anwenden |
| `--max-kosten 5` | Obergrenze in $ für alle KI-Schritte |
| `--neu` / `--ohne-audiveris` | Zwischenergebnisse neu erzeugen / nur Zwischenergebnisse nutzen |
| `--timeout 30` | Minuten je Audiveris-Lauf |

**Modellvergleich:** Modelle werden als `anbieter:modell` angegeben (`tools/llm/providers.mjs`):
`claude-opus-5-6`, `openai:<modell>` (Schlüssel `OPENAI_API_KEY`, optional `OPENAI_BASE_URL`),
`gemini:<modell>` (Schlüssel `GEMINI_API_KEY`). Beispiel – dieselben Audiveris-Ergebnisse, zweites Modell:
```bat
npm run benchmark -- --ohne-audiveris --ki gemini:gemini-3.8-flash --ki-gezielt
```

## Bericht lesen

- **Ein Takt gilt als fehlerhaft**, wenn seine Anschläge (Tonhöhe + Einsatz) nicht exakt zur Referenz
  passen, ein Notenwert abweicht, seine Vorschlagsnoten abweichen oder er in der Referenz nicht
  vorkommt. Takte, die Audiveris ganz verliert, kann keine Prüfung markieren; sie stehen getrennt.
- **Fehlalarm-Quote** ist die Zahl, die beim Durchsehen Zeit kostet: Anteil der korrekten Takte, die
  trotzdem markiert werden.
- **B-orakel gegen A** zeigt, was die Schalter im besten Fall bringen; **B-vorabscan** zeigt, wie viel
  davon der Vorabscan wirklich erreicht; **B-alle** zeigt die Nebenwirkungen, wenn man die Schalter
  einfach immer einschaltet.

## Ehrlich: was ungetestet ist (Stand 17.12.2026)

Im Container getestet: PDF-Rendering in Node, Pixel- und Regelprüfung, Seiten schneiden, Startsatz,
Bericht, Demo, homr echt (Demo-Menuett und drei OSMD-Drucke: 224/224 Noten beim Menuett, Vorschläge
9/9 bei der Pastorale), alles andere gegen Fakes. **Nicht** getestet:

- echtes Audiveris, vor allem ob es die `-constant …ProcessingSwitches.<name>=…`-Schalter ohne Warnung
  annimmt (der Bericht zeigt Warnungen dazu an, wenn Audiveris welche ausgibt);
- echte KI-Aufrufe (Claude, OpenAI, Gemini) – OpenAI/Gemini nur nach Doku gebaut;
- alles unter Windows: `@napi-rs/canvas`-Rendering, homr-Installation, Abbruch per `taskkill`;
- echte IMSLP-Scans (Schräglage, Rauschen) – genau dafür ist der Benchmark da.

Die Einlese-Kette auf diesen Messungen automatisch verbessern lassen: `npm run hillclimb`, siehe
[HILLCLIMB.md](HILLCLIMB.md).

Bekannte Grenzen: Die Wahrheit hängt am Vergleich mit der Referenz. Weicht die Referenz vom Druck ab
(ausgeschriebene Wiederholungen, Ossia), erscheint das als Audiveris-Fehler. Exportiert Audiveris
mehrere Sätze, wird nur der erste bewertet. Der homr-Abgleich vergleicht nur Tonhöhen und Einsätze,
falsche Notenwerte sieht er nicht.
