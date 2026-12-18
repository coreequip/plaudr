# P2 Dateitransfer und Bilder im Chat: Entwurf

Stand: 2026-12-18. Gehört zu Spec §10 und Meilenstein P2; ersetzt dort Prüfsumme und „nur Angebot/Annahme“.

## Absicht

Im Gespräch soll man Dateien direkt an die anderen geben können, ohne Umweg über Mail oder Cloud. Der
häufigste Fall ist ein Bildschirmfoto oder Bild zwischendurch: in der Chat-Zeile einfügen (Strg/Cmd+V), und es
steht bei allen als Bild im Chat. Größere Dateien (Spielstände, Videos, Installer) gehen über denselben Weg, mit
Rückfrage beim Empfänger.

## Ziele

- **Bild einfügen:** Ein Bild aus der Zwischenablage, eingefügt in die Chat-Zeile, wird sofort gesendet und
  erscheint bei Absender und Empfängern als Vorschau im Chat. Klick vergrößert, „Speichern“ legt es ab.
- **Dateien senden:** per Ziehen und Ablegen auf den Chat oder über ein Büroklammer-Symbol in der Chat-Zeile.
  Mehrere Dateien auf einmal sind erlaubt (je eine eigene Übertragung).
- **Empfänger** wie bei Nachrichten: an alle oder nur an die gewählte Person (bestehende Empfänger-Auswahl).
- **Rückfrage:** Bilder (`image/png|jpeg|gif|webp`) bis 10 MB werden ohne Rückfrage angenommen und gezeigt.
  Alles andere erscheint als Eintrag „Bert bietet datei.zip (1,2 GB) an“ mit „Annehmen“ / „Ablehnen“.
- **Fortschritt** in Absender- und Empfänger-Eintrag, **Abbruch** von beiden Seiten.
- **Flüchtig** wie Nachrichten: nichts bleibt nach dem Verlassen; Vorschauen und Blobs werden freigegeben.
- **Stufe 2:** Große Dateien gehen beim Empfang direkt auf die Platte (App: Download-Ordner, Chromium:
  Speichern-Dialog als Stream). Ziel der Spec: Datei > 1 GB zwischen Browser und Desktop.

## Nicht-Ziele

- Fortsetzen nach Verbindungsabbruch, Verlauf, Nachreichen an später Kommende.
- Server, Zwischenspeicher, Weiterleiten über Dritte. Nur zwischen gerade verbundenen Teilnehmern.
- Vorschau für andere Dateitypen (PDF, Video). Nur Bilder werden gezeigt.

## Anti-Ziele

- Eine Übertragung darf Ton, Stumm-Meldungen und Kurznachrichten nicht verzögern.
- Eine fremde Datei darf nie ohne Zustimmung auf die Platte geschrieben oder geöffnet werden. Auto-Annahme gilt
  nur für kleine Bilder und nur zur Anzeige im Speicher; Speichern bleibt ein Klick.
- Kein Absturz und kein Speicherlauf durch eine böswillige Gegenstelle: Der Empfänger nimmt nie mehr Bytes an,
  als angeboten wurden, und nie über die Grenzen dieses Entwurfs hinaus.

## Ansätze

1. **Ein Transferweg für alles, in zwei Stufen (gewählt).** Eigener DataChannel je Übertragung, eingefügte Bilder
   sind automatisch angenommene Übertragungen. Stufe 1: Empfang im Speicher. Stufe 2: Streamen auf die Platte.
2. Bilder in Stücken über `ctl`, Dateien später getrennt. Schnell, aber ein großes Bild blockiert Stumm- und
   Chat-Meldungen, und es entstehen zwei Wege. Verworfen.
3. Wie 1, aber in einem Rutsch. Gleiches Ergebnis, das Bild-Einfügen käme später. Verworfen.

Gewählt: 1, weil das Bild-Einfügen in Stufe 1 schon nutzbar ist und es nur einen Weg gibt.

## Entscheidungen

### Protokoll

- **Fähigkeit:** `hello` meldet `caps: ['screen', 'file']`. Nur Teilnehmer mit `file` bekommen Angebote; die
  Büroklammer ist aus, wenn kein gewählter Empfänger sie kann. Ältere Versionen: Hinweis wie bei der Freigabe
  („Bert bekommt keine Dateien (ältere Version)“).
- **Angebot** über `ctl`: `{type:'file-offer', id, name, size, mime, priv}`. `id` 16 Zufallszeichen, `name`
  höchstens 255 Zeichen, `size` ganzzahlig ≥ 0. Gilt je Empfänger; an alle = an jeden einzeln.
- **Name vom Gegenüber:** Der Empfänger bereinigt `name`, sobald das Angebot ankommt (`safeName`), und zeigt wie
  speichert nur diese Fassung: letzter Pfadteil (Trenner `/` und `\`), ohne Steuerzeichen (U+0000–U+001F,
  U+007F–U+009F) und Richtungs-/Formatzeichen (U+200E, U+200F, U+202A–U+202E, U+2066–U+2069), ohne Leerraum am
  Rand und führende Punkte, höchstens 255 Zeichen, leer → `datei`. Grund: kein Pfad im Speichern-Dialog, keine
  vorgetäuschte Endung (`rechnung<U+202E>fdp.exe`), keine versteckte Datei.
- **Antwort** über `ctl`: `{type:'file-accept', id}` oder `{type:'file-cancel', id}`. `file-cancel` geht in
  beide Richtungen (Ablehnen, Abbruch während der Übertragung, Absender bricht ab).
- **Bremsen** (Stufe 2) über `ctl`: `{type:'file-pause', id}` und `{type:'file-resume', id}` vom Empfänger an
  den Absender. Der Absender sendet nach `file-pause` keinen Block mehr an diesen Empfänger, bis `file-resume`
  oder ein Ende kommt; die Pause hat keine Frist (auch `END_WAIT_MS` läuft erst nach dem letzten Block).
  Ältere Versionen kennen beides nicht und ignorieren es.
- **Daten:** Nach `file-accept` öffnet der **Absender** einen DataChannel `file:<id>` (geordnet, zuverlässig,
  nicht ausgehandelt). Er schickt Blöcke zu 64 KB als ArrayBuffer, Gegendruck über `bufferedAmountLowThreshold`
  (Schwelle 1 MB, höchstens 4 MB im Puffer). Den Kanal schließt er nicht selbst (siehe Ende). Kanäle mit
  Namen, zu dem kein angenommenes Angebot passt, schließt der Empfänger sofort.
- **Ende:** Der **Empfänger** schließt den Kanal, sobald genau `size` Bytes da sind (bei 0 Byte sofort), und
  ist fertig. Mehr Bytes als `size` = Abbruch. Schließt der Kanal vorher = „unvollständig“. Keine Prüfsumme
  (siehe unten). Grund: Schließt der Absender direkt nach dem Senden, verwirft Chrome beim Empfänger oft noch
  Ungelesenes. Der Absender wartet nach dem letzten Block, bis sein Sendepuffer leer ist; schließt dann der
  Empfänger, gilt die Übertragung als gesendet (schließt er vorher, als abgebrochen). Schließt der Empfänger
  nicht, schließt der Absender 30 s nach dem Leeren des Puffers selbst (`END_WAIT_MS`).
- **Vorrang:** Datenkanäle mit `priority: 'very-low'`, wo unterstützt. Ton bleibt `high`, `ctl` ist
  ausgehandelt und klein.
- **Gleichzeitig:** Mehrere Übertragungen laufen parallel; je Peer höchstens 3 gleichzeitig sendend, weitere
  warten in einer Schlange (Absenderseite).
- **Peer geht** (Link entfernt oder ersetzt): Alle Übertragungen mit ihm enden als „abgebrochen“.

### Warum keine Prüfsumme

DataChannels sind zuverlässig und geordnet (SCTP), DTLS schützt jedes Paket gegen Verfälschung, und der Kanal ist
über die SDP-Bindung an die Identität gebunden (Spec §4). Ein Größenvergleich fängt Abbruch und Programmfehler.
SHA-256 bräuchte eine WASM-Hash-Bibliothek (WebCrypto streamt nicht) und sichert nichts zusätzlich ab.

### Grenzen

- Auto-Annahme: Bild-MIME aus der Liste und `size ≤ 10 MB`. Der Empfänger prüft das selbst, nicht der Absender.
- Stufe 1, Empfang im Speicher: Annehmen über 500 MB zeigt vorher eine Warnung („bleibt im Arbeitsspeicher“),
  über 2 GB ist Annehmen im Speicher gesperrt („zu groß für diesen Browser“). Mit Stufe 2 entfallen die Sperren
  dort, wo auf die Platte gestreamt werden kann.
- Angebote ohne Antwort verfallen nach 10 Minuten auf beiden Seiten.
- Nach der Annahme hat nur ein **auto-angenommenes Bild** eine Frist: Kommt sein Kanal nicht binnen 10 Minuten,
  verfällt es und gibt das Budget frei. Von Hand Angenommenes wartet ohne Frist, denn der Absender hält es
  womöglich in seiner Schlange (höchstens 3 gleichzeitig); Abbrechen bleibt möglich, geht der Absender, endet
  es als „abgebrochen“.
- Auto-Annahme hat eine Obergrenze je Peer, die der Empfänger selbst führt: höchstens 2 automatisch angenommene
  Bilder gleichzeitig in Übertragung und höchstens 100 MB automatisch angenommene Bilder insgesamt im Speicher.
  Darüber wird nicht still abgelehnt, sondern wieder gefragt (Eintrag mit „Annehmen“). Ebenso je Peer höchstens
  20 offene Angebote; weitere lehnt der Empfänger mit `file-cancel` ab. *(Entscheidung des Entwurfs nach Prüfung.)*

### Oberfläche

Alles im bestehenden Chat (`ui/chat.ts`, Tab „Nachrichten“), keine neue Ansicht.

```
 Bert                                   14:02
 ┌──────────────────────┐
 │   [Bildschirmfoto]    │   ← Vorschau, max. 240 px hoch; Klick = groß
 └──────────────────────┘
 Speichern

 Du · nur an Bert                       14:03
 📄 savegame.zip · 312 MB
 ▓▓▓▓▓▓▓▓░░░░░░  58 %          Abbrechen

 Anna                                   14:05
 📄 installer.exe · 1,2 GB
 Annehmen   Ablehnen
```

- Chat-Zeile: Büroklammer links vom Empfänger-Symbol öffnet den Dateidialog (mehrfach).
- Einfügen (`paste`) im Textfeld: enthält die Zwischenablage Dateien/Bilder, werden sie gesendet und der
  Text-Einfügen-Standard unterdrückt, sofern der mitgelieferte Text nur Beiwerk ist: leer, eine einzelne
  http(s)-URL (Safari/Firefox „Bild kopieren“) oder die Dateinamen (Finder-Kopie). Echter Text (etwa eine
  Auswahl aus Word oder einer Webseite) wird eingefügt, gesendet wird dann nichts. Reiner Text wie bisher.
- Ziehen auf den Chat-Bereich zeigt eine Ablage-Fläche „Hier ablegen zum Senden“. Abgelegte Ordner werden nicht
  gesendet; dafür erscheint der Hinweis „Ordner können nicht gesendet werden.“
- Eingefügte Bilder ohne Namen heißen `bild-JJJJ-MM-TT-HHMMSS.png`.
- Großansicht: einfache Überlagerung mit dem Bild, Schließen per Klick/Escape, „Speichern“.
- „Speichern“: Browser per `<a download>` aus dem Blob; App über die Plattformschicht (Dialog + Schreiben).
  Scheitert es, erscheint im Chat „Speichern fehlgeschlagen.“
- Zustände am Eintrag: angeboten, wartet, läuft (Prozent), fertig, abgelehnt, abgebrochen, unvollständig.
  Bei „an alle“ zeigt der Absender-Eintrag einen gemeinsamen Fortschritt und die Zahl der Empfänger.
- Ungelesen-Punkt und Ton „Nachricht“ wie bei Kurznachrichten.
- CSP in Web und App: `img-src` um `blob:` ergänzen.

### Stufe 2: Empfang auf die Platte

Stand: umgesetzt; Handprobe „Datei > 1 GB Browser ↔ App“ offen.

- App: Plattformschicht bekommt einen Schreib-Stream in den Download-Ordner (Rust-Befehl oder
  `tauri-plugin-fs` mit eng gefassten Rechten nur für `$DOWNLOAD`), Name bei Kollision mit „ (2)“ ergänzt.
  Unfertige Dateien heißen `<name>.part` und werden bei Abbruch gelöscht.
- Chromium: `showSaveFilePicker` beim Annehmen, Blöcke per `FileSystemWritableFileStream`.
- Sonst (Firefox, Safari): Speicher wie Stufe 1, mit den Grenzen oben.
- Bilder bleiben immer im Speicher (Vorschau).
- Flusssteuerung: Ist das Ziel langsamer als das Netz (in der App gehen die Schreibdaten als JSON über IPC),
  zählt der Empfänger, was empfangen, aber noch nicht geschrieben ist. Über 32 MB schickt er einmal
  `file-pause`, unter 8 MB wieder einmal `file-resume`. Über 256 MB (der Absender bremst nicht, etwa eine
  ältere Version) bricht er ab: `file-cancel`, Ziel verwerfen, Anzeige „Die Platte kommt nicht hinterher,
  Übertragung abgebrochen.“ (`TransferView.reason` statt „abgebrochen“). Nach einem Abbruch entfallen noch
  nicht begonnene Schreibvorgänge.
- Chromium: Beim Verwerfen wird auch die im Dialog angelegte Datei entfernt (`handle.remove()`, wo vorhanden).
- Mit Datei-Ziel entfallen Warnung ab 500 MB und Sperre über 2 GB. Der Empfänger hält nie mehr als `size` Bytes
  an; mehr bricht ab und verwirft das Ziel. Sind alle Bytes da, wird nur noch geschlossen („wird gespeichert …“,
  kein Abbrechen mehr); danach „gespeichert in Downloads/<name>“ (App) bzw. „gespeichert“ (Chromium), ohne
  „Speichern“-Knopf.
- Tatsächliche Rechte der App (`capabilities/default.json`): `fs:allow-open`, `fs:allow-write`,
  `fs:allow-rename`, `fs:allow-remove` und `fs:allow-exists`, jeweils nur mit Scope `$DOWNLOAD/**`; der Ordner
  kommt aus `downloadDir()`. Kein eigener Rust-Befehl.

## Festgelegt nach Prüfung

- App: `dragDropEnabled: false` im Fenster, damit HTML5-Ziehen und -Ablegen im WebView ankommt.
- App: Rechte für Binärdateien (`fs:allow-write-file` bzw. eigener Befehl) ergänzen, heute gibt es nur Text.
- CSP der App und des Webs: `img-src` um `blob:` ergänzen.
- `file-cancel` und Schließen des Kanals können sich kreuzen: Was zuerst kommt, bestimmt den Endzustand,
  Späteres wird ignoriert.
- Vorschau nur, wenn das Bild dekodiert (`img.decode()`); sonst erscheint es als normale Datei mit „Speichern“.
  Beim Speichern passt die Endung zum geprüften MIME.
- Bricht jemand den Speichern-Dialog (Stufe 2, Chromium) ab, gilt das als Ablehnen, nicht als Rückfall auf den
  Speicher.

## Dem Builder überlassen

- Aufteilung in Module (Vorschlag: `mesh/file-transfer.ts` für Protokoll und Zustände, rein und testbar;
  `ui/chat.ts` bzw. ein neues `ui/chat-files.ts` für die Einträge).
- Lesen der Quelldatei in Blöcken (`Blob.slice` + `arrayBuffer()` oder `stream()`).
- Formatierung der Größen (deutsch, „1,2 GB“).
- Tests: Unit für Protokoll-Parser, Zustandsmaschine, Grenzen; E2E für Einfügen eines Bildes, Datei mit
  Annehmen/Ablehnen/Abbruch, ältere Version ohne `file`.
