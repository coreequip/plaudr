# Chat-Verlauf auf dem Gerät (Design, kurz)

## Absicht

Nachrichten und Bilder eines Raums sollen beim nächsten Betreten noch da sein. Der Server bekommt keine
neue Aufgabe, gespeichert wird nur im Client: im Browser wie in der App. In den Einstellungen sieht man, wie
viel Platz der Verlauf belegt, und kann Älteres oder alles löschen.

**Ziele:** Verlauf je Raum mit Text, Privatnachrichten und Bildern; automatisches Aufräumen; Löschen von Hand.
**Nicht-Ziele:** Abgleich zwischen Geräten, Verschlüsselung auf der Platte (der Schlüssel läge neben den
Daten), Hinweis an die anderen, dass jemand speichert, Inhalte großer Dateien im Verlauf.
**Anti-Ziel:** Der Verlauf darf das Gespräch nie bremsen oder kaputtmachen. Ein Speicherfehler ist eine
Hinweiszeile, kein Abbruch.

## Ansätze

1. **IndexedDB im Client (gewählt).** Gibt es im Browser und in der Tauri-WebView, nimmt Blobs direkt auf,
   Kontingent reicht für Bilder. Ein Code für beide Plattformen.
2. localStorage: 5 MB, nur Text, synchron. Für Bilder unbrauchbar.
3. SQLite über ein Tauri-Plugin: nur in der App, zweiter Codepfad. Kein Vorteil, den der Verlauf braucht.

## Entscheidungen des Nutzers

- Verlauf ist **überall standardmäßig an**, auch im Browser.
- Kein Hinweis an andere Teilnehmer, keine `caps`-Erweiterung.
- Keine Verschlüsselung der gespeicherten Daten.

## Design (eigene Festlegungen, korrigierbar)

- **Schlüssel ist die `roomId`** aus `deriveRoom` (Hash), nie das Raumgeheimnis selbst.
- **Gespeichert wird:** jede Nachricht (eigene und empfangene) mit Zeit, Absendername, `mine`, `priv`,
  `toName`, Text. Bilder, die inline erscheinen (empfangene Auto-Bilder, eigene gesendete Bilder), als Blob.
  Andere Dateien nur als Zeile „Datei name (Größe)“ mit Ausgang (gesendet, empfangen, abgelehnt,
  abgebrochen), ohne Inhalt. Hinweiszeilen (`notice`) werden nicht gespeichert.
- **Anzeige:** Beim Betreten stehen die letzten 300 Einträge des Raums gedimmt über dem neuen Gespräch,
  mit Datumstrennern („Gespräch vom 17.12.“); darüber „Frühere anzeigen“ lädt die nächsten 300. Verlauf
  zählt nicht als ungelesen. Bildvorschauen (Object-URLs) werden erst beim Anzeigen erzeugt und beim
  Verlassen freigegeben.
- **Einstellungen**, eigener Abschnitt „Chat-Verlauf“:
  - Schalter „Verlauf auf diesem Gerät speichern“ (Standard an). Aus heißt: nichts Neues speichern, nichts
    anzeigen; Vorhandenes bleibt bis zum Löschen.
  - „Belegt: 34 MB in 6 Räumen“ (Summe der eigenen Einträge, nicht `storage.estimate`, das auch anderes zählt).
  - „Automatisch löschen nach“ 7 / 30 / 90 Tagen / nie, **Standard 30 Tage**. Aufgeräumt wird beim Start und
    danach einmal täglich.
  - Knöpfe „Älter als 30 Tage löschen“ (folgt der Auswahl, bei „nie“ 30 Tage) und „Ganzen Verlauf löschen“.
- **Raum aus der Liste entfernen** löscht auch seinen Verlauf.
- Beim ersten Speichern `navigator.storage.persist()` anfragen; Ablehnung wird hingenommen.
- **Speicher voll oder IndexedDB nicht verfügbar** (privates Fenster): einmal je Gespräch die Hinweiszeile
  „Der Verlauf konnte nicht gespeichert werden.“, das Gespräch läuft weiter.
- Mehrere Tabs: `tab-lock` erlaubt ohnehin nur ein Gespräch je Browser.

## Für den Bauenden offen

- Schema der Datenbank (Stores, Indizes auf `[roomId, ts]` und `ts`), Versionierung.
- Test der Speicherschicht in Vitest (node): `fake-indexeddb` als Dev-Abhängigkeit, Version älter als zwei
  Wochen, oder eine schmale eigene Schnittstelle mit Speicher-Fake.
