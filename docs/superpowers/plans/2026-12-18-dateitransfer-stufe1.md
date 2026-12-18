# P2 Dateitransfer Stufe 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dateien und eingefügte Bilder im Chat an andere Teilnehmer übertragen, Empfang im Speicher (Stufe 1).

**Architecture:** Angebot/Antwort laufen als neue Typen über den Kontrollkanal `ctl`; die Bytes über einen
DataChannel `file:<id>` je Übertragung und Empfänger, den der Absender nach `file-accept` öffnet. Eine reine
Entscheidungs-/Formatierungsschicht (`mesh/file-transfer.ts`) und ein Zustandsverwalter (`mesh/transfers.ts`)
sitzen zwischen Mesh und Chat; der Chat zeigt Einträge, Vorschau und Knöpfe.

**Tech Stack:** TypeScript, WebRTC DataChannels, Vitest, Playwright, Tauri 2 (`tauri-plugin-fs`, `tauri-plugin-dialog`).

**Spec:** `docs/superpowers/specs/2026-12-18-dateitransfer-design.md` (Stufe 2 „Empfang auf die Platte“ ist nicht Teil dieses Plans).

## Global Constraints

- Arbeit direkt auf `main`, nach jedem Task committen; Commit-Nachricht eine deutsche Zeile im Stil von `git log` (Aussage, kein Präfix), kein KI-Hinweis.
- Kommentare, Oberflächentexte und Testnamen auf Deutsch, wie im Bestand.
- Blockgröße 64 KB (65 536 B); `bufferedAmountLowThreshold` 1 MB; höchstens 4 MB im Sendepuffer.
- Auto-Annahme: MIME `image/png`, `image/jpeg`, `image/gif`, `image/webp` und `size ≤ 10 MB` (10 485 760 B).
- Je Peer (Empfänger führt Buch): höchstens 2 auto-angenommene Bilder gleichzeitig in Übertragung, höchstens 100 MB auto-angenommene Bilder insgesamt im Speicher, sonst Rückfrage; höchstens 20 offene Angebote, weitere mit `file-cancel` ablehnen.
- Absender: je Peer höchstens 3 gleichzeitig sendende Übertragungen, weitere in Schlange.
- Annehmen über 500 MB: Warnung „bleibt im Arbeitsspeicher“; über 2 GB: Annehmen gesperrt („zu groß für diesen Browser“).
- Angebote ohne Antwort verfallen nach 10 Minuten auf beiden Seiten.
- Keine Prüfsumme; Ende = Kanal geschlossen und genau `size` Bytes empfangen. Mehr als `size` → sofort Abbruch.
- Fähigkeit `caps: ['screen', 'file']` im `hello`.
- Eingefügte Bilder ohne Namen: `bild-JJJJ-MM-TT-HHMMSS.<ext>`.
- Flüchtig: beim Verlassen alle Blobs/Object-URLs freigeben, nichts speichern.
- Unit: `cd web && npx vitest run`; Typen: `cd web && npx tsc --noEmit`; E2E: `cd web && caffeinate -d -u npx playwright test <datei>`.

## Review Focus

- Gegenstelle geht während einer Übertragung (Link entfernt/ersetzt): Eintrag endet bei beiden als „abgebrochen“, kein hängender Fortschritt — Test in Task 3.
- Eingefügte Zwischenablage mit Text **und** Bild (z. B. aus einem Browser kopiert): Text soll wie bisher eingefügt werden, nur reine Bild-/Dateiinhalte gehen als Datei — Test in Task 5 (Funktion) und Task 6 (E2E).
- Datei mit 0 Byte: wird übertragen und endet als „fertig“, nicht als „unvollständig“ — Test in Task 3.
- Senden an „alle“, während einer der Empfänger eine ältere Version ist: geht an die Fähigen, Hinweis nennt den anderen; geht an niemanden → Fehlertext, nichts angelegt — Test in Task 3 und Task 6.
- Ein vermeintliches Bild, das sich nicht dekodieren lässt: keine kaputte Vorschau, sondern Dateieintrag mit „Speichern“ — Test in Task 6.

---

### Task 1: Protokoll und Regeln

**Files:**
- Modify: `web/src/mesh/ctl.ts`
- Create: `web/src/mesh/file-transfer.ts`
- Test: `web/src/mesh/ctl.test.ts`, `web/src/mesh/file-transfer.test.ts`

**Interfaces:**
- Produces (`ctl.ts`):
  - `type CtlFileOffer = { type: 'file-offer'; id: string; name: string; size: number; mime: string; priv: boolean }`
  - `type CtlFileAnswer = { type: 'file-accept' | 'file-cancel'; id: string }`
  - `type FileCtl = CtlFileOffer | CtlFileAnswer`; `CtlMessage` um `FileCtl` erweitert; `parseCtl`/`encodeCtl` können sie.
- Produces (`file-transfer.ts`): die Konstanten `CHUNK = 65_536`, `BUFFER_LOW = 1 << 20`, `BUFFER_HIGH = 4 << 20`, `AUTO_IMAGE_MAX = 10 * 1024 * 1024`, `AUTO_ACTIVE_MAX = 2`, `AUTO_BYTES_MAX = 100 * 1024 * 1024`, `OPEN_OFFERS_MAX = 20`, `SEND_PARALLEL = 3`, `MEMORY_WARN = 500 * 1024 * 1024`, `MEMORY_MAX = 2 * 1024 ** 3`, `OFFER_TTL_MS = 600_000`, `IMAGE_MIMES: readonly string[]`;
  - `type PeerBudget = { openOffers: number; autoActive: number; autoBytes: number }`
  - `decideIncoming(o: { size: number; mime: string }, b: PeerBudget): 'auto' | 'ask' | 'reject'`
  - `memoryVerdict(size: number): 'ok' | 'warn' | 'too-big'`
  - `formatSize(bytes: number): string`
  - `pastedName(d: Date, mime: string): string`
  - `extFor(mime: string): string | null` (`png`, `jpg`, `gif`, `webp`, sonst null)

- [ ] **Step 1: Failing tests** in `ctl.test.ts`:

```ts
test('file-offer wird gelesen und geschrieben', () => {
  const m = { type: 'file-offer', id: 'abcDEF123_-xyz00', name: 'a.zip', size: 12, mime: 'application/zip', priv: false } as const;
  expect(parseCtl(encodeCtl(m))).toEqual(m);
});
test('file-offer: kaputte Felder werden verworfen', () => {
  const ok = { type: 'file-offer', id: 'x1', name: 'a', size: 1, mime: '', priv: false };
  for (const bad of [{ size: -1 }, { size: 1.5 }, { size: 2 ** 53 }, { name: '' }, { name: 'a'.repeat(256) }, { id: '' }, { id: 'a/b' }, { id: 'a'.repeat(33) }, { mime: 'x'.repeat(128) }])
    expect(parseCtl(JSON.stringify({ ...ok, ...bad }))).toBeNull();
  expect(parseCtl(JSON.stringify(ok))).toEqual({ ...ok, mime: 'application/octet-stream' });
});
test('file-accept und file-cancel', () => {
  expect(parseCtl('{"type":"file-accept","id":"x1"}')).toEqual({ type: 'file-accept', id: 'x1' });
  expect(parseCtl('{"type":"file-cancel","id":"x1"}')).toEqual({ type: 'file-cancel', id: 'x1' });
  expect(parseCtl('{"type":"file-accept"}')).toBeNull();
});
```

  In `file-transfer.test.ts`:

```ts
const free = { openOffers: 0, autoActive: 0, autoBytes: 0 };
test('kleines Bild: auto, sonst ask', () => {
  expect(decideIncoming({ size: 10 * 1024 * 1024, mime: 'image/png' }, free)).toBe('auto');
  expect(decideIncoming({ size: 10 * 1024 * 1024 + 1, mime: 'image/png' }, free)).toBe('ask');
  expect(decideIncoming({ size: 10, mime: 'image/svg+xml' }, free)).toBe('ask');
  expect(decideIncoming({ size: 10, mime: 'application/zip' }, free)).toBe('ask');
});
test('Budget erschöpft: wieder fragen; zu viele Angebote: ablehnen', () => {
  expect(decideIncoming({ size: 10, mime: 'image/png' }, { ...free, autoActive: 2 })).toBe('ask');
  expect(decideIncoming({ size: 2, mime: 'image/png' }, { ...free, autoBytes: 100 * 1024 * 1024 - 1 })).toBe('ask');
  expect(decideIncoming({ size: 10, mime: 'image/png' }, { ...free, openOffers: 20 })).toBe('reject');
});
test('Speicher-Grenzen', () => {
  expect(memoryVerdict(500 * 1024 * 1024)).toBe('ok');
  expect(memoryVerdict(500 * 1024 * 1024 + 1)).toBe('warn');
  expect(memoryVerdict(2 * 1024 ** 3 + 1)).toBe('too-big');
});
test('Größen deutsch', () => {
  expect(formatSize(0)).toBe('0 B');
  expect(formatSize(512)).toBe('512 B');
  expect(formatSize(1536)).toBe('1,5 KB');
  expect(formatSize(312 * 1024 * 1024)).toBe('312 MB');
  expect(formatSize(1.2 * 1024 ** 3)).toBe('1,2 GB');
});
test('Name eingefügter Bilder', () => {
  expect(pastedName(new Date(2026, 11, 18, 14, 2, 5), 'image/png')).toBe('bild-2026-12-18-140205.png');
  expect(pastedName(new Date(2026, 11, 18, 9, 0, 0), 'image/jpeg')).toBe('bild-2026-12-18-090000.jpg');
});
```

- [ ] **Step 2:** `npx vitest run src/mesh/ctl.test.ts src/mesh/file-transfer.test.ts` → FAIL (Exporte fehlen).
- [ ] **Step 3: Implementieren.** `ctl.ts`: id `^[A-Za-z0-9_-]{1,32}$`, name 1–255 Zeichen, size `Number.isSafeInteger && ≥ 0`, mime String ≤ 127 Zeichen, leer → `application/octet-stream`; `priv === true`. `MAX_LENGTH` bleibt. `formatSize`: Basis 1024, Einheiten B/KB/MB/GB, unter 10 eine Nachkommastelle (Komma), sonst ganzzahlig; Bytes immer ganzzahlig. `decideIncoming`: zuerst `openOffers ≥ 20 → reject`, dann Bild-MIME und Größe und `autoActive < 2` und `autoBytes + size ≤ 100 MB → auto`, sonst `ask`.
- [ ] **Step 4:** Tests grün, `npx tsc --noEmit` sauber.
- [ ] **Step 5: Commit** `Dateitransfer: Protokoll und Regeln für Angebote`

### Task 2: Kanäle in PeerLink und Mesh

**Files:**
- Modify: `web/src/mesh/peer-link.ts`, `web/src/mesh/mesh.ts`
- Test: `web/src/mesh/peer-link.test.ts`, `web/src/mesh/mesh.test.ts`

**Interfaces:**
- Consumes: `FileCtl`, `parseCtl`, `encodeCtl` (Task 1).
- Produces:
  - `PeerLinkOptions.onFile?: (m: FileCtl) => void`, `PeerLinkOptions.onFileChannel?: (id: string, ch: RTCDataChannel) => void`
  - `PeerLinkLike.sendFileCtl(m: FileCtl): boolean` (false bei geschlossenem `ctl`)
  - `PeerLinkLike.openFileChannel(id: string): RTCDataChannel` (Label `file:<id>`, `ordered: true`, `priority: 'very-low'`, `binaryType = 'arraybuffer'`)
  - `PeerView.fileCapable: boolean`; `CAPS = ['screen', 'file']`
  - `MeshOptions.onFile?: (peerId: string, m: FileCtl) => void`, `MeshOptions.onFileChannel?: (peerId: string, id: string, ch: RTCDataChannel) => void`
  - `Mesh.sendFileCtl(peerId: string, m: FileCtl): boolean`, `Mesh.openFileChannel(peerId: string, id: string): RTCDataChannel | null`

- [ ] **Step 1: Failing tests.** peer-link (mit vorhandenem Fake-PC, um `ondatachannel` und `createDataChannel(label, opts)` ergänzt):
  - `'file-offer über ctl geht an onFile, nicht an onMsg'`
  - `'eingehender Kanal file:<id> geht an onFileChannel mit id, andere Labels werden geschlossen'`
  - `'openFileChannel legt file:<id> geordnet und mit binaryType arraybuffer an'`
  - `'sendFileCtl: false bei geschlossenem Kanal'`
  
  mesh:
  - `'hello mit caps file: fileCapable true, ohne: false'`
  - `'sendFileCtl und openFileChannel gehen an den Link des Peers; unbekannter Peer: false bzw. null'`
  - `'onFile und onFileChannel nur vom aktuellen Link'` (alter Link nach sid-Wechsel meldet nichts)
- [ ] **Step 2:** Tests rot.
- [ ] **Step 3:** Implementieren. `ctl.onmessage` verzweigt nach `m.type` (`file-*` → `onFile`). `pc.ondatachannel` prüft `e.channel.label.startsWith('file:')`. Mesh reicht wie bei `onMsg` über `isCurrent()` durch.
- [ ] **Step 4:** `npx vitest run src/mesh` grün, `npx tsc --noEmit` sauber.
- [ ] **Step 5: Commit** `Dateitransfer: eigene Datenkanäle und Fähigkeit file`

### Task 3: Übertragungen verwalten

**Files:**
- Create: `web/src/mesh/transfers.ts`
- Test: `web/src/mesh/transfers.test.ts`

**Interfaces:**
- Consumes: Task 1 (Regeln, Konstanten), Task 2 (`Mesh.sendFileCtl`, `Mesh.openFileChannel`, `PeerView.fileCapable`).
- Produces:

```ts
export type TransferState = 'offered' | 'waiting' | 'running' | 'done' | 'declined' | 'cancelled' | 'incomplete' | 'expired';
export interface TransferView {
  id: string;
  dir: 'out' | 'in';
  name: string;
  size: number;
  mime: string;
  priv: boolean;
  /** out: Empfänger, in: [Absender]. */
  peers: string[];
  state: TransferState;
  /** Übertragene Bytes; out: Summe über alle Empfänger, Ziel = size × peers.length. */
  done: number;
  /** Ohne Rückfrage angenommen (in) bzw. Bild (out); nur dann wird eine Vorschau versucht. */
  auto: boolean;
  /** Fertiger Inhalt: out sofort (Quelle), in nach 'done'. */
  blob: Blob | null;
}
export interface TransferMesh {
  peers(): { peerId: string; fileCapable: boolean }[];
  sendFileCtl(peerId: string, m: FileCtl): boolean;
  openFileChannel(peerId: string, id: string): RTCDataChannel | null;
}
export class Transfers {
  constructor(o: { mesh: TransferMesh; onChange: (v: TransferView) => void; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout });
  /** Liefert die neue Übertragung oder null, wenn kein Empfänger file kann. to = null: alle Fähigen. */
  send(blob: Blob, name: string, to: string | null): TransferView | null;
  accept(id: string): void;   // nur in/offered; memoryVerdict 'too-big' → ignoriert
  decline(id: string): void;  // nur in/offered
  cancel(id: string): void;   // beide Richtungen, laufend oder wartend
  onFileCtl(peerId: string, m: FileCtl): void;
  onFileChannel(peerId: string, id: string, ch: RTCDataChannel): void;
  peerGone(peerId: string): void;
  /** Beim Verlassen: alles abbrechen, Timer löschen, Blobs freigeben. */
  dispose(): void;
}
```

  Zustände: out je Empfänger `waiting → running → done | declined | cancelled | expired`; Gesamtzustand: `running`, wenn einer läuft oder in der Schlange steht; sonst `waiting`, wenn einer wartet; sonst `done`, wenn einer fertig ist; sonst `declined`, wenn alle ablehnten; sonst `cancelled`/`expired`. in: `offered` (Rückfrage) bzw. direkt `running` (auto, sendet sofort `file-accept`) → `done | cancelled | incomplete | expired`.
  Senden: nach `file-accept` Kanal öffnen (höchstens `SEND_PARALLEL` je Peer, Rest wartet), Blöcke aus `blob.slice()` lesen, bei `bufferedAmount > BUFFER_HIGH` auf `bufferedamountlow` warten, nach dem letzten Block `close()`. Empfangen: Chunks sammeln, bei Überschreitung von `size` → `file-cancel` + `incomplete`; bei `close` genau `size` → `done` (Blob mit `type: mime`), sonst `incomplete`. Kanal zu unbekannter/nicht angenommener id → sofort `close()`. Timer `OFFER_TTL_MS` für offene Angebote (beide Seiten) → `expired`. `file-cancel` und Kanal-`close` können sich kreuzen: erster Endzustand gilt.

- [ ] **Step 1: Failing tests** mit Fake-Mesh und Fake-Kanälen (EventTarget mit `send`, `close`, `bufferedAmount`, `readyState`) und Fake-Timern:
  - `'an alle: Angebot nur an fähige Peers; niemand fähig → null'`
  - `'kleines Bild wird automatisch angenommen und kommt als Blob an'` (Absender bekommt `file-accept`, Empfänger-State `running` → `done`, `blob.size === size`, `blob.type === mime`)
  - `'Datei ohne Bild: offered, nach accept done; nach decline declined beim Absender'`
  - `'0 Byte werden fertig, nicht unvollständig'`
  - `'mehr Bytes als angeboten: Abbruch und file-cancel'`
  - `'Kanal schließt zu früh: incomplete'`
  - `'cancel des Absenders während running: Empfänger cancelled; cancel des Empfängers: Absender-Peer cancelled'`
  - `'peerGone während running: beide Seiten cancelled'`
  - `'Gegendruck: über BUFFER_HIGH wird bis bufferedamountlow gewartet'`
  - `'höchstens 3 gleichzeitig je Peer, die vierte startet, wenn eine fertig ist'`
  - `'Budget: drittes gleichzeitiges Auto-Bild wird offered; 21. offenes Angebot wird mit file-cancel abgelehnt'`
  - `'Angebot verfällt nach 10 Minuten auf beiden Seiten'`
  - `'Kanal zu unbekannter id wird geschlossen'`
  - `'too-big kann nicht angenommen werden'`
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Implementieren (`randomBase64url(12)` für ids → 16 Zeichen).
- [ ] **Step 4:** `npx vitest run src/mesh/transfers.test.ts` grün, `npx tsc --noEmit` sauber.
- [ ] **Step 5: Commit** `Dateitransfer: Übertragungen mit Gegendruck, Schlange und Grenzen`

### Task 4: Speichern über die Plattformschicht

**Files:**
- Modify: `web/src/platform/platform.ts`, `web/src/platform/web.ts`, `web/src/platform/desktop.ts`, `desktop/src-tauri/capabilities/default.json`, `desktop/src-tauri/tauri.conf.json`
- Test: `web/src/platform/platform.test.ts` (bzw. vorhandene Tests der Plattformschicht)

**Interfaces:**
- Produces: `Platform.saveBlob(fileName: string, blob: Blob): Promise<boolean>` (false = abgebrochen).

- [ ] **Step 1: Failing test** `'Web: saveBlob löst einen Download mit Dateinamen aus'` (Anker mit `download === fileName`, Object-URL wird wieder freigegeben); Desktop: `'saveBlob schreibt Bytes an den gewählten Pfad, ohne Filter'` mit gemocktem `save`/`writeFile`.
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Web wie `saveText`, aber mit dem Blob. Desktop: `saveDialog({ defaultPath: fileName })`, `writeFile(path, new Uint8Array(await blob.arrayBuffer()))`. `default.json`: `fs:allow-write-file` ergänzen. `tauri.conf.json`: im Fenster `"dragDropEnabled": false`; CSP `img-src 'self' data: blob:`.
- [ ] **Step 4:** Tests grün; `cd desktop/src-tauri && cargo check` ohne Fehler (Rechte-Schema).
- [ ] **Step 5: Commit** `Speichern beliebiger Dateien in Browser und App, Ablegen im Fenster freigegeben`

### Task 5: Oberfläche im Chat

**Files:**
- Create: `web/src/ui/chat-files.ts`
- Modify: `web/src/ui/chat.ts`, `web/index.html` (Büroklammer `#chat-attach`, verstecktes `<input type="file" id="chat-file" multiple>`, Großansicht `#chat-lightbox`), `web/src/style.css`, `web/src/main.ts`
- Test: `web/src/ui/chat-files.test.ts`, `web/src/ui/chat.test.ts`

**Interfaces:**
- Consumes: `TransferView`, `Transfers` (Task 3), `formatSize`, `pastedName`, `extFor`, `memoryVerdict` (Task 1), `Platform.saveBlob` (Task 4).
- Produces:
  - `filesFromClipboard(dt: DataTransfer | null): File[]` — nur `kind === 'file'`-Einträge; leer, wenn keine (dann normales Einfügen).
  - `transferLabel(v: TransferView, nameOf: (id: string) => string): string` — z. B. `'312 MB · 58 %'`, `'abgelehnt'`, `'abgebrochen'`, `'unvollständig'`, `'verfallen'`, out an alle: `'an 2 · 58 %'`.
  - `ChatOptions.sendFiles(files: File[], to: string | null): boolean` (false → Fehlertext `NOBODY`-Variante „Die Datei kann niemand empfangen.“)
  - `ChatOptions.transferAction(id: string, a: 'accept' | 'decline' | 'cancel'): void`
  - `ChatOptions.save(name: string, blob: Blob): void`
  - `Chat.transfer(v: TransferView): void` — legt den Eintrag an oder aktualisiert ihn (`li[data-transfer=<id>]`), zählt neue eingehende als ungelesen.
  - `Chat.notice(text: string): void` — Hinweiszeile (für „Bert bekommt keine Dateien (ältere Version)“).

- [ ] **Step 1: Failing tests** (`chat-files.test.ts`; Vitest läuft in `node` ohne DOM, also nur reine Funktionen — DOM-Verhalten prüft Task 6):
  - `filesFromClipboard` mit Fake `{ items: [{ kind, getAsFile }] }`: `'nur Text: keine Dateien'`, `'Text und Bild: nur das Bild'`, `null → []`.
  - `'Label je Zustand'` mit den Strings oben.
  - `entryActions(v: TransferView): ('accept' | 'decline' | 'cancel' | 'save')[]` — Produces, ebenfalls in `chat-files.ts`: in/offered → `['accept', 'decline']`, ausgenommen `memoryVerdict(size) === 'too-big'` → `['decline']`; waiting/running → `['cancel']`; done → `['save']`; sonst `[]`.
  - `offerWarning(size: number): string | null` — `'warn'` → `'Bleibt im Arbeitsspeicher.'`, `'too-big'` → `'Zu groß für diesen Browser.'`, sonst null.
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Implementieren. Eintrag wie Kurznachricht (Kopf mit Name, Zeit, Tag „nur an …“), Körper: Vorschau (`<img>` aus Object-URL, max. 240 px hoch, Klick → Großansicht mit „Speichern“, Escape/Klick schließt) oder Dateizeile `📄 name · Größe`, Fortschrittsbalken, Knöpfe je Zustand (in/offered: Annehmen, Ablehnen; running/waiting: Abbrechen; done: Speichern). Vorschau nur bei `v.auto` oder Bild-MIME **und** erfolgreichem `img.decode()`. Drop-Fläche auf `#chat` mit Text „Hier ablegen zum Senden“. Büroklammer links vom Empfänger-Symbol. `main.ts`: `Transfers` anlegen, Mesh-Callbacks `onFile`/`onFileChannel` verbinden, `onPeerGone` ruft zusätzlich `transfers.peerGone`, Verlassen ruft `transfers.dispose()`; neue eingehende Übertragungen spielen `sound('message')`; vor dem Senden an alle Hinweis über `chat.notice` für nicht fähige Peers (einmal je Peer und Gespräch). Object-URLs beim Entfernen/Verlassen freigeben.
- [ ] **Step 4:** `npx vitest run` grün, `npx tsc --noEmit` sauber.
- [ ] **Step 5: Commit** `Dateien und eingefügte Bilder im Chat`

### Task 6: E2E und Doku

**Files:**
- Create: `web/e2e/files.spec.ts`
- Modify: `docs/spec.md` (§10 auf den Entwurf verweisen, Prüfsumme gestrichen, Stand Stufe 1; Tabelle §11 P2 „Stufe 1 umgesetzt“), `web/src/main.ts` (`window.plaudr.transfers(): TransferView[]` nur wenn für Tests nötig)

- [ ] **Step 1: Tests schreiben** (DOM-Verhalten aus Task 5 hier; Muster aus `e2e/screen.spec.ts`: `room()`, `closeContexts`, Viewport 1280 = Chat sichtbar):
  - `'Bild einfügen: B und C sehen die Vorschau ohne Rückfrage'` — in A per `page.evaluate` ein `ClipboardEvent('paste')` mit `DataTransfer` und PNG-`File` (gültiges 1×1-PNG) auf `#chat-text`; bei B und C `#chat-list img` sichtbar und `naturalWidth > 0`.
  - `'Datei: B nimmt an und speichert, C lehnt ab'` — A `setInputFiles('#chat-file', { name: 'a.bin', mimeType: 'application/octet-stream', buffer: 300 KB })`; B klickt „Annehmen“, Eintrag zeigt „Speichern“; `page.waitForEvent('download')` nach Klick liefert `a.bin` mit 300 KB; C „Ablehnen“, A sieht beim Eintrag nichts Hängendes (Gesamtzustand `done`).
  - `'Abbruch während der Übertragung'` — 50 MB Datei, B nimmt an, A klickt „Abbrechen“; B zeigt „abgebrochen“.
  - `'ältere Version ohne file: bekommt nichts, Absender sieht Hinweis'` — Init-Script wie in `screen.spec.ts` (caps leer); A sendet an alle, B (alt) bekommt keinen Eintrag, A sieht „Bert bekommt keine Dateien (ältere Version)“; nur B im Raum → Fehlertext „Die Datei kann niemand empfangen.“.
  - `'Zwischenablage mit Text und Bild: Text landet im Feld, kein Eintrag'` (Review Focus).
  - `'nicht dekodierbares Bild: Dateieintrag mit Speichern statt Vorschau'` — `File` mit `image/png`, Inhalt Zufallsbytes.
  - `'Ton läuft während einer großen Übertragung weiter'` — 50 MB, währenddessen `expectAudioFlows`.
- [ ] **Step 2:** `caffeinate -d -u npx playwright test e2e/files.spec.ts` grün; danach Gesamtlauf `caffeinate -d -u npx playwright test` grün (bekannter Wackler Debug-Panel srflx: einmal wiederholen).
- [ ] **Step 3:** Doku nachziehen.
- [ ] **Step 4: Commit** `Dateitransfer Stufe 1 in E2E geprüft, Spec nachgezogen`
