import type { Signaling } from '../signaling/signaling';
import type { Bodies, Payload } from '../signaling/types';
import { randomBase64url } from '../util/base64url';
import { summarizeStats, type PeerStats } from './stats';
import { PeerLink, type MsgBody, type PeerLinkLike, type PeerLinkOptions } from './peer-link';
import type { FileCtl } from './ctl';
import type { ScreenMode } from './screen';

const LEAVE_GRACE_MS = 5000;

export type SignalingLike = Pick<Signaling, 'send' | 'onReady' | 'onMessage' | 'onLeave' | 'close'>;

export interface PeerView {
  peerId: string;
  name: string;
  /** Öffentlicher Schlüssel aus dem geprüften hello (für die vier Wörter); leer, solange keins kam. */
  pub: string;
  state: RTCPeerConnectionState;
  muted: boolean;
  afk: boolean;
  /** Teilt laut Kontrollkanal den Bildschirm. */
  screen: boolean;
  /** Kann Freigaben empfangen (hello mit caps 'screen'); ältere Versionen nicht. */
  screenCapable: boolean;
  /** Kann Dateien empfangen (hello mit caps 'file'); ältere Versionen nicht. */
  fileCapable: boolean;
}

export interface MeshOptions {
  signaling: SignalingLike;
  selfId: string;
  selfPub: string;
  /** Kennung dieser Sitzung; Standard: zufällig. */
  sid?: string;
  name: string;
  localStream: MediaStream | null;
  iceServers: RTCIceServer[];
  createLink?: (o: PeerLinkOptions) => PeerLinkLike;
  onTrack: (peerId: string, s: MediaStream) => void;
  onPeerGone: (peerId: string) => void;
  onChange: (peers: PeerView[]) => void;
  /** Jedes geprüfte hello eines anderen Teilnehmers, etwa für die Kontaktliste. */
  onHello?: (peerId: string, name: string) => void;
  /** Kurznachricht eines anderen Teilnehmers (Spec §14.4). */
  onMsg?: (peerId: string, m: MsgBody) => void;
  /** Dateiangebot oder Antwort eines Teilnehmers. */
  onFile?: (peerId: string, m: FileCtl) => void;
  /** Ein Teilnehmer hat den Datenkanal `file:<id>` geöffnet. */
  onFileChannel?: (peerId: string, id: string, ch: RTCDataChannel) => void;
  /** Bildschirmspur eines Teilnehmers kam an (Stream) oder ist weg (null), Spec §14.5. */
  onVideo?: (peerId: string, s: MediaStream | null) => void;
}

/** Diese Version kann Bildschirmfreigaben empfangen; ältere bekommen keine Videospur (sie würden sie als Ton abspielen). */
const CAPS = ['screen', 'file'];

/** Hält zu jedem anderen Teilnehmer genau einen PeerLink (Full Mesh). */
export class Mesh {
  private readonly links = new Map<string, PeerLinkLike>();
  private readonly pendingNames = new Map<string, string>();
  private readonly sids = new Map<string, string>();
  /** peerId leitet sich aus dem Schlüssel ab, die Zuordnung bleibt also gültig, auch über Neuverbindungen. */
  private readonly pubs = new Map<string, string>();
  private left = false;
  private muted = false;
  private afk = false;
  private screen: { track: MediaStreamTrack; stream: MediaStream; mode: ScreenMode } | null = null;
  /** Wer Freigaben empfangen kann, laut hello. */
  private readonly screenCaps = new Map<string, boolean>();
  /** Wer Dateien empfangen kann, laut hello. */
  private readonly fileCaps = new Map<string, boolean>();
  private readonly sid: string;
  private readonly leaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly createLink: (o: PeerLinkOptions) => PeerLinkLike;

  constructor(private readonly o: MeshOptions) {
    this.createLink = o.createLink ?? ((opts) => new PeerLink(opts));
    this.sid = o.sid ?? randomBase64url(8);
  }

  start(): void {
    const s = this.o.signaling;
    s.onReady(() => s.send('hello', '*', this.helloBody()));
    s.onMessage((p) => this.onMessage(p));
    // room_ws meldet member_leave auch, wenn ein Teilnehmer nur kurz neu verbindet; der P2P-Pfad läuft dann
    // weiter. Deshalb erst nach einer Gnadenfrist abbauen, ein hello mit neuer cid hebt sie auf.
    s.onLeave((cid) => {
      for (const [id, link] of this.links) {
        if (link.cid !== cid || this.leaveTimers.has(id)) continue;
        this.leaveTimers.set(id, setTimeout(() => this.remove(id), LEAVE_GRACE_MS));
      }
    });
  }

  peers(): PeerView[] {
    return [...this.links.values()].map((l) => ({ peerId: l.peerId, name: l.name, pub: this.pubs.get(l.peerId) ?? '', state: l.state, muted: l.remoteMuted, afk: l.remoteAfk, screen: l.remoteScreen, screenCapable: this.capable(l.peerId), fileCapable: this.fileCaps.get(l.peerId) === true }));
  }

  /** Eigener Stumm-Status; geht an alle Links und an später angelegte. */
  setMuted(m: boolean): void {
    this.muted = m;
    for (const l of this.links.values()) l.setLocalMuted(m);
  }

  /** Eigene Abwesenheit; geht an alle Links und an später angelegte. */
  setAfk(a: boolean): void {
    this.afk = a;
    for (const l of this.links.values()) l.setLocalAfk(a);
  }

  /** Eigene Bildschirmfreigabe (null: beenden); geht an alle fähigen Links und an später angelegte. */
  setScreen(track: MediaStreamTrack | null, stream: MediaStream | null, mode: ScreenMode): void {
    const targets = this.screenLinks();
    this.screen = track && stream ? { track, stream, mode } : null;
    for (const l of targets) l.setScreen(track, stream, mode, this.screen ? targets.length : 0);
  }

  sendFileCtl(peerId: string, m: FileCtl): boolean {
    return this.links.get(peerId)?.sendFileCtl(m) ?? false;
  }

  openFileChannel(peerId: string, id: string): RTCDataChannel | null {
    return this.links.get(peerId)?.openFileChannel(id) ?? null;
  }

  /**
   * Kurznachricht an alle (to = null) oder an einen Teilnehmer, über die Kontrollkanäle. Liefert die peerIds, an die
   * sie wirklich ging (Kanal offen).
   */
  sendMsg(text: string, to: string | null): string[] {
    const m: MsgBody = { id: randomBase64url(9), text, priv: to !== null };
    const targets = to === null ? [...this.links.values()] : [this.links.get(to)].filter((l) => l !== undefined);
    return targets.filter((l) => l.sendMsg(m)).map((l) => l.peerId);
  }

  /** Empfangene Audio-Bytes je Peer, für Diagnose und Tests. */
  async bytesReceived(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [id, link] of this.links) {
      let sum = 0;
      (await link.getStats()).forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') sum += r.bytesReceived ?? 0;
      });
      out[id] = sum;
    }
    return out;
  }

  async peerStats(): Promise<Record<string, PeerStats>> {
    const out: Record<string, PeerStats> = {};
    for (const [id, link] of this.links) out[id] = summarizeStats(await link.getStats());
    return out;
  }

  audioLevels(): Record<string, number> {
    return Object.fromEntries([...this.links].map(([id, l]) => [id, l.audioLevel()]));
  }

  remoteSdp(peerId: string): string | null {
    return this.links.get(peerId)?.remoteSdp() ?? null;
  }

  senderTrackId(): string | null {
    for (const l of this.links.values()) {
      const id = l.senderTrackId();
      if (id) return id;
    }
    return null;
  }

  async leave(): Promise<void> {
    // Verlassen-Knopf und danach pagehide beim Neuladen: nur einmal verabschieden.
    if (this.left) return;
    this.left = true;
    this.o.signaling.send('bye', '*', {});
    for (const id of [...this.links.keys()]) this.remove(id);
    await this.o.signaling.close();
  }

  private onMessage(p: Payload): void {
    if (p.from === this.o.selfId) return;
    let link = this.links.get(p.from);
    switch (p.kind) {
      case 'hello': {
        const { name, sid, pub, caps } = p.body as Bodies['hello'];
        this.pubs.set(p.from, pub);
        this.screenCaps.set(p.from, Array.isArray(caps) && caps.includes('screen'));
        this.fileCaps.set(p.from, Array.isArray(caps) && caps.includes('file'));
        this.o.onHello?.(p.from, name);
        // Neue Sitzung derselben Identität (Neuladen oder Absturz ohne bye): Der alte Link ist tot, und das
        // Gegenüber kennt meinen Schlüssel nicht mehr. Also wie einen Neuen behandeln.
        const knownSid = this.sids.get(p.from);
        if (link && knownSid !== undefined && knownSid !== sid) {
          this.remove(p.from);
          link = undefined;
        }
        this.sids.set(p.from, sid);
        if (link) {
          this.setCid(p.from, link, p.cid);
          link.name = name;
          this.changed();
        } else if (p.to === '*') {
          // Neuer Teilnehmer: ihm den eigenen Namen nennen, das Angebot kommt über negotiationneeded.
          this.o.signaling.send('hello', p.from, this.helloBody());
          this.add(p.from, p.cid, name);
        } else {
          // Antwort auf mein eigenes hello: Das Gegenüber bietet an, ich merke mir nur den Namen.
          this.pendingNames.set(p.from, name);
        }
        return;
      }
      case 'offer':
        link ??= this.add(p.from, p.cid, '');
        this.setCid(p.from, link, p.cid);
        void link.handle(p);
        return;
      case 'answer':
      case 'ice':
        if (link) void link.handle(p);
        return;
      case 'bye':
        if (link) this.remove(p.from);
        return;
    }
  }

  private helloBody(): Bodies['hello'] {
    return { pub: this.o.selfPub, sid: this.sid, name: this.o.name, caps: CAPS };
  }

  private add(peerId: string, cid: string, name: string): PeerLinkLike {
    const polite = this.o.selfId < peerId;
    let link: PeerLinkLike | null = null;
    const isCurrent = () => link !== null && this.links.get(peerId) === link;
    link = this.createLink({
      peerId,
      polite,
      iceServers: this.o.iceServers,
      localStream: this.o.localStream,
      send: (kind, body) => this.o.signaling.send(kind, peerId, body as never),
      onTrack: (s) => {
        if (isCurrent()) this.o.onTrack(peerId, s);
      },
      onRemoteState: () => {
        if (isCurrent()) this.changed();
      },
      onMsg: (m) => {
        if (isCurrent()) this.o.onMsg?.(peerId, m);
      },
      onFile: (m) => {
        if (isCurrent()) this.o.onFile?.(peerId, m);
      },
      onFileChannel: (id, ch) => {
        if (isCurrent()) this.o.onFileChannel?.(peerId, id, ch);
      },
      onVideo: (s) => {
        if (isCurrent()) this.o.onVideo?.(peerId, s);
      },
      onState: (state) => {
        if (!isCurrent()) return;
        if (state === 'failed') {
          const { cid: c, name: n } = link!;
          this.remove(peerId);
          if (!polite) this.add(peerId, c, n);
        } else if (state === 'closed') {
          this.remove(peerId);
        } else {
          this.changed();
        }
      },
    });
    link.cid = cid;
    link.name = name || (this.pendingNames.get(peerId) ?? '');
    this.pendingNames.delete(peerId);
    this.links.set(peerId, link);
    link.setLocalMuted(this.muted);
    link.setLocalAfk(this.afk);
    if (this.screen && this.capable(peerId)) {
      const { track, stream, mode } = this.screen;
      const targets = this.screenLinks();
      link.setScreen(track, stream, mode, targets.length);
      for (const l of targets) if (l !== link) l.setScreenBitrate(targets.length);
    }
    this.changed();
    return link;
  }

  private capable(peerId: string): boolean {
    return this.screenCaps.get(peerId) === true;
  }

  private screenLinks(): PeerLinkLike[] {
    return [...this.links.values()].filter((l) => this.capable(l.peerId));
  }

  private setCid(peerId: string, link: PeerLinkLike, cid: string): void {
    if (link.cid === cid) return;
    link.cid = cid;
    this.cancelLeave(peerId);
  }

  private cancelLeave(peerId: string): void {
    const t = this.leaveTimers.get(peerId);
    if (t !== undefined) clearTimeout(t);
    this.leaveTimers.delete(peerId);
  }

  private remove(peerId: string): void {
    this.cancelLeave(peerId);
    const link = this.links.get(peerId);
    if (!link) return;
    this.links.delete(peerId);
    this.sids.delete(peerId);
    link.close();
    this.o.onVideo?.(peerId, null);
    this.o.onPeerGone(peerId);
    if (this.screen && this.capable(peerId)) {
      const targets = this.screenLinks();
      for (const l of targets) l.setScreenBitrate(targets.length);
    }
    this.changed();
  }

  private changed(): void {
    this.o.onChange(this.peers());
  }
}
