# Leggio – Architektur & Schnittstellen

Reine Browser-App (ES-Module, kein Build-Schritt), lokal ausgeliefert über einen Mini-Server
(`start.bat` / `start.sh`). Mikrofon und Web MIDI brauchen einen *secure context*; `http://localhost`
zählt dazu. Läuft in Chrome und Edge unter Windows (Web MIDI ist dort verfügbar).

```
 Mikrofon ──► AudioNoteDetector ─┐
                                 ├─► NoteBus (NoteEvent) ──► ScoreFollower ──► PageTurner ──► Viewer (PDF | MusicXML)
 Web MIDI ──► MidiInput ─────────┤                              ▲                                   ▲
 Simulator (Partitur abspielen) ─┘                         Score-Modell ◄── MusicXML-Parser         │
                                                                                     Annotationen ──┘
```

Kernidee: **Audio wird auf dieselben MIDI-artigen Note-Events abgebildet wie echtes MIDI.** Der
Follower kennt nur `NoteEvent`s und weiß über `source`/`confidence`, wie sehr er ihnen trauen darf.

## Verzeichnisse

| Pfad | Inhalt | Verantwortlich |
|---|---|---|
| `src/core/bus.js` | `NoteBus` (Event-Verteiler), Typen | Kern |
| `src/input/midi.js` | Web MIDI → NoteEvents | Pipeline |
| `src/input/audio.js` | Mikrofon → AudioNoteDetector → NoteEvents | Pipeline |
| `src/input/detector.js` | `AudioNoteDetector`, rein rechnend, in Node testbar | Pipeline |
| `src/input/simulator.js` | spielt ein Score-Modell als NoteEvents ab (Tempo, Fehler) | Pipeline |
| `src/score/musicxml.js` | MusicXML-Text → Score-Modell (inkl. Wiederholungen auffalten) | Following |
| `src/score/midifile.js`, `src/score/writer.js` | MIDI-Datei → neutrale Noten → MusicXML | Import |
| `src/omr/*` | Werkstatt: Notenlinien-/Taktstrich-Erkennung, Takt↔Seite, Overlay, Pixel-Abgleich, Edits, IndexedDB | Import |
| `werkstatt.html`, `werkstatt.css` | Werkstatt-Oberfläche (Details: `docs/WERKSTATT.md`) | Import |
| `tools/api.mjs`, `tools/audiveris.mjs`, `tools/prompts.mjs` | lokale API: Audiveris-Jobs, Claude-Prüfung/-Abschrift, Konfiguration | Import |
| `src/follow/follower.js` | `ScoreFollower` | Following |
| `src/turn/pageturner.js` | Blätterlogik (Seiten-Mapping, Vorlauf, Halten bei Unsicherheit) | Following |
| `src/view/*` | PDF-Ansicht (pdf.js), MusicXML-Ansicht (OSMD), Layout | UI |
| `src/remote/*`, `tools/tablet.mjs` | Tablet im Heimnetz: Abgleich, Verbindung, eigener Server (Details: `docs/TABLET.md`) | Tablet |
| `src/annot/*` | Fingersatz- und Textannotationen, Speicherung | UI |
| `src/app.js`, `index.html`, `styles.css` | Verdrahtung, Oberfläche | UI |
| `test/*.test.mjs` | `node --test` | alle |

Rechenmodule (`detector`, `musicxml`, `follower`, `pageturner`, `simulator`) dürfen **keine** DOM-APIs
außer `DOMParser`-Ersatz nutzen: `musicxml.js` bekommt einen eigenen kleinen XML-Parser oder nimmt einen
injizierten Parser, damit er in Node läuft.

## Verträge

### NoteEvent

```js
{
  type: 'on' | 'off',
  pitch: 0..127,          // MIDI-Notennummer
  velocity: 0..127,
  time: number,           // ms, gleiche Uhr für alle Quellen (performance.now() im Browser)
  source: 'midi' | 'audio' | 'sim',
  confidence: 0..1        // MIDI/Sim = 1, Audio = Detektor-Schätzung
}
```

### NoteBus (`src/core/bus.js`)

`bus.emit(ev)`, `bus.subscribe(fn) → unsubscribe`. Zusätzlich frei benannte Kanäle über
`bus.on(name, fn)` / `bus.fire(name, payload)` (z.B. `'position'`, `'turn'`, `'level'`).

### Score-Modell (`parseMusicXML(text) → Score`)

```js
{
  title: string,
  divisionsNote: 'beats are quarter notes',
  measures: [               // in Notenschrift-Reihenfolge
    { index, number: '12', startBeat, beats, timeSig: [3, 4] }
  ],
  events: [                 // Anschlagsgruppen (alle Töne, die gleichzeitig angeschlagen werden), geschrieben
    { id, measureIndex, beatInMeasure, writtenBeat, pitches: [60, 64, 67] }
  ],
  performance: [            // gespielte Reihenfolge, Wiederholungen/Volta/D.C. aufgefaltet
    { eventId, perfBeat, measureIndex }
  ],
  tempoBpm: 100             // aus <sound tempo> oder Standard
}
```

Gebundene Folgenoten (Haltebögen) erzeugen **keinen** neuen Anschlag. Pausen erzeugen keine Events.

### ScoreFollower (`src/follow/follower.js`)

```js
const f = new ScoreFollower(score, opts?)
f.reset(perfIndex = 0)
f.onNote(noteEvent)   // nur 'on' ist relevant
f.tick(timeMs)        // regelmäßig aufrufen (z.B. 20 Hz); Zeitmodell, Verlust erkennen
f.state  // { perfIndex, eventId, measureIndex, perfBeat, confidence: 0..1, tempoBpm, lost: bool, timeMs }
f.onPosition(fn)      // Callback bei jeder Zustandsänderung
f.setExpected?        // optional
f.jumpTo(perfIndex)   // manuelle Korrektur durch den Nutzer
```

Anforderungen: robust gegen falsche/fehlende/zusätzliche Töne, Tempoänderungen, Pausen, Neuanfang an
anderer Stelle (Üben!), Wiederholungen. Bei Unsicherheit lieber stehen bleiben als springen.
Audio-Events (niedrigere confidence, Oktavfehler, Obertöne) müssen ebenfalls funktionieren.

### PageTurner (`src/turn/pageturner.js`)

```js
const t = new PageTurner(score, pageMap, { leadBeats: 2, minConfidence: 0.6 })
// pageMap: [{ page: 1, firstMeasureIndex: 0 }, { page: 2, firstMeasureIndex: 9 }, ...]  (Seitenzahl 1-basiert)
t.update(followerState) → { page, reason } | null   // null = nichts tun
```

Regel: Liegt die nächste gespielte Stelle auf einer anderen Seite (auch rückwärts bei Wiederholungen)
und fehlen bis dahin ≤ `leadBeats` Schläge (bei geschätztem Tempo), wird geblättert – nur bei
`confidence ≥ minConfidence` und nicht `lost`. Nie zu früh. Manuelles Blättern hat Vorrang (Sperre
einige Sekunden). Bei Zwei-Seiten-Ansicht zählt das Seitenpaar.

### AudioNoteDetector (`src/input/detector.js`)

```js
const d = new AudioNoteDetector({ sampleRate, onEvent, minPitch: 21, maxPitch: 108 })
d.process(float32Samples)     // beliebige Blockgrößen, intern gepuffert
d.setExpected(pitches[])      // optional: Hinweis vom Follower (informierte Transkription)
d.setSensitivity(0..1)
d.onLevel?                    // für Pegelanzeige
```

Erzeugt NoteEvents (`source: 'audio'`) aus polyphonem Klavierklang: Onset-Erkennung (spektraler
Fluss) + Tonhöhenschätzung (harmonische Summen/Salienz über einer log-frequenten Darstellung).

### Annotationen

Gespeichert getrennt von den Noten, als JSON (Export/Import) und automatisch in `localStorage`, Schlüssel
= Hash der Notendatei.

```js
{ version: 1, file: { name, hash }, pageMap: [...], items: [
  { id, kind: 'finger', value: '1'..'5', anchor: { mode: 'pdf', page, x, y } },   // x,y relativ 0..1
  { id, kind: 'text', value: 'cresc.', anchor: { mode: 'xml', measureIndex, beat, dx, dy } }
] }
```
