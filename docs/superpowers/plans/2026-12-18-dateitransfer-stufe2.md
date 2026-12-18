# P2 Dateitransfer Stufe 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Angenommene Dateien beim Empfang direkt auf die Platte schreiben (App: Download-Ordner, Chromium: Speichern-Dialog), damit Dateien über 1 GB ohne Arbeitsspeicher-Grenze ankommen.

**Architecture:** `Transfers.accept` bekommt optional ein Ziel (`FileSink`); mit Ziel gehen die Blöcke der Reihe nach dorthin statt in den Speicher. Die Plattformschicht liefert das Ziel (`Platform.openSink`), `main.ts` fragt es beim Annehmen ab. Bilder und Browser ohne Datei-Ziel bleiben bei Stufe 1.

**Tech Stack:** TypeScript, WebRTC DataChannels, File System Access API (`showSaveFilePicker`), Tauri 2 `@tauri-apps/plugin-fs` (`open`, `rename`, `remove`, `exists`) und `@tauri-apps/api/path` (`downloadDir`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-dateitransfer-design.md`, Abschnitt „Stufe 2: Empfang auf die Platte“ (Stufe 1 ist umgesetzt, Code in `web/src/mesh/transfers.ts`, `web/src/ui/chat-files.ts`, `web/src/main.ts`).

## Global Constraints

- Arbeit direkt auf `main`, nach jedem Task committen; Commit-Nachricht eine deutsche Zeile (Aussage, kein Präfix), kein KI-Hinweis, nichts pushen, git-Identität nicht überschreiben.
- App: Ziel ist der Download-Ordner (`downloadDir()`), ohne Dialog. Name bei Kollision mit „ (2)“, „ (3)“ … vor der letzten Endung. Unfertig heißt die Datei `<name>.part`; fertig wird sie umbenannt; bei Abbruch wird `.part` gelöscht.
- App-Rechte eng: `fs`-Rechte für Öffnen/Schreiben/Umbenennen/Löschen/Existenz nur mit Scope `$DOWNLOAD/**`.
- Chromium (`'showSaveFilePicker' in window`): Speichern-Dialog beim Annehmen, Blöcke per `FileSystemWritableFileStream`. Dialog abgebrochen = Ablehnen (`file-cancel`).
- Sonst (Firefox, Safari): Speicher wie Stufe 1 mit Warnung ab 500 MB und Sperre über 2 GB.
- Auto-angenommene Bilder bleiben immer im Speicher (Vorschau).
- Mit Datei-Ziel gelten Warnung und 2-GB-Sperre nicht.
- Der Empfänger hält nie mehr als `size` Bytes an; mehr → Abbruch, Ziel verwerfen.
- Unit: `cd web && npx vitest run`; Typen: `npx tsc --noEmit`; E2E: `caffeinate -d -u npx playwright test <datei>`; Rust: `cd desktop/src-tauri && cargo check --offline`.

## Review Focus

- Schreiben auf die Platte langsamer als das Netz (USB-Stick, volle Platte): Blöcke stauen sich nur in der Schreibkette; ein Schreibfehler bricht ab, meldet `file-cancel`, löscht `.part` — Test in Task 1 (Fehler) und Task 2 (`.part` gelöscht).
- Gegenstelle geht oder bricht ab, während noch Schreibvorgänge laufen: Ziel wird nach dem letzten ausstehenden Schreiben verworfen, nicht mittendrin geschlossen — Test in Task 1.
- Zwei gleichnamige Dateien kurz hintereinander in der App: zweite wird „ (2)“, keine überschreibt die andere — Test in Task 2.
- Verlassen des Gesprächs während einer Übertragung auf die Platte: `.part` wird gelöscht bzw. der Stream abgebrochen — Test in Task 1 (`dispose` ruft `abort`).
- Name, der nach `safeName` leer wäre oder nur Endung hat: Nummerierung bleibt sinnvoll (`datei (2)`) — Test in Task 2.

---

### Task 1: Datei-Ziel in Transfers

**Files:**
- Modify: `web/src/mesh/transfers.ts`
- Test: `web/src/mesh/transfers.test.ts`

**Interfaces:**
- Produces:

```ts
/** Ziel für den Empfang auf die Platte. write wird nie parallel aufgerufen. */
export interface FileSink {
  write(chunk: ArrayBuffer): Promise<void>;
  /** Fertig: Datei endgültig machen (z. B. .part umbenennen). */
  close(): Promise<void>;
  /** Abbruch: Unfertiges verwerfen. Wirft nie. */
  abort(): Promise<void>;
  /** Wo es landet, für die Anzeige (z. B. „Downloads/a (2).zip“ oder der gewählte Name). */
  readonly label: string;
}
```

  - `Transfers.accept(id: string, sink?: FileSink): void` — mit `sink` entfällt die `too-big`-Sperre.
  - `TransferView.savedAs: string | null` — nach `done` mit Ziel `sink.label`, sonst `null`; `blob` bleibt dann `null`.
  - Die Beendigung mit Ziel: `done` erst, wenn alle Schreibvorgänge und `sink.close()` erfüllt sind.

- [ ] **Step 1: Failing tests** (Fake-Sink, der Aufrufe protokolliert und optional verzögert/wirft):
  - `'mit Ziel: Blöcke gehen der Reihe nach ins Ziel, done nach close, kein Blob, savedAs = label'`
  - `'mit Ziel: auch über 2 GB annehmbar'` (Angebot `size = 3 * 1024 ** 3`, `accept(id, sink)` → `running`)
  - `'mit Ziel: langsames write — done erst, wenn alle Schreibvorgänge und close durch sind'`
  - `'mit Ziel: write wirft → file-cancel an den Absender, abort aufgerufen, Zustand cancelled'`
  - `'mit Ziel: Absender bricht ab, während Schreibvorgänge ausstehen → abort nach dem letzten ausstehenden write, nie close'`
  - `'mit Ziel: mehr Bytes als angeboten → abort, incomplete'`
  - `'mit Ziel: dispose während running → abort'`
  - `'mit Ziel: 0 Byte → close, done'`
- [ ] **Step 2:** `npx vitest run src/mesh/transfers.test.ts` → rot.
- [ ] **Step 3:** Implementieren: `In` bekommt `sink: FileSink | null` und `writing: Promise<void>` (Kette); `message` hängt `sink.write` an die Kette, statt `chunks` zu füllen; Ende/Abbruch hängen `close`/`abort` an die Kette. Ein Fehler in der Kette beendet als `cancelled` (einmal, erster Endzustand gilt).
- [ ] **Step 4:** grün, `npx tsc --noEmit` sauber.
- [ ] **Step 5: Commit** `Dateitransfer: Empfang in ein Datei-Ziel statt in den Speicher`

### Task 2: Datei-Ziele der Plattform

**Files:**
- Modify: `web/src/platform/platform.ts`, `web/src/platform/web.ts`, `web/src/platform/desktop.ts`, `web/src/mesh/file-transfer.ts`, `desktop/src-tauri/capabilities/default.json`
- Test: `web/src/mesh/file-transfer.test.ts`, `web/src/platform/save-blob.test.ts` (bzw. neue `web/src/platform/sink.test.ts`)

**Interfaces:**
- Consumes: `FileSink` (Task 1).
- Produces:
  - `numberedName(name: string, n: number): string` in `file-transfer.ts` (`n ≤ 1` → unverändert).
  - `Platform.openSink?(fileName: string, size: number): Promise<FileSink | null>` — `null` = Nutzer hat abgebrochen; fehlt die Methode, gibt es kein Datei-Ziel (Stufe 1).
  - Web: `openSink` nur, wenn `'showSaveFilePicker' in window`; `label` = gewählter Dateiname (`handle.name`).
  - Desktop: exportierte, testbare Funktion `downloadSink(fileName: string, deps?): Promise<FileSink>`; `label` = `Downloads/<endgültiger Name>`.

- [ ] **Step 1: Failing tests**:

```ts
test('numberedName', () => {
  expect(numberedName('a.zip', 1)).toBe('a.zip');
  expect(numberedName('a.zip', 2)).toBe('a (2).zip');
  expect(numberedName('archiv.tar.gz', 3)).toBe('archiv.tar (3).gz');
  expect(numberedName('datei', 2)).toBe('datei (2)');
});
```

  Desktop (`vi.mock` für `@tauri-apps/plugin-fs` und `@tauri-apps/api/path`, Muster wie `save-blob.test.ts`):
  - `'downloadSink: schreibt nach <Downloads>/<name>.part und benennt beim close um'`
  - `'downloadSink: Name vergeben (Datei oder .part existiert) → „ (2)“, „ (3)“'`
  - `'downloadSink: abort schließt und löscht .part, wirft nie'`
  
  Web (globales `showSaveFilePicker` gestubbt):
  - `'openSink: Dialog abgebrochen (AbortError) → null'`
  - `'openSink: schreibt über createWritable, close schließt, abort bricht ab'`
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Implementieren. Desktop: `open(partPath, { write: true, create: true, truncate: true })`, `FileHandle.write(new Uint8Array(chunk))` bis alles geschrieben ist (Rückgabewert = geschriebene Bytes), `close` → `handle.close()` + `rename(part, final)`, Nummer so lange erhöhen, bis weder `final` noch `final.part` existiert. `default.json`: `fs:allow-open`, `fs:allow-write`, `fs:allow-rename`, `fs:allow-remove`, `fs:allow-exists` jeweils mit `"allow": [{ "path": "$DOWNLOAD/**" }]`. Web: `showSaveFilePicker({ suggestedName: fileName })`, `AbortError` → `null`, andere Fehler weiterwerfen.
- [ ] **Step 4:** Tests grün, `npx tsc --noEmit` sauber, `cargo check --offline` ohne Fehler.
- [ ] **Step 5: Commit** `Empfang auf die Platte: Download-Ordner in der App, Speichern-Dialog in Chromium`

### Task 3: Annehmen mit Ziel, Anzeige, E2E, Doku

**Files:**
- Modify: `web/src/main.ts`, `web/src/ui/chat-files.ts`, `web/src/ui/chat.ts` (falls nötig), `docs/spec.md` (§10, §11 P2), `docs/superpowers/specs/2026-12-18-dateitransfer-design.md` (Stand Stufe 2)
- Create: `web/e2e/files-disk.spec.ts`
- Test: `web/src/ui/chat-files.test.ts`

**Interfaces:**
- Consumes: `Transfers.accept(id, sink?)`, `TransferView.savedAs` (Task 1); `Platform.openSink` (Task 2).
- Produces:
  - `entryActions(v: TransferView, toDisk: boolean)` — `toDisk`: Plattform hat `openSink`. `offered` → mit `toDisk` immer `['accept', 'decline']`; `done` mit `savedAs` → `[]`.
  - `offerWarning(size: number, toDisk: boolean): string | null` — mit `toDisk` immer `null`.
  - `transferLabel`: `done` mit `savedAs` → `` `${head} · gespeichert in ${savedAs}` `` (Desktop) bzw. `` `${head} · gespeichert` `` wenn `savedAs` keinen `/` enthält.

- [ ] **Step 1: Failing unit tests** in `chat-files.test.ts`:
  - `'mit Ziel: 3 GB annehmbar, keine Warnung'` (`entryActions(offer3GB, true)` = `['accept','decline']`, `offerWarning(3 GB, true)` = null; ohne Ziel weiter `['decline']` und Sperrtext)
  - `'gespeichert: kein Speichern-Knopf, Label nennt den Ort'`
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Implementieren. `main.ts` `transferAction('accept')`: ist die Übertragung kein Auto-Bild und hat die Plattform `openSink`, zuerst `openSink(name, size)` aufrufen — im Browser **synchron im Klick** starten (Nutzeraktivierung für den Dialog), also die bereits aufgelöste Plattform verwenden statt erst auf `platformReady` zu warten; `null` → `transfers.decline(id)`; Fehler → `chat.notice('Speichern fehlgeschlagen.')` und `decline`; sonst `transfers.accept(id, sink)`. `toDisk` an die Einträge durchreichen.
- [ ] **Step 4: E2E** `files-disk.spec.ts` (B bekommt per `addInitScript` ein gestubbtes `window.showSaveFilePicker`, das einen Handle mit `name` und `createWritable()` liefert und die Bytes in `window.__written` sammelt):
  - `'Chromium: angenommene Datei geht in den Speichern-Dialog, Bytes vollständig, kein Speichern-Knopf'` — 5 MB, B nimmt an, Eintrag „gespeichert“, `__written` hat 5 242 880 Bytes und gleiche Prüfsumme wie die Quelle (im Test per `crypto.subtle.digest` beidseitig).
  - `'Speichern-Dialog abgebrochen → abgelehnt beim Absender'` (Stub wirft `AbortError`).
  - `'eingefügtes Bild bleibt Vorschau, nicht im Dialog'` (Stub zählt Aufrufe: 0).
  - `'ohne showSaveFilePicker (wie Firefox): Annehmen landet im Speicher, Speichern-Knopf erscheint'` (Stub per `delete window.showSaveFilePicker`, 300 KB).
- [ ] **Step 5:** `npx vitest run`, `npx tsc --noEmit`, `caffeinate -d -u npx playwright test e2e/files-disk.spec.ts e2e/files.spec.ts` grün; danach Gesamtlauf grün.
- [ ] **Step 6:** Doku: Spec §10 „Stufe 2 umgesetzt“, Handprobe „Datei > 1 GB Browser ↔ App“ als offen; §11 P2 entsprechend; Design-Doc „Stufe 2“ mit den tatsächlichen Rechten.
- [ ] **Step 7: Commit** `Dateitransfer Stufe 2: Annehmen schreibt direkt auf die Platte`
