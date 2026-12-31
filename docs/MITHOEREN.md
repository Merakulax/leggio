# Mithören beim Üben: nicht mehr wild springen

Wer ein Stück neu lernt, stockt, spielt falsch und setzt neu an. Die Verfolgung soll dabei an Ort und Stelle
bleiben, echten Neuansätzen aber folgen.

## Bedienung (im Pult, auch am Tablet)

„Spielen“ und „Üben“ im Pult schalten die Stufe um. „Schneller mitspringen“ steht unter „Mikrofon“; „Üben“ merkt sich, ob
es zuletzt `ueben` oder `frei` war (`settings.practiceMode`).

| Stufe | im Code | Verhalten |
|---|---|---|
| Spielen | `hier` | springt nur auf der sichtbaren Seite oder höchstens 4 Takte weit; weiter weg fragt Leggio „Weiter bei Takt …?“ |
| **Üben** (Standard) | `ueben` | springt überallhin, aber je weiter weg, desto klarer muss die neue Stelle sein |
| Schneller mitspringen | `frei` | findet am schnellsten, springt öfter falsch |

**Nur hier üben** (Taste B, dann ersten und letzten Takt antippen, oder Zahlen eintragen): Die Verfolgung bleibt darin, am Ende wird nicht weitergeblättert, das
Vorspielen wiederholt den Bereich. „Hier bin ich“ außerhalb hebt ihn auf, ebenso „Spielen“ und ein neues Stück.
Die Karte unter „Mikrofon“ zeigt auf dem Laptop live, wo Leggio die Stelle vermutet.

Einstellung: `settings.followMode`, Bereich `S.range` (notierte Takte), Nachfrage `S.ask`. Oberfläche:
`src/view/followpanel.js`, bekommt seine Elemente übergeben.

## Verfahren (`src/follow/follower.js`)

Jeder gehörte Ton schreibt eine Wahrscheinlichkeitsverteilung über alle Stellen fort (Bayes-Filter, Summe über alle
Wege). Wohin ein Neuansatz geht, steht als Mischung drin: meist wenige Takte zurück an einen Taktanfang, manchmal auf die
sichtbare Seite, sehr selten irgendwohin. Die gemeldete Stelle zieht erst um, wenn die Umgebung des Ziels (±2 Takte)
deutlich wahrscheinlicher ist als der Rest; für weite Ziele zusätzlich zwei Töne lang.

`setView(von, bis, vonHand)` sagt dem Follower, was zu sehen ist: Man spielt, was man sieht. Selbst umblättern ist deshalb
ein starker Hinweis. Ist ein Tablet verbunden, zählt dessen Seite.

## Eine Hand, eine Stimme (`src/follow/hands.js`)

Wer nur die linke Hand übt, spielt aus Sicht des ganzen Stücks lauter Akkorde mit fehlenden Tönen. Deshalb hören mehrere
`ScoreFollower` zugleich mit: einer kennt alle Noten, je einer nur eine Hand, nur eine Stimme oder alles ohne die erste Stimme
(`choices`, zusammen höchstens 8). Gemeldet wird, wer die letzten rund 14 Töne am besten erklärt. Ein anderer übernimmt
erst mit deutlichem Vorsprung, das dauert meist einige Anschläge. Einstellen muss man nichts. „Spielen“ fragt auch dann vor
weiten Sprüngen, wenn dabei eine andere Hand übernimmt, und das Mitzählen der schweren Stellen erwartet nur die Hand, die spielt.
Welche Hand Leggio gerade hört, zeigt die Fehlersuche (Taste D) unter „Verfolgung“.

Mehr als einen Takt daneben, % der Zeit (einmal geprüft an 10 zurückgehaltenen Stücken, je 4 min mit MIDI und mit Mikrofon,
mittleres Können, eingestellt an anderen Stücken; bei wenigen Stücken schwankt die einzelne Zahl stark):

| gespielt wird | nur das ganze Stück | mit Handerkennung |
|---|---|---|
| beide Hände | 6,7 | 6,3 |
| nur rechts | 13,9 | **9,8** |
| nur links | 72,7 | **15,3** |
| nur die erste Stimme | 44,5 | **10,8** |
| alles ohne die erste Stimme | 17,3 | **4,9** |
| abwechselnd | 19,1 | **8,3** |

Mit beiden Händen bleibt es, wie es war. Die schweren Stellen werden gleich gut gefunden wie vorher (Trainingsstücke, je ±1 Takt
67 und 68 %, fehlerlos gespielt 0 gemeldete Stellen). Gerechnet wird rund dreimal so viel, für vier Minuten Spiel etwa eine
halbe Sekunde.

    npm run kernprobe        # misst rechts, links, einzelne Stimmen und Wechsel bei jedem Lauf mit

## Vorschläge und Triller

Kleine Noten stehen nicht im Ablauf. Der Follower merkt sich ihre Töne je Stelle (`smallTones`): Vorschläge an der Stelle davor
und an ihrer Hauptnote, Triller, Doppelschläge und Pralltriller an allen Stellen, über die ihre Note klingt, samt dem Ton
darunter für den Nachschlag. Sie kosten fast nichts und rücken nicht weiter. Kommt derselbe Ton auch als Nächstes, geht es erst
weiter, wenn es dafür Zeit ist (`smallShare`). Ohne das sprang die Stelle in Mozarts „Alla turca“ je Durchlauf 54-mal zurück.

Türkischer Marsch und fünf weitere Klavierstücke mit Verzierungen, dazu zwei Nummern aus dem Weihnachtsoratorium mit Orchester,
simuliert, je zwei Durchläufe. An diesen Stücken wurde auch entwickelt, echtes Spiel ist nicht gemessen:

| Rücksprünge / Töne im falschen Takt | Klavier vorher | Klavier jetzt | Orchester vorher | Orchester jetzt |
|---|---|---|---|---|
| fehlerfrei | 204 / 4,3 % | 0 / 0,0 % | 245 / 5,8 % | 2 / 0,0 % |
| langsam (65 %) | 291 / 7,4 % | 3 / 0,0 % | 412 / 10,4 % | 7 / 0,0 % |
| falsche, fehlende, zusätzliche Töne (je 5 %) | 213 / 5,0 % | 23 / 1,0 % | 321 / 6,7 % | 17 / 0,3 % |
| schwankender Rhythmus | 311 / 6,3 % | 60 / 0,4 % | 476 / 13,3 % | 69 / 0,7 % |
| wie übers Mikrofon gehört | 199 / 3,4 % | 75 / 1,2 % | 150 / 1,2 % | 42 / 0,2 % |
| Verzierungen weggelassen | 6 / 0,3 % | 8 / 0,3 % | 3 / 0,1 % | 3 / 0,1 % |

Beim **Vorspielen** rät niemand: Der Simulator sagt, welcher Anschlag klingt (`playAt`). Der Probelauf hört weiter zu wie bei
einem Menschen.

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
| Schneller mitspringen | 1,2 | 0,2 | 1,0 s | 1,7 s |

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

Dieselben Fehler macht der Probelauf in der App („Falscher Rhythmus“, „Pausen zum Notenlesen“). Er spielt immer in der Reihenfolge
der Noten weiter; Neuansätze gibt es nur im Messstand.

## Metronom (`src/input/metronome.js`)

Ein gewöhnlicher Klick kommt am Mikrofon als Töne an, die keiner gespielt hat: 16 Klicks von 1100/1600 Hz mit etwas Raumhall ergaben
rund 95 gemeldete Töne, Holz- und Rauschklicks ebenso viele Fehler. Darum gibt es zwei Sorten Klang:

- **Frei gewählt** (Holz, Pendel, Trommel, Piepton, Becken), solange kein Mikrofon zuhört, auch beim E-Piano über MIDI.
- **Becken**, sobald hier oder am anderen Gerät ein Mikrofon zuhört (`micOpen` in `src/app.js`): kurzes Rauschen über 6 kHz, unter
  5 kHz mindestens 100 dB leiser. Der höchste Klavierton liegt bei 4186 Hz. Der Wechsel gilt ab dem nächsten Schlag.

Dazu nimmt ein Tiefpass bei 5 kHz (rund 12 ms lang) den Klick aus dem Mikrofonsignal, solange ein Metronom läuft.

Präzision / Trefferquote der Tonerkennung, künstlicher Klavierklang, Klick halb so laut wie die lauteste Stelle, mit Raumhall:

| | ohne Metronom | Holz | Holz und Filter | Becken und Filter |
|---|---|---|---|---|
| Melodie und Akkorde | 91 / 73 % | 37 / 75 % | 39 / 75 % | 86 / 78 % |
| Dreiklänge | 90 / 98 % | 41 / 94 % | 40 / 94 % | 87 / 98 % |
| schnelle Tonleiter | 98 / 98 % | 64 / 90 % | 62 / 85 % | 98 / 98 % |
| verrauschter Raum | 79 / 75 % | 46 / 75 % | 46 / 75 % | 78 / 78 % |

Mit dem Klick viermal so laut fällt die Präzision auf 79, 85, 98 und 65 %. Die Szenen sind kurz (rund 40 bis 100 Töne), ein Ton mehr
oder weniger macht 1 bis 3 Punkte. Nicht messbar ohne echtes Gerät: wie sehr ein kleiner Lautsprecher den Klick verzerrt. Dann läge
doch etwas unter 5 kHz.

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

## Schwere Stellen (`src/follow/practice.js`, `src/ui/hardplaces.js`)

Solange zugehört wird, zählt Leggio je notiertem Takt mit, was hakt: **neu angesetzt** (mittendrin abgebrochen und weiter
vorn wieder angefangen), **gezögert** (vor einem Anschlag mindestens 0,8 s und anderthalb Schläge länger als im eigenen Tempo,
aber keine 20 s) und, nur per MIDI, **falsch gegriffen**. Übers Mikrofon sind falsche Töne von Hörfehlern nicht zu
unterscheiden. Ein Neuansatz gilt erst, wenn es an der neuen Stelle drei Anschläge weitergeht, sonst hat nur die Verfolgung
gezuckt. „Hier bin ich“, Stopp und das Ende des Übebereichs zählen nicht. Wer immer wieder dieselben Takte übt, ohne einen
Übebereich zu setzen, sagt damit auch, wo es hakt: Das zählt als neu angesetzt.

Höchstens fünf Stellen erscheinen unter **Üben → Schwere Stellen** (wo dafür kein Platz ist, etwa hochkant am Tablet, unter „Nur hier üben“) und mit einer
Wellenlinie im Blatt. Eine Stelle wird es ab etwa dreimal Hängenbleiben, wenn es dort öfter hakt als sonst im Stück. Antippen
setzt den Übebereich auf die Stelle mit einem Takt davor und danach. Nach drei Durchgängen hintereinander ohne Stocken fragt
Leggio nach der nächsten; dreimal glatt durch heißt auch, dass die Stelle aus der Liste fällt.

Gemerkt werden je Takt die letzten 12 Male als Ziffern (`doc.practice` bei den Eintragungen des Stücks, also auch am Tablet
und in der Sicherung), alle 15 s und beim Stoppen. Gezählt wird auf dem Gerät, das zuhört. Der Simulator zählt nur zum
Ausprobieren. Ändert sich die Taktzahl durch neues Einlesen, beginnt die Zählung von vorn.

    node tools/eval-schwer.mjs --korpus <ordner> [--split holdout]

Der simulierte Spieler macht in einem Zehntel der Takte viermal so viele Fehler wie sonst. Gefragt ist, ob Leggio diese Takte
nennt. Eingestellt an Trainingsstücken, einmal geprüft an 10 zurückgehaltenen (je 15 min, drei Könnensstufen):

| | MIDI | Mikrofon (gut und schlecht) |
|---|---|---|
| gemeldete Stellen je Sitzung | 2,4 | 1,5 |
| davon höchstens einen Takt neben einem schweren (gewürfelt wären es rund 29 %) | 79 % | 65 % |
| gefundene schwere Takte | 52 % | 27 % |
| fehlerlos gespielt: gemeldete Stellen je Sitzung | 0 | 0,07 |

Spielfehler lassen sich also von Hörfehlern trennen. Was falsch gemeldet wird, sind meist Takte, in denen der Spieler wirklich
mehrmals hängen geblieben ist (96 %), nur nicht die absichtlich schweren. Übers Mikrofon liegt die Verfolgung beim
Neuansatz oft kurz daneben, das kostet Treffer. Mit echtem Flügelklang durch den Detektor (`--quellen klang --toene`, Töne aus
`tools/fluegeltoene.mjs`, Trainingsstücke) ist es ähnlich: 60 %. In 87 Stücken mit echten Einspielungen, je vier Pianisten
nacheinander (`--aufnahmen`, ASAP-Datensatz, CC BY-NC-SA, nicht im Repo), meldet Leggio 0,97 Stellen je Stück, obwohl niemand
übt: freies Tempo und Triller sehen wie Zögern und Fehlgriffe aus.

## Fallende Tasten (`src/game/falling.js`, `src/ui/falling.js`)

Das Spiel verfolgt keine Stelle, es kennt den nächsten Griff und fragt nur: Kam er? Übers Mikrofon überhört die Erkennung
in Akkorden einzelne Töne und meldet Anschläge verspätet. Deshalb gilt dort (`EAR`):

- Die Hälfte der Töne eines Griffs reicht. Fehlt einer und klang gleichzeitig eine Taste höchstens zwei Halbtöne daneben, war es
  ein anderer Griff (C-Dur statt c-Moll), und Leggio wartet weiter.
- Die Bahn hält nicht an jeder Note, bis die Meldung da ist (110 bis 230 ms), sonst ruckt sie. Eine Note darf kurz über die Tasten
  hinauslaufen (`GLIDE`); bleibt sie aus, bremst die Bahn und gleitet zu ihr zurück. Kommt der Ton, zählt der Anschlag, nicht die Meldung.
- „Geht mit dir mit“ zieht das Tempo mit jedem Griff ein Stück zu dem, wie schnell gespielt wird (`FOLLOW`).
- Wird ein Griff überhört und weitergespielt, geht die Bahn mit, sobald zwei Griffe hintereinander passen (weiter weg: drei).
- Im Tempo: Liegen die letzten Treffer alle gleich weit daneben, gilt das als Verzögerung des Mikrofons und wird abgezogen (`SHIFT`).
- Entschieden wird im nächsten Bild, weil alle Töne eines Anschlags auf einmal gemeldet werden.
- Falsche Tasten werden nur gezeigt, nie gezählt. Per MIDI und am Bildschirm zählen sie; dort muss der ganze Griff kommen.
- Bei eingefügten Liedern gilt jede Lage des Akkords. Vorschläge und Verzierungen werden nicht verlangt und sind nie falsch.

Gemessen mit `node tools/eval-fallend.mjs --griffe 10` an Stücken, mit denen nicht abgestimmt wurde (280 richtige, 716 falsche
Griffe). „ohne“ ist ohne die Regel mit der Nachbartaste, „streng“ verlangt zusätzlich immer zwei Töne:

| % der Griffe, nach einem Anschlag | ohne | **jetzt** | streng |
|---|---|---|---|
| richtig, geht weiter: Einzelnoten / zwei Hände / Lied | 96 / 100 / 93 | **96 / 96 / 95** | 90 / 93 / 92 |
| falsch, geht trotzdem weiter: Einzelnoten / zwei Hände / Lied | 10 / 31 / 38 | **9 / 23 / 24** | 4 / 10 / 16 |
| … ein Ton im Griff einen Halbton daneben | 73 | **30** | 22 |
| … Dur statt Moll | 63 | **20** | 13 |
| … nur eine von zwei Händen | 68 | **68** | 36 |

Wie ruhig die Bahn dabei läuft, misst `node tools/eval-fallend-lauf.mjs` an einem gedachten Spieler mit leicht ungleichem Takt und
den gemessenen Verzögerungen. „ruckt“: Anteil der Bilder, in denen sie nicht halb bis doppelt so schnell läuft wie das Spiel;
„daneben“: Abstand zur gespielten Stelle, Mitte. „vorher“ hielt sie an jeder Note und sprang dann nach:

| | vorher: ruckt, daneben | **jetzt** |
|---|---|---|
| Mikrofon, im eingestellten Tempo | 12 %, 196 ms | **0 %, 27 ms** |
| Mikrofon, ein Drittel langsamer | 30 %, 99 ms | **0 %, 28 ms** |
| Mikrofon, ein Drittel schneller | 19 %, 283 ms | **1 %, 27 ms** |
| E-Piano, ein Drittel langsamer | 31 %, 100 ms | **0 %, 23 ms** |
| Mikrofon überhört jeden 25. Griff, es wird weitergespielt | bleibt hängen | **11 %, 32 ms** |

„Streng“ ist nicht gewählt: Ein richtiger Griff, der nicht zählt, stört beim Spielen mehr als ein falscher, der durchgeht.
Der Klang ist aus Einzeltönen addiert, ohne Raum und Laptop-Mikrofon. Am echten Klavier ist nichts davon geprüft.

## Grenzen

- **Alles simuliert.** Auch mit echtem Klang: Einzeltöne sind addiert, ohne Pedal, leise heißt nur leiser. Das Fehlerbild ist ausgedacht, echtes Üben kann anders aussehen. Echte Aufnahmen entscheiden.
- Bleibt die Nachfrage unbeantwortet, steht „Spielen“ öfter falsch: gemessen auf Trainingsstücken 10,0 statt 7,2 % der Zeit
  mehr als einen Takt daneben.
- Anfänger per MIDI: auf den Trainingsstücken wurden nahe Neuansätze öfter gar nicht gefunden (13,6 statt 6,4 %, 44 Fälle);
  auf den zurückgehaltenen war es umgekehrt (1,1 statt 7,8 %).
- Weite Sprünge fanden sich bei fremdem Fehlerbild seltener (41,5 statt 35,0 % verpasst, rund 40 Fälle).
- Eine Hand allein: Beim Wechsel der Hände stimmt die Stelle ein paar Anschläge lang nicht. Eine linke Hand, die sich oft
  gleicht (Walzer, Alberti-Bass), verrät ihre Stelle schlecht. Hände, die sich im Druck eine Zeile teilen, trennt Leggio nicht.
- Gleich klingende Stellen bleiben ununterscheidbar, bis die Musik abweicht.
- Schwere Stellen sind nie an echtem Üben geprüft. Stark freies Spiel kann Takte melden, die gar nicht haken.
- In der Zeilen-Ansicht kennt der Follower die sichtbaren Takte nicht; dann springen „Spielen“ und „Üben“ gleich.
