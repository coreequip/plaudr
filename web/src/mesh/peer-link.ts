import type { Bodies, Payload } from '../signaling/types';
import { IceBatcher } from './ice-batcher';
import { tuneOpus } from './sdp';
import { encodeCtl, parseCtl, type CtlMsg, type FileCtl } from './ctl';
import { applySenderParams, isFirefox, orderCodecs, type ScreenMode } from './screen';

/** Kurznachricht ohne Typfeld, wie Mesh und Oberfläche sie sehen. */
export type MsgBody = Omit<CtlMsg, 'type'>;

export interface PeerLinkOptions {
  peerId: string;
  polite: boolean;
  iceServers: RTCIceServer[];
  localStream: MediaStream | null;
  send: (kind: 'offer' | 'answer' | 'ice', body: Bodies['offer'] | Bodies['answer'] | Bodies['ice']) => void;
  onTrack: (s: MediaStream) => void;
  onState: (s: RTCPeerConnectionState) => void;
  /** Das Gegenüber hat seinen Stumm-Status über den Kontrollkanal geändert. */
  onRemoteState: () => void;
  /** Kurznachricht des Gegenübers. */
  onMsg?: (m: MsgBody) => void;
  /** Dateiangebot oder Antwort des Gegenübers über den Kontrollkanal. */
  onFile?: (m: FileCtl) => void;
  /** Das Gegenüber hat den Datenkanal `file:<id>` geöffnet. */
  onFileChannel?: (id: string, ch: RTCDataChannel) => void;
  /** Bildschirmspur des Gegenübers kam an (Stream) oder ist weg (null). */
  onVideo?: (s: MediaStream | null) => void;
}

export interface PeerLinkLike {
  readonly peerId: string;
  cid: string;
  name: string;
  readonly state: RTCPeerConnectionState;
  /** Stumm-Status des Gegenübers laut Kontrollkanal; anfangs false. */
  readonly remoteMuted: boolean;
  /** Abwesend laut Kontrollkanal; anfangs false. */
  readonly remoteAfk: boolean;
  /** Teilt laut Kontrollkanal den Bildschirm; anfangs false. */
  readonly remoteScreen: boolean;
  /**
   * Eigene Bildschirmspur an dieses Gegenüber (null: beenden). receivers: an wie viele insgesamt gesendet wird,
   * danach richtet sich die Bitrate. Löst ein Neuaushandeln aus.
   */
  setScreen(track: MediaStreamTrack | null, stream: MediaStream | null, mode: ScreenMode, receivers: number): void;
  /** Bitrate der laufenden Freigabe neu verteilen, wenn sich die Zahl der Empfänger ändert. */
  setScreenBitrate(receivers: number): void;
  /** Teilt dem Gegenüber den eigenen Stumm-Status mit (vor dem Öffnen des Kanals nur gemerkt). */
  setLocalMuted(m: boolean): void;
  /** Teilt dem Gegenüber mit, ob man abwesend ist (vor dem Öffnen des Kanals nur gemerkt). */
  setLocalAfk(a: boolean): void;
  /** Sendet eine Kurznachricht; false, solange der Kontrollkanal nicht offen ist. */
  sendMsg(m: MsgBody): boolean;
  /** Sendet Angebot oder Antwort zu einer Datei; false, solange der Kontrollkanal nicht offen ist. */
  sendFileCtl(m: FileCtl): boolean;
  /** Öffnet den Datenkanal `file:<id>` für eine Übertragung (geordnet, niedrige Priorität, ArrayBuffer). */
  openFileChannel(id: string): RTCDataChannel;
  handle(p: Payload): Promise<void>;
  getStats(): Promise<RTCStatsReport>;
  /** Pegel 0..1 des zuletzt empfangenen Audiopakets; 0, wenn älter als 500 ms. */
  audioLevel(): number;
  senderTrackId(): string | null;
  remoteSdp(): string | null;
  close(): void;
}

/** Vorrang eines Senders; ohne Encodings (vor dem Aushandeln mancher Browser) bleibt es beim Standard. */
function setPriority(sender: RTCRtpSender, priority: RTCPriorityType): void {
  try {
    const p = sender.getParameters();
    if (!p.encodings?.length) return;
    p.encodings = p.encodings.map((e) => ({ ...e, priority, networkPriority: priority }));
    void sender.setParameters(p).catch((err) => console.warn('[plaudr] Vorrang abgelehnt', err));
  } catch (err) {
    console.warn('[plaudr] Vorrang abgelehnt', err);
  }
}

const MAX_ICE_RESTARTS = 3;
const LEVEL_STALE_MS = 500;
/** So lange darf ein ICE-Neustart dauern, bevor er als gescheitert zählt (z. B. Gegenüber antwortet nie). */
const ICE_RESTART_TIMEOUT_MS = 10_000;

/** Eine RTCPeerConnection zu genau einem Gegenüber, verhandelt nach dem Perfect-Negotiation-Muster. */
export class PeerLink implements PeerLinkLike {
  readonly pc: RTCPeerConnection;
  cid = '';
  name = '';
  remoteMuted = false;
  remoteAfk = false;
  remoteScreen = false;
  private localMuted = false;
  private localAfk = false;
  private screenTx: RTCRtpTransceiver | null = null;
  private screenMode: ScreenMode = 'text';
  private screenReceivers = 1;
  private audioSender: RTCRtpSender | null = null;
  /** Zuletzt empfangene Bildschirmspur; ein verspätetes Ende einer älteren löscht sie nicht. */
  private remoteVideo: MediaStream | null = null;
  private readonly ctl: RTCDataChannel;
  private makingOffer = false;
  private ignoreOffer = false;
  private iceFailures = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly batcher: IceBatcher;

  constructor(private readonly o: PeerLinkOptions) {
    const pc = (this.pc = new RTCPeerConnection({ iceServers: o.iceServers }));
    const ctl = (this.ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0 }));
    ctl.onopen = () => this.sendState();
    ctl.onmessage = (e) => {
      const m = parseCtl(e.data);
      if (m?.type === 'msg') return o.onMsg?.({ id: m.id, text: m.text, priv: m.priv });
      if (m?.type === 'file-offer' || m?.type === 'file-accept' || m?.type === 'file-cancel') return o.onFile?.(m);
      // Unverändert (etwa der Gleichstand beim Öffnen): nichts melden, sonst zeichnet die Liste ohne Grund neu.
      if (m?.type !== 'state' || (m.muted === this.remoteMuted && m.afk === this.remoteAfk && m.screen === this.remoteScreen)) return;
      this.remoteMuted = m.muted;
      this.remoteAfk = m.afk;
      this.remoteScreen = m.screen;
      o.onRemoteState();
    };
    pc.ondatachannel = (e) => {
      const ch = e.channel;
      if (ch.label.startsWith('file:')) {
        ch.binaryType = 'arraybuffer';
        o.onFileChannel?.(ch.label.slice(5), ch);
      } else {
        ch.close();
      }
    };
    if (o.localStream) {
      // Der Ton hat Vorrang vor einer Bildschirmspur: Bei knappem Upload drosselt der Browser zuerst das Bild.
      for (const t of o.localStream.getAudioTracks()) setPriority((this.audioSender = pc.addTrack(t, o.localStream)), 'high');
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    this.batcher = new IceBatcher((c) => o.send('ice', { c }));
    pc.onicecandidate = (e) => this.batcher.add(e.candidate ? e.candidate.toJSON() : null);

    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        // Explizit statt setLocalDescription() ohne Argument: Die Opus-Parameter müssen vor dem Setzen ins SDP.
        const offer = await pc.createOffer();
        if (pc.signalingState !== 'stable') return; // inzwischen kam ein Angebot herein (Perfect Negotiation)
        await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(offer.sdp ?? '') });
        o.send('offer', { sdp: pc.localDescription!.sdp });
      } catch (err) {
        console.warn('[plaudr] Angebot fehlgeschlagen', err);
      } finally {
        this.makingOffer = false;
      }
    };

    pc.ontrack = (e) => {
      if (e.track.kind === 'video') {
        const stream = e.streams[0] ?? new MediaStream([e.track]);
        this.remoteVideo = stream;
        const gone = () => {
          if (this.remoteVideo !== stream) return;
          this.remoteVideo = null;
          o.onVideo?.(null);
        };
        stream.onremovetrack = gone;
        e.track.onended = gone;
        o.onVideo?.(stream);
        return;
      }
      // Chromium: so wenig Puffer wie möglich, der Jitterpuffer wächst bei Bedarf selbst.
      if ('jitterBufferTarget' in e.receiver) (e.receiver as { jitterBufferTarget: number | null }).jitterBufferTarget = 0;
      o.onTrack(e.streams[0] ?? new MediaStream([e.track]));
    };

    // Nach dem Aushandeln gibt es Encodings: Sender-Werte, die vorher nicht griffen, jetzt setzen.
    pc.onsignalingstatechange = () => {
      if (pc.signalingState !== 'stable') return;
      if (this.audioSender) setPriority(this.audioSender, 'high');
      this.setScreenBitrate(this.screenReceivers);
    };

    pc.oniceconnectionstatechange = () => {
      const s = pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') {
        this.iceFailures = 0;
        this.clearRestartTimer();
      } else if (s === 'failed') {
        this.onIceFailure();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState !== 'failed') o.onState(pc.connectionState);
    };
  }

  get peerId(): string {
    return this.o.peerId;
  }

  get state(): RTCPeerConnectionState {
    return this.pc.connectionState;
  }

  setLocalMuted(m: boolean): void {
    this.localMuted = m;
    this.sendState();
  }

  setLocalAfk(a: boolean): void {
    this.localAfk = a;
    this.sendState();
  }

  setScreen(track: MediaStreamTrack | null, stream: MediaStream | null, mode: ScreenMode, receivers: number): void {
    if (track && stream) {
      this.screenMode = mode;
      if (this.screenTx) {
        void this.screenTx.sender.replaceTrack(track).catch((err) => console.warn('[plaudr] Bildschirmspur tauschen', err));
      } else {
        this.screenTx = this.pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
        try {
          const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs;
          if (codecs?.length) this.screenTx.setCodecPreferences(orderCodecs(codecs, isFirefox()));
        } catch (err) {
          console.warn('[plaudr] Codec-Reihenfolge abgelehnt', err);
        }
      }
      this.setScreenBitrate(receivers);
    } else if (this.screenTx) {
      this.screenTx.stop();
      this.screenTx = null;
    }
    this.sendState();
  }

  setScreenBitrate(receivers: number): void {
    this.screenReceivers = receivers;
    const sender = this.screenTx?.sender;
    if (!sender) return;
    const warn = (err: unknown) => console.warn('[plaudr] Sender-Werte abgelehnt', err);
    try {
      const p = applySenderParams(sender.getParameters(), this.screenMode, receivers);
      // Kennt der Browser degradationPreference nicht, sollen Bitrate und Bildrate trotzdem gelten.
      void sender.setParameters(p).catch(() => {
        const rest = { ...p } as RTCRtpSendParameters & { degradationPreference?: unknown };
        delete rest.degradationPreference;
        return sender.setParameters(rest).catch(warn);
      });
    } catch (err) {
      warn(err);
    }
  }

  sendMsg(m: MsgBody): boolean {
    if (this.ctl.readyState !== 'open') return false;
    try {
      this.ctl.send(encodeCtl({ type: 'msg', ...m }));
      return true;
    } catch (err) {
      console.warn('[plaudr] Kontrollkanal sendet nicht', err);
      return false;
    }
  }

  sendFileCtl(m: FileCtl): boolean {
    if (this.ctl.readyState !== 'open') return false;
    try {
      this.ctl.send(encodeCtl(m));
      return true;
    } catch (err) {
      console.warn('[plaudr] Kontrollkanal sendet nicht', err);
      return false;
    }
  }

  openFileChannel(id: string): RTCDataChannel {
    const ch = this.pc.createDataChannel(`file:${id}`, { ordered: true, priority: 'very-low' } as RTCDataChannelInit);
    ch.binaryType = 'arraybuffer';
    return ch;
  }

  private sendState(): void {
    if (this.ctl.readyState !== 'open') return;
    try {
      this.ctl.send(encodeCtl({ type: 'state', muted: this.localMuted, afk: this.localAfk, screen: this.screenTx !== null }));
    } catch (err) {
      console.warn('[plaudr] Kontrollkanal sendet nicht', err);
    }
  }

  /** Verarbeitet Signaling-Nachrichten strikt nacheinander, damit ICE nie vor der Remote-Description landet. */
  handle(p: Payload): Promise<void> {
    this.queue = this.queue.then(() => this.process(p)).catch((err) => console.warn('[plaudr] Signaling-Fehler', err));
    return this.queue;
  }

  getStats(): Promise<RTCStatsReport> {
    return this.pc.getStats();
  }

  audioLevel(): number {
    const receiver = this.pc.getReceivers().find((r) => r.track.kind === 'audio');
    const src = receiver?.getSynchronizationSources()[0];
    if (!src || performance.now() - src.timestamp > LEVEL_STALE_MS) return 0;
    return src.audioLevel ?? 0;
  }

  remoteSdp(): string | null {
    return this.pc.remoteDescription?.sdp ?? null;
  }

  senderTrackId(): string | null {
    return this.pc.getSenders().find((s) => s.track?.kind === 'audio')?.track?.id ?? null;
  }

  close(): void {
    this.clearRestartTimer();
    this.batcher.dispose();
    this.pc.close();
  }

  private onIceFailure(): void {
    this.clearRestartTimer();
    if (++this.iceFailures >= MAX_ICE_RESTARTS) {
      this.o.onState('failed');
      return;
    }
    this.pc.restartIce();
    this.restartTimer = setTimeout(() => {
      const s = this.pc.iceConnectionState;
      if (s !== 'connected' && s !== 'completed') this.onIceFailure();
    }, ICE_RESTART_TIMEOUT_MS);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  private async process(p: Payload): Promise<void> {
    const pc = this.pc;
    if (p.kind === 'offer' || p.kind === 'answer') {
      const { sdp } = p.body as Bodies['offer'];
      const collision = p.kind === 'offer' && (this.makingOffer || pc.signalingState !== 'stable');
      this.ignoreOffer = !this.o.polite && collision;
      if (this.ignoreOffer) return;
      await pc.setRemoteDescription({ type: p.kind, sdp });
      if (p.kind === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription({ type: 'answer', sdp: tuneOpus(answer.sdp ?? '') });
        this.o.send('answer', { sdp: pc.localDescription!.sdp });
      }
    } else if (p.kind === 'ice') {
      for (const c of (p.body as Bodies['ice']).c) {
        try {
          await pc.addIceCandidate(c);
        } catch (err) {
          // Ein kaputter Kandidat darf den Rest des Bündels nicht verwerfen.
          if (!this.ignoreOffer) console.warn('[plaudr] ICE-Kandidat abgelehnt', err);
        }
      }
    }
  }
}
