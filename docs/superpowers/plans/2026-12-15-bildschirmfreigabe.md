# Bildschirmfreigabe (P3) und breite Fenster: Bauplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jeder im Gespräch kann seinen Bildschirm teilen (Scharfer Text / Spiele), die anderen sehen es auf einer Bühne mit Vollbild und Bild-im-Bild; auf breiten Fenstern stehen Teilnehmer, Bühne und Nachrichten nebeneinander.

**Architecture:** Die Videospur kommt erst beim Teilen per `addTransceiver` auf die bestehenden `RTCPeerConnection`s (Ansatz B), neu ausgehandelt über das vorhandene Perfect Negotiation. Reine Logik (Codec-Reihenfolge, Sender-Parameter, Auswahl des großen Bildes) liegt in testbaren Modulen; die Oberfläche bekommt eine Bühne und ein Grid-Layout mit Container-Queries.

**Tech Stack:** TypeScript, Vite, WebRTC, Vitest (Environment node, kein DOM), Playwright (Chromium).

**Spec:** `docs/superpowers/specs/2026-12-11-bildschirmfreigabe-design.md`

## Global Constraints

- Gespräche ohne Freigabe verhandeln exakt wie heute: kein Video-Transceiver, solange niemand teilt.
- Videospur nur an Teilnehmer, deren `hello` `caps` mit `'screen'` enthält.
- Codec-Reihenfolge: AV1, VP9 Profil 2, übriges VP9, Rest; in Firefox VP9 (beide) vor AV1.
- Text: `degradationPreference 'maintain-resolution'`, `maxFramerate 15`, höchstens 2,5 Mbit/s je Empfänger, Budget 6 Mbit/s; `contentHint 'text'`, `frameRate ideal 15`.
- Spiele: `'maintain-framerate'`, `maxFramerate 60`, höchstens 4 Mbit/s je Empfänger, Budget 8 Mbit/s; `contentHint 'motion'`, `frameRate ideal 60`.
- Ton-Sender `priority`/`networkPriority 'high'`, Bild-Sender `'low'`.
- Kein Ton in der Freigabe (`audio: false`).
- Abwesend, Verlassen, `track.onended` und der eigene Knopf beenden die Freigabe.
- Layout: unter 760 px eine Spalte (Nachrichten als Tab); ab 760 px zwei Spalten, max. 1120 px; ab 1400 px mit Freigabe drei Spalten (300–360 | Bühne | 340–420), max. 2200 px; Bühne zweispaltig rechts über den Nachrichten, max. 42 % der Höhe.
- Texte (wörtlich): „Bildschirm teilen“, „Freigabe beenden“, „Scharfer Text“ / „Code, Dokumente“, „Spiele“ / „flüssige Bewegung“, „Bert teilt“, „Du teilst“, „Du“, „teilt Bildschirm“, „Cem sieht die Freigabe nicht (ältere Version)“, Einstellungskarte „BILDSCHIRMFREIGABE“.
- Commits: eine Zeile, deutscher Aussagesatz ohne Präfix, direkt auf `main`, nach jedem Task.
- Unit: `npx vitest run`; E2E: `caffeinate -d -u npx playwright test`; Build: `npm run build` (alles in `web/`).

## Review Focus

1. Neuaushandeln während laufender Aushandlung (beide starten gleichzeitig eine Freigabe): Perfect Negotiation muss das auflösen, Ton darf nicht abreißen → E2E „zwei teilen gleichzeitig“ prüft Audio-Bytes weiter steigend (Task 7).
2. Teilnehmer kommt während einer Freigabe dazu: neuer Link bekommt Spur und richtige Bitrate, alle anderen werden neu verteilt → Mesh-Unit „neuer Link bekommt Spur, Bitrate neu verteilt“ (Task 3), E2E „Beitritt während Freigabe“ (Task 7).
3. Freigabe über die Browser-Leiste beendet (`track.onended`): Knopf, Bühne und `screen`-Status müssen zurückfallen → E2E stoppt per `track.stop()` + `dispatchEvent(new Event('ended'))` (Task 7).
4. Teilender lädt neu oder verliert die Verbindung: beim Empfänger darf kein schwarzes Bild stehen bleiben → `onVideoGone` bei `remove` (Task 3, Unit).
5. Nutzer bricht den Auswahldialog ab (`getDisplayMedia` wirft `NotAllowedError`): kein Fehlerzustand, Knopf bleibt „Bildschirm teilen“, kein Hinweis-Spam → Unit der Start-Funktion in Task 6 (`startShare` liefert `null`).

---

### Task 1: Breite Fenster (Layout ohne Freigabe)

**Files:**
- Modify: `web/index.html` (Gesprächsansicht), `web/src/style.css`, `web/src/ui/chat.ts`
- Test: `web/e2e/chat.spec.ts`

**Interfaces:**
- Produces: DOM `#call` als Grid mit Bereichen `head`, `stage`, `peers` (`.call-body`), `chat` (`#chat`, jetzt Geschwister von `.call-body`), `foot`; leeres `<section id="stage" class="stage" hidden aria-label="Bildschirmfreigabe">` direkt nach dem Kopf; Klasse `chat-open` sitzt jetzt auf `#call` statt `.call-body`. `main` bekommt `container-type: inline-size`; ohne `#call` bleibt `max-width: 32rem`, mit sichtbarem `#call` (`main:has(> #call:not([hidden]))`) keine Grenze.
- `chat.ts`: `isWide(): boolean` (Breite von `#call` ≥ 760, per `ResizeObserver`); im breiten Modus zählt Ungelesenes nicht, `writeTo` fokussiert nur.

- [ ] **Step 1: E2E schreiben** in `chat.spec.ts`, Test „Breites Fenster: Teilnehmer und Nachrichten nebeneinander, schmal ein Tab“:
  - Seite mit `viewport 1280×800`: `#peers` und `#chat-list` beide sichtbar, `#chat-toggle` versteckt; `#chat` liegt rechts von `#peers` (`boundingBox().x` größer); Breite von `.call-head` ≤ 1120.
  - Nachricht von B kommt an: `#chat-unread` bleibt versteckt.
  - `setViewportSize(500×800)`: `#chat-toggle` sichtbar, `#chat-list` versteckt.
  - Auf 2560×1440: `.call-head` Breite ≤ 1120 und mittig (linker und rechter Abstand gleich ±2 px).
  - `newContext` mit `viewport`-Option (Helper nimmt `BrowserContextOptions`).
- [ ] **Step 2:** `npx playwright test e2e/chat.spec.ts` → neuer Test FAIL.
- [ ] **Step 3: HTML umbauen:** `#chat` aus `.call-body` lösen und nach `.call-body` stellen; `#stage` nach dem Kopf; `chat.ts` setzt `chat-open` auf `#call`; CSS-Selektoren `.call-body.chat-open …` auf `#call.chat-open …` umstellen.
- [ ] **Step 4: CSS:** `section.call` als Grid (`height: 100dvh`, Bereiche wie im Mock `scratchpad/responsive-mock/index.html`), schmal `"head" "stage" "main" "foot"` mit `.call-body` und `#chat` beide in `main`; `@container (min-width: 760px)` zwei Spalten `minmax(320px,400px) minmax(0,1fr)`, `#call` `max-width:1120px`, `margin-inline:auto`, `border-inline`, `#chat-toggle` und `.chat-peers` aus, `#chat` immer `display:flex`, `#chat-list` ohne `max-height`, scrollt innen.
- [ ] **Step 5:** Die bestehenden Tab-Tests in `chat.spec.ts` laufen mit `viewport: { width: 480, height: 900 }` (Standard ist 1280 und damit breit). Alle E2E in `chat.spec.ts` und `npx vitest run` → PASS.
- [ ] **Step 6: Commit** „Gesprächsansicht nutzt breite Fenster: Teilnehmer und Nachrichten nebeneinander“

### Task 2: Reine Logik der Freigabe (`mesh/screen.ts`, ctl, Prefs)

**Files:**
- Create: `web/src/mesh/screen.ts`, `web/src/mesh/screen.test.ts`
- Modify: `web/src/mesh/ctl.ts`, `web/src/mesh/ctl.test.ts`, `web/src/ui/prefs.ts`, `web/src/ui/prefs.test.ts`

**Interfaces:**
- Produces:
  - `type ScreenMode = 'text' | 'motion'`; `SCREEN_MODES: readonly ScreenMode[]`
  - `displayConstraints(mode): DisplayMediaStreamOptions` → `{ video: { frameRate: { ideal: 15|60 } }, audio: false }`
  - `contentHint(mode): 'text' | 'motion'`
  - `orderCodecs(codecs: RTCRtpCodec[], firefox: boolean): RTCRtpCodec[]` (stabil, unbekannte behalten Reihenfolge; `video/rtx`, `red`, `ulpfec` bleiben am Ende)
  - `perReceiverBitrate(mode, receivers: number): number` = `min(cap, floor(budget / max(1, receivers)))`
  - `applySenderParams(p: RTCRtpSendParameters, mode, receivers): RTCRtpSendParameters` (setzt `degradationPreference`, auf jedem Encoding `maxFramerate`, `maxBitrate`, `priority`/`networkPriority 'low'`)
  - `isFirefox(ua = navigator.userAgent): boolean`
  - ctl: `CtlState` bekommt `screen: boolean` (nur gesendet, wenn wahr; `parseCtl` liest `screen === true`)
  - Prefs: `UiPrefs.screenMode: ScreenMode`, Standard `'text'`

- [ ] **Step 1: Tests** in `screen.test.ts`:
  - `orderCodecs` mit `[H264, VP8, VP9 profile-id=0, VP9 profile-id=2, AV1, rtx]` → Chrome: `[AV1, VP9-2, VP9-0, H264, VP8, rtx]`; Firefox: `[VP9-2, VP9-0, AV1, H264, VP8, rtx]`.
  - `perReceiverBitrate('text',1)=2_500_000`, `('text',3)=2_000_000`, `('motion',1)=4_000_000`, `('motion',3)=2_666_666`, `('text',0)=2_500_000`.
  - `applySenderParams({encodings:[{}]}, 'motion', 2)` → `degradationPreference 'maintain-framerate'`, `encodings[0]` `{maxFramerate:60, maxBitrate:4_000_000, priority:'low', networkPriority:'low'}`.
  - `displayConstraints('text')` → `{ video: { frameRate: { ideal: 15 } }, audio: false }`.
  - ctl: `parseCtl('{"type":"state","muted":false,"screen":true}')` → `screen: true`; ohne Feld → `false`; `encodeCtl` mit `screen:false` enthält kein `"screen"`.
  - prefs: `loadPrefs` ohne Wert → `screenMode 'text'`; `'motion'` bleibt; `'quatsch'` → `'text'`.
- [ ] **Step 2:** `npx vitest run src/mesh src/ui/prefs.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren; Konstanten `SCREEN_LIMITS = { text: { fps: 15, cap: 2_500_000, budget: 6_000_000, degradation: 'maintain-resolution' }, motion: { fps: 60, cap: 4_000_000, budget: 8_000_000, degradation: 'maintain-framerate' } }` an einer Stelle in `screen.ts`.
- [ ] **Step 4:** Tests → PASS.
- [ ] **Step 5: Commit** „Codec-Reihenfolge, Sender-Werte und Voreinstellung für die Bildschirmfreigabe“

### Task 3: PeerLink und Mesh senden und empfangen Video

**Files:**
- Modify: `web/src/mesh/peer-link.ts`, `web/src/mesh/peer-link.test.ts`, `web/src/mesh/mesh.ts`, `web/src/mesh/mesh.test.ts`

**Interfaces:**
- Consumes: Task 2 (`ScreenMode`, `orderCodecs`, `applySenderParams`, `contentHint`, `isFirefox`, ctl `screen`).
- Produces:
  - `PeerLinkOptions.onVideo?: (s: MediaStream | null) => void` (null = Bild weg: Transceiver gestoppt, Spur `ended`/`mute`-frei entfernt)
  - `PeerLinkLike`: `readonly remoteScreen: boolean`; `setScreen(track: MediaStreamTrack | null, stream: MediaStream | null, mode: ScreenMode, receivers: number): void`; `setScreenBitrate(receivers: number): void`
  - PeerLink setzt beim Anlegen am Audio-Sender `priority/networkPriority 'high'` (per `setParameters`, Fehler nur loggen); `ontrack` mit `track.kind === 'video'` → `onVideo(stream)`, kein Jitterpuffer-Trick; `track.onended`/`transceiver.currentDirection === 'stopped'` → `onVideo(null)`; `sendState` schickt `screen` (true, solange eine eigene Spur gesetzt ist).
  - `MeshOptions.onVideo?: (peerId: string, s: MediaStream | null) => void`
  - `PeerView` bekommt `screen: boolean` (`remoteScreen`) und `screenCapable: boolean` (aus `caps`).
  - `Mesh.setScreen(track: MediaStreamTrack | null, stream: MediaStream | null, mode: ScreenMode): void`; hello sendet `caps: ['screen']`.

- [ ] **Step 1: Tests PeerLink** (FakePC um `addTransceiver(track, init)` mit `sender.setParameters/getParameters`, `setCodecPreferences`, `stop()` und `RTCRtpReceiver.getCapabilities`-Attrappe erweitern):
  - `setScreen(track, stream, 'text', 2)` → genau ein `addTransceiver` mit `direction:'sendonly'`, `streams:[stream]`; `setParameters` mit `maxBitrate 2_500_000`; ctl-State enthält `"screen":true`.
  - `setScreen(null, …)` → `transceiver.stop()` aufgerufen, State ohne `screen`.
  - `ontrack` mit Video-Spur → `onVideo(stream)`, nicht `onTrack`.
  - Audio-Sender bekommt `priority 'high'`.
- [ ] **Step 2: Tests Mesh** (FakeLink um `setScreen`/`setScreenBitrate`/`remoteScreen` erweitern):
  - hello enthält `caps: ['screen']`.
  - `setScreen(t, s, 'text')` mit Peers A (caps screen) und B (caps leer) → nur A bekommt `setScreen(t, s, 'text', 1)`; `peers()` zeigt B `screenCapable:false`.
  - Freigabe läuft, C kommt dazu (caps screen) → C bekommt `setScreen(t, s, 'text', 2)`, A bekommt `setScreenBitrate(2)`.
  - C geht → A `setScreenBitrate(1)`; entfernter Link, der Video lieferte → `onVideo(C, null)`.
  - `setScreen(null, …)` → alle fähigen Links `setScreen(null, null, …)`.
- [ ] **Step 3:** `npx vitest run src/mesh` → FAIL.
- [ ] **Step 4:** Implementieren. In `Mesh` `caps` je peerId aus `hello` merken (`Array.isArray(caps) && caps.includes('screen')`); Empfängerzahl = fähige Links.
- [ ] **Step 5:** `npx vitest run` → PASS.
- [ ] **Step 6: Commit** „PeerLink und Mesh senden und empfangen eine Bildschirmspur“

### Task 4: Bühne (`ui/stage.ts`)

**Files:**
- Create: `web/src/ui/stage.ts`, `web/src/ui/stage.test.ts`
- Modify: `web/index.html` (`#stage` füllen), `web/src/style.css`

**Interfaces:**
- Produces:
  - `type Share = { id: string; name: string; stream: MediaStream; since: number; mine: boolean }` (`id = 'self'` für die eigene)
  - `pickShown(current: string | null, shares: Share[], added: Share | null): string | null` — Regeln aus Spec „Welches Bild groß ist“
  - `initStage(): Stage` mit `Stage.set(shares: Share[], added: Share | null): void`, `Stage.setBlind(names: string[]): void` (Hinweis „X sieht die Freigabe nicht (ältere Version)“, mehrere Namen per „, “ verbunden, nur bei eigener Freigabe)
  - DOM: `#stage` mit `video#stage-video` (`muted playsinline autoplay`), `#stage-who`, `#stage-fullscreen` (nur bei `document.fullscreenEnabled`), `#stage-pip` (nur bei `document.pictureInPictureEnabled`), `#stage-chips` mit `button.stage-chip[data-share][aria-pressed]`, `#stage-blind`. `#stage` ist `hidden`, solange `shares` leer.

- [ ] **Step 1: Tests `pickShown`:**
  - leer → `null`
  - nur eigene → `'self'`
  - aktuell `'self'`, fremde `B` kommt dazu → `'B'`
  - aktuell `'B'`, eigene kommt dazu → `'B'`
  - aktuell `'B'`, `B` endet, übrig `self` (since 1) und `C` (since 5) → `'C'`
  - aktuell `'B'`, `C` kommt dazu → `'C'`
- [ ] **Step 2:** `npx vitest run src/ui/stage.test.ts` → FAIL.
- [ ] **Step 3:** Implementieren: `pickShown` rein; `initStage` tauscht nur `srcObject` des einen `<video>`, Chips nur bei ≥ 2 Freigaben, Name „Du teilst“ / „Bert teilt“, Chip-Text „Du“ bzw. Name; Vollbild `#stage.requestFullscreen()`, PiP `video.requestPictureInPicture()` (bei offenem PiP erneut → `document.exitPictureInPicture()`).
- [ ] **Step 4: CSS:** Bühne 16:9, `object-fit: contain`, schwarz; im Zweispalten-Layout Bereich rechts über `#chat`, Breite `min(100%, calc(42cqh * 16 / 9))` (dafür `section.call` `container-type: size`, eigene `container-name: call`); `@container call (min-width: 1400px)` mit `#call.sharing` drei Spalten, `max-width 2200px`. Klasse `sharing` auf `#call`, solange `#stage` nicht leer ist.
- [ ] **Step 5:** Tests → PASS, `npm run build` → ok.
- [ ] **Step 6: Commit** „Bühne für geteilte Bildschirme mit Umschalten, Vollbild und Bild-im-Bild“

### Task 5: Teilen-Knopf, Menü, Einstellungen, Verdrahtung

**Files:**
- Create: `web/src/ui/share.ts`, `web/src/ui/share.test.ts`
- Modify: `web/index.html` (Knopf `#share` in `.foot-row` vor `#afk`, Menü `#share-menu`, Einstellungskarte), `web/src/ui/settings-view.ts`, `web/src/main.ts`, `web/src/ui/view.ts` (Status), `web/src/ui/view.test.ts`, `web/src/style.css`

**Interfaces:**
- Consumes: Task 2 (`displayConstraints`, `contentHint`, `ScreenMode`, Prefs), Task 3 (`Mesh.setScreen`, `onVideo`, `PeerView.screen/screenCapable`), Task 4 (`initStage`, `Share`).
- Produces:
  - `startShare(mode, getDisplayMedia = (c) => navigator.mediaDevices.getDisplayMedia(c)): Promise<MediaStream | null>` — setzt `contentHint`, liefert `null` bei `NotAllowedError`/`AbortError`, wirft sonst.
  - `initShareButton(o: { mode(): ScreenMode; start(mode): void; stop(): void }): { setSharing(on: boolean): void }` — Menü wie „Senden an“ (Rolle `menu`, `menuitemradio`, Klick daneben/Escape schließt), Knopf grün mit `screen-share-off`, `aria-pressed`, beim Teilen ohne Menü.
  - `statusText` in `view.ts`: Zusatz „ · teilt Bildschirm“ nach „spricht“/„verbunden“, nicht bei Verbindungsproblemen; `afk`/`stumm` stehen dahinter unverändert.
  - Einstellungskarte „BILDSCHIRMFREIGABE“ mit `#screen-text`/`#screen-motion` (`aria-pressed`), speichert `screenMode`.
  - `main.ts`: eigene Freigabe → `mesh.setScreen`, `stage.set`, `#call.sharing`; `track.onended` → stop; `markAfk(true)` → stop; `leaveCall` → stop vor `mesh.leave()`; `stage.setBlind(peers ohne screenCapable)`; Knopf fehlt, wenn `navigator.mediaDevices?.getDisplayMedia` fehlt. `window.plaudr` bekommt `screenStats()` (Task 6) und `sharing(): boolean`.

- [ ] **Step 1: Tests** `share.test.ts`: `startShare('motion', fake)` setzt `contentHint 'motion'` auf die Spur und ruft `fake` mit `displayConstraints('motion')`; `fake` wirft `DOMException('x','NotAllowedError')` → `null`; wirft `TypeError` → wirft. `view.test.ts`: `statusText` für verbunden+screen → „verbunden · teilt Bildschirm“, spricht+screen → „spricht · teilt Bildschirm“, afk+screen → „abwesend“.
- [ ] **Step 2:** `npx vitest run` → FAIL.
- [ ] **Step 3:** Implementieren und verdrahten. Lucide-Pfade `screen-share` / `screen-share-off` inline wie die anderen Symbole.
- [ ] **Step 4:** `npx vitest run` → PASS, `npm run build` → ok.
- [ ] **Step 5: Commit** „Bildschirm teilen über die Fußzeile, Voreinstellung in den Einstellungen“

### Task 6: Diagnose statt Probe

**Files:**
- Delete: `web/src/ui/screen-probe.ts`; Probe-Abschnitt in `web/index.html`; Aufruf in `web/src/ui/debug.ts`
- Modify: `web/src/mesh/stats.ts`, `web/src/mesh/stats.test.ts`, `web/src/ui/debug.ts`, `web/index.html`

**Interfaces:**
- Produces: `summarizeVideo(report): { sent: VideoSide | null; received: VideoSide | null }` mit `VideoSide = { width: number; height: number; fps: number | null; codec: string | null }` aus `outbound-rtp`/`inbound-rtp` `kind 'video'` (`frameWidth`, `frameHeight`, `framesPerSecond`, Codec über `codecId` → `mimeType` ohne `video/`). `PeerStats.video` trägt das. Debug-Tabelle bekommt Spalte „Bildschirm“: „↑ 1920×1080 15 fps AV1“ / „↓ …“ / „–“.

- [ ] **Step 1: Test** `stats.test.ts`: Report mit `outbound-rtp video {frameWidth:1920, frameHeight:1080, framesPerSecond:15, codecId:'c1'}` und `codec c1 {mimeType:'video/AV1'}` → `sent {1920,1080,15,'AV1'}`, `received null`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementieren, Probe entfernen. **Step 4:** `npx vitest run`, `npm run build` → PASS.
- [ ] **Step 5: Commit** „Debug-Panel zeigt die Bildschirmspur, Probe entfällt“

### Task 7: E2E, Spec, Abschluss

**Files:**
- Create: `web/e2e/screen.spec.ts`
- Modify: `web/e2e/helpers.ts` (falls nötig), `docs/spec.md` (§7 Layout, §14.5 umgesetzt), STATUS.md

- [ ] **Step 1: E2E `screen.spec.ts`** (Chromium mit vorhandenen Startoptionen; Viewport 1280×800):
  - „A teilt, B und C sehen das Bild“: A `#share` → Menü, „Scharfer Text“ markiert → Klick; bei B/C `#stage` sichtbar, `#stage-who` „Anna teilt“, `video.videoWidth > 0`; A sieht „Du teilst“; Karten bei B zeigen „teilt Bildschirm“; Audio-Bytes bei allen steigen weiter (`bytesReceived`).
  - „Stopp per Knopf“: A `#share` erneut → bei allen `#stage` versteckt.
  - „Ende über die Browser-Leiste“: Spur in A per `evaluate` stoppen und `ended` feuern → Knopf `aria-pressed false`, Bühne bei B weg.
  - „Beitritt während Freigabe“: C kommt später, sieht Bild.
  - „Zwei teilen gleichzeitig“: A und B teilen kurz nacheinander; C hat zwei Chips, Klick schaltet `#stage-who`; Audio-Bytes steigen bei allen.
  - „Abwesend beendet die Freigabe“.
  - „Voreinstellung Spiele“: Einstellungen `#screen-motion`, Menü zeigt „Spiele“ markiert.
  - „Ältere Version“: B mit Init-Skript, das `caps` im hello leert (Signaling-Send patchen wie in `intruder.ts`); A teilt → A sieht `#stage-blind` „Bert sieht die Freigabe nicht (ältere Version)“; B hat keine Videospur, Audio-Bytes von A steigen bei B.
  - Layout: 1500×900 mit Freigabe → `#stage` liegt zwischen `#peers` und `#chat` (x-Reihenfolge); 900×700 → `#stage` über `#chat` (gleiches x, kleineres y).
- [ ] **Step 2:** `caffeinate -d -u npx playwright test` → alles PASS (bekannte Wackler: Debug „srflx“, Glare; bei Rot einmal wiederholen und berichten).
- [ ] **Step 3:** `docs/spec.md` §7 um breite Fenster ergänzen, §14.5 auf „umgesetzt“ mit Handproben-Liste (Windows-App, Firefox, Vollbild Mac-App); STATUS.md fortschreiben.
- [ ] **Step 4: Commit** „Bildschirmfreigabe in E2E geprüft, Spec nachgezogen“, push.
