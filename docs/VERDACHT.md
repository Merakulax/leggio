# Fehlerverdacht: falsch gelesene Takte finden, ohne KI

Leggio gibt jedem Takt eine Verdachtszahl. Sie verbindet alle kostenlosen Prüfungen und sagt, welche Takte
zuerst angesehen werden sollten. In „Noten einlesen“ erscheint sie als Zeile am Takt und als Befund; die
KI-Prüfung „nur verdächtige“ nimmt diese Takte mit.

## Was hineinfließt

| Hinweis | Datei |
| --- | --- |
| Taktlänge, Lücken und Überlauf je Stimme | `src/score/rhythmcheck.js` |
| Steht dort, wo eine Note gelesen wurde, ein gedruckter Kopf? | `src/omr/geometry.js` |
| Gedruckte Köpfe, zu denen keine Note gelesen wurde | `src/omr/inkcheck.js` |
| Passt das Vorzeichen links vom Kopf zur gelesenen Tonhöhe? Ein kleines Netz erkennt es im Bild. | `src/omr/inkcheck.js`, `accnet.js` |
| Halb gelesene Haltebögen, f und fis zugleich, fast gleiche Takte, Vorschläge, Fehler im Nachbartakt | `src/omr/suspicion.js` |

`suspicion.js` gewichtet diese Merkmale mit einer logistischen Regression. Ab 0,25 gilt ein Takt als
verdächtig, ab 0,41 als dringend.

Die Pixelprüfung selbst wurde genauer: Hilfslinien liegen im Druck oft weiter auseinander als die Notenlinien
(ihr Abstand wird je Stück an den gedruckten Hilfslinien gemessen, nicht an den Köpfen),
gelesene Einsätze werden an den gedruckten Spalten ausgerichtet, 8va-Klammern zählen mit, und ein verlorener
oder doppelter Takt verschiebt nicht mehr alle folgenden (`refineAssignment`).

## Messung

Als Leser dient homr 1.0.0. Falsch ist ein Takt, wenn seine Lesung von der MusicXML des Korpus abweicht.
„Treffer“ ist der Anteil der falschen Takte, die markiert werden, „Fehlalarm“ der Anteil der richtigen.

| Stücke | Prüfung | Treffer | Fehlalarm |
| --- | --- | --- | --- |
| Holdout-Scans (8 Stücke, 583 Takte, 132 falsch) | vorher: Taktlänge | 5 % | 1,1 % |
| | vorher: Taktlänge oder Pixel | 53 % | 41,7 % |
| | **Verdacht** | **39 %** | **7,8 %** |
| | Verdacht, nur dringend | 22 % | 3,3 % |
| Trainings-Scans (32 Stücke, 2522 Takte, 441 falsch) | vorher: Taktlänge | 25 % | 3,6 % |
| | vorher: Taktlänge oder Pixel | 62 % | 36,5 % |
| | Verdacht, kreuzvalidiert nach Werk | 45 % | 10 % |
| | Verdacht, kreuzvalidiert, tiefere Schwelle | 61 % | 20 % |
| Saubere Drucke, Training (754 Takte, 159 falsch) | vorher: Taktlänge oder Pixel | 28 % | 15,6 % |
| | Verdacht | 32 % | 11,9 % |

Der Holdout wurde einmal gemessen, nachdem alles feststand. Er ist damit für diesen Teil verbraucht und darf
nicht zum Nachstellen dienen.

## Grenzen

- Mehr als die Hälfte der falschen Takte bleibt unmarkiert. Kein Verdacht heißt nicht, dass der Takt stimmt.
  Unentdeckt bleiben vor allem fehlende Haltebögen und falsch gelesene hohle Noten.
- Gemessen ist nur mit homr. Audiveris macht andere Fehler; dort sind Treffer und Schwellen ungeprüft.
- homr wurde auf OpenScore-Liedern trainiert. Ein Teil des Korpus stammt daher und ist für homr leichter als neue Noten.
- In einigen Takten weicht die Referenz selbst vom Druck ab. Sie zählen als falsch gelesen, obwohl die Lesung
  stimmt. Eine genaue Zahl gibt es nicht, aufgefallen ist es beim Durchsehen von Bildern.
- Das Vorzeichen-Netz wurde auf denselben Trainingsstücken trainiert, die kreuzvalidierten Werte sind dadurch
  etwas zu gut. Für die Holdout-Zeilen gilt das nicht.
- Das Netz hat auch mit den Joplin-/Mozart-Scans gelernt (CC BY-NC-SA, nur lokal). Im Repo liegen nur die
  Gewichte, keine Bilder. Vor einer kommerziellen Weitergabe sollte es ohne diese Stücke neu trainiert werden.
- „Saubere Drucke“ sind Trainingsstücke, kein unabhängiger Test.

## Selbst messen und einstellen

Braucht den Korpus (`npm run korpus`) unter `.leggio/korpus` und homr (siehe [BENCHMARK.md](BENCHMARK.md)).

```
npm run verdacht                               messen (Trainings-Scans)
npm run verdacht -- --variante original-druck  saubere Drucke
npm run verdacht -- --einstellen               Gewichte neu bestimmen, für WEIGHTS in suspicion.js

npm run verdacht -- --vorzeichen .leggio/vorzeichen
npm run verdacht -- --vorzeichen .leggio/vorzeichen --variante original-druck
python tools/vorzeichen-train.py .leggio/vorzeichen     Netz neu trainieren, schreibt accnet.js
```

Nach einem neuen Netz müssen auch die Gewichte neu bestimmt werden. Die homr-Lesungen bleiben in
`.leggio/verdacht/` liegen, ein zweiter Lauf dauert unter einer Minute. `npm run benchmark` führt den Verdacht
als eigene Prüfung in Teil C.
