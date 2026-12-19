import './style.css';
import RoomWS from 'roomws';
import { ROOMWS_CHANNEL, ROOMWS_URL, TURN_URL } from './config';
import { fetchIceServers } from './ice-servers';
import { openCapture, type Capture } from './audio/pipeline';
import type { CaptureActivity } from './audio/messages';
import { cueLength, playSound, presenceCues, type CueId } from './audio/cues';
import { loadAudioSettings, saveAudioSettings, toggleMuted, type AudioSettings, type VoiceMode } from './audio/settings';
import { Mesh, type PeerView } from './mesh/mesh';
import { Transfers, type TransferView } from './mesh/transfers';
import { loadOrCreateIdentity, type Identity } from './crypto/identity';
import { idbIdentityStore } from './crypto/identity-store';
import { deriveRoom } from './crypto/room-keys';
import { openHistory, type HistoryEntry, type HistoryStore } from './history/store';
import { DAY_MS, msgEntry, pruneBefore, transferEntry } from './history/record';
import { randomBase64url } from './util/base64url';
import { buildLink, createRoomSecret, secretFromHash } from './room/link';
import { autoJoinTarget } from './room/auto-join';
import { canJoin, needsBackup } from './room/join-rule';
import { activeShortcutLabel, isDesktop, loadPlatform, type AppActions, type AppState, type Platform } from './platform/platform';
import { loadRooms, noteJoin, notePeers, roomTitle, saveRooms } from './room/rooms';
import { noteContact, type Contacts } from './room/contacts';
import { acquireTabLock } from './room/tab-lock';
import { Signaling, type SignalingStats } from './signaling/signaling';
import { initBackupPanel, showBackupState } from './ui/backup-panel';
import { initCallHeader } from './ui/call-view';
import { initControls } from './ui/controls';
import { initChat } from './ui/chat';
import { incapableNotice } from './ui/chat-files';
import { initStage, type Share } from './ui/stage';
import { initShareButton, oncePending, startShare } from './ui/share';
import type { ScreenMode } from './mesh/screen';
import { initDebug } from './ui/debug';
import { loadPrefs, savePrefs } from './ui/prefs';
import { initRoomsView } from './ui/rooms-view';
import { initSettings, type SettingsView } from './ui/settings-view';
import { applyTheme } from './ui/theme';
import * as view from './ui/view';

declare global {
  interface Window {
    plaudr?: {
      selfId: string;
      peers(): PeerView[];
      bytesReceived(): Promise<Record<string, number>>;
      signalingStats(): SignalingStats;
      dropSignaling(): void;
      audioLevels(): Record<string, number>;
      activity(): CaptureActivity;
      senderTrackId(): string | null;
      setSettings(s: Partial<AudioSettings>): Promise<void>;
      setPressed(b: boolean): void;
      remoteSdp(peerId: string): string | null;
      /** Gespielte Töne dieses Gesprächs, in Reihenfolge (für Tests). */
      cues(): CueId[];
      /** Läuft eine eigene Bildschirmfreigabe? */
      sharing(): boolean;
    };
  }
}

const NAME_KEY = 'plaudr.name';
/** So lange nach dem eigenen Beitritt kein Ton für „kommt“: Wer schon da ist, meldet sich erst jetzt. */
const JOIN_QUIET_MS = 3000;
const CONTACTS_KEY = 'plaudr.contacts';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const store = idbIdentityStore();
/** Chat-Verlauf auf dem Gerät, einer je Seite; öffnet sich nie mit Fehler (ohne IndexedDB ein Speicher ohne Wirkung). */
const historyReady: Promise<HistoryStore> = openHistory();
/** Laufende Löschaufträge; die Belegung in den Einstellungen wartet darauf. */
let historyPending: Promise<unknown> = Promise.resolve();
const historyOp = (run: (h: HistoryStore) => Promise<void>): Promise<void> => {
  const p = historyReady.then(run);
  historyPending = historyPending.then(() => p).catch(() => {});
  return p;
};
let historyPersisted = false;
/** Räumt nach der Einstellung auf; bei „nie“ nichts. */
function pruneHistory(): void {
  const before = pruneBefore(loadPrefs().historyDays, Date.now());
  if (before === null) return;
  void historyOp((h) => h.prune(before)).catch((err) => console.warn('[plaudr] Verlauf nicht aufgeräumt', err));
}
let identity: Identity | null = null;
let tabLocked = false;
/** Ein Beitritt hat in dieser Seite begonnen (höchstens einer je Seitenaufruf, auch während er noch lädt). */
let inCall = false;
let settingsView: SettingsView | null = null;
/** Identität, mit der das laufende Gespräch signiert; eine im Gespräch geladene Sicherung gilt erst beim nächsten Beitritt. */
let callIdentity: Identity | null = null;
/** Andere Teilnehmer des laufenden Gesprächs, für die Wörter in den Einstellungen. */
let callPeers: () => PeerView[] = () => [];
/** Aufnahme des laufenden Gesprächs für die Einstellungen; null außerhalb eines Gesprächs. */
let callAudio: {
  settings(): AudioSettings;
  set(p: Partial<AudioSettings>): Promise<void>;
  activity(): CaptureActivity | null;
  render(): void;
} | null = null;

// Plattform (Browser oder Desktop). Die Aktionen greifen auf das laufende Gespräch zu, sobald es eines gibt.
let callActions: Pick<AppActions, 'setMode' | 'setPressed' | 'toggleMute' | 'toggleAfk'> | null = null;
/** Bleibt nach dem Verlassen gesetzt: Ein zweiter Aufruf (etwa Beenden gleich nach „Raum verlassen“) wartet auf dasselbe Verlassen. */
let callLeave: (() => Promise<void>) | null = null;
const appActions: AppActions = {
  setMode: (m) => callActions?.setMode(m),
  setPressed: (b) => callActions?.setPressed(b),
  toggleMute: () => callActions?.toggleMute(),
  toggleAfk: () => callActions?.toggleAfk(),
  leave: async () => void (await callLeave?.()),
};
const platformReady: Promise<Platform> = loadPlatform(appActions);
let platform: Platform | null = null;
void platformReady.then((p) => {
  platform = p;
  if (lastState) p.update(lastState);
});
let lastState: AppState | null = null;
const sameState = (a: AppState, b: AppState) => (Object.keys(a) as (keyof AppState)[]).every((k) => a[k] === b[k]);
/** Meldet den Zustand an die Plattform; erst nach dem Laden der Plattform, dann mit dem letzten Stand. */
function pushState(s: AppState): void {
  if (lastState && sameState(lastState, s)) return;
  lastState = s;
  try {
    platform?.update(s);
  } catch (err) {
    console.warn('[plaudr] Plattform-Update fehlgeschlagen', err);
  }
}

// Test-Aufnahme für den Pegel in den Einstellungen außerhalb eines Gesprächs. Der Zähler verwirft eine
// Aufnahme, die erst nach dem Schließen fertig wird, damit das Mikrofon nicht an bleibt.
let testCapture: Capture | null = null;
let testToken = 0;
async function openTestCapture(): Promise<void> {
  const token = ++testToken;
  const c = await openCapture({ ...loadAudioSettings(), mode: 'vad' });
  if (token !== testToken) return c?.close();
  testCapture = c;
  // Gerätenamen gibt es erst nach der Freigabe.
  await settingsView?.refreshMics();
}
function closeTestCapture(): void {
  testToken++;
  testCapture?.close();
  testCapture = null;
}

function loadName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* privater Modus: Name wird nicht gemerkt */
  }
}

function onHello(peerId: string, name: string): void {
  let contacts: Contacts = {};
  try {
    contacts = JSON.parse(localStorage.getItem(CONTACTS_KEY) ?? '{}') as Contacts;
  } catch {
    /* kaputt oder nicht lesbar: neu anfangen */
  }
  const r = noteContact(contacts, peerId, name, Date.now());
  if (r.keyChanged) view.notice(`${name} hat einen neuen Schlüssel.`);
  try {
    localStorage.setItem(CONTACTS_KEY, JSON.stringify(r.contacts));
  } catch {
    /* privater Modus: Kontakte werden nicht gemerkt */
  }
}

const nameValue = () => $<HTMLInputElement>('name').value.trim();

const joinState = () => ({ name: nameValue(), tabLocked, identity });

function updateJoinButton(): void {
  $<HTMLButtonElement>('join').disabled = !canJoin(joinState());
  // Der Hinweis gilt nur, solange die Pflichtsicherung fehlt.
  $('join-hint').hidden = !(tabLocked && needsBackup(identity));
}

/** Einmal je Seitenaufruf: Tab sperren, Identität laden, Sicherung anbieten oder verlangen. */
let lobbyReady: Promise<void> | null = null;
function prepareLobby(): Promise<void> {
  lobbyReady ??= (async () => {
    // Zwei Tabs teilen sich die Identität und damit die peerId; das Mesh kann das nicht auseinanderhalten.
    // Die Sperre kommt vor dem Laden, damit beim ersten Start nicht zwei Tabs je einen Schlüssel anlegen.
    tabLocked = await acquireTabLock();
    if (!tabLocked) {
      const n = $('lobby-notice');
      n.textContent = 'plaudr ist in diesem Browser schon in einem anderen Tab offen.';
      n.hidden = false;
      return;
    }
    try {
      identity = await loadOrCreateIdentity(store);
    } catch (err) {
      // Etwa kein Ed25519 in WebCrypto: Lobby mit Hinweis, Beitreten bleibt aus.
      console.warn('[plaudr] Identität nicht anlegbar', err);
      const n = $('lobby-notice');
      n.textContent = 'Dein Browser kann keinen Schlüssel anlegen. Probier einen aktuellen Browser.';
      n.hidden = false;
      updateJoinButton();
      document.body.dataset.identity = 'failed';
      return;
    }
    if (!identity.persistent) {
      const n = $('lobby-notice');
      n.textContent = 'Deine Identität wird in diesem Browser nicht gespeichert.';
      n.hidden = false;
    }
    initBackupPanel({
      platform: await platformReady,
      store,
      identity: () => identity!,
      setIdentity: (id) => {
        identity = id;
        updateJoinButton();
        settingsView?.refreshIdentity();
      },
      name: () => nameValue() || loadName(),
    });
    showBackupState(identity);
    updateJoinButton();
    document.body.dataset.identity = 'ready';
  })();
  return lobbyReady;
}

async function join(secret: string): Promise<void> {
  const name = nameValue();
  const me = identity;
  // Vor dem ersten await: ein zweiter Aufruf (Doppelklick, anderer Raum per Fragment) startet kein zweites Mesh.
  if (inCall || !name || !me) return;
  inCall = true;
  callIdentity = me;
  closeTestCapture();
  saveName(name);
  $<HTMLButtonElement>('join').disabled = true;

  // Gespräch sofort zeigen: Mikrofonfreigabe, Worklet und TURN können dauern.
  saveRooms(noteJoin(loadRooms(), secret, Date.now()));
  initCallHeader({
    secret,
    link: buildLink(location.origin, secret),
    rooms: () => loadRooms(),
    setRooms: (r) => saveRooms(r),
    notice: view.notice,
  });
  view.renderPeers([]);
  view.show('call');
  // Bis das Mesh steht, gibt es nichts zu verlassen außer dem Bildschirm.
  $('leave').onclick = $('back').onclick = () => location.assign(location.pathname);

  const played: CueId[] = [];
  const sound = (id: CueId) => {
    played.push(id);
    playSound(id, loadPrefs().sounds);
  };
  let settings = loadAudioSettings();
  /** Modus vor dem Stummschalten, für Stummtaste und Tray. */
  let lastVoice: VoiceMode = settings.mode === 'muted' ? 'vad' : settings.mode;
  let peerCount = 0;
  let sending = false;
  const title = () => {
    const e = loadRooms().find((r) => r.secret === secret);
    return e ? roomTitle(e, Date.now()) : 'Raum';
  };
  /** Abwesend (Spec §14.2): Mikrofon und Wiedergabe aus; der gewählte Modus bleibt gespeichert. */
  let afk = false;
  const report = (inCallNow = true) =>
    pushState({ inCall: inCallNow, roomTitle: inCallNow ? title() : null, peerCount: inCallNow ? peerCount : 0, mode: settings.mode, sending, hasMic: !!capture, afk: inCallNow && afk });
  const [capture, iceServers, { roomId, roomKey }] = await Promise.all([
    openCapture(settings),
    fetchIceServers(TURN_URL),
    deriveRoom(secret),
  ]);
  /** Gesetzt, sobald das Gespräch verlassen wird (siehe leaveCall); früh deklariert, weil Rückrufe davor es lesen. */
  let left: Promise<void> | null = null;
  // Verlauf (Entwurf Chat-Verlauf): Nachrichten und beendete Übertragungen dieses Raums mitschreiben. Ein Fehler
  // meldet sich einmal je Gespräch im Chat, das Gespräch läuft weiter.
  const recorded = new Set<string>();
  let historyFailed = false;
  const record = (e: HistoryEntry) => {
    if (!loadPrefs().history) return;
    recorded.add(e.key);
    historyReady.then((h) => h.put(e)).then(
      () => {
        if (historyPersisted) return;
        historyPersisted = true;
        void navigator.storage?.persist?.().catch(() => {});
      },
      (err) => {
        if (historyFailed) return console.warn('[plaudr] Verlauf nicht gespeichert', err);
        historyFailed = true;
        chat.notice('Der Verlauf konnte nicht gespeichert werden.');
      },
    );
  };
  // Namen aller, die in diesem Gespräch da waren: Eine Übertragung endet oft erst, wenn der andere schon weg ist.
  const peerNames = new Map<string, string>();
  const nameOf = (id: string | undefined) => (id && peerNames.get(id)) || 'Unbekannt';
  const recordedTransfers = new Set<string>();
  // Zeit, zu der eine Übertragung zuerst auftauchte: So steht ein Bild im Verlauf dort, wo es angeboten wurde, nicht
  // hinter den Nachrichten, die während der Übertragung kamen.
  const transferSeen = new Map<string, number>();
  const recordTransfer = (v: TransferView) => {
    let ts = transferSeen.get(v.id);
    if (ts === undefined) transferSeen.set(v.id, (ts = Date.now()));
    if (recordedTransfers.has(v.id)) return;
    const out = v.dir === 'out';
    const e = transferEntry(roomId, ts, v, out ? 'du' : nameOf(v.peers[0]), out && v.priv ? nameOf(v.peers[0]) : null);
    if (!e) return;
    recordedTransfers.add(v.id);
    record(e);
  };
  if (!me.persistent) view.notice('Deine Identität wird in diesem Browser nicht gespeichert.');
  if (!capture) view.notice('Kein Mikrofon: du hörst nur zu.');
  else if (!capture.processed) view.notice('Rauschunterdrückung und Sprachaktivierung sind in diesem Browser nicht verfügbar.');
  capture?.onFallback(() => view.notice('Rauschunterdrückung und Sprachaktivierung sind ausgefallen, dein Mikrofon geht ungefiltert raus.'));
  const localStream = capture?.stream ?? null;
  // Namen aller, die in dieser Sitzung da waren, für die Raumliste (auch wer schon wieder gegangen ist).
  const seen = new Set<string>();
  // Töne (Spec §14.3). Wer beim eigenen Beitritt schon da ist, „kommt“ nicht: kurz nach dem Start kein Ton.
  let present = new Set<string>();
  let quietUntil = Infinity;
  const onChange = (peers: PeerView[]) => {
    const now = new Set(peers.map((p) => p.peerId));
    if (performance.now() > quietUntil) for (const c of presenceCues(present, now)) sound(c);
    present = now;
    peerCount = peers.length;
    report();
    view.renderPeers(peers);
    chat.peersChanged(peers);
    lastPeers = peers;
    refreshStage();
    settingsView?.refreshPeers();
    const before = seen.size;
    for (const p of peers) {
      if (!p.name) continue;
      seen.add(p.name);
      peerNames.set(p.peerId, p.name);
    }
    if (seen.size !== before) saveRooms(notePeers(loadRooms(), secret, [...seen]));
  };
  const drone = new RoomWS(ROOMWS_CHANNEL, { url: ROOMWS_URL });
  const selfId = me.peerId;
  const signaling = new Signaling({ drone, roomId, roomKey, identity: me });
  // Wer keine Dateien bekommt (ältere Version), wird einmal je Gespräch genannt.
  const noticedIncapable = new Set<string>();
  const sendFiles = (files: File[], to: string | null): boolean => {
    if (to === null) {
      const fresh = mesh.peers().filter((p) => p.state === 'connected' && !p.fileCapable && !noticedIncapable.has(p.peerId));
      for (const p of fresh) noticedIncapable.add(p.peerId);
      const text = incapableNotice(fresh.map((p) => p.name || 'Unbekannt'));
      if (text) chat.notice(text);
    }
    let sent = false;
    for (const f of files) if (transfers.send(f, f.name, to)) sent = true;
    return sent;
  };
  // Annehmen mit Datei-Ziel (Stufe 2). Im Browser braucht der Speichern-Dialog die Nutzeraktivierung des Klicks:
  // openSink läuft deshalb synchron hier an, mit der schon geladenen Plattform statt über platformReady.
  const choosing = new Set<string>();
  const acceptTransfer = (id: string) => {
    const v = inViews.get(id);
    const p = platform;
    if (!v || v.auto || !p?.openSink) {
      transfers.accept(id);
      return;
    }
    if (choosing.has(id)) return;
    choosing.add(id);
    p.openSink(v.name, v.size).then(
      (sink) => {
        choosing.delete(id);
        if (!sink) {
          transfers.decline(id);
          return;
        }
        // Während des Dialogs abgelehnt, abgebrochen oder verfallen: Ziel verwerfen.
        if (inViews.get(id)?.state !== 'offered') {
          void sink.abort();
          return;
        }
        transfers.accept(id, sink);
        // Nicht übernommen (etwa nach dem Verlassen): Ziel verwerfen.
        if (inViews.get(id)?.state === 'offered') void sink.abort();
      },
      (err) => {
        choosing.delete(id);
        console.warn('[plaudr] Speichern fehlgeschlagen', err);
        chat.notice('Speichern fehlgeschlagen.');
        transfers.decline(id);
      },
    );
  };
  const chat = initChat({
    send: (text, to) => mesh.sendMsg(text, to),
    openLink: isDesktop() ? (url) => void platformReady.then((p) => p.openUrl?.(url)) : undefined,
    sendFiles,
    transferAction: (id, a) => (a === 'accept' ? acceptTransfer(id) : transfers[a](id)),
    toDisk: () => !!platform?.openSink,
    save: (fileName, blob) => void platformReady.then((p) => p.saveBlob(fileName, blob)).catch((err) => {
      console.warn('[plaudr] Speichern fehlgeschlagen', err);
      chat.notice('Speichern fehlgeschlagen.');
    }),
    onSent: (text, to, toName) =>
      record(msgEntry(roomId, randomBase64url(9), Date.now(), { mine: true, who: 'du', priv: to !== null, toName, text })),
  });
  view.onPeerClick((id) => chat.writeTo(id));
  // Verlauf des Raums über das neue Gespräch; was in diesem Gespräch schon gespeichert wurde, steht live da.
  if (loadPrefs().history) {
    const PAGE = 300;
    const fresh = (es: HistoryEntry[]) => es.filter((e) => !recorded.has(e.key));
    void historyReady.then(async (h) => {
      const entries = await h.list(roomId, PAGE).catch(() => []);
      if (left || entries.length === 0) return;
      let oldest = entries[0].ts;
      const more = async () => {
        const older = await h.list(roomId, PAGE, oldest).catch(() => []);
        if (older.length > 0) oldest = older[0].ts;
        return fresh(older);
      };
      chat.history(fresh(entries), entries.length < PAGE ? null : more);
    });
  }

  // Bildschirmfreigabe (Spec §14.5): eigene und fremde Freigaben auf der Bühne. Eine fremde zählt erst, wenn der
  // Kontrollkanal „teilt“ meldet und die Spur da ist; so bleibt kein schwarzes Bild stehen.
  const stage = initStage();
  const remoteVideo = new Map<string, { stream: MediaStream; since: number }>();
  let ownShare: { stream: MediaStream; since: number } | null = null;
  let lastPeers: PeerView[] = [];
  let shownIds = new Set<string>();
  const refreshStage = () => {
    const shares: Share[] = [];
    if (ownShare) shares.push({ id: 'self', name: 'Du', stream: ownShare.stream, since: ownShare.since, mine: true });
    for (const p of lastPeers) {
      const v = remoteVideo.get(p.peerId);
      if (v && p.screen) shares.push({ id: p.peerId, name: p.name || 'Unbekannt', stream: v.stream, since: v.since, mine: false, stalled: p.state !== 'connected' });
    }
    const fresh = shares.filter((x) => !shownIds.has(x.id));
    shownIds = new Set(shares.map((x) => x.id));
    stage.set(shares, fresh.find((x) => !x.mine) ?? fresh[0] ?? null);
    stage.setBlind(lastPeers.filter((p) => !p.screenCapable).map((p) => p.name || 'Unbekannt'));
  };
  const stopOwnShare = () => {
    if (!ownShare) return;
    const { stream } = ownShare;
    ownShare = null;
    mesh.setScreen(null, null, 'text');
    for (const t of stream.getTracks()) t.stop();
    shareButton.setSharing(false);
    refreshStage();
  };
  // Ein zweiter Klick, während der Auswahldialog offen ist, startet keine zweite Aufnahme.
  const startOwnShare = oncePending(async (mode: ScreenMode) => {
    if (ownShare) return;
    let stream: MediaStream | null;
    try {
      stream = await startShare(mode);
    } catch (err) {
      console.warn('[plaudr] Bildschirmfreigabe fehlgeschlagen', err);
      view.notice('Bildschirmfreigabe ist hier nicht möglich.');
      return;
    }
    const track = stream?.getVideoTracks()[0];
    if (!stream || !track || left || afk) {
      for (const t of stream?.getTracks() ?? []) t.stop();
      return;
    }
    // „Freigabe beenden“ in der Leiste des Browsers oder des Systems.
    track.addEventListener('ended', () => {
      if (ownShare?.stream === stream) stopOwnShare();
    });
    ownShare = { stream, since: performance.now() };
    mesh.setScreen(track, stream, mode);
    shareButton.setSharing(true);
    refreshStage();
  });
  const shareButton = initShareButton({ mode: () => loadPrefs().screenMode, start: (m) => void startOwnShare(m), stop: stopOwnShare });

  const mesh = new Mesh({
    signaling, selfId, selfPub: me.pub, name, localStream, iceServers,
    onTrack: view.attachAudio,
    onPeerGone: (peerId) => {
      view.detachAudio(peerId);
      transfers.peerGone(peerId);
    },
    onChange,
    onHello,
    onMsg: (from, m) => {
      const peer = mesh.peers().find((p) => p.peerId === from);
      chat.received(peer, m);
      // Die ID wählt der Absender: mit seiner peerId davor überschreibt niemand fremde Einträge.
      record(msgEntry(roomId, `${from}:${m.id}`, Date.now(), { mine: false, who: peer?.name || nameOf(from), priv: m.priv, toName: null, text: m.text }));
      sound('message');
    },
    onFile: (from, m) => transfers.onFileCtl(from, m),
    onFileChannel: (from, id, ch) => transfers.onFileChannel(from, id, ch),
    onVideo: (from, stream) => {
      if (stream) remoteVideo.set(from, { stream, since: performance.now() });
      else remoteVideo.delete(from);
      refreshStage();
    },
  });
  // Dateien (Entwurf Dateitransfer, Stufen 1 und 2): Einträge im Chat, neue eingehende klingen wie eine Nachricht.
  const heard = new Set<string>();
  // Letzter Stand eingehender Übertragungen, für Annehmen mit Ziel.
  const inViews = new Map<string, TransferView>();
  const transfers = new Transfers({
    mesh,
    onChange: (v) => {
      if (v.dir === 'in') inViews.set(v.id, v);
      if (v.dir === 'in' && !heard.has(v.id)) {
        heard.add(v.id);
        sound('message');
      }
      chat.transfer(v);
      recordTransfer(v);
    },
  });
  // Ohne Mikrofon oder im Modus Stumm sehen die anderen „stumm geschaltet“ (Kontrollkanal, Spec §6).
  const syncMuted = () => mesh.setMuted(!capture || settings.mode === 'muted' || afk);
  /** Schaltet abwesend um, ohne Ton und ohne die Aufnahme anzufassen. */
  const markAfk = (on: boolean) => {
    // Abwesend beendet die eigene Freigabe; sie soll nicht unbemerkt weiterlaufen.
    if (on) stopOwnShare();
    afk = on;
    view.setPlaybackMuted(on);
    mesh.setAfk(on);
    syncMuted();
  };
  const setSettings = async (p: Partial<AudioSettings>) => {
    const wasMuted = settings.mode === 'muted';
    settings = { ...settings, ...p };
    if (settings.mode !== 'muted') lastVoice = settings.mode;
    // Einen Modus wählen beendet abwesend.
    if (p.mode !== undefined && afk) {
      markAfk(false);
      sound('afk-off');
    } else if (capture && wasMuted !== (settings.mode === 'muted')) sound(wasMuted ? 'mute-off' : 'mute-on');
    saveAudioSettings(settings);
    if (p.mode !== undefined) syncMuted();
    await capture?.update(p);
    if (p.mode !== undefined) report();
  };
  // Nach Auto-Beitritt ohne Geste: jede Berührung, jeder Klick, jede Taste versucht es, nicht nur „Ton aktivieren“.
  // pointerdown per Touch und manche Tasten (Escape) geben keine Nutzeraktivierung; deshalb pointerup und click,
  // und Knopf wie Listener bleiben, bis Wiedergabe und Aufnahme wirklich laufen.
  const GESTURES = ['pointerup', 'click', 'keydown'] as const;
  let armed = false;
  let trying = false;
  const tryResume = async () => {
    if (trying) return;
    trying = true;
    try {
      const playing = await view.resumeAllAudio();
      // Ohne Aktivierung löst resume() nie auf: kurz warten, dann am Zustand ablesen.
      if (capture) await Promise.race([capture.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
      if (!playing || capture?.needsGesture()) return;
      $('unmute-audio').hidden = true;
      armed = false;
      for (const g of GESTURES) removeEventListener(g, onGesture, true);
    } finally {
      trying = false;
    }
  };
  const onGesture = () => void tryResume();
  const arm = () => {
    $('unmute-audio').hidden = false;
    if (armed) return;
    armed = true;
    for (const g of GESTURES) addEventListener(g, onGesture, true);
  };
  $('unmute-audio').onclick = onGesture;
  view.onPlaybackBlocked(arm);
  if (capture?.needsGesture()) arm();

  syncMuted();
  callPeers = () => mesh.peers();
  mesh.start();
  quietUntil = performance.now() + JOIN_QUIET_MS;

  // Ohne Mikrofon gibt es nichts stummzuschalten.
  const toggleAfk = () => {
    markAfk(!afk);
    sound(afk ? 'afk-on' : 'afk-off');
    void capture?.update({ mode: afk ? 'muted' : settings.mode });
    report();
    controls.render();
  };
  // Stumm umschalten beendet abwesend, zurück in den gewählten Modus.
  const toggleMute = () => {
    if (afk) return toggleAfk();
    if (capture) void setSettings({ mode: toggleMuted(settings.mode, lastVoice).mode }).then(controls.render);
  };
  const controls = initControls({
    capture,
    settings: () => settings,
    setSettings,
    globalKey: () => activeShortcutLabel(platform),
    toggleMute,
    afk: () => afk,
    toggleAfk,
  });
  const actions = (callActions = {
    setMode: (m) => void setSettings({ mode: m }).then(controls.render),
    setPressed: controls.setPressed,
    toggleMute,
    toggleAfk,
  });
  // Die globale Taste wird beim Start der App erst nach und nach belegt: Hinweis am PTT-Knopf nachziehen.
  void platformReady.then((p) =>
    p.pttShortcut?.onChange(() => {
      if (callActions === actions) controls.render();
    }),
  );
  capture?.onActivity((a) => {
    if (a.open === sending) return;
    sending = a.open;
    report();
  });
  report();
  callAudio = { settings: () => settings, set: setSettings, activity: () => capture?.activity() ?? null, render: controls.render };
  const speakingTimer = setInterval(() => view.markSpeaking(mesh.audioLevels()), 100);
  const stopDebug = initDebug({
    peers: () => mesh.peers(),
    stats: () => mesh.peerStats(),
    activity: () => capture?.activity() ?? { open: false, vad: 0 },
    settings: () => settings,
    setSettings,
  });

  // „‹“ und „Verlassen“ tun dasselbe: raus aus dem Raum, zurück zu den Räumen (ohne Fragment, also kein Auto-Beitritt).
  const leaveCall = () =>
    (left ??= (async () => {
      clearInterval(speakingTimer);
      stopDebug();
      capture?.close();
      sending = false;
      report(false);
      callActions = null;
      stopOwnShare();
      // Flüchtig: laufende Übertragungen abbrechen, Blobs und Vorschauen freigeben. Die Einträge bleiben, wie sie
      // sind: Nach dem Verlassen wechselt immer die Seite (Fenster, Tray) oder die App endet.
      transfers.dispose();
      chat.dispose();
      // Der Ton soll zu Ende klingen, bevor die Seite wechselt oder die App beendet wird.
      sound('hangup');
      await Promise.all([mesh.leave(), new Promise((r) => setTimeout(r, cueLength('hangup') + 150))]);
    })());
  callLeave = leaveCall;
  const leave = async () => {
    await leaveCall();
    location.assign(location.pathname);
  };
  $('leave').onclick = $('back').onclick = () => void leave();
  // Beim Schließen des Tabs reicht die Zeit meist nicht mehr fürs Signieren: Dann greift die Gnadenfrist nach member_leave.
  addEventListener('pagehide', () => void mesh.leave(), { once: true });

  window.plaudr = {
    selfId,
    peers: () => mesh.peers(),
    signalingStats: () => signaling.stats(),
    bytesReceived: () => mesh.bytesReceived(),
    dropSignaling: () => drone.socket.close(),
    audioLevels: () => mesh.audioLevels(),
    activity: () => capture?.activity() ?? { open: false, vad: 0 },
    senderTrackId: () => mesh.senderTrackId(),
    setSettings,
    setPressed: (b) => capture?.setPressed(b),
    remoteSdp: (id) => mesh.remoteSdp(id),
    cues: () => [...played],
    sharing: () => ownShare !== null,
  };
}

const BOOTED_KEY = 'plaudr.booted';
const LINK_WAIT_MS = 1000;

/** Liest und setzt die Sitzungsmarke: true, wenn diese Browsersitzung schon einmal geroutet hat. */
function takeBooted(): boolean {
  try {
    const was = sessionStorage.getItem(BOOTED_KEY) !== null;
    sessionStorage.setItem(BOOTED_KEY, '1');
    return was;
  } catch {
    return false;
  }
}

/** Verlauf für die Einstellungen; die Belegung zählt erst nach laufenden Löschaufträgen. */
const historyApi = {
  usage: () => historyPending.then(() => historyReady).then((h) => h.usage()),
  prune: (days: number) => historyOp((h) => h.prune(Date.now() - days * DAY_MS)),
  clearAll: () => historyOp((h) => h.clearAll()),
};

function boot(): void {
  applyTheme(loadPrefs());
  const rooms = initRoomsView({
    rooms: () => loadRooms(),
    setRooms: (r) => saveRooms(r),
    autoJoin: () => loadPrefs().autoJoin,
    open: (secret) => {
      location.hash = secret;
    },
    create: () => {
      location.hash = createRoomSecret();
    },
    settings: () => openSettings('start'),
    removed: (secret) => {
      void historyOp(async (h) => h.clearRoom((await deriveRoom(secret)).roomId)).catch((err) =>
        console.warn('[plaudr] Verlauf des Raums nicht gelöscht', err),
      );
    },
  });
  // Verlauf aufräumen: beim Start und danach einmal täglich.
  pruneHistory();
  setInterval(pruneHistory, DAY_MS);
  $('lobby-back').onclick = () => {
    location.hash = '';
  };

  // Einstellungen aus den Räumen oder dem Gespräch (das läuft weiter); Zurück führt dorthin, woher man kam.
  let returnTo: 'start' | 'call' = 'start';
  const settings = initSettings({
    audio: () => callAudio?.settings() ?? loadAudioSettings(),
    setAudio: async (p) => {
      if (callAudio) return callAudio.set(p);
      saveAudioSettings({ ...loadAudioSettings(), ...p });
      await testCapture?.update(p);
    },
    activity: () => (callAudio ? callAudio.activity() : (testCapture?.activity() ?? null)),
    prefs: loadPrefs,
    setPrefs: (p) => {
      savePrefs(p);
      applyTheme(p);
    },
    name: loadName,
    setName: (n) => {
      saveName(n);
      if (!inCall) $<HTMLInputElement>('name').value = n;
    },
    identity: () => identity,
    identityInUse: () => callIdentity ?? identity,
    peers: () => callPeers(),
    inCall: () => inCall,
    pttShortcut: () => platform?.pttShortcut ?? null,
    muteShortcut: () => platform?.muteShortcut ?? null,
    autostart: () => platform?.autostart ?? null,
    history: () => historyApi,
    back: () => {
      closeSettings();
      if (returnTo === 'call') {
        callAudio?.render();
        view.show('call');
      } else {
        rooms.render();
        view.show('start');
      }
    },
  });
  settingsView = settings;
  const closeSettings = () => {
    settings.hide();
    closeTestCapture();
  };
  const openSettings = (from: 'start' | 'call') => {
    returnTo = from;
    settings.show();
    view.show('settings');
    if (inCall) return;
    // Außerhalb eines Gesprächs: Mikrofon für den Pegel, Identität für Wörter und Sicherung.
    void openTestCapture();
    void prepareLobby().then(() => settings.refreshIdentity());
  };
  $('call-settings').onclick = () => openSettings('call');
  $('unmute-audio').onclick = () => void view.resumeAllAudio();
  addEventListener('pagehide', closeTestCapture);

  let first = true;
  // Zuletzt geroutetes Fragment: Setzt ein Startlink das Fragment, während der erste Aufruf noch auf ihn wartet,
  // käme sonst dasselbe Fragment zweimal an, und der zweite Aufruf hielte den Beitritt für einen Raumwechsel.
  let routedHash: string | null = null;
  const route = () => {
    if (location.hash === routedHash) return;
    routedHash = location.hash;
    // Fragment ändert sich bei offenen Einstellungen: Mikrofon freigeben, Sicherungskarte zurück in die Lobby.
    if (!$('settings').hidden) closeSettings();
    // Anderer Raum im Fragment während eines Gesprächs oder Beitritts: neu laden, pagehide verlässt das alte sauber.
    if (inCall) return location.reload();
    const booted = first ? takeBooted() : true;
    first = false;
    const target = autoJoinTarget({ hash: location.hash, booted, autoJoin: loadPrefs().autoJoin, rooms: loadRooms() });
    if (target) {
      location.hash = target;
      return;
    }
    const secret = secretFromHash(location.hash);
    if (!secret) {
      rooms.render();
      return view.show('start');
    }
    $<HTMLInputElement>('name').value = loadName();
    $('name').oninput = updateJoinButton;
    $('join').onclick = () => void join(secret);
    // Fehlt nichts (Name, Sicherung, eigener Tab), geht es ohne Lobby direkt ins Gespräch.
    void prepareLobby().then(() => {
      if (secretFromHash(location.hash) !== secret) return;
      if (canJoin(joinState())) void join(secret);
      else view.show('lobby');
    });
  };
  addEventListener('hashchange', route);
  // Desktop: Ein Startlink (plaudr://…) geht dem Auto-Beitritt vor; länger als LINK_WAIT_MS hält er nicht auf.
  if (isDesktop()) {
    void platformReady
      .then((p) => Promise.race([p.linkReady, new Promise<void>((r) => setTimeout(r, LINK_WAIT_MS))]))
      .then(route);
  } else route();
}

boot();
