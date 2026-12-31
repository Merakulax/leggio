# Hill-Climb der Einlese-Kette

`npm run hillclimb` verbessert die Einlese-Kette (Audiveris → Prüfungen → KI-Korrektur → MusicXML)
schrittweise und misst jeden Schritt an Stücken mit bekannter Wahrheit. Ein Sprachmodell, der
**Operator**, schlägt in jeder Runde Änderungen vor; jede wird auf den Trainingsstücken gemessen, nur
Verbesserungen, die kein Zufall sein dürften, bleiben. Ein **Holdout**, den der Operator nie sieht, zeigt
am Ende, ob die Verbesserungen auch auf fremden Stücken halten.

Zielgröße ist die **Taktgenauigkeit**: Anteil der Takte, die nach der ganzen Kette exakt der Referenz
entsprechen (Tonhöhen, Notenwerte, Vorschläge; fehlende und zusätzliche Takte zählen als falsch).

## Schnellstart

```bat
npm install
npm run hillclimb -- --demo
```

Die Demo braucht weder Audiveris noch homr noch einen API-Schlüssel, kostet nichts und dauert etwa eine
Minute: echte PDFs (Menuett, Rondo und Wiegenlied aus `samples\`, jedes mehrfach mit eigenen simulierten
Fehlern), echte Pixel- und Regelprüfung, echter Konsens und Takt-Ersatz, aber „Audiveris“ und „homr“
sind die Referenz mit eingebauten Fehlern, und KI und Operator sind simuliert. Sie zeigt nur, dass die
Mechanik stimmt. Bericht: `.leggio\hillclimb-demo\lauf\bericht.html`.

Echter Lauf (Audiveris, homr und Claude-Schlüssel wie im Benchmark eingerichtet):

```bat
rem 1. Korpus holen (PR 9, docs/KORPUS.md) → .leggio\korpus\train und \holdout
npm run korpus

rem 2. Start messen (ohne KI) und Kosten schätzen – kostet nur die Audiveris-/homr-Läufe
npm run hillclimb -- --lauf erster --max-stuecke 20 --nur-schaetzen

rem 3. Klettern; hält vor jeder Runde an, die mehr als --frage-ab kostet (Exit-Code 3)
npm run hillclimb -- --lauf erster --max-stuecke 20 --runden 6 --max-kosten 25 --frage-ab 5

rem 4. Weiter nach Freigabe (gleicher Lauf, gleiche Vorschläge aus dem Zwischenspeicher)
npm run hillclimb -- --lauf erster --max-stuecke 20 --runden 6 --max-kosten 25 --ja
```

Ohne Korpus nimmt der Hill-Climb `.leggio\benchmark` (Startsatz aus dem Benchmark) und teilt ihn fest
per Hash nach Werk in Training und Holdout. Andere Ordner: `--train <ordner> --holdout <ordner>`
(beide im Benchmark-Format mit `stuecke\<slug>.pdf|.musicxml|.json`).

## Wie es funktioniert

**Rezept.** Die ganze Kette ist als JSON beschrieben (`tools/bench/rezept.mjs`). Der Operator darf nur
Pfade aus dem Katalog ändern, mit geprüften Werten; alles andere wird verworfen, bevor es Geld kostet.

| Stufe | Was das Rezept steuert | Kosten |
| --- | --- | --- |
| Erkennung | Audiveris-Schalter: Werk, alle Klavier-Schalter, Vorabscan (Claude schaut vorher), feste Liste | Audiveris-Neulauf je Schalter-Satz (zwischengespeichert) |
| Basis | Audiveris oder homr als Ausgangsfassung | – |
| Konsens | Takte, in denen Audiveris und homr sich widersprechen: zweite Lesart nehmen, wenn nur sie die Taktlänge erfüllt (+ Pixel), oder immer | – |
| Auto-Fix | Kopf sitzt laut Pixelprüfung eine Stufe daneben → Tonhöhe verschieben | – |
| Verdacht | Quellen für verdächtige Takte: Taktlänge, Pixel, homr-Abweichung, KI-Prüfung | KI-Prüfung: 1 Anfrage je System |
| Schiedsrichter | Vision-Modell entscheidet bei Widerspruch am Takt-Ausschnitt | 1 Anfrage je Widerspruch |
| KI-Korrektur | Vision-Modell liest verdächtige Takte neu (Modell, Effort, Kontext, Annahmeregel, Prompt-Zusatz) | 1 Anfrage je Takt |

Jede Stufe ersetzt nur den Inhalt einzelner Takte (`tools/bench/takt.mjs`); Takte werden nie
eingefügt oder gelöscht. Darum kann der Bericht je Stufe sagen, wie viele Takte sie von falsch nach
richtig und umgekehrt gebracht hat – das sieht auch der Operator.

**Runde.** `--kandidaten K` Operatoren arbeiten parallel, jeder mit eigenem Schwerpunkt (kostenlose
Stufen, KI-Korrektur, Verdachtsquellen, freie Wahl, Kontext der Korrektur, häufigste Fehlerart, schwächste
Kategorie, Kosten senken; Reihenfolge wechselt je Runde), damit die Vorschläge verschieden sind. Alle
gültigen Kandidaten werden parallel gemessen; Audiveris und homr laufen dabei nur nacheinander,
KI-Anfragen höchstens `--ki-parallel` gleichzeitig. Nach `--geduld` Runden ohne Gewinn ist Schluss.

**Annahme.** Wer viele Änderungen auf denselben Stücken misst und die beste behält, behält auch
Glückstreffer. Darum sind die Trainingswerke fest geteilt (je Kategorie etwa zur Hälfte, alle Varianten
eines Werks zusammen; `tools/bench/annahme.mjs`), und ein Kandidat muss mehrere Hürden nehmen:

1. **Zeige-Teil:** Nur diese Werke sieht der Operator, von hier stammen seine Zahlen und Fehlerbeispiele.
   Ohne Gewinn im Zeige-Teil ist der Kandidat raus und kostet nichts weiter.
2. **Prüf-Teil:** Diese Werke sieht der Operator nicht, er erfährt nur „belegt“ oder „nicht belegt“. Hier
   braucht der Kandidat mindestens `--min-gewinn` Takte mehr (Standard 0,5 % der Takte im Prüf-Teil,
   mindestens 1), und der Gewinn muss sich über die Werke verteilen: Ein exakter Vorzeichentest je Werk
   rechnet aus, wie oft ein solcher Gewinn ohne echte Wirkung herauskäme. Dieses **Zufallsrisiko**, mal
   Zahl der geprüften Kandidaten der Runde, darf höchstens `--alpha` sein (Standard 5 %).
3. **Bestätigung bei KI-Schritten:** Der beste Kandidat wird auf dem Prüf-Teil noch einmal gemessen, mit einem
   zweiten Satz KI-Antworten. Auch diese Messung muss Hürde 2 nehmen und darf nicht mehr Pipeline-Fehler
   haben als das bisherige Rezept. So gewinnt kein Rezept, das nur Glück mit den Antworten hatte. Schaltet ein
   Kandidat die KI ab, gibt es nichts zu wiederholen; er muss dann auch die zweite Messung des bisherigen
   Rezepts schlagen.

Bestehen mehrere, gewinnt der größte Gewinn, bei Gleichstand der billigere.

Der Vorzeichentest braucht genug Werke: bei drei Kandidaten mindestens sechs im Prüf-Teil, also acht im
Training. Bei weniger gilt nur die Schwelle auf dem ganzen Training (plus Bestätigung bei KI-Schritten);
das steht dann als „ACHTUNG“ im Log und als Hinweis im Bericht. Der Startsatz aus dem Benchmark ist dafür
zu klein, der Korpus (48 Trainingswerke, also 24 zu 24) reicht.

In einer Simulation mit 24 zu 24 Werken und reinem Zufall (±1,5 Takte Streuung je Werk, keine echte
Wirkung) nahm die frühere Regel „beste Summe gewinnt“ in etwa jeder zweiten Runde etwas an, die neue in 3 %
der Runden, mit Bestätigung in keiner. Der Preis: Kleine echte Gewinne (0,5 Takte je Werk) nimmt sie nur in
etwa jeder zweiten Runde an, mit Bestätigung in jeder vierten; ab einem Takt je Werk praktisch immer. Die
Streuung ist angenommen, nicht gemessen.

**Holdout.** Gemessen am Anfang und am Ende jedes Aufrufs (`--holdout-modus ende`, Standard). Mit
`--holdout-modus jede` auch nach jeder Annahme; das kostet mehr, und wer dabei zusieht und danach
entscheidet, macht den Holdout zum Trainingssatz.

**Was der Operator sieht:** aktuelles Rezept, Katalog, Zahlen des Zeige-Teils (je Stufe, je
Verdachtsquelle, je Fehlerart, je Kategorie), bis zu 30 Fehlerbeispiele daraus (erkannt vs. richtig) und
die bisherigen Versuche. Nie den Holdout, nie Stücke oder Zahlen aus dem Prüf-Teil. Er wird angewiesen,
Prompt-Zusätze allgemein zu formulieren (keine Stück- oder Taktnamen).

**Operator-Modell.** Standard `claude-fable-5-2` (effort high). Ist es für den Schlüssel nicht
freigeschaltet (404/403) oder lehnt es ab, übernimmt `--operator-ersatz` (Standard
`claude-opus-5-6`, effort medium); das steht im Bericht. Andere Modelle: `--operator anthropic:…`, `openai:…`,
`gemini:…` wie im Benchmark.

**Pipeline-Modelle.** Prüfung, Schiedsrichter und Korrektur starten mit `claude-sonnet-5-6`, der Operator darf
auf Haiku 5.5 oder Opus 5.6 wechseln. Als Effort stehen ihm nur `low` und `medium` offen. Opus 5.6 setzt
beim Claude-Konto die übliche Datenaufbewahrung von 30 Tagen voraus; ohne sie (Zero Data Retention) lehnt die
API das Modell ab, dann `--modelle claude-haiku-5-5,claude-sonnet-5-6` setzen.

## Kosten

Preise je 1 Mio Token (Ein/Aus): Fable 5.2 8/40 $, Opus 5.6 4/20 $, Sonnet 5.6 2/10 $, Haiku 5.5
0,10/0,50 $. Grobe Schätzung je Anfrage (inkl. Denken, eher zu hoch, mit den 5.6-Modellen noch nicht
nachgemessen):

| Schritt | Anfragen | je Anfrage |
| --- | --- | --- |
| Operator (Fable 5.2, high) | K je Runde | ≈ 0,35 $ |
| KI-Korrektur Sonnet medium | je verdächtigem Takt (bis 30 je Stück) | ≈ 0,035 $ |
| KI-Korrektur Haiku low / Opus medium | dto. | ≈ 0,001 $ / ≈ 0,07 $ |
| Schiedsrichter Sonnet | je Widerspruch | ≈ 0,01 $ |

Beispiel: 20 Trainingsstücke mit je ~15 verdächtigen Takten → eine Messung mit Sonnet-Korrektur
≈ 10 $, mit Haiku ≈ 0,30 $. `--nur-schaetzen` rechnet das mit den echten Verdachtszahlen deines
Korpus aus.

Bremsen:

- **Zwischenspeicher** (`.leggio\hillclimb\_ki-cache`): Gleiche Anfrage → gespeicherte Antwort, 0 $.
  Ändert ein Kandidat nur eine frühe Stufe, werden nur die Takte neu gefragt, deren Eingabe sich
  geändert hat. Gleichzeitige gleiche Anfragen paralleler Kandidaten werden nur einmal gestellt. Die
  Bestätigungsmessung hat einen eigenen Speicher für ihren zweiten Satz Antworten. Auch der gilt über Runden
  und Läufe hinweg: Ändert ein Kandidat nur die Auswertung (z. B. `korrektur.nurSicher`) oder startet ein
  neuer Lauf, kommen schon gestellte Anfragen von dort und werden nicht noch einmal gestellt. Das hält den
  Vergleich fair (beide Rezepte haben dieselben Antworten) und spart Geld, ein neuer `--lauf` ist damit aber
  keine unabhängige Wiederholung. Dafür den Ordner `_ki-cache` vorher löschen.
- `--frage-ab 3`: Ist eine Runde teurer geschätzt, hält der Lauf vor dem Messen an (Status „wartet
  auf Freigabe“, Exit-Code 3). Mit `--ja` weiter. Geschätzt wird die Obergrenze: jeder Kandidat auf beiden
  Teilen samt Bestätigung, obwohl die meisten schon im Zeige-Teil ausscheiden. Nutzt ein Kandidat ein Modell ohne bekannten Preis
  (z. B. über `--modelle openai:…`), kann die Runde nicht geschätzt werden und wartet immer auf `--ja`.
- `--max-kosten 10`: Obergrenze je Aufruf. Geprüft wird vor jeder Anfrage; überschritten werden kann sie
  nur um die Anfragen, die gerade laufen (höchstens `--ki-parallel`). Wird sie während einer Runde
  erreicht, wird die Runde nicht gewertet und zählt nicht fürs Plateau; ihre Kandidaten werden beim
  Fortsetzen neu gemessen. Ein unvollständiger Holdout wird nicht festgeschrieben, sondern nachgeholt.
  Reicht das Geld schon für die Start-Messung nicht (Startrezept mit KI-Schritten), bricht der Lauf mit einer
  Meldung ab und legt nichts an. Bekommt eine Runde gar keinen Vorschlag, weil Geld, Zugang oder der
  Operator fehlt, zählt sie ebenfalls nicht fürs Plateau.
- Ein Modell, das für den Schlüssel nicht freigeschaltet ist (403), stoppt nur diesen Schritt, nicht den
  Lauf; fehlgeschlagene Anfragen stehen mit Grund im Bericht unter „Hinweise“.

## Ausgaben

`.leggio\hillclimb\<lauf>\` (nicht im Repository):

- `bericht.html` / `bericht.md` – Holdout, Prüf-Teil und Training Start → jetzt, jede Runde mit Änderung,
  Δ Takte im Zeige-Teil, Entscheidung mit Zufallsrisiko, Kosten, Rezept-Diff, Wirkung der Stufen, Werte je
  Kategorie
- `bestes-rezept.json` – das aktuell beste Rezept (Start für andere Läufe: `--start <datei>`)
- `runde-NN\` – Operator-Prompt und -Antwort, Kandidaten-Rezepte, Bewertungen je Stück
- `ausgaben\<rezept-hash>\` – fertige MusicXML je Stück
- `_state.json` – Zustand; ein Lauf mit gleichem `--lauf` wird fortgesetzt (die Stückauswahl muss
  gleich bleiben, die Teilung in Zeige- und Prüf-Teil steht fest). Läufe aus der Zeit vor dem Prüf-Teil
  lassen sich nicht fortsetzen.

## Optionen

| Option | Standard | Wirkung |
| --- | --- | --- |
| `--demo` | | Selbsttest ohne Audiveris/homr/Kosten |
| `--nur-schaetzen` | | Start messen (ohne KI) und Kosten schätzen |
| `--lauf <name>` | Datum/Uhrzeit | Ordner; vorhandener Lauf wird fortgesetzt |
| `--train`, `--holdout` | `.leggio\korpus\…` | Benchmark-Ordner |
| `--max-stuecke <n>` | alle | je Teil die ersten n laut Korpus-`reihenfolge` |
| `--holdout-anteil` | 0.3 | nur beim Hash-Split ohne Korpus |
| `--operator`, `--operator-ersatz` | `claude-fable-5-2`, `claude-opus-5-6` | Operator-Modell |
| `--operator-effort` | high, Ersatz medium | |
| `--kandidaten` | 3 | parallele Operatoren/Kandidaten je Runde (1–8) |
| `--runden` | 8 | höchstens so viele Runden je Aufruf |
| `--geduld` | 3 | Abbruch nach so vielen Runden ohne Gewinn |
| `--min-gewinn` | 0,5 % der Takte | so viele Takte mehr braucht ein Kandidat im Prüf-Teil mindestens |
| `--alpha` | 0.05 | größtes erlaubtes Zufallsrisiko je Runde (gilt für den ganzen Lauf) |
| `--pruef-anteil` | 0.5 | Anteil der Trainingswerke im Prüf-Teil (gilt für den ganzen Lauf) |
| `--holdout-modus` | ende | `ende` oder `jede` (auch nach jeder Annahme) |
| `--max-kosten`, `--frage-ab`, `--ja` | 10, 3 | Kostenbremsen |
| `--modelle a,b,c` | Haiku 5.5, Sonnet 5.6, Opus 5.6 | Modelle, die der Operator für Pipeline-Schritte wählen darf |
| `--ki-parallel` | 4 | gleichzeitige KI-Anfragen |
| `--start <rezept.json>` | Werkseinstellung, keine KI | eigenes Start-Rezept |
| `--timeout` | 30 | Minuten je Audiveris-Lauf |

## Ehrlich: was gemessen ist und was nicht

- **Gemessen:** nur die Mechanik, mit der Demo und Tests (`test/hillclimb.test.mjs`,
  `test/annahme.test.mjs`): Annahme mit Prüf-Teil und Bestätigung, Holdout, Dubletten, ungültige Vorschläge,
  Kostenbremse mit Fortsetzen, Zwischenspeicher, Operator-Ersatz, Bericht.
- **Nicht gemessen:** kein Lauf mit echtem Audiveris, echtem homr oder echten Claude-Antworten. Ob
  die KI-Korrektur Takte wirklich repariert oder kaputt macht, zeigt erst der erste echte Lauf.
  Einen Audiveris-Build im Cloud-Container habe ich nicht gemacht; echte Läufe gehören auf deinen PC.
- **Bilder-Stufen brauchen erkannte Systeme und Takte.** Pixelprüfung, Schiedsrichter und KI-Korrektur
  schneiden Takte aus der Seite. Auf 40 echten Scans aus dem Korpus fand die App bei keinem Stück die
  richtige Taktzahl (bei 3 fast), auf 20 sauberen MuseScore-Drucken bei 14. Seiten nur gerade zu drehen hilft
  wenig (6 statt 3 fast richtig). Auf Scans wirken darum bisher vor allem Schalter und Konsens; der nächste
  lohnende Baustein sind Taktpositionen direkt aus Audiveris oder homr.
- **Auto-Fix nur mit Positionen der Erkennung.** Ohne `default-x` schätzt die Pixelprüfung die
  Notenspalte; an Verovio-Sätzen ergab das auf korrekten Noten 15 „eine Stufe daneben“-Befunde auf 708
  Noten. Der Auto-Fix greift darum nur bei Noten mit Positionsangabe (Audiveris liefert sie).
- **Das Zufallsrisiko gilt je Runde.** Über viele Runden kann trotzdem ein Glückstreffer durchrutschen, und
  der Prüf-Teil wird mit jeder Runde etwas verbraucht. Das letzte Wort hat darum der Holdout am Ende; der
  Bericht nennt auch dafür das Zufallsrisiko.
- **Kleine Mengen schwanken.** Erst mit Dutzenden Stücken im Holdout sind wenige Prozentpunkte
  Unterschied belastbar.
- **„Nahe 100 %“** ist das Ziel, keine Zusage: Die Referenz kann vom Druck abweichen (Editionen,
  ausgeschriebene Wiederholungen), und manches liest auch ein starkes Modell nicht sicher.
- Das beste Rezept wird noch nicht automatisch in „Noten einlesen“ übernommen; das ist ein eigener
  Schritt, sobald ein Rezept auf dem Holdout überzeugt.
