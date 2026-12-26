# Mithören beim Üben: nicht mehr wild springen

Wer ein Stück neu lernt, stockt, spielt falsch und setzt neu an. Die Verfolgung soll dabei an Ort und Stelle
bleiben, echten Neuansätzen aber folgen.

## Bedienung (im Pult, auch am Tablet)

„Spielen“ und „Üben“ im Pult schalten die Stufe um. „Spring mit“ steht unter „Zuhören einstellen“; „Üben“ merkt sich, ob
es zuletzt `ueben` oder `frei` war (`settings.practiceMode`).

| Stufe | im Code | Verhalten |
|---|---|---|
| Spielen | `hier` | springt nur auf der sichtbaren Seite oder höchstens 4 Takte weit; weiter weg fragt Leggio „Weiter bei Takt …?“ |
| **Üben** (Standard) | `ueben` | springt überallhin, aber je weiter weg, desto klarer muss die neue Stelle sein |
| Spring mit | `frei` | findet am schnellsten, springt öfter falsch |

**Nur hier üben** (Taste B, dann ersten und letzten Takt antippen, oder Zahlen eintragen): Die Verfolgung bleibt darin, am Ende wird nicht weitergeblättert, der Simulator
wiederholt den Bereich. „Hier bin ich“ außerhalb hebt ihn auf, ebenso „Spielen“ und ein neues Stück.
Die Karte zeigt auf dem Laptop live, wo Leggio die Stelle vermutet.

Einstellung: `settings.followMode`, Bereich `S.range` (notierte Takte), Nachfrage `S.ask`. Oberfläche:
`src/view/followpanel.js`, bekommt seine Elemente übergeben.

## Verfahren (`src/follow/follower.js`)

Jeder gehörte Ton schreibt eine Wahrscheinlichkeitsverteilung über alle Stellen fort (Bayes-Filter, Summe über alle
Wege). Wohin ein Neuansatz geht, steht als Mischung drin: meist wenige Takte zurück an einen Taktanfang, manchmal auf die
sichtbare Seite, sehr selten irgendwohin. Die gemeldete Stelle zieht erst um, wenn die Umgebung des Ziels (±2 Takte)
deutlich wahrscheinlicher ist als der Rest; für weite Ziele zusätzlich zwei Töne lang.

`setView(von, bis, vonHand)` sagt dem Follower, was zu sehen ist: Man spielt, was man sieht. Selbst umblättern ist deshalb
ein starker Hinweis. Ist ein Tablet verbunden, zählt dessen Seite.

## Messung

    node tools/eval-uebung.mjs [--korpus <ordner> --split train|holdout] [--opts '{"ask":true}'] [--profile fremdling]

`tools/uebung.mjs` simuliert Üben: falsche und fehlende Töne, Stocken, Korrigieren, Neuansätze, Schleifen, eine Hand
allein, Geklimper, dazu drei Eingänge (MIDI, Audio, schlechtes Mikrofon im Zimmer). Drei Verfahren wurden auf 37
Trainingsstücken eingestellt und auf 10 zurückgehaltenen verglichen (je 1075 min; „fremdes Fehlerbild“ 358 min):

| zurückgehaltene Stücke | bisher | Verteilung (eingebaut) | Beweispflicht | Vorwissen |
|---|---|---|---|---|
| falsch gesprungen je 10 min | 1,4 | **0,5** | 0,6 | 0,9 |
| falsch geblättert je 10 min | 0,4 | 0,2 | **0,1** | **0,1** |
| mehr als 1 Takt daneben, % der Zeit | 11,5 | 8,7 | **8,1** | 9,0 |
| naher Neuansatz gefunden nach (Median) | 2,2 s | 1,4 s | **1,2 s** | 1,5 s |
| Gesamtnote „Ärger“ (kleiner ist besser) | 9,5 | 6,4 | **6,0** | 6,6 |
| fremdes Fehlerbild: falsch gesprungen | 1,5 | **0,3** | 0,5 | 0,9 |
| fremdes Fehlerbild: Ärger | 17,4 | **13,1** | 14,0 | 14,2 |

Verteilung und Beweispflicht liegen fast gleichauf. Eingebaut ist die Verteilung: am wenigsten falsche Sprünge, am besten
bei unbekanntem Fehlerbild, und sie lässt sich anzeigen.

| Stufe (zurückgehaltene Stücke) | falsch gesprungen | falsch geblättert | naher Neuansatz | weiter Sprung |
|---|---|---|---|---|
| Spielen (Nachfrage nach 1,5 s bejaht) | 0,4 | 0,2 | 1,3 s | 2,4 s |
| Üben | 0,5 | 0,2 | 1,4 s | 2,1 s |
| Spring mit | 1,2 | 0,2 | 1,0 s | 1,7 s |

## Rhythmusfehler und lange Pausen

    node tools/eval-uebung.mjs --korpus <ordner> --profile anfang+pausen,mittel+pausen,sicher+pausen

Die Stelle bleibt nach jeder Stille gemerkt, ohne Zeitgrenze. Der Zustand heißt dann `waiting` („wartet …“); `lost`
(„verloren“) gibt es nur noch, wenn die gehörten Töne nirgends passen. Früher galt die Stelle nach 10 s Stille als verloren,
ohne dass sie vergessen war.

Zusätze zu jedem Profil (`ZUSATZ` in `tools/uebung.mjs`): `+rhythmus` (35 % der Anschläge zu früh oder spät, ebenso viele zu
kurz oder lang), `+rhythmusstark` (80 %), `+pausen` (6 bis 60 s Noten lesen, danach meist an Ort und Stelle weiter, sonst bis
zu zwei Takte davor), `+atem` (dieselbe Regel mit 0,3 s, zum Vergleich), `+geraeusche` (das Mikrofon erfindet in der Pause
Töne). 37 Trainingsstücke, 2 Startwerte, je Sitzung 8 min:

| | falsch gesprungen je 10 min | Ärger | nach der Pause binnen 16 Tönen mehr als 2 Takte daneben |
|---|---|---|---|
| ohne Zusatz | 0,5 | 6,8 | |
| `+rhythmus` / `+rhythmusstark` | 0,5 / 0,5 | 6,9 / 6,8 | |
| `+atem` (0,3 s) | 0,5 | 6,7 | 5,6 % |
| `+pausen` (6 bis 60 s) | 0,3 | 6,0 | 4,7 % |
| `+pausen+geraeusche` | 0,4 | 6,4 | 5,4 % |

Lange zu warten schadet also nicht mehr als kurz zu atmen. (Je 10 min sind es mit Pausen weniger Sprünge, weil in der Zeit
weniger gespielt wird.) Am empfindlichsten ist das schlechte Mikrofon bei Anfängern mit Geräuschen in der Pause: 12,1 %.
Ohne die leichte Bevorzugung eines Neuansatzes nach einer Pause (`pauseBoost`) wurde nichts besser, auch nicht, wenn sie nur
in der Nähe gilt oder der erste Ton nach der Pause weniger zählt. Die Verfolgung selbst ist deshalb unverändert.

Dieselben Fehler macht der Simulator der App („Rhythmusfehler“, „Pausen zum Notenlesen“). Er spielt immer in der Reihenfolge
der Noten weiter; Neuansätze gibt es nur im Messstand.

## Mit echtem Klavierklang

    node tools/eval-klang.mjs --toene <datei.json> --korpus <ordner> [--detektor <datei.js>]

Hier wird das simulierte Üben aus aufgenommenen Einzeltönen (C2–C7, ein Klavier, drei Aufnahmen) zusammengesetzt und läuft
durch den Detektor. `eval-uebung.mjs` erfindet Hörfehler und merkt deshalb nichts von Änderungen am Detektor.

Der Leisefilter (`_dropQuiet` in `src/input/detector.js`) lässt Töne weg, die mehr als 45 dB unter der zuletzt gespielten
Lautstärke liegen; der Bezug sinkt um 1 dB/s, der Regler „Empfindlichkeit“ verschiebt die 45 auf 35 bis 55. Gewählt an
Demo-Stücken, geprüft an den zurückgehaltenen Stücken (4 Durchläufe, 358 min):

| | ohne | mit Leisefilter |
|---|---|---|
| falsche Töne | 50509 | **43599** |
| gehörte Töne / davon leise gespielte | 61,5 / 56,7 % | 61,5 / 56,7 % |
| falsch gesprungen je 10 min | 1,2 | **0,8** |
| falsch geblättert je 10 min | 0,4 | 0,4 |
| mehr als 1 Takt daneben, % der Zeit | 13,7 | **12,4** |
| Ärger | 10,6 | **9,5** |

In den rohen Aufnahmen (196 Töne) bleiben 1474 statt 2505 falsche Töne, alle 192 richtig gehörten bleiben erhalten.

## Grenzen

- **Alles simuliert.** Auch mit echtem Klang: Einzeltöne sind addiert, ohne Pedal, leise heißt nur leiser. Das Fehlerbild ist ausgedacht, echtes Üben kann anders aussehen. Echte Aufnahmen entscheiden.
- Bleibt die Nachfrage unbeantwortet, steht „Spielen“ öfter falsch: gemessen auf Trainingsstücken 10,0 statt 7,2 % der Zeit
  mehr als einen Takt daneben.
- Anfänger per MIDI: auf den Trainingsstücken wurden nahe Neuansätze öfter gar nicht gefunden (13,6 statt 6,4 %, 44 Fälle);
  auf den zurückgehaltenen war es umgekehrt (1,1 statt 7,8 %).
- Weite Sprünge fanden sich bei fremdem Fehlerbild seltener (41,5 statt 35,0 % verpasst, rund 40 Fälle).
- Gleich klingende Stellen bleiben ununterscheidbar, bis die Musik abweicht.
- In der Zeilen-Ansicht kennt der Follower die sichtbaren Takte nicht; dann springen „Spielen“ und „Üben“ gleich.
