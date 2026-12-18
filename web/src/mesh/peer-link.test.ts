import { describe, afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PeerLink } from './peer-link';

class FakePC {
  static last: FakePC;
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  signalingState: RTCSignalingState = 'stable';
  restarts = 0;
  closed = false;
  onicecandidate: unknown = null;
  onnegotiationneeded: unknown = null;
  ontrack: unknown = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  localDescription: RTCSessionDescriptionInit | null = null;
  slds: RTCSessionDescriptionInit[] = [];
  /** Wird in createOffer ausgeführt, bevor das Angebot zurückkommt (zum Simulieren von Glare). */
  duringCreateOffer: () => void = () => {};
  added: string[] = [];
  constructor() { FakePC.last = this; }
  async addIceCandidate(c: RTCIceCandidateInit) {
    if (c.candidate === 'kaputt') throw new Error('kaputter Kandidat');
    this.added.push(c.candidate!);
  }
  async createOffer() {
    this.duringCreateOffer();
    return { type: 'offer' as const, sdp: OPUS_SDP };
  }
  async createAnswer() { return { type: 'answer' as const, sdp: OPUS_SDP }; }
  async setLocalDescription(d: RTCSessionDescriptionInit) {
    this.slds.push(d);
    this.localDescription = d;
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) {
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  channel: { readyState: string; sent: string[]; send(d: string): void; onopen?: () => void; onmessage?: (e: { data: unknown }) => void } = {
    readyState: 'connecting', sent: [], send(d: string) { this.sent.push(d); },
  };
  ondatachannel: ((e: { channel: unknown }) => void) | null = null;
  created: { label: string; opts?: RTCDataChannelInit; ch: { binaryType: string; closed: boolean; close(): void } }[] = [];
  createDataChannel(label?: string, opts?: RTCDataChannelInit) {
    if (label === 'ctl' || label === undefined) return this.channel;
    const ch = { binaryType: 'blob', closed: false, close() { this.closed = true; }, priority: undefined as unknown };
    this.created.push({ label, opts, ch });
    return ch;
  }
  transceivers: FakeTx[] = [];
  addTransceiver(what: unknown, init?: RTCRtpTransceiverInit) {
    const tx = new FakeTx(what, init);
    this.transceivers.push(tx);
    return tx;
  }
  audioSender = new FakeSender();
  addTrack() { return this.audioSender; }
  restartIce() { this.restarts++; }
  close() { this.closed = true; }
  setIce(s: RTCIceConnectionState) {
    this.iceConnectionState = s;
    this.oniceconnectionstatechange?.();
  }
}

class FakeSender {
  params: RTCRtpSendParameters = { encodings: [{}] } as unknown as RTCRtpSendParameters;
  set: RTCRtpSendParameters[] = [];
  rejectDegradation = false;
  replaced: unknown[] = [];
  getParameters() { return structuredClone(this.params); }
  async setParameters(p: RTCRtpSendParameters) {
    if (this.rejectDegradation && 'degradationPreference' in p) throw new DOMException('nein', 'InvalidModificationError');
    this.set.push(p);
    this.params = p;
  }
  async replaceTrack(t: unknown) { this.replaced.push(t); }
}

class FakeTx {
  sender = new FakeSender();
  stopped = false;
  codecs: RTCRtpCodec[] | null = null;
  constructor(readonly what: unknown, readonly init?: RTCRtpTransceiverInit) {}
  setCodecPreferences(c: RTCRtpCodec[]) { this.codecs = c; }
  stop() { this.stopped = true; }
}

const OPUS_SDP = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n';

let states: RTCPeerConnectionState[];
let sent: { kind: string; body: any }[];
let link: PeerLink;
let pc: FakePC;
let remoteStates: number;
let files: unknown[];
let fileChannels: [string, unknown][];
let msgs: { id: string; text: string; priv: boolean }[];

let videos: (MediaStream | null)[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', FakePC);
  vi.stubGlobal('RTCRtpReceiver', { getCapabilities: () => ({ codecs: [{ mimeType: 'video/VP8', clockRate: 90000 }, { mimeType: 'video/AV1', clockRate: 90000 }], headerExtensions: [] }) });
  videos = [];
  states = [];
  remoteStates = 0;
  msgs = [];
  files = [];
  fileChannels = [];
  sent = [];
  link = new PeerLink({
    peerId: 'B', polite: false, iceServers: [], localStream: null,
    send: (kind, body) => sent.push({ kind, body }), onTrack: () => {}, onState: (s) => states.push(s),
    onRemoteState: () => remoteStates++,
    onMsg: (m) => msgs.push(m),
    onFile: (m) => files.push(m),
    onFileChannel: (id, ch) => fileChannels.push([id, ch]),
    onVideo: (v) => videos.push(v),
  });
  pc = FakePC.last;
});
afterEach(() => {
  link.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('ICE failed startet ICE neu', () => {
  pc.setIce('failed');
  expect(pc.restarts).toBe(1);
  expect(states).not.toContain('failed');
});

test('ein unbeantworteter Neustart zählt nach 10 s als weiterer Fehlschlag, nach dem dritten ist der Link failed', () => {
  pc.setIce('failed');
  pc.setIce('checking');
  vi.advanceTimersByTime(10_000);
  expect(pc.restarts).toBe(2);
  vi.advanceTimersByTime(10_000);
  expect(states).toEqual(['failed']);
  expect(pc.restarts).toBe(2);
});

test('Verbindung innerhalb der Frist setzt den Zähler zurück', () => {
  pc.setIce('failed');
  vi.advanceTimersByTime(5_000);
  pc.setIce('connected');
  vi.advanceTimersByTime(60_000);
  expect(pc.restarts).toBe(1);
  expect(states).toEqual([]);
});

test('close stoppt die Überwachung', () => {
  pc.setIce('failed');
  link.close();
  vi.advanceTimersByTime(60_000);
  expect(pc.restarts).toBe(1);
  expect(states).toEqual([]);
});

const negotiate = () => (pc.onnegotiationneeded as () => Promise<void>)();
const payload = (kind: 'offer' | 'answer', sdp: string) =>
  ({ kind, from: 'B', to: 'A', cid: 'c', ts: 0, nonce: 'n', body: { sdp } }) as const;

test('gesendetes Angebot ist für Opus abgestimmt', async () => {
  await negotiate();
  expect(sent.map((m) => m.kind)).toEqual(['offer']);
  expect(sent[0].body.sdp).toContain('usedtx=1');
  expect(sent[0].body.sdp).toContain('maxaveragebitrate=32000');
  expect(pc.slds[0]).toEqual({ type: 'offer', sdp: sent[0].body.sdp });
});

test('gesendete Antwort ist für Opus abgestimmt', async () => {
  await link.handle(payload('offer', OPUS_SDP));
  expect(sent.map((m) => m.kind)).toEqual(['answer']);
  expect(sent[0].body.sdp).toContain('usedtx=1');
  expect(pc.slds[0].type).toBe('answer');
});

test('wird der Zustand während createOffer instabil, geht kein Angebot raus', async () => {
  pc.duringCreateOffer = () => (pc.signalingState = 'have-remote-offer');
  await negotiate();
  expect(sent).toEqual([]);
  expect(pc.slds).toEqual([]);
});

test('ontrack setzt den Jitterpuffer-Zielwert auf 0', () => {
  const receiver = { jitterBufferTarget: 200 as number | null };
  (pc.ontrack as (e: unknown) => void)({ receiver, streams: [{}], track: { kind: 'audio' } });
  expect(receiver.jitterBufferTarget).toBe(0);
});

test('ein kaputter Kandidat im Bündel verwirft die anderen nicht', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await link.handle({ kind: 'ice', from: 'B', to: 'A', cid: 'c', ts: 0, nonce: 'n', body: { c: [{ candidate: 'eins' }, { candidate: 'kaputt' }, { candidate: 'drei' }] } });
  expect(pc.added).toEqual(['eins', 'drei']);
});

describe('Bildschirm', () => {
  const open = () => { pc.channel.readyState = 'open'; pc.channel.onopen!(); };
  const track = { kind: 'video' } as MediaStreamTrack;
  const stream = { id: 's' } as MediaStream;
  const screenTx = () => pc.transceivers.filter((t) => t.what !== 'audio');

  test('setScreen legt genau einen Sende-Transceiver an, mit Codec-Reihenfolge und Sender-Werten', () => {
    open();
    link.setScreen(track, stream, 'text', 2);
    expect(screenTx()).toHaveLength(1);
    const tx = screenTx()[0];
    expect(tx.what).toBe(track);
    expect(tx.init).toMatchObject({ direction: 'sendonly', streams: [stream] });
    expect(tx.codecs!.map((c) => c.mimeType)).toEqual(['video/AV1', 'video/VP8']);
    expect(tx.sender.set.at(-1)!.encodings[0]).toMatchObject({ maxBitrate: 2_500_000, maxFramerate: 15, priority: 'low' });
    expect(JSON.parse(pc.channel.sent.at(-1)!)).toEqual({ type: 'state', muted: false, afk: false, screen: true });
    // Ein zweites setScreen (etwa ein anderer Modus) legt keinen weiteren Transceiver an.
    link.setScreen(track, stream, 'motion', 2);
    expect(screenTx()).toHaveLength(1);
    expect(tx.sender.set.at(-1)!.encodings[0]).toMatchObject({ maxBitrate: 4_000_000, maxFramerate: 60 });
  });

  test('setScreenBitrate verteilt neu, setScreen(null) stoppt den Transceiver und meldet das Ende', () => {
    open();
    link.setScreen(track, stream, 'text', 1);
    const tx = screenTx()[0];
    link.setScreenBitrate(3);
    expect(tx.sender.set.at(-1)!.encodings[0].maxBitrate).toBe(2_000_000);
    link.setScreen(null, null, 'text', 0);
    expect(tx.stopped).toBe(true);
    expect(JSON.parse(pc.channel.sent.at(-1)!)).toEqual({ type: 'state', muted: false, afk: false });
  });

  test('empfangene Videospur geht an onVideo, nicht an onTrack; entfernt meldet sie null', () => {
    const tracks: unknown[] = [];
    (link as unknown as { o: { onTrack: (s: unknown) => void } }).o.onTrack = (s) => tracks.push(s);
    const s = { onremovetrack: null as null | (() => void) } as unknown as MediaStream;
    const receiver = { jitterBufferTarget: 200 as number | null };
    const t = { kind: 'video', onended: null as null | (() => void) };
    (pc.ontrack as (e: unknown) => void)({ receiver, streams: [s], track: t });
    expect(videos).toEqual([s]);
    expect(tracks).toEqual([]);
    expect(receiver.jitterBufferTarget).toBe(200);
    s.onremovetrack!({} as MediaStreamTrackEvent);
    expect(videos).toEqual([s, null]);
  });

  test('Sender-Werte vor dem Aushandeln ohne Encodings: nach dem Aushandeln (stable) nachgeholt', () => {
    link.setScreen(track, stream, 'text', 2);
    const tx = screenTx()[0];
    tx.sender.params = { encodings: [] } as unknown as RTCRtpSendParameters;
    tx.sender.set = [];
    link.setScreenBitrate(2);
    expect(tx.sender.set.every((p) => p.encodings.length === 0)).toBe(true);
    tx.sender.params = { encodings: [{}] } as unknown as RTCRtpSendParameters;
    pc.signalingState = 'stable';
    (pc as unknown as { onsignalingstatechange: () => void }).onsignalingstatechange();
    expect(tx.sender.set.at(-1)!.encodings[0]).toMatchObject({ maxBitrate: 2_500_000, maxFramerate: 15 });
  });

  test('lehnt der Browser degradationPreference ab, gelten Bitrate und Bildrate trotzdem', async () => {
    link.setScreen(track, stream, 'motion', 1);
    const tx = screenTx()[0];
    tx.sender.rejectDegradation = true;
    tx.sender.set = [];
    link.setScreenBitrate(1);
    await vi.waitFor(() => expect(tx.sender.set.at(-1)?.encodings[0]).toMatchObject({ maxBitrate: 4_000_000, maxFramerate: 60 }));
  });

  test('ein altes Bildende nach einem neuen Bild löscht das neue nicht', () => {
    const mk = () => ({ onremovetrack: null as null | (() => void) }) as unknown as MediaStream;
    const [s1, s2] = [mk(), mk()];
    const ev = (s: MediaStream) => ({ receiver: {}, streams: [s], track: { kind: 'video' } });
    (pc.ontrack as (e: unknown) => void)(ev(s1));
    (pc.ontrack as (e: unknown) => void)(ev(s2));
    s1.onremovetrack!({} as MediaStreamTrackEvent);
    expect(videos).toEqual([s1, s2]);
    s2.onremovetrack!({} as MediaStreamTrackEvent);
    expect(videos).toEqual([s1, s2, null]);
  });

  test('empfangener state mit screen setzt remoteScreen und meldet die Änderung', () => {
    pc.channel.onmessage!({ data: '{"type":"state","muted":false,"screen":true}' });
    expect(link.remoteScreen).toBe(true);
    expect(remoteStates).toBe(1);
  });

  test('der Ton-Sender hat Vorrang', () => {
    vi.stubGlobal('RTCPeerConnection', FakePC);
    const audio = { kind: 'audio' } as MediaStreamTrack;
    const l = new PeerLink({
      peerId: 'C', polite: false, iceServers: [], localStream: { getAudioTracks: () => [audio] } as unknown as MediaStream,
      send: () => {}, onTrack: () => {}, onState: () => {}, onRemoteState: () => {},
    });
    expect(FakePC.last.audioSender.set.at(-1)!.encodings[0]).toMatchObject({ priority: 'high', networkPriority: 'high' });
    l.close();
  });
});

describe('Kontrollkanal', () => {
  const open = () => { pc.channel.readyState = 'open'; pc.channel.onopen!(); };
  test('Stumm-Status vor open wird nur gemerkt und beim Öffnen gesendet', () => {
    link.setLocalMuted(true);
    expect(pc.channel.sent).toEqual([]);
    open();
    expect(pc.channel.sent).toEqual(['{"type":"state","muted":true,"afk":false}']);
  });
  test('jede Änderung nach open wird gesendet', () => {
    open();
    link.setLocalMuted(true);
    link.setLocalMuted(false);
    expect(pc.channel.sent.map((s) => JSON.parse(s).muted)).toEqual([false, true, false]);
  });
  test('empfangener state setzt remoteMuted und meldet die Änderung, Unbekanntes nicht', () => {
    pc.channel.onmessage!({ data: '{"type":"state","muted":true}' });
    expect(link.remoteMuted).toBe(true);
    expect(remoteStates).toBe(1);
    pc.channel.onmessage!({ data: 'müll' });
    pc.channel.onmessage!({ data: new ArrayBuffer(4) });
    expect(link.remoteMuted).toBe(true);
    expect(remoteStates).toBe(1);
  });
  test('abwesend: wird gesendet und empfangen, ein Wechsel nur von afk meldet die Änderung', () => {
    open();
    link.setLocalAfk(true);
    expect(JSON.parse(pc.channel.sent.at(-1)!)).toEqual({ type: 'state', muted: false, afk: true });
    pc.channel.onmessage!({ data: '{"type":"state","muted":true}' });
    expect(remoteStates).toBe(1);
    pc.channel.onmessage!({ data: '{"type":"state","muted":true,"afk":true}' });
    expect(link.remoteAfk).toBe(true);
    expect(remoteStates).toBe(2);
  });
  test('Kurznachricht: senden nur bei offenem Kanal, empfangen meldet sie, state bleibt unberührt', () => {
    expect(link.sendMsg({ id: 'm1', text: 'hallo', priv: false })).toBe(false);
    expect(pc.channel.sent).toEqual([]);
    open();
    expect(link.sendMsg({ id: 'm1', text: 'hallo', priv: true })).toBe(true);
    expect(JSON.parse(pc.channel.sent.at(-1)!)).toEqual({ type: 'msg', id: 'm1', text: 'hallo', priv: true });
    pc.channel.onmessage!({ data: '{"type":"msg","id":"m2","text":"servus"}' });
    expect(msgs).toEqual([{ id: 'm2', text: 'servus', priv: false }]);
    expect(remoteStates).toBe(0);
  });
  test('file-offer über ctl geht an onFile, nicht an onMsg', () => {
    open();
    pc.channel.onmessage!({ data: '{"type":"file-offer","id":"f1","name":"a.png","size":5,"mime":"image/png","priv":false}' });
    pc.channel.onmessage!({ data: '{"type":"file-accept","id":"f1"}' });
    pc.channel.onmessage!({ data: '{"type":"file-pause","id":"f1"}' });
    pc.channel.onmessage!({ data: '{"type":"file-resume","id":"f1"}' });
    expect(files).toEqual([
      { type: 'file-offer', id: 'f1', name: 'a.png', size: 5, mime: 'image/png', priv: false },
      { type: 'file-accept', id: 'f1' },
      { type: 'file-pause', id: 'f1' },
      { type: 'file-resume', id: 'f1' },
    ]);
    expect(msgs).toEqual([]);
    expect(remoteStates).toBe(0);
  });
  test('eingehender Kanal file:<id> geht an onFileChannel mit id, andere Labels werden geschlossen', () => {
    const mk = (label: string) => ({ label, closed: false, close() { this.closed = true; } });
    const a = mk('file:f1'), b = mk('fremd');
    pc.ondatachannel!({ channel: a });
    pc.ondatachannel!({ channel: b });
    expect(fileChannels).toEqual([['f1', a]]);
    expect(a.closed).toBe(false);
    expect(b.closed).toBe(true);
  });
  test('openFileChannel legt file:<id> geordnet und mit binaryType arraybuffer an', () => {
    const ch = link.openFileChannel('f9');
    expect(pc.created).toHaveLength(1);
    expect(pc.created[0].label).toBe('file:f9');
    expect(pc.created[0].opts).toMatchObject({ ordered: true, priority: 'very-low' });
    expect(ch.binaryType).toBe('arraybuffer');
  });
  test('sendFileCtl: false bei geschlossenem Kanal', () => {
    expect(link.sendFileCtl({ type: 'file-accept', id: 'f1' })).toBe(false);
    expect(pc.channel.sent).toEqual([]);
    open();
    expect(link.sendFileCtl({ type: 'file-cancel', id: 'f1' })).toBe(true);
    expect(JSON.parse(pc.channel.sent.at(-1)!)).toEqual({ type: 'file-cancel', id: 'f1' });
  });
  test('wiederholter gleicher state meldet nichts', () => {
    pc.channel.onmessage!({ data: '{"type":"state","muted":false}' });
    expect(remoteStates).toBe(0);
    pc.channel.onmessage!({ data: '{"type":"state","muted":true}' });
    pc.channel.onmessage!({ data: '{"type":"state","muted":true}' });
    expect(remoteStates).toBe(1);
  });
});
