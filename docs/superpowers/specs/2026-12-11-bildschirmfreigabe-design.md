# P3 Bildschirmfreigabe: Entwurf

Stand: 2026-12-11. Gehört zu Spec §14.5 und Meilenstein P3.

## Absicht

In einem plaudr-Gespräch soll jeder bei Bedarf seinen Bildschirm zeigen können, im Browser und in der App.
Geteilt wird selten, meist wird nur gesprochen. Deshalb gilt:

- Gespräche, in denen niemand teilt, laufen technisch genau wie heute. Der Verbindungsaufbau, an dem der Ton hängt, ändert sich nicht.
- Auf schmalen Fenstern bleibt die Bedienung in einer Spalte, das geteilte Bild erscheint oben. Auf breiten Fenstern nutzt die Ansicht den Platz, aber begrenzt (Abschnitt „Breite Fenster“, Nachtrag vom 2026-12-15).

## Ziele

- Jeder Teilnehmer kann jederzeit teilen. Mehrere können gleichzeitig teilen.
- Das Bild erscheint oben in der Gesprächsansicht, über „Im Raum“. Teilen mehrere, schaltet man zwischen ihren Bildern um.
- Vollbild per Knopf.
- Bild-im-Bild per Knopf, wo der Browser es kann (Chrome, Edge, Safari, Mac-App). Wo nicht, etwa in Firefox, fehlt der Knopf.
- Zwei Optimierungen:
  - **Scharfer Text** (Standard): Die Auflösung hat Vorrang, die Bildrate darf sinken.
  - **Spiele**: Die Bildrate hat Vorrang, bis 60 fps, die Auflösung darf sinken.
  
  Die Voreinstellung steht in den Einstellungen. Vor jedem Teilen kann man für dieses eine Mal umstellen.
- Wer teilt, sieht sein eigenes Bild als Vorschau, damit klar ist, was rausgeht.
- Wer später in den Raum kommt, sieht laufende Freigaben sofort.

## Nicht-Ziele

- Ton aus der Freigabe (Spiel- oder Tabton). Er ist vorerst nicht vorgesehen, Begründung unter „Offen“.
- Aufzeichnen, Fernsteuern, Malen auf dem Bild, Bildschirmfotos (roomshare hat einiges davon, plaudr nicht).
- Ein eigenes Fenster neben Bild-im-Bild.
- Ansicht über die volle Breite eines Ultrawide-Bildschirms.
- Simulcast oder serverseitige Verteilung. Es bleibt beim Mesh.

## Was nicht passieren darf

- Der Ton eines Gesprächs leidet, weil jemand teilt oder weil die Funktion existiert.
- Eine Freigabe startet ohne ausdrückliche Handlung des Nutzers, oder sie läuft unbemerkt weiter, etwa nach „Abwesend“ oder „Verlassen“.
- Das Bild geht über einen anderen Weg als die bestehenden, an die Identität gebundenen Verbindungen.

## Rahmenbedingungen

- **Mesh mit 3 bis 4 Leuten:** Wer teilt, sendet sein Bild an jeden einzeln, also bei vier Leuten 3 Ströme Upload.
- **Verschlüsselung:** Das Bild läuft als weitere Spur auf derselben `RTCPeerConnection` wie der Ton (DTLS-SRTP). Die Bindung an die Identität (M2) gilt damit unverändert.
- **Signaling:** Neu ausgehandelt wird über das vorhandene Perfect Negotiation in `PeerLink` (`onnegotiationneeded`). `tuneOpus` fasst nur Opus-Zeilen an, eine Video-Zeile bleibt unberührt.
- **Probe vom 2026-12-11:** In der Mac-App gehen `getDisplayMedia` und Bild-im-Bild. Die Windows-App (WebView2) ist noch nicht geprüft. Im E2E-Chromium geht `getDisplayMedia` mit den vorhandenen Startoptionen.
- **Firefox:** Firefox drosselt AV1 auf den ausgehandelten Level (etwa 720p). roomshare löst das, indem es in Firefox VP9 vor AV1 setzt. Das wird übernommen.
- **CSP:** `media-src 'self' blob: mediastream:` reicht in Web und App.

## Ansätze

| | Weg | Abwägung |
|---|---|---|
| A | Leere Videospur in jeder Verbindung von Anfang an, Teilen per `replaceTrack` | Kein Neuaushandeln beim Start. Ändert aber den Aufbau jedes Gesprächs, auch ohne Freigabe. |
| **B** | **Videospur erst beim Teilen hinzufügen, Neuaushandeln über das vorhandene Verfahren** | **Gespräche ohne Freigabe bleiben exakt wie heute. Start und Stopp lösen je ein Neuaushandeln aus.** |
| C | Eigene Verbindung je Freigabe wie in roomshare | Doppelter Aufbau, die Identitätsbindung müsste ein zweites Mal gebaut werden. |

**Gewählt: B.** Der Nutzer hat entschieden, weil selten geteilt wird und der Normalfall unberührt bleiben soll. Aus roomshare kommen nur die Codec-Reihenfolge, der Firefox-Fix und die Sender-Einstellungen, nicht der Verbindungsaufbau.

## Entwurf

### Senden

1. **Start:** Der Nutzer tippt auf „Bildschirm teilen“ und wählt dann „Scharfer Text“ oder „Spiele“; vorausgewählt ist die Voreinstellung. Danach:
   - `getDisplayMedia({ video: { frameRate: { ideal: 15 } bzw. { ideal: 60 } }, audio: false })`.
   - `contentHint` ist `'text'` bzw. `'motion'`.
2. **Auf jede bestehende Verbindung:** Die Videospur kommt per `addTransceiver(track, { direction: 'sendonly', streams: [shareStream] })` dazu, und zwar über eine neue Methode `PeerLink.setScreen(track | null, mode)`. Die Codec-Reihenfolge setzt `setCodecPreferences`: AV1, dann VP9 mit Profil 2, dann übriges VP9, dann der Rest. In Firefox kommt VP9 vor AV1. Danach setzt `setParameters` die Sender-Werte:
   - Text: `degradationPreference: 'maintain-resolution'`, `maxFramerate: 15`, `maxBitrate` etwa 2,5 Mbit/s.
   - Spiele: `degradationPreference: 'maintain-framerate'`, `maxFramerate: 60`, `maxBitrate` etwa 4 Mbit/s.
   
   Die Werte stehen als Konstanten an einer Stelle.
3. **Neue Verbindungen während einer Freigabe:** `Mesh` merkt sich die laufende Spur und den Modus, so wie heute Stumm und Abwesend, und gibt beides an neue Links weiter.
4. **Stopp:** Er kommt über den eigenen Knopf, über die Leiste „Freigabe beenden“ des Browsers (`track.onended`), über „Abwesend“ oder über „Verlassen“. Dann wird je Link der Transceiver gestoppt (`transceiver.stop()`), es folgt ein Neuaushandeln, und die Spur wird beendet.
5. **Zustand für die anderen:** Der Zustand im Kontrollkanal `ctl` bekommt das Feld `screen: true`. Es wird wie `afk` nur gesetzt, wenn es wahr ist. Die Oberfläche zeigt eine Freigabe nur an, wenn `screen` wahr ist *und* eine Videospur da ist. So bleibt kein schwarzes Bild stehen, wenn eine der beiden Seiten hängt.

### Ältere Versionen (Entscheidung beim Entwurf)

Ein älterer Client gibt jede empfangene Spur als Tonstrom an sein `<audio>`. Eine Videospur mit eigenem Stream
würde dort den Ton des Teilenden verdrängen. Deshalb gilt:

- Das `hello` meldet künftig `caps: ['screen']`. Das Feld gibt es schon, es ist heute leer.
- `Mesh` merkt sich die Fähigkeiten je Teilnehmer.
- Eine Videospur bekommt nur, wer `screen` gemeldet hat. Ältere Clients sehen keine Freigabe, hören aber weiter alles.
- Die Bühne des Teilenden nennt Teilnehmer ohne `screen` mit dem Hinweis „Cem sieht die Freigabe nicht (ältere Version)“.
- Ältere Clients ignorieren das zusätzliche Feld `screen` im `ctl`-Zustand bereits; `parseCtl` liest nur bekannte Felder.

### Bandbreite (Entscheidung beim Entwurf)

- Der Ton-Sender bekommt `priority` und `networkPriority: 'high'`, der Bild-Sender `'low'`. Bei knappem Upload drosselt der Browser so zuerst das Bild.
- `maxBitrate` je Verbindung richtet sich nach der Zahl der Empfänger: Gesamtbudget geteilt durch die Zahl der Empfänger, nach oben begrenzt durch den Wert des Modus. Das Budget liegt bei etwa 6 Mbit/s für Text und 8 Mbit/s für Spiele. Kommt jemand dazu oder geht, wird neu verteilt.
- Gleichzeitige Freigaben sind nicht begrenzt. Bei 3 bis 4 Leuten teilen selten mehrere zugleich, und die Prioritäten schützen den Ton.

### Empfangen

- `PeerLink.ontrack` trennt nach Art: Audio geht wie bisher an `onTrack`, Video an ein neues `onVideo(stream)`. Den Jitterpuffer-Trick gibt es weiter nur für Audio.
- `Mesh` reicht `onVideo(peerId, stream)` weiter und meldet das Ende über `onVideoGone(peerId)`. Das Ende kommt von `screen: false`, von einem beendeten oder entfernten Transceiver oder vom Weggang des Teilnehmers. `PeerView` bekommt `screen: boolean`.

### Oberfläche

- **Knopf:** „Bildschirm teilen“ ist ein Symbol-Knopf (Lucide `screen-share`) in der Fußzeile neben „Abwesend“. Ein Tippen öffnet ein kleines Menü über dem Knopf, gebaut wie „Senden an“:
  - „Scharfer Text“ mit der Unterzeile „Code, Dokumente“
  - „Spiele“ mit der Unterzeile „flüssige Bewegung“
  
  Die Voreinstellung ist markiert, ein Tippen startet. Solange man teilt, ist der Knopf grün gefüllt (`screen-share-off`) und beendet die Freigabe ohne Menü.
- **Bühne:** Sie erscheint nur, wenn es mindestens eine Freigabe gibt, über der Zeile „Im Raum“, auch bei offenem Nachrichten-Tab.
  - Ein `<video>` im Format 16:9, `object-fit: contain`, schwarzer Hintergrund, `muted playsinline autoplay`.
  - Oben rechts im Bild liegen „Vollbild“ (`requestFullscreen` auf der Bühne, nur bei `document.fullscreenEnabled`) und „Bild-im-Bild“ (nur bei `document.pictureInPictureEnabled`). Kann die Mac-App (WKWebView) kein Element-Vollbild, fehlt der Knopf dort. Ein Ersatz über das Fenster-Vollbild von Tauri wäre eine spätere Ergänzung. Das klärt die Handprobe.
  - Unten links steht der Name: „Bert teilt“ bzw. „Du teilst“.
- **Mehrere Freigaben:** Unter dem Bild steht eine Reihe Chips mit den Namen. Der gewählte ist hervorgehoben, ein Tippen schaltet um. Es gibt genau ein `<video>` für das große Bild; Umschalten tauscht dessen `srcObject`. So folgt ein offenes Bild-im-Bild-Fenster automatisch.
- **Welches Bild groß ist:**
  - Eine neue Freigabe eines anderen wird groß.
  - Die eigene wird nur groß, wenn sonst niemand teilt.
  - Endet die gewählte Freigabe, wird die jüngste verbleibende groß.
- **Eigene Vorschau:** Die eigene Freigabe steht als Chip „Du“ in der Reihe und kann groß gewählt werden. Teilt nur man selbst, zeigt die Bühne das eigene Bild mit „Du teilst“.
- **Einstellungen:** Eine neue Karte „BILDSCHIRMFREIGABE“ mit „Scharfer Text“ und „Spiele“, gebaut wie die Töne-Auswahl. Gespeichert wird in den UI-Prefs, Standard ist Text.
- **Teilnehmerkarten:** Wer teilt, hat in der Statuszeile den Zusatz „teilt Bildschirm“. Er steht als „· teilt Bildschirm“ hinter „spricht“, „verbunden“ und „stumm geschaltet“, nicht bei „abwesend“ oder Verbindungsproblemen.

### Breite Fenster (Nachtrag 2026-12-15, Mock vom Nutzer abgenommen)

Bisher ist die Gesprächsansicht eine schmale Spalte, links und rechts bleibt auf großen Bildschirmen alles leer. Die Breite richtet sich nach der Fensterbreite (`@media`, dieselbe Grenze wie `matchMedia` im Chat):

- **Unter 760 px:** wie heute eine Spalte; Nachrichten als Tab, Bühne oben über „Im Raum“.
- **Ab 760 px:** zwei Spalten, höchstens 1120 px breit und mittig. Links Teilnehmer (320 bis 400 px) und darunter die Bedienleiste, rechts die Nachrichten über die volle Höhe. Der Nachrichten-Knopf und der Zähler entfallen, die Nachrichten sind immer zu sehen und gelten als gelesen.
  - **Mit Freigabe:** Die Bühne steht rechts über den Nachrichten, höchstens 42 % der Höhe. Die Teilnehmer behalten links die volle Höhe.
- **Ab 1400 px mit Freigabe:** drei Spalten, höchstens 2200 px breit und mittig: Teilnehmer und Bedienleiste (300 bis 360 px), Bühne in der Mitte, Nachrichten rechts (340 bis 420 px). Nur die Bühne wächst; das Bild ist durch die Höhe begrenzt.

Der Kopf mit Raumname, Link und Einstellungen läuft über die ganze Breite des Inhalts.

### Diagnose

- Die Probe im Debug-Panel entfällt, sobald die Funktion läuft.
- Das Debug-Panel bekommt eine Zeile „Bildschirm“ mit gesendeter und empfangener Auflösung, Bildrate und Codec je Teilnehmer, aus `getStats` (`outbound-rtp`/`inbound-rtp`, `kind: 'video'`).

### Zusammenspiel

- **Abwesend** beendet die eigene Freigabe.
- **Verlassen** beendet sie vor dem `bye`.
- Ein **Neuladen** beendet sie durch das Neuladen selbst.
- **Stummschalten** hat keinen Einfluss.
- **Desktop:** kein Tray-Eintrag, keine globale Taste, kein Platform-Code nötig. Die Probe hat gezeigt, dass die WebView `getDisplayMedia` selbst kann.

## Tests

- **Unit:**
  - Codec-Reihenfolge mit und ohne Firefox
  - Sender-Parameter je Modus
  - Auswahlregel der großen Freigabe: neue Freigabe, eigene, Ende der gewählten
  - `ctl` mit `screen`
  - `PeerLink` und `Mesh` mit Attrappen: Spur an neue Links, Stopp, `onVideoGone`
- **E2E (Chromium, vorhandene Startoptionen):**
  - A teilt, B und C sehen ein Bild mit `videoWidth > 0` und den Namen, A sieht die Vorschau.
  - A stoppt per Knopf, das Bild verschwindet überall.
  - Wer während einer Freigabe beitritt, sieht sie.
  - Breites Fenster: Teilnehmer und Nachrichten nebeneinander, Bühne bei 900 px rechts, ab 1400 px in der Mitte; schmal bleibt der Tab.
  - Zwei teilen gleichzeitig, Umschalten per Chip.
  - „Abwesend“ beendet die Freigabe.
  - Die Voreinstellung „Spiele“ aus den Einstellungen ist im Menü vorausgewählt.
  - Das Gespräch läuft dabei weiter: Audio-Bytes steigen bei allen.
  - Ein Teilnehmer ohne `screen` im `hello` (nachgebaut per Init-Skript) bekommt keine Videospur und hört weiter.
- **Handprobe:** Windows-App (WebView2) und Firefox als Sender und Empfänger, Vollbild in der Mac-App.

## Offen

- **Ton bei „Spiele“:** Vorschlag ist ohne Ton. Chrome und Edge könnten Tab- oder Systemton mitschicken, macOS und Firefox nicht. Beim Empfänger droht außerdem Echo über dessen Mikrofon. Kommt der Wunsch später, wird es eine eigene Erweiterung.
- **Windows-App:** Ob `getDisplayMedia` in WebView2 geht, zeigt die Probe, sobald Alpha erreichbar ist. Geht es nicht, fehlt der Knopf in der Windows-App, und das wird in der Spec vermerkt.

## Dem Builder überlassen

- Genaue Bitraten im genannten Rahmen
- CSS der Bühne und der Chips
- Position des Status „teilt Bildschirm“
- Aufteilung in Module (etwa `mesh/screen.ts` für Codec und Parameter, `ui/stage.ts` für die Bühne)
