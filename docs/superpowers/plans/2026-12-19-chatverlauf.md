# Chat-Verlauf auf dem Gerät Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nachrichten, Bilder und Dateizeilen eines Raums bleiben im Client (IndexedDB) erhalten, werden beim
Betreten gedimmt angezeigt und lassen sich in den Einstellungen aufräumen.

**Architecture:** Eine Speicherschicht `src/history/store.ts` über IndexedDB, eine reine Abbildung
`src/history/record.ts` von Chat-Ereignissen auf Einträge, Darstellung in `ui/chat.ts` (`chat.history`),
Einstellungsabschnitt in `ui/settings-view.ts`, Verdrahtung in `main.ts`. Browser und App teilen den Code.

**Tech Stack:** TypeScript, Vite, Vitest (Umgebung node), Playwright, IndexedDB; neu nur `fake-indexeddb@6.2.8`
(dev, vom 2026-11-08).

**Spec:** `docs/superpowers/specs/2026-12-19-chatverlauf-design.md`

## Global Constraints

- Verlauf standardmäßig **an**, im Browser wie in der App. Kein Hinweis an andere, keine `caps`-Änderung.
- Keine Verschlüsselung der gespeicherten Daten.
- Schlüssel des Raums ist die `roomId` aus `deriveRoom(secret)`, nie das Geheimnis.
- Gespeichert: Nachrichten (eigene, empfangene, privat), Inline-Bilder als Blob, andere Dateien nur als Zeile
  ohne Inhalt. Nicht gespeichert: Hinweiszeilen (`notice`).
- Anzeige: letzte **300** Einträge, „Frühere anzeigen“ lädt die nächsten 300; Datumstrenner
  „Gespräch vom 17.12.“; Verlauf zählt nicht als ungelesen.
- Aufräumen: 7 / 30 / 90 Tage / nie, Standard **30**; beim Start und danach alle 24 h.
- Speicherfehler oder kein IndexedDB: einmal je Gespräch die Hinweiszeile
  **„Der Verlauf konnte nicht gespeichert werden.“**; das Gespräch läuft weiter.
- Raum aus der Liste entfernen löscht seinen Verlauf.
- Texte duzen, deutsch. Commits einzeilig, deutsch, im Stil von
  `git log` (Aussagesatz, kein Präfix), ohne KI-Hinweis.
- Tests: `npm test` (Vitest, node), `npx tsc --noEmit`, E2E unter `caffeinate -d -u npx playwright test …`.

## Review Focus

1. **Bild kam an, Blob ist schon freigegeben:** Der Verlauf muss den Blob vor `chat.dispose()` gespeichert haben;
   gespeichert wird beim Zustandswechsel auf `done`, nicht beim Verlassen. Test in Task 2.
2. **Gleiche Übertragung meldet `done` mehrfach** (Fortschritt + Ende): genau ein Eintrag (Schlüssel aus
   Übertragungs-ID). Test in Task 1/2.
3. **Privates Fenster / IndexedDB wirft beim Öffnen:** `openHistory` liefert ein Objekt, dessen Schreibzugriffe
   scheitern, ohne zu werfen, und einmal `onError` melden. Test in Task 1.
4. **Verlauf ausgeschaltet:** weder speichern noch anzeigen, vorhandene Daten bleiben. Test in Task 4 (E2E).
5. **Zwei Räume:** Verlauf von Raum A erscheint nie in Raum B; Raum entfernen löscht nur A. Test in Task 1 und 4.

---

### Task 1: Speicherschicht

**Files:**
- Create: `web/src/history/store.ts`
- Test: `web/src/history/store.test.ts`
- Modify: `web/package.json`, `web/package-lock.json` (devDependency `"fake-indexeddb": "6.2.8"`, exakt)

**Interfaces:**
- Produces:
```ts
export type FileOutcome = 'sent' | 'received' | 'declined' | 'cancelled' | 'failed';
export interface HistoryEntry {
  key: string;            // `${roomId}:${id}`, Primärschlüssel
  roomId: string;
  ts: number;             // ms seit Epoche
  mine: boolean;
  who: string;            // Anzeigename des Absenders zum Zeitpunkt; bei mine 'du'
  priv: boolean;
  toName: string | null;  // nur bei mine && priv
  text?: string;          // Nachricht
  file?: { name: string; size: number; mime: string; outcome: FileOutcome };
  image?: Blob;           // nur bei Inline-Bildern
}
export interface HistoryUsage { bytes: number; rooms: number; }
export interface HistoryStore {
  put(e: HistoryEntry): Promise<void>;                     // überschreibt gleichen key
  /** Neueste zuerst bis `limit`, nur ts < before (Standard: unendlich); Rückgabe aufsteigend nach ts. */
  list(roomId: string, limit: number, before?: number): Promise<HistoryEntry[]>;
  prune(olderThan: number): Promise<void>;                 // löscht ts < olderThan, alle Räume
  clearRoom(roomId: string): Promise<void>;
  clearAll(): Promise<void>;
  usage(): Promise<HistoryUsage>;
}
export function entryBytes(e: HistoryEntry): number;       // Textlängen in UTF-16 × 2 + image.size + 200
export function openHistory(idb?: IDBFactory): Promise<HistoryStore>;
```
- DB-Name `plaudr-history`, Version 1, Store `entries` (keyPath `key`), Indizes `room_ts` auf `['roomId','ts']`
  und `ts` auf `ts`. `usage` läuft per Cursor über alle Einträge (Summe `entryBytes`, Anzahl verschiedener roomIds).
- Scheitert das Öffnen (kein `indexedDB`, Fehler, blockiert), liefert `openHistory` einen Speicher, dessen
  Methoden mit Fehler ablehnen (`put`/`prune`/`clear*`) bzw. leer liefern (`list` → `[]`, `usage` → `{0,0}`);
  `openHistory` selbst lehnt nie ab.

- [ ] **Step 1: Failing tests** in `store.test.ts` mit `new IDBFactory()` aus `fake-indexeddb` je Test:
  - `put/list`: drei Einträge in Raum `r1`, einer in `r2`; `list('r1', 300)` liefert die drei aufsteigend nach `ts`.
  - `list` mit `limit 2` liefert die **neuesten** zwei, aufsteigend; `before = ts des ältesten davon` liefert den Rest.
  - `put` mit gleichem `key` zweimal → ein Eintrag (zweiter Stand gewinnt).
  - `prune(t)` entfernt ts < t in beiden Räumen, ts = t bleibt.
  - `clearRoom('r1')` lässt `r2` stehen; `clearAll()` leert alles.
  - `usage()` mit einem Bild-Blob von 1000 Bytes und Text `'hallo'`: `bytes === 1000 + 200 + 10 + 200 + …` laut
    `entryBytes`-Formel, `rooms === 2`.
  - `openHistory(kaputteFactory)` (deren `open` wirft): `list` → `[]`, `put` lehnt ab, `openHistory` löst auf.
- [ ] **Step 2:** `npx vitest run src/history/store.test.ts` → FAIL (Modul fehlt).
- [ ] **Step 3:** `fake-indexeddb@6.2.8` mit `npm i -D -E fake-indexeddb@6.2.8` installieren; `store.ts`
  implementieren (Promise-Hüllen um IDBRequest/Transaktion, `oncomplete` abwarten).
- [ ] **Step 4:** Test PASS, `npx tsc --noEmit` sauber.
- [ ] **Step 5:** Commit `Chat-Verlauf: Speicher in IndexedDB je Raum`.

### Task 2: Abbildung der Chat-Ereignisse und Einstellungen

**Files:**
- Create: `web/src/history/record.ts`, Test `web/src/history/record.test.ts`
- Modify: `web/src/ui/prefs.ts`, `web/src/ui/prefs.test.ts`

**Interfaces:**
- Consumes: `HistoryEntry`, `FileOutcome` (Task 1); `TransferView`, `TransferState` (`mesh/transfers.ts`);
  `IMAGE_MIMES` (`mesh/file-transfer.ts`).
- Produces:
```ts
export function msgEntry(roomId: string, id: string, ts: number,
  m: { mine: boolean; who: string; priv: boolean; toName: string | null; text: string }): HistoryEntry;
/** null, solange die Übertragung nicht beendet ist ('offered' | 'waiting' | 'running'). */
export function transferEntry(roomId: string, ts: number, v: TransferView, who: string, toName: string | null): HistoryEntry | null;
export const HISTORY_DAYS = [7, 30, 90, 0] as const;   // 0 = nie
export type HistoryDays = (typeof HISTORY_DAYS)[number];
export const DAY_MS = 86_400_000;
export function pruneBefore(days: HistoryDays, now: number): number | null; // null bei 0
```
- `transferEntry`: key `${roomId}:f:${v.id}`; outcome: `done` → out `'sent'`, in `'received'`; `declined` →
  `'declined'`; `cancelled`/`expired` → `'cancelled'`; `incomplete` → `'failed'`. `image` = `v.blob` nur wenn
  `state === 'done'`, `v.blob` gesetzt und (`v.auto` oder `IMAGE_MIMES.includes(v.mime)`). Nachrichten-key
  `${roomId}:m:${id}`.
- `UiPrefs` bekommt `history: boolean` (Standard `true`) und `historyDays: HistoryDays` (Standard `30`); `loadPrefs`
  prüft beide wie die übrigen Felder.

- [ ] **Step 1: Failing tests**:
  - `transferEntry` für `running` → `null`; für `done`/in/auto mit Blob → `file.outcome 'received'`, `image` ist der
    Blob; für `done`/in mit `savedAs` und `blob null` → kein `image`; für `declined` → `'declined'`, kein `image`;
    `expired` → `'cancelled'`; `incomplete` → `'failed'`.
  - Zweimal `transferEntry` für dieselbe `v.id` → gleicher `key`.
  - `pruneBefore(30, now) === now - 30 * DAY_MS`, `pruneBefore(0, now) === null`.
  - `loadPrefs` ohne gespeicherte Werte → `history true, historyDays 30`; `historyDays 45` → `30`; `history 'ja'` → `true`.
- [ ] **Step 2:** FAIL. **Step 3:** implementieren. **Step 4:** `npm test` PASS, `tsc` sauber.
- [ ] **Step 5:** Commit `Chat-Verlauf: Einträge aus Nachrichten und Übertragungen, Einstellungen`.

### Task 3: Darstellung im Chat

**Files:**
- Modify: `web/src/ui/chat.ts`, `web/src/ui/chat.test.ts`, `web/src/style.css`

**Interfaces:**
- Consumes: `HistoryEntry` (Task 1); `showLightbox`, `saveName`, `formatSize` (bestehend; `showLightbox` bei Bedarf
  aus `chat-files.ts` exportieren).
- Produces:
```ts
export function dayLabel(ts: number): string;   // 'Gespräch vom 17.12.' (de-DE, Tag.Monat.)
// in Chat:
/** Setzt Verlauf über die bisherigen Einträge; `more` lädt Älteres oder liefert [] (dann verschwindet der Knopf). */
history(entries: HistoryEntry[], more: (() => Promise<HistoryEntry[]>) | null): void;
```
- Verlaufseinträge sind `li.msg.past` (gedimmt per CSS, `opacity: .6`), stehen vor allen neuen Einträgen, zeigen
  die gespeicherte Uhrzeit (`ts`) statt der aktuellen, behalten „Kopieren“ und Links. Vor jedem neuen Kalendertag
  ein `li.msg-day` mit `dayLabel`. Dateizeilen: Name, Größe, Ausgang („gesendet“, „empfangen“, „abgelehnt“,
  „abgebrochen“, „fehlgeschlagen“). Bilder: `img.file-preview` aus Object-URL, Klick öffnet die Lightbox mit
  „Speichern“; URLs gibt `dispose()` frei. Ganz oben `button.chat-more` „Frühere anzeigen“, solange `more` nicht
  null ist und der letzte Aufruf Einträge brachte; neue ältere Einträge kommen über die vorhandenen, ohne zu
  scrollen. `history` erhöht den Ungelesen-Zähler nie und versteckt `#chat-empty`, wenn Einträge da sind.
- `entry()` bekommt einen optionalen Zeitparameter; `add` bleibt für Live-Nachrichten wie bisher.

- [ ] **Step 1:** Failing test `dayLabel(new Date(2026, 11, 17, 9).getTime()) === 'Gespräch vom 17.12.'`.
- [ ] **Step 2:** FAIL. **Step 3:** `dayLabel` und `history` implementieren. **Step 4:** `npm test`, `tsc` PASS
  (das DOM prüft Task 4 per E2E).
- [ ] **Step 5:** Commit `Chat-Verlauf: frühere Nachrichten gedimmt mit Datumstrennern`.

### Task 4: Verdrahtung, Einstellungen, E2E, Doku

**Files:**
- Modify: `web/src/main.ts`, `web/src/ui/chat.ts` (Hooks), `web/src/ui/settings-view.ts`, `web/index.html`,
  `web/src/ui/rooms-view.ts`, `web/src/style.css`, `docs/spec.md` (§14.4 Kurznachrichten: Absatz „Verlauf“)
- Create: `web/e2e/history.spec.ts`

**Interfaces:**
- Consumes: alles aus Task 1 bis 3.
- `ChatOptions` bekommt `onSent?(text: string, to: string | null, toName: string | null): void`; `main.ts`
  speichert dort und in `chat.received`-Aufrufstelle (`mesh.onMsg`, ID = `m.id`) und bei jedem `chat.transfer(v)`
  über `transferEntry` (Absendername `nameOf(v.peers[0])`, eigene `'du'`). `ts = Date.now()`. Eigene Nachrichten
  bekommen `randomBase64url(9)` als ID.
- Ein Speicher je Seite: `openHistory()` einmal beim Start (Promise im Modul). Beim Beitritt nach `deriveRoom`:
  wenn `prefs.history`, `list(roomId, 300)` → `chat.history(…, more)`; `more` lädt `list(roomId, 300, ältestesTs)`.
  Jeder `put`-Fehler: beim ersten im Gespräch `chat.notice('Der Verlauf konnte nicht gespeichert werden.')`, sonst
  nur `console.warn`. Ist `prefs.history` aus: nichts lesen, nichts schreiben.
- Aufräumen: beim Start und per `setInterval` alle 24 h `prune(pruneBefore(days, Date.now()))`, bei `null` nicht.
  Beim ersten erfolgreichen `put` einmal `navigator.storage?.persist?.()`, Ergebnis egal.
- `RoomsViewOptions` bekommt `removed(secret: string): void`; `main.ts` leitet `deriveRoom(secret)` ab und ruft
  `clearRoom(roomId)`.
- Einstellungen, neuer Abschnitt nach „START“ in `index.html`:
```html
<section class="set-card" aria-labelledby="set-history">
  <span id="set-history" class="section-label">CHAT-VERLAUF</span>
  <label class="check set-check"><input id="history-on" type="checkbox" /> Verlauf auf diesem Gerät speichern</label>
  <label class="set-row">Automatisch löschen nach
    <select id="history-days"><option value="7">7 Tagen</option><option value="30">30 Tagen</option>
    <option value="90">90 Tagen</option><option value="0">nie</option></select></label>
  <span id="history-usage" class="hint"></span>
  <div class="row">
    <button id="history-prune" class="tall grow-1"></button>
    <button id="history-clear" class="tall grow-1">Ganzen Verlauf löschen</button>
  </div>
</section>
```
  `#history-usage`: „Belegt: 34 MB in 6 Räumen“ (`formatSize(bytes)`, „1 Raum“ im Singular, bei 0 „Noch kein Verlauf
  gespeichert.“), aktualisiert bei `show()` und nach jedem Löschen. `#history-prune` heißt „Älter als N Tage
  löschen“ mit N aus der Auswahl, bei „nie“ 30. `SettingsOptions` bekommt `history(): { usage(): Promise<HistoryUsage>;
  prune(days: number): Promise<void>; clearAll(): Promise<void> }`. Löschen im laufenden Gespräch entfernt die
  `li.msg.past` nicht (gilt ab dem nächsten Beitritt), keine Sonderbehandlung.

- [ ] **Step 1: E2E `history.spec.ts`** (zwei Kontexte wie in `chat.spec.ts`, Helfer aus `helpers.ts`,
  `closeContexts` nach jedem Test):
  - A und B im Raum, A schreibt „hallo verlauf“, B antwortet „zurück“; A verlässt und betritt den Raum neu
    (Neuladen) → bei A zwei `li.msg.past` mit beiden Texten und ein `li.msg-day`; Ungelesen-Zähler bleibt 0.
  - A sendet ein kleines PNG (Fixture aus `files.spec.ts`), Neuladen → `li.msg.past img.file-preview` sichtbar.
  - Einstellungen: `#history-usage` enthält „in 1 Raum“; „Ganzen Verlauf löschen“ → „Noch kein Verlauf gespeichert.“;
    Raum neu betreten → kein `li.msg.past`.
  - Schalter aus, Nachricht schreiben, neu betreten → kein `li.msg.past`.
  - Zweiter Raum: dort kein Verlauf aus dem ersten; ersten Raum in der Liste entfernen → `usage` zeigt 0 Räume.
- [ ] **Step 2:** `caffeinate -d -u npx playwright test e2e/history.spec.ts` → FAIL.
- [ ] **Step 3:** Verdrahtung, Einstellungen, Raumliste umsetzen; `docs/spec.md` §14.4 um den Verlauf ergänzen
  (lokal, IndexedDB, Standard an, 30 Tage, was gespeichert wird).
- [ ] **Step 4:** `npm test`, `npm run build`, `caffeinate -d -u npx playwright test` (gesamt) grün.
- [ ] **Step 5:** Commit `Chat-Verlauf: gespeichert, beim Betreten gezeigt, in den Einstellungen aufräumbar`.
