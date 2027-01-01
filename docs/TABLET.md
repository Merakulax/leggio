# Tablet als Notenpult

Der Laptop steht im Raum, nimmt das Klavier auf und verfolgt die Stelle. Das Tablet zeigt die Noten.
Übertragen wird **kein Bildschirmvideo**, sondern das Stück einmal und danach nur Position und
Annotationen. Das Tablet zeichnet selbst: scharf in jeder Größe, eigene Ansicht (Hoch-/Querformat,
Zoom, Hell/Dunkel), Blättern ohne Umweg über den Laptop.

## Benutzen

1. Leggio auf dem Laptop mit **Node.js** starten (`start.bat`). Mit dem Python-Notbehelf gibt es die Funktion nicht.
2. Im Regal **„Tablet verbinden“** drücken: Das gibt frei und zeigt sofort den QR-Code. Dasselbe steht hinter dem Zahnrad unter
   „Tablet“. Von selbst gibt Leggio nie frei. Fragt Windows nach der Firewall, „Private Netzwerke“ zulassen.
3. QR-Code mit der Tablet-Kamera scannen, oder im Tablet-Browser die angezeigte Adresse öffnen und den
   sechsstelligen Code eingeben.
4. Stück am Laptop öffnen. Es erscheint auf dem Tablet. Oder am Tablet auswählen, siehe „Vom Tablet aus steuern“.

Die Kopplung hält 180 Tage, die Freigabe bis zum Beenden von Leggio. Beim nächsten Mal genügt also Schritt 2 und
am Tablet die alte Seite (solange der Laptop dieselbe IP-Adresse hat, sonst neu scannen).

| | Laptop | Tablet |
|---|---|---|
| Noten einlesen (PDF), Dateien ordnen und löschen, Eingabegerät wählen, Seitenanfänge | ✅ | – |
| Stück öffnen | ✅ | wenn es am Laptop erlaubt ist |
| Noten fotografieren und einlesen lassen, einen Takt genauer scannen | – | ✅ abschaltbar, siehe „Noten fotografieren“ |
| Mikrofon | ✅ | ✅ zur Probe, siehe „Das Tablet hört selbst zu“ |
| Vorspielen, Zuhören starten/stoppen, Spielen/Üben, Übebereich, schwere Stellen, „Hier bin ich“, Tempo, ohne Wiederholungen | ✅ | ✅ |
| „Ton aus dem Tablet“ an/aus (Klang und Lautstärke am Laptop) | ✅ | ✅ |
| Annotationen setzen, ändern, löschen | ✅ | ✅ (gespeichert wird am Laptop) |
| Blättern, Zoom, Darstellung | eigene | eigene |

Das Leggio-Fenster auf dem Laptop sichtbar lassen (nicht minimieren): Chrome bremst verdeckte Fenster, dann hinkt auch das
Tablet hinterher.

## Das Tablet hört selbst zu (Probe)

Am Tablet „Mikrofon“ → **Wer hört dir zu?** → „Dieses Tablet“. Mikrofon, Erkennung und Verfolgung laufen dann auf dem
Tablet. Der Laptop liefert nur Stück und Annotationen, darf in einem anderen Raum stehen und verdeckt sein; er zeigt die Stelle
einmal je Takt mit. Fällt das WLAN aus, läuft das Mitverfolgen weiter. Startet jemand am Laptop Zuhören oder Vorspielen, hört
das Tablet auf: Das zuletzt Gestartete gilt.

Browser geben das Mikrofon nur sicheren Adressen. Deshalb einmalig in **Chrome** am Tablet (Leggio zeigt die Schritte mit
Kopierknöpfen):

1. `chrome://flags/#unsafely-treat-insecure-origin-as-secure` öffnen.
2. Die Adresse des Laptops eintragen, z. B. `http://192.168.1.20:8766`, und „Enabled“ wählen.
3. „Relaunch“, Leggio öffnen, „Zuhören“, Mikrofon erlauben.

Bekommt der Laptop eine andere Adresse, noch einmal. Der Ton verlässt das Tablet nicht. Die Seite selbst kommt aber weiter
unverschlüsselt: Wer im selben WLAN die Verbindung manipuliert, könnte ihr anderen Code unterschieben und so mithören. Also
nur im eigenen WLAN, und die Einstellung wieder auf „Default“, wenn du sie nicht mehr brauchst.

Dieselbe Einstellung braucht **Umblättern → Mit der Kamera**. Die Kamera des Tablets sieht dann deinen Kopf, das Tablet
rechnet selbst, und weder Laptop noch Internet bekommen ein Bild.

Am echten Tablet ungetestet: die Kamera, und ob das Mikrofon das Klavier gut genug hört und ob Android seine Sprachfilter abschaltet.

## Vom Tablet aus steuern

Damit der Laptop auch in einem anderen Raum stehen kann:

- **Vorspielen** und **Zuhören** sind zwei Tasten, wie am Laptop. Zuhören nimmt das Mikrofon, oder MIDI, wenn das am Laptop
  eingestellt ist. **Von vorn** springt an den Anfang des Stücks oder des Übebereichs.
- Klappt etwas am Laptop nicht (Mikrofon getrennt, belegt, nicht erlaubt), steht es im Pult, bis es wieder läuft.
- **Stücke öffnen:** Am Laptop hinter dem Zahnrad unter „Tablet“ den Schalter **„Tablet darf Stücke öffnen“** einschalten, ab Werk ist
  er aus. Am Tablet steht dann „Dein Regal“ wie am Laptop: Vorschaubilder, die drei zuletzt geöffneten vorn, Suche, Mappen, Sortierung nach
  Name oder Zuletzt. Eine ganze Zeile ist eine Taste, „Üben“ öffnet gleich zum Üben. Das Stück geht auch am Laptop auf.
- **Klavier lernen:** derselbe Kurs, dieselben Schritte, derselbe Stand wie am Laptop. Erklärung und „Weiter?“ stehen am Tablet.
- **Schwere Stellen:** alle Takte, an denen es beim Üben hakte, über alle Stücke. Antippen öffnet das Stück und bleibt an der Stelle, bis sie sitzt.
- **Freie Stücke** haben ihre eigene Seite; die Suche findet sie mit.

Leggio muss am Laptop auf der Seite mit den Noten oder dem Regal stehen. Auf „Noten einlesen“ und im Liedblatt ist das Tablet getrennt.

## Seite, Zeilen oder gesetzt

Unter **„Einstellen“, „Ansicht“** wählst du, was auf dem Pult liegt: **Seite** (Druck oder Foto), **Zeilen** (derselbe Druck, neu umbrochen) oder
**Gesetzt** (die gelesenen Noten, von Leggio gesetzt). Tablet und Laptop wählen getrennt. Eintragungen stehen in allen dreien an ihrer Note.
Gedruckte Fingersätze gibt es in „Gesetzt“ nicht, und Lesefehler sieht man dort als falsche Noten.

**Seiten zuschneiden** steht hinter dem Stücktitel, auch am Laptop: Rand, Tisch und Hände verschwinden, die Noten werden größer. Der Rahmen
ist aus den Notenzeilen vorgeschlagen und gilt auf beiden Geräten. Die PDF bleibt, wie sie ist. Drehen lässt sich eine fertige Seite nicht.

## Noten fotografieren

Am Tablet oben links **„Noten fotografieren“**. Es öffnet sich die Kamera-App, jedes Foto wird eine Seite.

1. Leggio sucht das Blatt und zieht es gerade. Sitzt der Rand falsch: **„Ecken anpassen“** und die vier Punkte auf die Ecken ziehen.
   Es warnt, wenn die Noten zu klein oder unscharf sind.
2. **„Nächste Seite“** für weitere Seiten, Namen eintragen, **„An den Laptop schicken“**.
3. Der Laptop legt eine PDF in den Noten-Ordner und liest sie nebenbei ein. Das Bild lässt sich gleich öffnen, die Noten kommen nach.
   Im Regal am Laptop steht der Scan oben unter „Vom Tablet“, bis du ihn einmal geöffnet hast.

Alle Seiten einer Sendung werden als ein Stück gelesen. Angefangene Fotos bleiben am Tablet, auch wenn Chrome die Seite neu lädt oder am Laptop
die Seite wechselt, bis sie angekommen sind oder du sie mit ✕ wegwirfst.

Statt der Kamera geht auch ein Bild aus der Galerie oder eine PDF vom Tablet.

**Einen Takt genauer scannen:** Ist ein Takt falsch gelesen, am Tablet auf den Stücktitel tippen, dann „Einen Takt genauer scannen“ und auf
den Takt tippen. Fotografier ihn aus der Nähe, mit den Takten daneben und beiden Händen. Leggio liest nur ihn neu und zeigt Foto,
bisherige und neue Lesung. Geändert wird erst, wenn du zustimmst.

Das geht nur bei Stücken, die Leggio selbst eingelesen hat, und nur bei Takten, deren Lage auf der Seite bekannt ist. Eingelesen wird nur,
wenn am Laptop ein Leseprogramm eingerichtet ist; das Nachscannen braucht homr.

**Scans zum Auswerten aufheben** (am Laptop, ab Werk an): Originalfotos, Ecken, Zwischenbilder und Lesung bleiben im Noten-Ordner unter `.leggio/scans`,
nur auf dem Laptop. Was dort liegt: [FOTOS.md](FOTOS.md#test-scans-toolsscanlogmjs).

Ausschalten: am Laptop hinter dem Zahnrad unter „Tablet“, **„Tablet darf Noten hinzufügen“**. Was dabei gemessen ist: [FOTOS.md](FOTOS.md).
Am echten Tablet ungetestet.

## Ton aus dem Tablet

Spielt Leggio die Noten vor, kann statt des Laptops das Tablet klingen: „Klang“ → **Ton aus dem Tablet**, an beiden Geräten derselbe Schalter. Er bleibt an; ist kein Tablet verbunden, klingt der Laptop. Sind mehrere
verbunden, klingen alle. Nach dem Neuladen der Seite einmal aufs Tablet tippen, vorher geben Browser keinen Ton aus.

## Bildschirm und Akku

Leggio hält den Bildschirm an: am Tablet, solange der Laptop zuhört oder in den letzten 30 Minuten jemand getippt hat; am
Laptop, solange er zuhört oder ein Tablet verbunden ist. Die **Sonne** im Pult heißt: läuft. Mit rotem Punkt klappt es gerade
nicht (einmal tippen). Ein Tipp auf die Sonne erklärt mehr, auch wann Leggio zuletzt ohne Zutun vom
Bildschirm verschwand. Die Sonne heißt nur, dass Leggio das Anhalten verlangt; ob Android sich daran hält, sieht eine Webseite erst hinterher.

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

Wechselt der Laptop gerade das Stück, kommt eine Annotation vom Tablet in das Stück, für das sie gesetzt wurde. Ist sie beim Wechsel
noch nicht verschickt, wartet sie auf dem Tablet und geht hinaus, sobald dieses Stück dort wieder offen ist.

## Wenn die Seite nicht lädt

Am Laptop unter „Tablet verbinden“ hilft **„Das Tablet findet den Laptop nicht?“**. Dort steht, ob überhaupt ein Gerät bei
Leggio angekommen ist und ob die Windows-Firewall im gewählten Netz sperrt. Nach Eintippen der IP-Adresse des Tablets
sagt Leggio, ob beide im selben Netz sind und das Tablet antwortet.

| Ursache | Abhilfe |
|---|---|
| Anderes WLAN als beim letzten Mal | QR-Code neu scannen: in jedem Netz hat der Laptop eine andere Adresse, die alte Seite lädt dort nicht. |
| Windows hält das WLAN für öffentlich | Gilt je WLAN einzeln, auch für das des Repeaters: Einstellungen → Netzwerk und Internet → Eigenschaften → **Privates Netzwerk**. |
| Firewall sperrt Node.js, obwohl das Netz privat ist (ihre Frage wurde einmal weggeklickt) | Windows-Sicherheit → Firewall → Zugriff von App zulassen → bei jedem Eintrag **Node.js** *Privat* anhaken. |
| Repeater macht ein eigenes Netz auf, oder ein Gerät ist im Gastnetz | Beide Geräte mit demselben WLAN verbinden, beide am Repeater oder beide am Router. |
| Repeater oder Router trennt seine Geräte voneinander | „AP-Isolation“ ausschalten; FRITZ!Box: „WLAN-Geräte dürfen untereinander kommunizieren“ einschalten. |

**„Weg zum Laptop“:** Hängt der Laptop am WLAN und am Kabel, hat er zwei Adressen. WLAN ist vorgewählt. Das Kabel gilt, wenn das Tablet
im WLAN des Routers ist, an dem das Kabel steckt. Adressen virtueller Adapter (WSL, VirtualBox, VPN …) bietet Leggio nicht an.

**Ohne gemeinsames WLAN:** In Windows den „Mobilen Hotspot“ einschalten und das Tablet damit verbinden; Leggio zeigt dann von selbst
dessen QR-Code. Windows behandelt den Hotspot als öffentliches Netz, dafür braucht Node.js dort auch den Haken bei *Öffentlich*.
Den danach wieder entfernen.

## Sicherheit

Der Hauptserver (Port 8765) bleibt nur über `localhost` erreichbar; dort liegen API-Schlüssel, Audiveris und
Noten-Ordner. Fürs Tablet lauscht erst nach Knopfdruck ein **zweiter Server** (Port 8766, `tools/tablet.mjs`):

- Er kennt keine der `/api/`-Funktionen. Ausgeliefert werden die Tablet-Ansicht und das gerade geöffnete Stück.
- Titel, Mappen, Vorschaubilder und den Stand beim Üben (Kurs, schwere Stellen) gibt er nur heraus, wenn am Laptop „Tablet darf Stücke öffnen“ an ist, und nie Pfade oder Datei-Hashes. Öffnen
  lässt sich nur, was in der letzten Liste stand, über eine zufällige Kennung und höchstens alle zwei Sekunden. Das prüfen Server und Laptop-Fenster.
- Vom Tablet nimmt er nur an: Vorspielen und Zuhören an/aus, Titel anfordern und Stück öffnen (siehe oben), „Hier bin ich“, „hier klingt gleich etwas, höchstens zehn Sekunden nicht hinhören“, Mithören einstellen (Stufe, Übebereich, Nachfrage, schwere Stelle üben, neu zählen), sichtbare Takte, „höre selbst zu, Stelle …“, Ton aus dem Tablet an/aus, Annotationen, Stückeinstellungen (Tempo, ohne Wiederholungen) und beim eigenen Zuhören Gezähltes (`practice`).
- Fotos (JPEG) und PDFs nimmt er nur an, wenn „Tablet darf Noten hinzufügen“ an ist: höchstens 15 MB je Foto, 80 MB je PDF, 60 Seiten, 300 MB
  zusammen. Sie liegen im Arbeitsspeicher, bis das Leggio-Fenster sie abholt; öffnet sich am Laptop ein anderes, bekommt es das Unerledigte. Wohin sie kommen, bestimmt der Laptop: immer als neue Datei,
  überschrieben wird nichts. Beim Nachscannen ändert sich ein Takt nur im gerade offenen Stück und nur nach Zustimmung am Tablet.
- Ist „Scans zum Auswerten aufheben“ an, schreibt er Originalfotos (bis 40 MB, 100 je Scan) und ein Protokoll nach `.leggio/scans`. Ordner und Namen
  bestimmt er selbst, höchstens 800 MB je Scan und 5 GB zusammen. Herausgegeben wird davon nichts.
- Antworten nur an private Netzadressen und nur unter der eigenen IP (gegen DNS-Rebinding).
- Kopplung per Einmal-Code oder Einmal-Link, zehn Minuten gültig, höchstens zehn Fehlversuche. Danach
  gilt ein Cookie; auf dem Laptop liegt davon nur der Hash (`tablets.json` neben `config.json`). Nach 180 Tagen nimmt ihn
  auch der Server nicht mehr an.
  „Kopplungen aufheben“ sperrt alle Tablets sofort aus.

**Grenze:** Die Übertragung ist unverschlüsselt (http), weil es für Heimnetz-Adressen keine Zertifikate gibt,
denen Browser vertrauen. Wer im selben WLAN mitlesen kann, sieht die geöffneten Noten und könnte das Tablet
nachahmen (Zuhören schalten, Annotationen ändern, Fotos in den Noten-Ordner legen, einzelne Takte ändern; mit dem Schalter auch alle Titel und Vorschaubilder sehen und Stücke öffnen). An Schlüssel und Dateien kommt er nicht. In fremden Netzen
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
- Hört das Tablet selbst zu (`S.ear` in `src/app.js`), hat es einen eigenen Follower; vom Laptop übernimmt es dann nur noch Stufe
  und Übebereich. Es meldet `t:'ear'`. In der Simulation wird Blättern erst ab 0,4 s Verzögerung knapp; hier liegt gar kein Netz dazwischen.
- Ton (`src/remote/sound.js`): Der Laptop schickt keine Klangdaten, sondern Töne mit Zeitpunkt, 2,2 s im Voraus; das Tablet rechnet den
  Klang mit demselben `src/input/synth.js`. Schwankt das WLAN, hört man das nicht. Der Unterschied der beiden Uhren ist die kürzeste
  Laufzeit der letzten 30 s (`src/core/lowest.js`). Der Ton wartet 60 ms, weil die Stelle etwa so lange braucht, und zieht ab, was
  der Browser als Verzögerung bis zum Lautsprecher angibt (Bluetooth). Stopp, Sprung und Tempowechsel verwerfen den Vorrat (neues `run`).
  Gemessen mit zwei Browsern auf einem Rechner: 80 % der Töne liegen binnen 1 ms gleich, die Stelle erscheint im Mittel rund 30 ms vor dem Ton. Bei bis zu
  300 ms künstlicher Schwankung und viermal langsamerer CPU: 80 % binnen 4 ms, nur die Stelle hinkt dann im Mittel 75 ms nach. Echtes Tablet ungetestet.
- Stücke öffnen: `t:'list'` und `t:'open'` gehen vom Tablet an das Laptop-Fenster, denn nur dieses kennt das ganze Regal (Ordner, Browser, Lieder).
  Es antwortet mit `t:'pieces'` und lädt das Stück selbst; das Tablet bekommt es auf demselben Weg wie sonst. Oberfläche: `src/ui/tabletregal.js`.
  `t:'open'` kann `act` (play, practice) und `place` (schwere Stelle, zwei Takte) mitbringen.
- Vorschaubilder: Erst wenn eine Zeile zu sehen ist, schickt das Tablet `t:'cover'`. Das Laptop-Fenster zeichnet eines nach dem anderen
  (`POST /api/tablet/cover`), der Server hält höchstens 400 im Speicher, das Tablet holt sie über `GET /tablet/cover/<kennung>`.
- Klavierkurs: Er läuft am Laptop (`src/ui/lessons.js`), der offene Schritt steht als `lesson` in `t:'state'`. Das Tablet zeigt und bedient ihn; hört
  es selbst zu, meldet es `passed`.
- Fotografieren: Oberfläche in `src/ui/kamera.js`, Laptop-Seite in `src/remote/scans.js`, gerechnet wird in `src/scan/` (siehe [FOTOS.md](FOTOS.md)).
  Das Tablet lädt Seite für Seite hoch (`POST /tablet/photo`), dann `POST /tablet/scan`. Das Laptop-Fenster bekommt `t:'scan'` oder `t:'barscan'`, holt die
  Bilder ab und meldet `t:'scanned'` bzw. `t:'bar'` zurück. Die Kamera-App (`<input capture>`) braucht keine sichere Adresse, eine Kamera in der Seite schon.
- Zustand: `play`, `starting`, `input` und `trouble` stehen in `t:'state'`; `trouble` bleibt, bis die Eingabe wieder läuft oder ein anderes Stück offen ist.
- Annotationen: je Eintrag (`id`) werden Änderungen verschickt. Der Server legt die Reihenfolge fest und schickt sie
  an alle zurück; es gilt die zuletzt angekommene. Neue Eintragsarten brauchen hier keine Anpassung.
- `tools/netz.mjs` liest Adressen, Netztyp und Firewall-Regeln (nur lesend, über PowerShell, ohne Administratorrechte) und pingt auf Wunsch das
  Tablet an; `src/remote/netzhilfe.js` macht daraus Sätze.
- Kein *secure context* auf dem Tablet: `crypto.subtle`, Wake Lock, Mikrofon und Web MIDI fehlen dort. Der Bildschirm bleibt
  über ein stummes, unsichtbares Video an (`src/remote/awake.js`, Anzeige in `src/ui/wach.js`). Alle vier Sekunden wird geprüft, ob es
  noch läuft. Lehnt der Browser am Laptop den Wake Lock ab, springt dort dasselbe Video ein.
