import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Mesh, type PeerView, type SignalingLike } from './mesh';
import type { PeerLinkLike, PeerLinkOptions } from './peer-link';
import type { Bodies, Kind, Payload } from '../signaling/types';
import type { FileCtl } from './ctl';

class FakeSignaling implements SignalingLike {
  sent: { kind: Kind; to: string; body: unknown }[] = [];
  closed = false;
  ready: ((cid: string) => void)[] = [];
  msg: ((p: Payload) => void)[] = [];
  leave: ((cid: string) => void)[] = [];
  send<K extends Kind>(kind: K, to: string, body: Bodies[K]) {
    this.sent.push({ kind, to, body });
  }
  onReady(cb: (cid: string) => void) { this.ready.push(cb); }
  onMessage(cb: (p: Payload) => void) { this.msg.push(cb); }
  onLeave(cb: (cid: string) => void) { this.leave.push(cb); }
  async close() { this.closed = true; }
  emitMsg(p: Partial<Payload> & Pick<Payload, 'kind' | 'from'>) {
    const full = { to: '*', cid: 'c-' + p.from, ts: 0, nonce: '', body: {}, ...p } as Payload;
    for (const cb of this.msg) cb(full);
  }
}

class FakeLink implements PeerLinkLike {
  cid = '';
  name = '';
  state: RTCPeerConnectionState = 'new';
  handled: Payload[] = [];
  closed = false;
  remoteMuted = false;
  remoteAfk = false;
  localMuted: boolean[] = [];
  localAfk: boolean[] = [];
  outbox: { id: string; text: string; priv: boolean }[] = [];
  open = true;
  remoteScreen = false;
  screen: [MediaStreamTrack | null, MediaStream | null, string, number][] = [];
  bitrates: number[] = [];
  setScreen(t: MediaStreamTrack | null, s: MediaStream | null, mode: string, receivers: number) { this.screen.push([t, s, mode, receivers]); }
  setScreenBitrate(r: number) { this.bitrates.push(r); }
  constructor(readonly opts: PeerLinkOptions) {}
  get peerId() { return this.opts.peerId; }
  async handle(p: Payload) { this.handled.push(p); }
  async getStats() { return new Map() as unknown as RTCStatsReport; }
  audioLevel() { return 0; }
  senderTrackId() { return null; }
  remoteSdp() { return null; }
  setLocalMuted(m: boolean) { this.localMuted.push(m); }
  setLocalAfk(a: boolean) { this.localAfk.push(a); }
  sendMsg(m: { id: string; text: string; priv: boolean }) { if (this.open) this.outbox.push(m); return this.open; }
  fileCtl: FileCtl[] = [];
  fileChannels: [string, unknown][] = [];
  sendFileCtl(m: FileCtl) { if (this.open) this.fileCtl.push(m); return this.open; }
  openFileChannel(id: string) { const ch = { id } as unknown as RTCDataChannel; this.fileChannels.push([id, ch]); return ch; }
  close() { this.closed = true; }
}

let sig: FakeSignaling;
let links: FakeLink[];
let gone: string[];
let mesh: Mesh;
let hellos: [string, string][];
let changes: PeerView[][];
let received: [string, string, boolean][];
let fileMsgs: [string, FileCtl][];
let fileChs: [string, string, RTCDataChannel][];
let videos: [string, MediaStream | null][];

const hello = (from: string, cid = 'c-' + from, name = from, sid = 'S-' + from, caps: string[] = []) =>
  sig.emitMsg({ kind: 'hello', from, cid, body: { pub: 'PUB-' + from, sid, name, caps } });
const linksFor = (id: string) => links.filter((l) => l.peerId === id);
const live = (id: string) => linksFor(id).filter((l) => !l.closed);

beforeEach(() => {
  sig = new FakeSignaling();
  links = [];
  gone = [];
  hellos = [];
  changes = [];
  received = [];
  videos = [];
  fileMsgs = [];
  fileChs = [];
  mesh = new Mesh({
    signaling: sig, selfId: 'M', selfPub: 'PUB-M', sid: 'S-M', name: 'Mira', localStream: null, iceServers: [],
    createLink: (o) => { const l = new FakeLink(o); links.push(l); return l; },
    onTrack: () => {}, onPeerGone: (id) => gone.push(id), onChange: (p) => changes.push(p),
    onHello: (id, n) => hellos.push([id, n]),
    onMsg: (id, m) => received.push([id, m.text, m.priv]),
    onVideo: (id, v) => videos.push([id, v]),
    onFile: (id, m) => fileMsgs.push([id, m]),
    onFileChannel: (id, fid, ch) => fileChs.push([id, fid, ch]),
  });
  mesh.start();
});

test('ready schickt hello an alle', () => {
  sig.ready.forEach((cb) => cb('c-self'));
  expect(sig.sent).toEqual([{ kind: 'hello', to: '*', body: { pub: 'PUB-M', sid: 'S-M', name: 'Mira', caps: ['screen', 'file'] } }]);
});

describe('hello', () => {
  test('legt für einen unbekannten Peer einen Link an, polite = kleinere peerId', () => {
    hello('Z');
    hello('A');
    expect(linksFor('Z')[0].opts.polite).toBe(true); // 'M' < 'Z'
    expect(linksFor('A')[0].opts.polite).toBe(false);
    expect(mesh.peers().map((p) => [p.peerId, p.name]).sort()).toEqual([['A', 'A'], ['Z', 'Z']]);
  });
  test('erneutes hello nach Reconnect legt keinen zweiten Link an und aktualisiert cid', () => {
    hello('B', 'c-old');
    hello('B', 'c-new', 'Bea');
    expect(linksFor('B')).toHaveLength(1);
    expect(linksFor('B')[0].cid).toBe('c-new');
    expect(linksFor('B')[0].name).toBe('Bea');
  });
  test('beantwortet hello eines Unbekannten direkt mit eigenem Namen, ein bekanntes nicht', () => {
    hello('B');
    hello('B', 'c-new');
    expect(sig.sent).toEqual([{ kind: 'hello', to: 'B', body: { pub: 'PUB-M', sid: 'S-M', name: 'Mira', caps: ['screen', 'file'] } }]);
  });
  test('an mich gerichtetes hello eines Unbekannten legt keinen Link an, liefert aber den Namen fürs offer', () => {
    sig.emitMsg({ kind: 'hello', from: 'C', to: 'M', body: { pub: 'PUB-C', sid: 'S', name: 'Cem', caps: [] } });
    expect(links).toHaveLength(0);
    expect(sig.sent).toEqual([]);
    sig.emitMsg({ kind: 'offer', from: 'C', body: { sdp: 'x' } });
    expect(mesh.peers()).toEqual([{ peerId: 'C', name: 'Cem', pub: 'PUB-C', state: 'new', muted: false, afk: false, screen: false, screenCapable: false, fileCapable: false }]);
  });
  test('ein Peer aus einem offer bekommt seinen Namen aus dem späteren hello', () => {
    sig.emitMsg({ kind: 'offer', from: 'C', body: { sdp: 'x' } });
    hello('C', 'c-C', 'Cem');
    expect(mesh.peers()).toEqual([{ peerId: 'C', name: 'Cem', pub: 'PUB-C', state: 'new', muted: false, afk: false, screen: false, screenCapable: false, fileCapable: false }]);
  });
  test('eigene Nachrichten werden ignoriert', () => {
    hello('M');
    expect(links).toHaveLength(0);
  });
});

describe('Abbau', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const leave = (cid: string) => sig.leave.forEach((cb) => cb(cid));

  test('member_leave schließt erst nach 5 s Gnadenfrist', () => {
    hello('B', 'c-b');
    leave('c-b');
    vi.advanceTimersByTime(4999);
    expect(live('B')).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(live('B')).toHaveLength(0);
    expect(gone).toEqual(['B']);
    expect(mesh.peers()).toEqual([]);
  });
  test('Reconnect innerhalb der Frist (leave alt, dann hello neu) behält den Link', () => {
    hello('B', 'c-old');
    leave('c-old');
    vi.advanceTimersByTime(600);
    hello('B', 'c-new');
    vi.advanceTimersByTime(10_000);
    expect(linksFor('B')).toHaveLength(1);
    expect(live('B')).toHaveLength(1);
    expect(gone).toEqual([]);
  });
  test('leave einer fremden cid lässt den Link in Ruhe', () => {
    hello('B', 'c-new');
    leave('c-old');
    vi.advanceTimersByTime(10_000);
    expect(live('B')).toHaveLength(1);
  });
  test('bye während der Frist schließt sofort', () => {
    hello('B', 'c-b');
    leave('c-b');
    sig.emitMsg({ kind: 'bye', from: 'B', cid: 'c-b' });
    expect(live('B')).toHaveLength(0);
    vi.advanceTimersByTime(10_000);
    expect(gone).toEqual(['B']);
  });
  test('bye schließt den Link', () => {
    hello('B');
    sig.emitMsg({ kind: 'bye', from: 'B' });
    expect(live('B')).toHaveLength(0);
    expect(gone).toEqual(['B']);
  });
});

describe('Verhandlung', () => {
  test('offer von Unbekanntem legt Link an und reicht es weiter', () => {
    sig.emitMsg({ kind: 'offer', from: 'C', body: { sdp: 'x' } });
    expect(linksFor('C')).toHaveLength(1);
    expect(linksFor('C')[0].handled.map((p) => p.kind)).toEqual(['offer']);
    expect(linksFor('C')[0].cid).toBe('c-C');
  });
  test('ice und answer von Unbekanntem werden ignoriert', () => {
    sig.emitMsg({ kind: 'ice', from: 'D', body: { c: [] } });
    sig.emitMsg({ kind: 'answer', from: 'D', body: { sdp: 'x' } });
    expect(links).toHaveLength(0);
  });
  test.each([
    ['hello', 'offer'],
    ['offer', 'hello'],
  ])('%s und %s vom selben Peer ergeben genau einen Link', (a, b) => {
    for (const k of [a, b]) {
      if (k === 'hello') hello('B');
      else sig.emitMsg({ kind: 'offer', from: 'B', body: { sdp: 'x' } });
    }
    expect(linksFor('B')).toHaveLength(1);
  });
  test('send des Links adressiert den Peer', () => {
    hello('B');
    linksFor('B')[0].opts.send('ice', { c: [] });
    expect(sig.sent).toContainEqual({ kind: 'ice', to: 'B', body: { c: [] } });
  });
});

describe('Fehlschlag', () => {
  test('nicht-polite Seite baut den Link neu auf', () => {
    hello('A', 'c-a', 'Anna'); // 'M' > 'A' → nicht polite
    linksFor('A')[0].opts.onState('failed');
    expect(linksFor('A')).toHaveLength(2);
    expect(linksFor('A')[0].closed).toBe(true);
    expect(live('A')[0]).toMatchObject({ cid: 'c-a', name: 'Anna' });
  });
  test('polite Seite schließt nur und wartet auf das neue Angebot', () => {
    hello('Z');
    linksFor('Z')[0].opts.onState('failed');
    expect(linksFor('Z')).toHaveLength(1);
    expect(live('Z')).toHaveLength(0);
    expect(gone).toEqual(['Z']);
  });
  test('Zustandsmeldungen eines alten Links werden ignoriert', () => {
    hello('A');
    const old = linksFor('A')[0];
    old.opts.onState('failed');
    old.opts.onState('closed');
    expect(live('A')).toHaveLength(1);
  });
});

test('leave verabschiedet sich und räumt auf', async () => {
  hello('B');
  await mesh.leave();
  expect(sig.sent).toContainEqual({ kind: 'bye', to: '*', body: {} });
  expect(linksFor('B')[0].closed).toBe(true);
  expect(sig.closed).toBe(true);
});

test('onHello meldet hello an alle und gerichtetes hello, nicht das eigene', () => {
  hello('B', 'c-B', 'Bea');
  sig.emitMsg({ kind: 'hello', from: 'C', to: 'M', body: { pub: 'PUB-C', sid: 'S', name: 'Cem', caps: [] } });
  sig.emitMsg({ kind: 'hello', from: 'M', body: { pub: 'PUB-M', sid: 'S', name: 'Mira', caps: [] } });
  expect(hellos).toEqual([['B', 'Bea'], ['C', 'Cem']]);
});

describe('neue Sitzung desselben Teilnehmers (Neuladen ohne bye)', () => {
  test('hello an alle mit neuer sid ersetzt den alten Link und antwortet direkt', () => {
    hello('B', 'c-old', 'Bea', 'S-1');
    sig.sent = [];
    hello('B', 'c-new', 'Bea', 'S-2');
    expect(linksFor('B')).toHaveLength(2);
    expect(linksFor('B')[0].closed).toBe(true);
    expect(live('B')).toHaveLength(1);
    expect(live('B')[0].cid).toBe('c-new');
    expect(sig.sent).toEqual([{ kind: 'hello', to: 'B', body: { pub: 'PUB-M', sid: 'S-M', name: 'Mira', caps: ['screen', 'file'] } }]);
  });
  test('gleiche sid mit neuer cid (Signaling-Reconnect) behält den Link', () => {
    hello('B', 'c-old', 'Bea', 'S-1');
    hello('B', 'c-new', 'Bea', 'S-1');
    expect(linksFor('B')).toHaveLength(1);
  });
  test('ein Link aus einem offer übernimmt die sid aus dem späteren hello ohne Neuaufbau', () => {
    sig.emitMsg({ kind: 'offer', from: 'C', to: 'M', body: { sdp: 'x' } });
    hello('C', 'c-C', 'Cem', 'S-1');
    expect(linksFor('C')).toHaveLength(1);
    hello('C', 'c-C2', 'Cem', 'S-2');
    expect(live('C')).toHaveLength(1);
    expect(linksFor('C')).toHaveLength(2);
  });
});

test('zweites leave sendet kein zweites bye', async () => {
  hello('B');
  await mesh.leave();
  await mesh.leave();
  expect(sig.sent.filter((m) => m.kind === 'bye')).toHaveLength(1);
});

describe('Stumm-Status', () => {
  test('setMuted erreicht bestehende und später angelegte Links', () => {
    hello('B');
    mesh.setMuted(true);
    expect(linksFor('B')[0].localMuted.at(-1)).toBe(true);
    hello('C');
    expect(linksFor('C')[0].localMuted).toEqual([true]);
  });
  test('setAfk erreicht bestehende und später angelegte Links, remoteAfk erscheint in peers()', () => {
    hello('B');
    mesh.setAfk(true);
    expect(linksFor('B')[0].localAfk.at(-1)).toBe(true);
    hello('C');
    expect(linksFor('C')[0].localAfk).toEqual([true]);
    const l = linksFor('B')[0];
    l.remoteAfk = true;
    l.opts.onRemoteState();
    expect(mesh.peers().find((p) => p.peerId === 'B')!.afk).toBe(true);
  });
  test('remoteMuted erscheint in peers() und löst onChange aus', () => {
    hello('B');
    const l = linksFor('B')[0];
    changes = [];
    l.remoteMuted = true;
    l.opts.onRemoteState();
    expect(mesh.peers()[0].muted).toBe(true);
    expect(changes).toHaveLength(1);
    expect(changes[0][0].muted).toBe(true);
  });
  test('onRemoteState eines alten Links wird ignoriert', () => {
    hello('A');
    const old = linksFor('A')[0];
    old.opts.onState('failed');
    changes = [];
    old.opts.onRemoteState();
    expect(changes).toEqual([]);
  });
});

describe('Kurznachrichten', () => {
  test('an alle: jeder offene Link bekommt sie mit derselben id, geliefert wird die Liste der Empfänger', () => {
    hello('B');
    hello('C');
    linksFor('C')[0].open = false;
    expect(mesh.sendMsg('hallo', null)).toEqual(['B']);
    const m = linksFor('B')[0].outbox[0];
    expect(m).toMatchObject({ text: 'hallo', priv: false });
    expect(m.id).toMatch(/^[A-Za-z0-9_-]{8,32}$/);
  });
  test('an eine Person: nur deren Link, als privat markiert; Unbekannte bekommt niemand', () => {
    hello('B');
    hello('C');
    expect(mesh.sendMsg('psst', 'C')).toEqual(['C']);
    expect(linksFor('B')[0].outbox).toEqual([]);
    expect(linksFor('C')[0].outbox[0]).toMatchObject({ text: 'psst', priv: true });
    expect(mesh.sendMsg('x', 'Z')).toEqual([]);
  });
  test('empfangen: mit peerId des Absenders, nur vom aktuellen Link', () => {
    hello('B');
    linksFor('B')[0].opts.onMsg!({ id: 'm', text: 'servus', priv: true });
    expect(received).toEqual([['B', 'servus', true]]);
    hello('B', 'c-B2', 'B', 'S-B2');
    linksFor('B')[0].opts.onMsg!({ id: 'm', text: 'alt', priv: false });
    expect(received).toEqual([['B', 'servus', true]]);
  });
});

describe('Dateitransfer', () => {
  test('hello mit caps file: fileCapable true, ohne: false', () => {
    hello('A', 'c-A', 'A', 'S-A', ['file']);
    hello('B');
    expect(mesh.peers().find((p) => p.peerId === 'A')!.fileCapable).toBe(true);
    expect(mesh.peers().find((p) => p.peerId === 'B')!.fileCapable).toBe(false);
  });
  test('sendFileCtl und openFileChannel gehen an den Link des Peers; unbekannter Peer: false bzw. null', () => {
    hello('B');
    const m: FileCtl = { type: 'file-accept', id: 'f1' };
    expect(mesh.sendFileCtl('B', m)).toBe(true);
    expect(linksFor('B')[0].fileCtl).toEqual([m]);
    linksFor('B')[0].open = false;
    expect(mesh.sendFileCtl('B', m)).toBe(false);
    expect(mesh.openFileChannel('B', 'f1')).toBe(linksFor('B')[0].fileChannels[0][1]);
    expect(mesh.sendFileCtl('Z', m)).toBe(false);
    expect(mesh.openFileChannel('Z', 'f1')).toBeNull();
  });
  test('onFile und onFileChannel nur vom aktuellen Link', () => {
    hello('B');
    const m: FileCtl = { type: 'file-cancel', id: 'f1' };
    const ch = {} as RTCDataChannel;
    linksFor('B')[0].opts.onFile!(m);
    linksFor('B')[0].opts.onFileChannel!('f1', ch);
    expect(fileMsgs).toEqual([['B', m]]);
    expect(fileChs).toEqual([['B', 'f1', ch]]);
    hello('B', 'c-B2', 'B', 'S-B2');
    linksFor('B')[0].opts.onFile!(m);
    linksFor('B')[0].opts.onFileChannel!('f2', ch);
    expect(fileMsgs).toHaveLength(1);
    expect(fileChs).toHaveLength(1);
  });
});

describe('Bildschirmfreigabe', () => {
  const t = { kind: 'video' } as MediaStreamTrack;
  const st = { id: 'share' } as MediaStream;
  const capable = (id: string) => hello(id, 'c-' + id, id, 'S-' + id, ['screen']);

  test('nur Teilnehmer mit screen bekommen die Spur, Bitrate nach Zahl der Empfänger', () => {
    capable('A');
    hello('B');
    mesh.setScreen(t, st, 'text');
    expect(linksFor('A')[0].screen).toEqual([[t, st, 'text', 1]]);
    expect(linksFor('B')[0].screen).toEqual([]);
    expect(mesh.peers().find((p) => p.peerId === 'B')!.screenCapable).toBe(false);
    expect(mesh.peers().find((p) => p.peerId === 'A')!.screenCapable).toBe(true);
  });

  test('wer während der Freigabe kommt, bekommt die Spur; die anderen werden neu verteilt', () => {
    capable('A');
    mesh.setScreen(t, st, 'motion');
    capable('C');
    expect(linksFor('C')[0].screen).toEqual([[t, st, 'motion', 2]]);
    expect(linksFor('A')[0].bitrates).toEqual([2]);
  });

  test('wer geht: Bild weg gemeldet, Bitrate der übrigen neu verteilt', () => {
    capable('A');
    capable('C');
    mesh.setScreen(t, st, 'text');
    sig.emitMsg({ kind: 'bye', from: 'C' });
    expect(videos).toContainEqual(['C', null]);
    expect(linksFor('A')[0].bitrates).toEqual([1]);
  });

  test('Bild vom aktuellen Link wird weitergereicht', () => {
    capable('A');
    linksFor('A')[0].opts.onVideo!(st);
    expect(videos).toEqual([['A', st]]);
  });

  test('beenden geht an alle fähigen Links, neue bekommen danach nichts', () => {
    capable('A');
    hello('B');
    mesh.setScreen(t, st, 'text');
    mesh.setScreen(null, null, 'text');
    expect(linksFor('A')[0].screen.at(-1)).toEqual([null, null, 'text', 0]);
    expect(linksFor('B')[0].screen).toEqual([]);
    capable('C');
    expect(linksFor('C')[0].screen).toEqual([]);
  });

  test('peers() zeigt, wer teilt', () => {
    capable('A');
    linksFor('A')[0].remoteScreen = true;
    expect(mesh.peers()[0].screen).toBe(true);
  });
});
