# Recherche: Gibt es das schon als Open Source?

Stand 16.12.2026. Metadaten (Lizenz, Stars, letzte Aktivität) stammen aus der GitHub-Such-API. Was nur
aus Beschreibungen abgeleitet ist, steht als *abgeleitet* dabei. Nichts davon wurde geklont oder ausgeführt.

## Kurzfazit

**Ein Open-Source-Projekt, das Mithören, Blättern, PDF und Fingersätze zusammen abdeckt, habe ich nicht
gefunden.** Am nächsten dran ist `matchmaker-demo` (Web-App + Python-Backend der JKU Linz). Gebaut habe
ich trotzdem neu, als reine Browser-App, aus vier Gründen:

1. matchmaker-demo läuft per Docker mit Python-Backend. Unter Windows ist das der holprigste Weg
   (Docker, PyAudio, Fluidsynth, Visual-C++-Build-Tools).
2. Der PDF-Pfad gilt dort laut README als experimentell, Annotationen gibt es nicht (*abgeleitet*).
3. Eine reine Browser-App läuft später ohne Umbau auch auf iPad und Android-Tablet.
4. Das Score Following ließ sich in JavaScript gut genug bauen (siehe Messwerte im README). Matchmaker
   bleibt die Rückfalloption: Es könnte über einen kleinen WebSocket-Server als zweiter Follower
   angedockt werden, denn der Follower kennt nur NoteEvents.

## Vergleich der Kandidaten

| Projekt | Sprache | Lizenz | Letzte Aktivität | Stars | Was es kann | Passung |
|---|---|---|---|---|---|---|
| [pymatchmaker/matchmaker](https://github.com/pymatchmaker/matchmaker) (früher CPJKU) | Python | Apache-2.0 | 12/2026 | 96 | Echtzeit-Score-Following, Audio und MIDI, mehrere Algorithmen | Beste Engine, aber Python. Als optionales Backend interessant. |
| [pymatchmaker/matchmaker-demo](https://github.com/pymatchmaker/matchmaker-demo) | TypeScript + Python | Apache-2.0 | 05/2026 | 14 | Web-App: Browser-Audio oder MIDI, MusicXML/MEI/PDF, Takt-Markierung | Nächster Fork-Kandidat. Docker, Prototyp, kein Blättern mit Vorlauf, keine Fingersätze (*abgeleitet*). |
| [CPJKU/accompanion](https://github.com/CPJKU/accompanion) | Python | Apache-2.0 | 12/2026 | 32 | Begleitautomat, folgt Pianist:in | Referenz für Tempo-Schätzung. |
| [CPJKU/partitura](https://github.com/CPJKU/partitura) | Python | Apache-2.0 | 12/2026 | 386 | MusicXML/MIDI laden, Notenmodell | Baustein nur für einen Python-Weg. |
| [CPJKU/cyolo_score_following](https://github.com/CPJKU/cyolo_score_following) | Python | MIT | 11/2021 | 19 | Neuronales Following direkt auf Notenbildern (Paper-Code zu Henkel et al.) | Forschung, veraltet. |
| [groupmm/synctoolbox](https://github.com/groupmm/synctoolbox) | Python | unklar | 05/2026 | 148 | Offline-Audio-Synchronisation (DTW) | Nur offline. |
| [DF417/Headliner](https://github.com/DF417/Headliner) | JavaScript | keine | 12/2026 | 1 | PDF blättern per Pfeiltaste oder Kopfgeste | Kein Mithören, keine Lizenz. |
| kleine Hobbyprojekte (`jacbz/MidiPageTurner`, `ofrebourg/piano-page-turner`, `M1ku666/pdf-score`, `Jimmy-xuzimo/PianoScoreFollower`) | diverse | teils keine | 2021–2026 | 0–1 | meist Blättern per MIDI-Pedal | Höchstens Ideen. |

Notenerkennung (für PDF → MusicXML, späterer Schritt): Audiveris (Java, AGPL-3.0, sehr aktiv) und homr
(Python, AGPL-3.0, aktiv). AGPL ist bei rein lokaler Nutzung unkritisch (*keine Rechtsberatung*).

## Verwendete Browser-Bausteine

| Baustein | Lizenz | Verwendung hier |
|---|---|---|
| [pdf.js](https://github.com/mozilla/pdf.js) 6.5 | Apache-2.0 | PDF-Anzeige (in `vendor/`) |
| [OpenSheetMusicDisplay](https://github.com/opensheetmusicdisplay/opensheetmusicdisplay) 3.0 | BSD-3-Clause | MusicXML-Notensatz (in `vendor/`) |
| Web Audio API / AudioWorklet | Browser-Standard | Mikrofon |
| Web MIDI API | Browser-Standard (Chrome, Edge) | MIDI |

Nicht verwendet: [basic-pitch-ts](https://github.com/spotify/basic-pitch-ts) (Apache-2.0, aber seit 2023
inaktiv und für Echtzeit vermutlich zu träge). Eigene Notenerkennung aus Audio statt dessen, siehe README.
Verovio (LGPL-3.0) wäre die Alternative zu OSMD.
