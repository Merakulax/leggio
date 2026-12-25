# Tablet als Notenpult

Der Laptop steht im Raum, nimmt das Klavier auf und verfolgt die Stelle. Das Tablet zeigt die Noten.
Übertragen wird **kein Bildschirmvideo**, sondern das Stück einmal und danach nur Position und
Annotationen. Das Tablet zeichnet selbst: scharf in jeder Größe, eigene Ansicht (Hoch-/Querformat,
Zoom, Hell/Dunkel), Blättern ohne Umweg über den Laptop.

## Benutzen

1. Leggio auf dem Laptop mit **Node.js** starten (`start.bat`). Mit dem Python-Notbehelf gibt es die Funktion nicht.
2. „Tablet verbinden“ (im Regal oder hinter dem Zahnrad) → **Fürs Tablet freigeben**. Fragt Windows nach der
   Firewall, „Private Netzwerke“ zulassen.
3. QR-Code mit der Tablet-Kamera scannen, oder im Tablet-Browser die angezeigte Adresse öffnen und den
   sechsstelligen Code eingeben.
4. Stück am Laptop öffnen. Es erscheint auf dem Tablet.

Die Kopplung hält 180 Tage, die Freigabe bis zum Beenden von Leggio. Beim nächsten Mal genügt also Schritt 2 und
am Tablet die alte Seite (solange der Laptop dieselbe IP-Adresse hat, sonst neu scannen).

| | Laptop | Tablet |
|---|---|---|
| Stück öffnen, Noten einlesen, Eingabegerät wählen, Seitenanfänge | ✅ | – |
| Zuhören starten/stoppen, Spielen/Üben, Übebereich, „Hier bin ich“, Tempo, ohne Wiederholungen | ✅ | ✅ |
| Annotationen setzen, ändern, löschen | ✅ | ✅ (gespeichert wird am Laptop) |
| Blättern, Zoom, Darstellung | eigene | eigene |

Das Leggio-Fenster auf dem Laptop sichtbar lassen (nicht minimieren): Chrome bremst verdeckte Fenster, dann hinkt auch das
Tablet hinterher.

## Bildschirm und Akku

Leggio hält den Bildschirm an: am Tablet, solange der Laptop zuhört oder in den letzten 30 Minuten jemand getippt hat; am
Laptop, solange er zuhört oder ein Tablet verbunden ist. Die **Sonne** im Pult zeigt es: Punkt gelb = läuft,
rot = klappt gerade nicht (einmal tippen). Ein Tipp auf die Sonne erklärt mehr, auch wann Leggio zuletzt ohne Zutun vom
Bildschirm verschwand. Der Punkt heißt nur, dass Leggio das Anhalten verlangt; ob Android sich daran hält, sieht eine Webseite erst hinterher.

Damit es sicher klappt:

- Tablet ans Ladegerät. Bei fast leerem Akku kann Android trotzdem abschalten.
- Energiesparmodus aus (er kann den Bildschirm nach 30 Sekunden abschalten).
- Einstellungen → Anzeige → Bildschirm-Timeout auf den höchsten Wert.
- Am Laptop den Deckel offen und das Fenster sichtbar lassen. Verdeckt oder minimiert kann er einschlafen; das Tablet meldet es.

Vor leerem Akku warnt Leggio nur für den **Laptop** (bei 15 und 7 %, auch auf dem Tablet zu lesen). Den Akkustand des Tablets
verrät der Browser im Heimnetz nicht.

War der Bildschirm aus, verbindet sich das Tablet beim Aufwecken sofort neu und springt zur aktuellen Stelle.

*Falls das alles nicht reicht (nicht ausprobiert):* In Chrome am Tablet unter `chrome://flags/#unsafely-treat-insecure-origin-as-secure`
die Adresse des Laptops eintragen, z. B. `http://192.168.1.20:8766`. Dann stehen dort die richtige Wake-Lock-Funktion und der Akkustand
bereit, Leggio nutzt beides von selbst. Ändert sich die Adresse des Laptops, muss man es neu eintragen.

## Verbindung weg

Reißt das WLAN ab, zeigt das Tablet „getrennt“; die Noten bleiben stehen und lassen sich von Hand blättern.
Annotationen aus dieser Zeit werden nachgereicht.

## Wenn die Seite nicht lädt

- Beide Geräte im selben WLAN? Gastnetze trennen Geräte oft voneinander.
- Windows: Einstellungen → Netzwerk → WLAN-Eigenschaften → **Privates Netzwerk**.
- Windows-Sicherheit → Firewall → App zulassen → **Node.js** für *Privat* anhaken.
- Zeigt der Laptop mehrere Adressen (VPN, WSL, virtuelle Maschinen), die andere probieren.

## Sicherheit

Der Hauptserver (Port 8765) bleibt nur über `localhost` erreichbar; dort liegen API-Schlüssel, Audiveris und
Noten-Ordner. Fürs Tablet lauscht erst nach Knopfdruck ein **zweiter Server** (Port 8766, `tools/tablet.mjs`):

- Er kennt keine der `/api/`-Funktionen. Ausgeliefert werden die Tablet-Ansicht und das gerade geöffnete Stück.
- Vom Tablet nimmt er nur an: Zuhören an/aus, „Hier bin ich“, Mithören einstellen (Stufe, Übebereich, Nachfrage), sichtbare Takte, Annotationen, Stückeinstellungen (Tempo, ohne Wiederholungen).
- Antworten nur an private Netzadressen und nur unter der eigenen IP (gegen DNS-Rebinding).
- Kopplung per Einmal-Code oder Einmal-Link, zehn Minuten gültig, höchstens zehn Fehlversuche. Danach
  gilt ein Cookie; auf dem Laptop liegt davon nur der Hash (`tablets.json` neben `config.json`).
  „Kopplungen aufheben“ sperrt alle Tablets sofort aus.

**Grenze:** Die Übertragung ist unverschlüsselt (http), weil es für Heimnetz-Adressen keine Zertifikate gibt,
denen Browser vertrauen. Wer im selben WLAN mitlesen kann, sieht die geöffneten Noten und könnte das Tablet
nachahmen (Zuhören schalten, Annotationen ändern). An Schlüssel und Dateien kommt er nicht. In fremden Netzen
nicht freigeben.

## Technik

```
Laptop-Browser ── localhost:8765 ──► Node ◄── 192.168.x.x:8766 ── Tablet-Browser
 Mikrofon, Follower     POST Position     │     fetch-Strom (JSON-Zeilen)   dieselbe index.html,
 Annotationen (Bestand) ◄── Strom ────────┘ ◄── POST Annotation, Sprung …   eigener PageTurner
```

- `src/remote/host.js` (Laptop), `src/remote/tablet.js` (Tablet), `src/remote/link.js` (Verbindung, verbindet neu),
  `src/remote/docsync.js` (Abgleich, auch im Server benutzt).
- Das Tablet bekommt den Zustand des Followers höchstens alle 60 ms und gibt ihn in dieselbe Funktion wie der Laptop
  (`onFollowerState`). Blättern, Mitscrollen und Markierung sind also derselbe Code, gerechnet mit den
  Seiten, die das Tablet zeigt.
- Annotationen: je Eintrag (`id`) werden Änderungen verschickt. Der Server legt die Reihenfolge fest und schickt sie
  an alle zurück; es gilt die zuletzt angekommene. Neue Eintragsarten brauchen hier keine Anpassung.
- Kein *secure context* auf dem Tablet: `crypto.subtle`, Wake Lock, Mikrofon und Web MIDI fehlen dort. Der Bildschirm bleibt
  über ein stummes, unsichtbares Video an (`src/remote/awake.js`, Anzeige in `src/ui/wach.js`). Alle vier Sekunden wird geprüft, ob es
  noch läuft. Lehnt der Browser am Laptop den Wake Lock ab, springt dort dasselbe Video ein.
