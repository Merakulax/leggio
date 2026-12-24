# Takterkennung: Aufbau, Messung, Einstellung

`src/omr/staffdetect.js` findet in einem Seitenbild Notenzeilen, Systeme und Takte. Darauf bauen das
Einlesen (Overlay, Pixelprüfung, Ausschnitte für die KI) und das Blättern in der Spielansicht auf.

## Aufbau

1. **Linienabstand** der Seite aus den schwarz-weißen Läufen in Spalten.
2. **Notenzeilen verfolgen:** In schmalen Streifen wird bewertet, wie gut fünf Linien im richtigen
   Abstand passen. Der beste Weg von links nach rechts ist eine Zeile. Sie darf schief oder gewellt sein.
3. **Systeme:** Nachbarzeilen gehören zusammen, wenn sie links ein Strich verbindet oder mehrere
   Taktstriche durch den Zwischenraum laufen.
4. **Taktstriche:** Jede fast durchgehend schwarze Senkrechte ist ein Kandidat und bekommt Punkte.
   Köpfe daneben und Überstand über die Zeile geben Abzug, ein Durchlaufen zwischen den Zeilen Zuschlag.
5. **Takte:** Ein schmaler Kasten vor einem Wiederholungsbeginn wird als `header` markiert. Ob er zählt,
   entscheidet `assignMeasures` anhand der Taktzahl der Partitur.

`layoutNotes` rechnet jede Note mit der Linienhöhe an ihrer eigenen Stelle (`staffAt`, `staffDrift`).

## Messen und einstellen

Braucht den Eval-Korpus unter `.leggio/korpus` (oder `--korpus <ordner>`). Keine KI-Aufrufe.

```
npm run takterkennung                                          Trainings-Scans
npm run takterkennung -- --variante druck                      saubere Drucke
npm run takterkennung -- --variante original --optimieren      Schwellen suchen, mit Kreuzvalidierung
npm run takterkennung -- --teil holdout                        nur zur Schlussprüfung
```

Das Holdout wird nie zum Einstellen benutzt; `--optimieren` lehnt es ab.

## Stand 24.12.2026

| Messung | vorher | jetzt |
| --- | --- | --- |
| Trainings-Scans (32): Taktzahl exakt | 0 | 29 |
| Holdout-Scans (8): Taktzahl exakt | 0 | 7 |
| Saubere Drucke, Training (55): Taktzahl exakt | 19 | 39 |
| Trainings-Scans, richtige Partitur aufgelegt: von der Pixelprüfung bestätigte Notenköpfe | 25 % | 92 % |

Seit dem Fehlerverdacht ([VERDACHT.md](VERDACHT.md)) liegt der letzte Wert höher, weil die Pixelprüfung selbst genauer misst.

„Vorher“ ist die alte Erkennung mit lesbar gerenderten Fax-Scans, also ohne den Fehler der weißen Seiten.
Das Holdout wurde erst nach dem Einstellen gemessen. Danach kam noch eine Korrektur für gewölbte Seiten dazu,
ausgelöst von einem künstlichen Test, nicht vom Holdout; die Endfassung wurde dort noch einmal gemessen. Die Schwellen wurden auf allen
Trainings-Scans entwickelt, auch der Aufbau; die Kreuzvalidierung prüft deshalb nur die Schwellen.

**Vergleich mit homr 1.0.0** (Trainings-Scans): Die Taktstriche aus homrs Bilderkennung allein ergeben bei 8 von
32 Stücken die richtige Taktzahl. Mit voller Notenlesung liegt homr etwa gleichauf (Stichprobe: je Stück
Seite 2), braucht aber rund 30 s statt 0,1 s je Seite und eine Python-Installation. Audiveris wurde nicht verglichen.

## Bekannte Grenzen

- Sehr lückenhafte Notenlinien: Ein System kann zu kurz geraten, dann fehlen Takte am Rand.
- In dichten, computergesetzten Seiten mit Hälsen durch beide Zeilen fehlen vereinzelt Taktstriche.
- Der Korpus enthält fast nur Klaviersysteme (Joplin, Klavierparts von Liedern). Andere Besetzungen und
  handschriftliche Noten sind nicht gemessen.
