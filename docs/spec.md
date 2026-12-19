# plaudr: Spezifikation

Stand: 2026-12-07

## 1. Ziel

Sprachkonferenz für 3 bis 4 Personen, Ende-zu-Ende-verschlüsselt, ohne Accounts.
Erreichbar im Browser unter `https://plaudr.room.ws` und als schlanker Desktop-Client
für Windows und macOS. Signaling über den bestehenden Pub/Sub-Server room_ws
(`wss://live.room.ws`), TURN über das vorhandene coturn (`/turn`-Endpoint).

**Nicht-Ziele:** Gruppen über 6 Personen, Kamera-Video, dauerhafter Textchat (Verlauf auf dem Server; lokal siehe 14.4),
Aufzeichnung, serverseitige Nutzerverwaltung. Bildschirmfreigabe ist seit dem Praxistest
vom 2026-12-06 als späterer Meilenstein vorgesehen (Abschnitt 14).

## 2. Architektur

```
 Browser / Tauri-WebView                         Browser / Tauri-WebView
 ┌───────────────────────┐   verschlüsselte      ┌───────────────────────┐
 │ UI ─ Session ─ Crypto │◄── Umschläge ────────►│ UI ─ Session ─ Crypto │
 │        │              │   (room_ws, Broadcast)│        │              │
 │  RTCPeerConnection ×3 │◄══ DTLS-SRTP (P2P) ══►│  RTCPeerConnection ×3 │
 └───────────────────────┘   ggf. via coturn     └───────────────────────┘
```

- **Full Mesh:** jeder Teilnehmer hält eine `RTCPeerConnection` zu jedem anderen.
- **room_ws** sieht nur: Raum-ID (Hash), client_ids, IP-Adressen, Zeitpunkte, Größe
  verschlüsselter Umschläge. Keine Namen, keine Schlüssel, keine SDPs, kein Audio.
- **coturn** sieht nur verschlüsselte SRTP/DTLS-Pakete.

### Repository-Aufbau

```
web/        Vite + TypeScript ohne UI-Framework: die gesamte App
  src/crypto/     Schlüssel, HKDF, Umschläge, Signaturen
  src/signaling/  room_ws-Anbindung, Nachrichtentypen
  src/mesh/       PeerConnections, Perfect Negotiation, ICE-Bündelung
  src/audio/      Aufnahmekette, RNNoise-Worklet, PTT/VAD-Gate
  src/ui/
desktop/    Tauri 2.x (src-tauri), bündelt den Build aus web/
docs/
```

Der room_ws-Client (`roomws.js`) wird als Abhängigkeit eingebunden, nicht kopiert.

## 3. Räume und Einladungslink

**Vertrauensmodell: Wer den Link hat, darf rein.**

- Ein Raum entsteht durch 32 zufällige Bytes `S` (Raumgeheimnis).
- Link: `https://plaudr.room.ws/#<base64url(S)>`. Das Fragment verlässt den Browser nie.
- Ableitungen (HKDF-SHA-256, Salt leer):
  - `roomId = hex(HKDF(S, info="plaudr/v1/room-id", 32 Byte))`: room_ws-Raumname
  - `roomKey = HKDF(S, info="plaudr/v1/room-key")` als AES-256-GCM-Schlüssel
- Raum „neu erzeugen“ = neues `S`, neuer Link; der alte Raum ist damit verlassen.
- Bekannte Räume speichert der Client lokal mit selbst gewähltem Namen (Abschnitt 7).

Folge des Modells: Ein weitergegebener Link ist ein gültiger Zutritt. Gegenmittel sind
sichtbare Teilnehmerliste, lokales Blockieren (Abschnitt 5) und Raum neu erzeugen.

## 4. Identität

- Beim ersten Start: Ed25519-Schlüsselpaar über WebCrypto, abgelegt in IndexedDB;
  dazu `navigator.storage.persist()`. Der private Schlüssel ist exportierbar, damit er
  gesichert werden kann (Abwägung: Schadcode auf der Seite könnte ihn abgreifen, könnte
  aber ohnehin in deinem Namen signieren, solange er läuft).
- `peerId = base32(SHA-256(publicKeyRaw))[0..26]`, Anzeige zusätzlich als 4 Wörter
  aus einer Wortliste (für Vergleich am Telefon, optional).
- Anzeigename wählt der Nutzer frei und muss ihn angeben (kein Standardname); er reist im `hello` mit.
- Lokale Kontaktliste pro Client: `peerId → zuletzt gesehener Name, erstmals gesehen`.
  Taucht ein bekannter Name mit **anderer** peerId auf, zeigt die UI einen Hinweis
  („Anna hat einen neuen Schlüssel“): typischer Fall Browserdaten gelöscht.
- **Sicherung ist Pflicht:** Nach dem Anlegen kann man erst beitreten, wenn der Schlüssel
  gesichert ist. Sicherungsdatei `plaudr-<Name>.plaudr-key` (JSON: `format`, `v`, `pub`,
  `kdf` = PBKDF2-SHA-256 mit 600 000 Runden und 16 Byte Salt, `iv`, `ct` = AES-256-GCM
  über den PKCS#8-Schlüssel, `pub` als Zusatzdaten gebunden), Passwort mindestens 8 Zeichen.
  Später jederzeit erneut sicherbar. Über „Sicherung laden“ nimmt man die Identität in die
  App oder einen anderen Browser mit. Ohne nutzbaren Speicher (flüchtige Identität) entfällt
  die Pflicht.
- Verlust von Datei oder Passwort = neue Identität, man wird über den Link wieder Mitglied.

Was die Identität bei „Link reicht“ leistet: room_ws kann ohne `roomKey` weder lesen
noch einschleusen. Die Signaturen schützen gegen **andere Linkinhaber**, die die
Umschläge entschlüsseln und sonst zwischen zwei Teilnehmern SDPs austauschen könnten,
und sorgen dafür, dass „Anna“ von Sitzung zu Sitzung dieselbe Anna ist.

## 5. Signaling-Protokoll

### Transport

room_ws-Publish in `roomId`, immer mit `no_echo: true`. History wird nicht genutzt.

```json
{ "v": 1, "iv": "<b64 12 Byte>", "ct": "<b64 AES-GCM(roomKey)>" }
```

### Klartext im `ct`

```json
{ "p": "<JSON-String der Nutzlast>", "sig": "<b64 Ed25519(privKey, UTF-8(p))>" }
```

Signiert wird der unveränderte String `p`; dadurch keine Kanonisierungsprobleme.

Nutzlast:

```json
{ "kind": "hello|offer|answer|ice|bye",
  "from": "<peerId>", "to": "<peerId>|*",
  "cid": "<eigene room_ws client_id>",
  "ts": 1763740000000, "nonce": "<b64 16 Byte>",
  "body": { } }
```

### Prüfregeln (Empfänger, in dieser Reihenfolge)

1. Entschlüsseln, sonst verwerfen.
2. `to` ist eigene peerId oder `*`, sonst verwerfen.
3. Signatur gegen den öffentlichen Schlüssel von `from` prüfen. Den Schlüssel kennt man
   aus `hello` (dort steckt er in `body.pub`, und `from` muss zu ihm passen).
4. `|now − ts| ≤ 120 s` und `nonce` nicht bereits gesehen, sonst verwerfen (Replay).
5. `cid` muss zum room_ws-Absender (`client_id` des Publish) passen.

### Ablauf

| Ereignis | Aktion |
|---|---|
| Eigener Beitritt (`members`) | `hello` an `*`: `{pub, sid, name, caps}`; `sid` zufällig je Seitenaufruf |
| `hello` von unbekanntem Peer | Peer anlegen; bestehende Mitglieder senden `offer` |
| `hello` mit bekannter peerId, neuer `sid` | alte Sitzung ist tot (Neuladen ohne `bye`): Link verwerfen, wie unbekannten Peer behandeln |
| Gleichzeitiger Beitritt | Perfect Negotiation; **polite = kleinere peerId** |
| `ice` | Kandidaten gebündelt: alle 80 ms ein Umschlag pro Peer, `body.c = [...]` |
| `member_leave(cid)` / `bye` | PeerConnection zu dieser cid schließen |
| `iceConnectionState = failed` | `restartIce()`, nach 3 Fehlschlägen Peer neu aufbauen |

**SDP-Bindung:** `offer`/`answer` tragen das vollständige SDP inklusive
`a=fingerprint`. Durch die Signatur ist der DTLS-Fingerprint an die Identität gebunden;
`setRemoteDescription` erst nach erfolgreicher Prüfung.

**Lokales Blockieren:** Ein blockierter peerId bekommt kein `offer`, seine Nachrichten
werden verworfen. Im Mesh reicht das, um ihn für sich selbst stumm zu schalten. Er wird
nicht aus dem Raum geworfen; das kann ohne Server niemand.

### Grenzen von room_ws

32 KB pro Nachricht (SDP für Audio ca. 3 bis 6 KB nach Verschlüsselung), 20 Publish/s
mit Burst 40 pro Client. Die ICE-Bündelung hält einen Beitritt mit 3 Peers bei unter
20 Nachrichten.

## 6. Medien

### Kontrollkanal

Pro Peer ein ausgehandelter DataChannel `ctl` (`negotiated: true, id: 0`, geordnet,
zuverlässig) für: Stumm-Status, „spricht gerade“, Namensänderung, RTT-Ping.
Nachrichten sind JSON-Objekte mit `type`; unbekannte Typen werden ignoriert. Umgesetzt ist
`{"type":"state","muted":true|false}`: beim Öffnen des Kanals und bei jedem Wechsel;
`muted` heißt Modus Stumm oder kein Mikrofon.
Er existiert von Anfang an, damit Dateitransfer (Abschnitt 10) ohne neues Signaling
weitere Kanäle öffnen kann.

### Opus

SDP-`fmtp` vor `setLocalDescription` setzen:
`stereo=0; sprop-stereo=0; useinbandfec=1; usedtx=1; maxaveragebitrate=32000`.
`ptime` bleibt 20 ms; 10 ms als Experiment im Debug-Panel.
Empfangsseitig `receiver.jitterBufferTarget = 0` wo unterstützt (Chromium).

### Aufnahmekette

```
getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false,
                        autoGainControl: true, channelCount: 1 } })
  → AudioWorklet: RNNoise (48 kHz, 480-Sample-Frames) → liefert Audio + VAD-Wahrscheinlichkeit
  → Gate (PTT / VAD / offen)
  → MediaStreamAudioDestinationNode → RTCRtpSender (ein Track für alle Peers)
```

- RNNoise per WASM (`@sapphi-red/web-noise-suppressor` oder `@jitsi/rnnoise-wasm`;
  Auswahl danach, welche Bibliothek die VAD-Wahrscheinlichkeit herausgibt).
- Rauschunterdrückung abschaltbar; dann Browser-`noiseSuppression: true`.
- **Wiedergabe über ein `<audio>`-Element pro Peer**, nicht über WebAudio:
  Chromiums Echounterdrückung erfasst sonst die Wiedergabe nicht als Referenz.
  Lautstärke pro Peer über `audio.volume`.

### Sprechmodi

| Modus | Verhalten |
|---|---|
| Push-to-Talk | Gate offen, solange Taste gedrückt; 150 ms Nachlauf nach Loslassen |
| Sprachaktivierung (UI: „Automatisch“) | Öffnen bei VAD > Schwelle (einstellbar, Standard 0,85); Schließen nach 400 ms unter Schwelle; 200 ms Vorlauf-Puffer, damit Silbenanfänge nicht abgeschnitten werden |
| Stumm | Gate zu |

Das Gate sitzt **im Worklet**: Die Kette läuft immer, Öffnen wirkt sofort. Bei
geschlossenem Gate gehen Nullsamples raus, DTX drückt die Bandbreite auf nahe null.
Das Gate kostet 200 ms Latenz nur im Moment des Einsetzens, wenn der Vorlauf-Puffer
abgespielt wird: Abwägung gegen abgeschnittene Anfänge, im Debug-Panel abschaltbar.

**PTT-Taste:** im Browser nur bei fokussiertem Tab (`keydown`/`keyup`, Standard: Leertaste
außerhalb von Eingabefeldern). Im Desktop-Client global (Abschnitt 8).

### Messwerte

Debug-Panel aus `getStats()`: RTT, Jitter, `jitterBufferDelay`, Paketverlust,
Kandidatentyp (host/srflx/relay) pro Peer. Ziel: unter 120 ms Mund-zu-Ohr bei
direkter Verbindung.

## 7. Bedienung

Gestaltung nach dem UI-Mock (6 Bildschirme, Fenster 400 × 780; im Browser dieselben
Bildschirme, höchstens 32 rem breit). Texte deutsch, duzen, keine Gedankenstriche.

### Deine Räume (Startbildschirm)

- Liste der betretenen Räume, neueste zuerst. Gespeichert lokal (`localStorage`
  `plaudr.rooms`): Raumgeheimnis, eigener Name (optional), erster und letzter Beitritt,
  Namen der zuletzt gesehenen Teilnehmer. Der Server sieht nie einen Raumnamen.
- Anzeige: eigener Name, sonst „Raum vom <Tag>“ (Tag des ersten Beitritts, z. B.
  „Raum vom 3. November“, mit Jahr, wenn nicht im laufenden). Darunter letzter Beitritt
  („heute“, „gestern“, sonst Datum) und die zuletzt gesehenen Namen.
- Je Eintrag: Beitreten, Umbenennen (Name leer = kein Name), Aus der Liste entfernen.
- Unten: „Neuen Raum erstellen“ und ein Feld „Einladungslink einfügen“ mit „Öffnen“
  (nimmt den ganzen Link oder nur das Geheimnis).
- **Auto-Beitritt:** Beim ersten Laden einer Browsersitzung betritt plaudr den zuletzt
  genutzten Raum sofort, wenn das in den Einstellungen an ist (Standard: an). Nach
  „Verlassen“ oder Neuladen nicht erneut.

### Erster Start

Name und Schlüsselsicherung (Abschnitt 4) erscheinen nur, solange etwas fehlt: kein
Name gespeichert, Sicherung ausstehend oder plaudr schon in einem anderen Tab offen.
Sonst führt Beitreten direkt ins Gespräch.

### Gespräch

- Kopfzeile: „‹“ (verlässt das Gespräch, zurück zu den Räumen), Raumname mit Stift
  zum Umbenennen, Knopf „Link kopieren“ nur als Icon (Tooltip), Einstellungen.
- Teilnehmerkarten: Initiale, Name, Zustand („verbindet …“, „verbunden“,
  „stumm geschaltet“, „spricht“, dazu „· teilt Bildschirm“), Lautstärkeregler; grüner Rahmen beim Sprechen (0,7 s Nachlauf gegen Flackern in Sprechpausen, blendet weich aus).
- Unten: Modus-Umschalter **Automatisch · Push-to-Talk · Stumm**. Bei Automatisch ein
  LED-Pegel (eigene Sprachwahrscheinlichkeit, 32 LEDs, grün bis zur Schwelle, darüber gelb, Dreieck an der Schwelle,
  Spitzen-LED bleibt 1 s stehen und fällt dann) und
  „Schwelle 85 %“; bei Push-to-Talk ein großer Knopf: halten sendet bis zum Loslassen, kurz antippen (unter 300 ms) rastet ein bis zum nächsten Antippen (fürs Telefon); Moduswechsel, Leertaste loslassen oder Tab im Hintergrund lösen immer. Der Hinweis auf die Leertaste erscheint nur mit Maus und Tastatur; langes Drücken öffnet weder Textauswahl noch Kontextmenü.
  Dazu Rauschunterdrückung und als Symbol-Knöpfe „Bildschirm teilen“, „Abwesend“ (Tasse) und „Verlassen“ (Hörer, rot).
- Breite: Unter 760 px eine Spalte, Nachrichten als Tab. Ab 760 px Teilnehmer und Bedienung links,
  Nachrichten rechts über die volle Höhe (immer sichtbar, gelten als gelesen), zusammen höchstens 1120 px
  breit und mittig. Bei einer Bildschirmfreigabe steht das Bild rechts über den Nachrichten; ab 1400 px
  in der Mitte zwischen Teilnehmern und Nachrichten, zusammen höchstens 2200 px.
- Kann der Browser ohne Nutzergeste kein Audio starten (Auto-Beitritt, geöffneter
  Link), erscheint „Ton aktivieren“; der Klick startet Wiedergabe und Aufnahme.

### Einstellungen

Erreichbar aus den Räumen und aus dem Gespräch (das Gespräch läuft weiter).
- **Push-to-Talk:** im Browser Leertaste bei fokussiertem Fenster (Hinweis); im
  Desktop-Client globale Taste aufnehmen, ohne Vorgabe (Abschnitt 8).
- **Mikrofon:** Eingabegerät (wird gemerkt, fehlt es, gilt das Standardgerät),
  Schwelle für „Automatisch“ in Prozent (50 bis 99 %) mit Live-Pegel, Rauschunterdrückung.
- **Darstellung:** System, Hell oder Dunkel; Farbton 0 bis 359°. Nur der Farbton ist
  frei, Sättigung und Helligkeit wählt plaudr so, dass Kontrast ≥ 4,5 : 1 bleibt.
  „Standardfarbe (Grün)“ setzt zurück. Gilt je Gerät.
- **Identität:** Name (änderbar), 4 Wörter zum Vergleichen am Telefon (Abschnitt 4),
  Schlüssel sichern, Sicherung laden. Im Gespräch zusätzlich „Im Raum“: Name und 4 Wörter
  jedes anderen Teilnehmers (auch als Tooltip am Namen seiner Karte). Eine im Gespräch
  geladene Sicherung gilt erst ab dem nächsten Beitritt; bis dahin stehen die Wörter des
  Schlüssels, mit dem das Gespräch signiert.
- **Start:** zuletzt genutzten Raum automatisch betreten; im Desktop-Client zusätzlich
  „Beim Anmelden starten (im Tray)“.

### Tray-Menü (Desktop)

Raum und Modus als Kopf, Stumm, Automatisch, Fenster zeigen, Verlassen, Beenden.

## 8. Desktop-Client (Tauri 2.x)

Entscheidung für Tauri 2 nach Spike gegen Wails v3 (`docs/spike-desktop.md`):
etwa ein Drittel der Größe (ca. 1,5 MB Download), ausgereifte Plugins für globale
Tasten, Deep-Links und Updates; Mikrofon im macOS-WebView ohne Zusatzabfrage.
Tauri 3 ist zum Stand der Spec Alpha; Umstieg erst nach dem stabilen Release.

- Bündelt den Build aus `web/` und lädt nie die Live-Seite: Der Code der App kann
  dann nicht serverseitig ausgetauscht werden.
- Release-Profil auf Größe optimiert (`opt-level = "z"`, `lto`, `codegen-units = 1`,
  `panic = "abort"`, `strip`). Gemessen im CI-Lauf mit Updater: `.app` 3,61 MB,
  DMG 2,16 MB, `plaudr.exe` 4,13 MB, NSIS-Installer 1,62 MB.
- macOS nur für Apple Silicon. macOS 26 ist die letzte Version für Intel-Macs, dort bleibt der Browser.
  Ein Universal-Bündel hätte den Download verdoppelt, und die x86_64-Hälfte lag mit 4,52 MB nahe an 5 MB.
- Zusätze gegenüber dem Browser:
  - globale PTT-Taste über `tauri-plugin-global-shortcut` (Pressed/Released-Ereignisse),
    frei belegbar
  - Tray-Icon mit Stumm/PTT-Status, Fenster schließen = in den Tray. Damit Gespräch und globale Taste im
    Tray weiterlaufen, setzt das Fenster `backgroundThrottling: "disabled"`: WKWebView hält versteckte
    Fenster sonst an und stoppt sie nach etwa 5 Minuten (wirkt ab macOS 14, unter Windows ohne Wirkung;
    Handprobe 64 und 65)
  - Link-Übernahme: `plaudr://`-Deep-Link (`tauri-plugin-deep-link`) und Einfügen eines
    `https://plaudr.room.ws/#…`-Links
  - optional Autostart
  - Cmd+Q unter macOS läuft über einen eigenen App-Menüeintrag „plaudr beenden“, damit der Raum
    vorher verlassen wird; Abmelden und Beenden über das Dock warten bestmöglich 1 s darauf
  - Tray-Symbol beim Senden in `#2e8b3e` statt `#0f5c1a`, damit es auf dunklen Leisten sichtbar bleibt
  - Sicherungsdatei über den nativen Speichern- und Öffnen-Dialog statt Browser-Download
- Origin: macOS `tauri://localhost`, Windows `http://tauri.localhost`. Beide sind ohne
  Änderung an der VM erlaubt: room_ws trägt `localhost` fest in die Freigabeliste ein
  (`newHub`, per Admin-Befehl nicht entfernbar), und `isAllowed` akzeptiert neben dem
  Hostnamen selbst jede Unterdomäne (Endung `.localhost`). Das gilt auch für `/turn` (CORS).
- macOS: `NSMicrophoneUsageDescription` in `src-tauri/Info.plist`, Hardened Runtime mit
  `Entitlements.plist` (`com.apple.security.device.audio-input`). Signiert und notarisiert wird nur,
  wenn CI alle sechs `APPLE_*`-Secrets hat, sonst ad-hoc (`docs/release.md`).
  DMG-Bundling scheitert lokal auf macOS 27 (`hdiutil create` veraltet): Das DMG baut CI auf
  `macos-15`, lokal entsteht nur das `.app`.
- Windows: NSIS-Installer ohne Signatur (SmartScreen-Warnung, offen in Abschnitt 13).
- Updates über `tauri-plugin-updater`, Endpunkt
  `releases/latest/download/latest.json`. Die Update-Artefakte erzeugt nur CI
  (`src-tauri/tauri.release.conf.json`), lokale Builds brauchen keinen Schlüssel. Es wird nie
  während eines Gesprächs installiert; während der Installation ist das Fenster gesperrt.
- Globale PTT: Ob unter Windows das Loslassen (Released) ankommt, ist noch Handprobe
  (`docs/m4-handprobe.md`). Ein Rückfall ist nicht eingebaut; schlägt die Probe fehl, ist er zu
  entscheiden.
- Stand: Prototyp, Plattformschicht, Tray, Deep-Links, CI-Release und Updater sind gebaut. Offen
  sind die Handproben auf echten Systemen.

## 9. Web-Auslieferung

- Statisch über GitHub Pages unter `plaudr.room.ws` (eigenes Repo bzw. Pages-Workflow,
  `CNAME`). Bewusst **nicht** auf der Oracle-VM: Wer die Seite ausliefert, kann die
  Verschlüsselung aushebeln; Signaling und Auslieferung bleiben getrennt.
- CSP als `<meta>`:
  `default-src 'self'; connect-src 'self' wss://live.room.ws https://live.room.ws;
  script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; media-src 'self' blob:`
- Installierbar als PWA (Manifest, Service Worker), auch gegen Safaris Speicherlöschung.

## 10. Phase 2: Dateitransfer

Entwurf und Entscheidungen: `docs/superpowers/specs/2026-12-18-dateitransfer-design.md`.
Nur zwischen gerade verbundenen Teilnehmern, über WebRTC. Stand: Stufe 1 und Stufe 2 umgesetzt; Handprobe „Datei > 1 GB Browser ↔ App“ offen.

- Fähigkeit `file` im `hello` (`caps: ['screen', 'file']`); ältere Versionen bekommen nichts und
  werden dem Absender genannt.
- Angebot über `ctl`: `{type: "file-offer", id, name, size, mime, priv}` an einen oder alle Peers;
  Antwort `file-accept` oder `file-cancel` (auch Abbruch, beide Richtungen).
- Pro Transfer und Peer ein eigener DataChannel `file:<id>` (geordnet, zuverlässig, `very-low`),
  Blöcke zu 64 KB, Gegendruck über `bufferedAmountLowThreshold`. Der Empfänger schließt nach genau
  `size` Bytes; mehr = Abbruch, weniger = „unvollständig“.
- Keine Prüfsumme: SHA-256 gestrichen, Begründung im Entwurf („Warum keine Prüfsumme“).
- Bilder (PNG, JPEG, GIF, WebP) bis 10 MB ohne Rückfrage mit Vorschau im Chat, alles andere mit
  „Annehmen“ / „Ablehnen“. Einfügen (Strg/Cmd+V), Büroklammer, Ablegen auf den Chat.
- **Stufe 1 (umgesetzt):** Empfang im Speicher, Warnung ab 500 MB, gesperrt ab 2 GB; „Speichern“
  per Download bzw. Dialog in der App. Fortschritt, Abbruch beidseitig, nichts bleibt nach dem Verlassen.
- **Stufe 2 (umgesetzt):** Annehmen schreibt direkt auf die Platte, ohne Warnung und 2-GB-Sperre.
  App: Download-Ordner ohne Dialog, unfertig als `<name>.part`, bei Kollision „ (2)“; Anzeige
  „gespeichert in Downloads/…“. Chromium: Speichern-Dialog beim Annehmen, Blöcke per
  `FileSystemWritableFileStream`; Dialog abgebrochen = Ablehnen. Firefox und Safari: Speicher wie Stufe 1.
  Eingefügte Bilder bleiben immer im Speicher (Vorschau). Kommt das Ziel nicht hinterher, bremst der
  Empfänger über `ctl` (`file-pause` ab 32 MB Rückstand, `file-resume` unter 8 MB); über 256 MB bricht er
  ab („Die Platte kommt nicht hinterher“). Handprobe „Datei > 1 GB Browser ↔ App“ offen.
- Kein Fortsetzen nach Verbindungsabbruch.
- Verschlüsselung: DTLS des DataChannels, an die Identität gebunden wie bei Audio.

## 11. Meilensteine

| # | Inhalt | Fertig, wenn |
|---|---|---|
| M1 | Gerüst, room_ws-Anbindung, Mesh mit Klartext-Signaling | 3 Browser-Tabs hören sich gegenseitig |
| M2 | Raumlink, HKDF, Umschläge, Ed25519, SDP-Bindung | manipulierter Fingerprint wird abgewiesen (Test) |
| M3 | Audiokette, RNNoise, PTT, VAD, Opus-Tuning, Debug-Panel | Latenz und VAD im Zweiergespräch geprüft |
| M3b | Bedienung nach Mock (Abschnitt 7) | alle Bildschirme im Browser bedienbar, E2E grün |
| M4 | Tauri Windows + macOS, globale PTT-Taste, Tray | Installer für beide Plattformen (CI baut beide; Handproben offen) |
| M5 | GitHub Pages, CSP, PWA | `plaudr.room.ws` live |
| M6 | Kleine Punkte aus dem Praxistest (Abschnitt 14.1 bis 14.4) | globale Stummtaste, AFK, Töne und Kurznachrichten in Browser und App |
| P2 | Dateitransfer (Abschnitt 10); Stufen 1 und 2 umgesetzt, Handprobe > 1 GB offen | Datei > 1 GB zwischen Browser und Desktop übertragen |
| P3 | Bildschirmfreigabe aus roomshare (Abschnitt 14.5) | Bildschirm von Browser und App im laufenden Gespräch geteilt |

## 12. Tests

- **Vitest:** HKDF-Ableitungen (feste Testvektoren), Umschlag ver-/entschlüsseln,
  Signaturprüfung, Replay- und Zuordnungsregeln, SDP-fmtp-Anpassung, VAD-Gate-Zustände.
- **Playwright:** 3 Chromium-Instanzen mit `--use-fake-device-for-media-stream`
  gegen ein lokales room_ws (`go run`), prüft Verbindungsaufbau, Abbau bei
  `member_leave` und Abweisung eines gefälschten Offers.

## 13. Offene Punkte

- **Windows-Code-Signing:** ohne Zertifikat SmartScreen-Warnung; für den kleinen Kreis
  vorerst hingenommen.

## 14. Backlog aus dem Praxistest (2026-12-06)

Mehrstündiges Gespräch (Firefox unter Windows und die Windows-App) lief gut. Daraus diese Punkte,
die kleinen zuerst (M6), die großen als eigene Meilensteine (P2, P3).

### 14.1 Globale Stummtaste (Desktop) · klein · umgesetzt

- Zweite globale Taste neben PTT über `tauri-plugin-global-shortcut`, frei belegbar in den
  Desktop-Einstellungen, ohne Vorbelegung.
- Schaltet um: Stumm an, beim nächsten Druck zurück in den Modus davor (Automatisch oder PTT).
- Im Browser dieselbe Funktion als Taste `M` bei fokussiertem Tab (ohne Modifikatoren, außerhalb von
  Eingabefeldern); im Desktop-Client gilt `M` im Fenster zusätzlich.
- Tray „Stumm schalten“, globale Taste und `M` teilen sich den gemerkten Modus davor. PTT- und Stummtaste
  dürfen nicht dieselbe Taste sein; die Einstellungen lehnen das mit Hinweis ab.

### 14.2 AFK · klein · umgesetzt

- Eigener Zustand „abwesend“: Mikrofon zu (wie Stumm) **und** Wiedergabe still (alle `<audio>`
  stumm), damit niemand ins Leere redet und man selbst nichts verpasst, ohne es zu merken.
- Die anderen sehen „abwesend“ statt „stumm geschaltet“: `ctl` bekommt `{"type":"state",
  "muted":true,"afk":true}`; ältere Gegenstellen ignorieren `afk` und zeigen „stumm geschaltet“.
- Ein über den Knopf „Abwesend“ neben „Verlassen“ oder im Tray („Abwesend (AFK)“). Solange abwesend:
  Hinweis über dem Modus-Umschalter mit „Wieder da“, kein Modus markiert, Tray-Status „Abwesend“,
  Stumm und Automatisch im Tray gesperrt, die PTT-Taste sendet nicht.
- Aus über „Wieder da“ (Fenster und Tray), die Wahl eines Modus, Taste `M` oder die Stummtaste. Zurück in
  den gewählten Modus; er bleibt während der Abwesenheit gespeichert.
- Eine eigene globale AFK-Taste gibt es nicht; die Stummtaste beendet abwesend.

### 14.3 Akustische Rückmeldung · klein · umgesetzt

- Kurze, leise Töne, untereinander unterscheidbar, lokal erzeugt per WebAudio (Oszillator mit
  Hüllkurve, keine Audiodateien, kein Gewicht im Bündel). Drei Klangfarben zur Wahl (Weich: Sinus;
  Glas: Dreieck mit leiser Oktave, Standard; Holz: Sinus mit kurzem Ausklang und Oktave) oder Aus.
  Tonfolgen:
  - Stumm an: ein tiefer Blip; Stumm aus: ein höherer Blip
  - jemand kommt: zwei Töne aufwärts; jemand geht: zwei Töne abwärts
  - selbst auflegen: drei Töne abwärts
  - AFK an und aus: wie Stumm, aber gedoppelt
- Gehen nur lokal raus, nie ins Mikrofon (eigener Ausgang, nicht durch die Aufnahmekette).
- Wer beim eigenen Beitritt schon da ist, löst kein „kommt“ aus (3 s Ruhe nach dem Start). Kommen oder
  gehen mehrere zugleich, klingt es einmal. Beim Auflegen wartet das Verlassen, bis der Ton verklungen ist
  (etwa 0,5 s). Ohne Nutzergeste (Auto-Beitritt) bleiben die Töne bis zum ersten Klick still.
- Auswahl „Töne“ in den Einstellungen: Weich, Glas, Holz, Aus; Standard Glas.

### 14.4 Kurznachrichten · klein · umgesetzt

Vorschlag für den einfachsten Weg, Text und Links auszutauschen:

- Über den vorhandenen Kontrollkanal `ctl`: `{"type":"msg","id","text","priv"}`. Kein neues
  Signaling, kein Server, verschlüsselt wie Audio (DTLS, an die Identität gebunden).
- An den Raum: an alle Peers senden. An eine Person: nur über deren Kanal, `priv: true` markiert es
  beim Empfänger als „nur an dich“. Bekommt sie niemand (allein, Kanal noch zu), steht ein Hinweis da und
  der Text bleibt im Feld.
- Kein Server-Verlauf: Wer später kommt, sieht frühere Nachrichten nicht (damit kein dauerhafter
  Textchat, siehe Nicht-Ziele). Jedes Gerät kann aber selbst mitschreiben, siehe „Verlauf“.
- Oberfläche: Nachrichten als Tab. Der Knopf rechts neben „Im Raum“ (Sprechblase) tauscht die
  Teilnehmerkarten gegen die Nachrichten; oben stehen dann kleine Avatare mit Sprechring und
  „Bert spricht · 2 im Raum“. Ungelesenes zählt ein roter Punkt am Knopf, dazu der Ton „Nachricht“.
  Eingabe als Chat-Zeile: Text, Empfänger-Symbol (Person mit Plus), Senden. Das Symbol öffnet „Senden an“
  (Alle im Raum oder eine Person); ist eine Person gewählt, wird es grün mit rotem Punkt und das Feld
  sagt „Nachricht nur an …“. Ein Klick auf Bild oder Namen einer Karte öffnet die Nachrichten an diese
  Person. Geht die gewählte Person, springt die Auswahl auf Alle. „Kopieren“ je Nachricht, sichtbar beim
  Darüberfahren oder nach einem Tippen.
- Links sind anklickbar: im Browser als neuer Tab (`noopener noreferrer`), in der App über
  `tauri-plugin-opener` im Standardbrowser. plaudr meldet sich dabei für kein Schema an; die Rechte erlauben
  nur http und https.
- Länge begrenzt (Vorschlag 2000 Zeichen); längeres geht über Dateitransfer (P2).

**Verlauf** (Entwurf: `docs/superpowers/specs/2026-12-19-chatverlauf-design.md`): Jedes Gerät schreibt die
Nachrichten seiner Räume lokal in IndexedDB mit, im Browser wie in der App; der Server bekommt nichts, die
anderen erfahren nichts davon. Standardmäßig an, abschaltbar in den Einstellungen („Chat-Verlauf“).

- Gespeichert je Raum (Schlüssel ist die `roomId`, nie das Raumgeheimnis): eigene und empfangene
  Nachrichten, auch private, mit Zeit, Absendername und Empfänger; Inline-Bilder als Blob; andere Dateien nur
  als Zeile mit Name, Größe und Ausgang, ohne Inhalt. Hinweiszeilen nicht. Unverschlüsselt.
- Beim Betreten stehen die letzten 300 Einträge gedimmt über dem neuen Gespräch, mit Trennern „Gespräch vom
  17.12.“; „Frühere anzeigen“ lädt die nächsten 300. Der Verlauf zählt nicht als ungelesen.
- Aufräumen nach 7, 30 (Standard) oder 90 Tagen oder nie, beim Start und danach täglich. Die Einstellungen
  zeigen die Belegung und löschen Älteres oder alles; einen Raum aus der Liste entfernen löscht seinen
  Verlauf.
- Speicherfehler oder kein IndexedDB: einmal je Gespräch „Der Verlauf konnte nicht gespeichert werden.“,
  das Gespräch läuft weiter.

### 14.5 Bildschirmfreigabe aus roomshare · groß (P3) · umgesetzt

Entwurf und Entscheidungen: `docs/superpowers/specs/2026-12-11-bildschirmfreigabe-design.md`.

- Knopf „Bildschirm teilen“ in der Fußzeile, Menü „Scharfer Text“ (Standard) oder „Spiele“; die
  Voreinstellung steht in den Einstellungen. Ohne Ton. Abwesend und Verlassen beenden die Freigabe.
- Videospur erst beim Teilen auf die bestehenden Verbindungen, nur an Teilnehmer, deren `hello`
  `caps: ['screen']` meldet; ältere Versionen hören weiter und werden dem Teilenden genannt.
- Bühne mit einem großen Bild, Chips zum Umschalten, Vollbild und Bild-im-Bild, wo verfügbar.
- Debug-Panel: Spalte „Bildschirm“ mit Auflösung, Bildrate und Codec.
- Offene Handproben: Windows-App (WebView2), Firefox als Sender und Empfänger, Vollbild in der Mac-App.

Ursprüngliche Notiz:

- Vorbild: roomshare (`share.room.ws`), die Schwester-App auf room_ws: Video ohne Ton, jeder
  kann jederzeit teilen, größter Strom groß, weitere als Vorschaubilder, Vollbild.
- In plaudr als zusätzliche Videospur auf den bestehenden Verbindungen; neu aushandeln über
  das vorhandene Perfect Negotiation, Signaling bleibt verschlüsselt wie bisher.
- Probe (Debug-Panel, 2026-12-11): In der Mac-App (WKWebView) gehen `getDisplayMedia` und Bild-im-Bild;
  Windows-App (WebView2) noch offen.
- Zu klären: `getDisplayMedia` in den WebViews (WebView2 unter Windows, WKWebView unter macOS),
  Bandbreite im Mesh bei 3 bis 4 Teilnehmern, Übernahme von Code oder nur der Bedienung aus
  roomshare.

### 14.6 Dateitransfer · groß (P2) · Stufen 1 und 2 umgesetzt

Entwurf steht in Abschnitt 10.
