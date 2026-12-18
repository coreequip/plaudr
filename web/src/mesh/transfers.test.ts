import { describe, expect, test, vi } from 'vitest';
import { SINK_TOO_SLOW, Transfers, type FileSink, type FlowLimits, type TransferMesh, type TransferView } from './transfers';
import type { FileCtl } from './ctl';
import { BUFFER_HIGH, BUFFER_LOW, CHUNK, END_WAIT_MS, MEMORY_MAX, OFFER_TTL_MS } from './file-transfer';

/** Fake-Uhr für setTimer/clearTimer, gemeinsam für alle Knoten. */
class Clock {
  now = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  set = ((fn: () => void, ms?: number) => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.now + (ms ?? 0), fn });
    return id;
  }) as unknown as typeof setTimeout;
  clear = ((id: number) => { this.timers.delete(id); }) as unknown as typeof clearTimeout;
  advance(ms: number) {
    this.now += ms;
    for (const [id, t] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at > this.now || !this.timers.has(id)) continue;
      this.timers.delete(id);
      t.fn();
    }
  }
}

/** Datenkanal-Attrappe; hold: Gesendetes bleibt im Puffer, bis drain() es zustellt. */
class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = 'arraybuffer';
  remote: FakeChannel | null = null;
  hold = false;
  sent: ArrayBuffer[] = [];
  closeCalls = 0;
  private pending: ArrayBuffer[] = [];
  constructor(readonly label: string) { super(); }
  send(data: ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('nicht offen');
    this.sent.push(data);
    if (this.hold) {
      this.pending.push(data);
      this.bufferedAmount += data.byteLength;
    } else {
      this.deliver(data);
    }
  }
  drain() {
    const before = this.bufferedAmount;
    for (const d of this.pending.splice(0)) this.deliver(d);
    this.bufferedAmount = 0;
    if (before > this.bufferedAmountLowThreshold) this.dispatchEvent(new Event('bufferedamountlow'));
  }
  close() {
    this.closeCalls++;
    if (this.readyState === 'closed') return;
    for (const d of this.pending.splice(0)) this.deliver(d);
    this.bufferedAmount = 0;
    this.readyState = 'closed';
    const r = this.remote;
    // Wie Chrome: Was die Gegenseite noch nicht gelesen hat, geht beim Schließen verloren.
    if (r && r.readyState === 'open') r.readyState = 'closing';
    queueMicrotask(() => {
      this.dispatchEvent(new Event('close'));
      if (r && r.readyState !== 'closed') {
        r.readyState = 'closed';
        r.dispatchEvent(new Event('close'));
      }
    });
  }
  private deliver(data: ArrayBuffer) {
    const r = this.remote;
    if (!r) return;
    queueMicrotask(() => {
      if (r.readyState !== 'open') return;
      const e = new Event('message');
      Object.assign(e, { data });
      r.dispatchEvent(e);
    });
  }
}

/** Kleines Netz aus Transfers-Instanzen, verbunden über Fake-Mesh und Fake-Kanäle. */
class Net {
  clock = new Clock();
  nodes = new Map<string, Node>();
  /** Kleinere Grenzen der Flusssteuerung für alle danach hinzugefügten Knoten. */
  flow: FlowLimits | undefined;
  add(id: string, fileCapable = true): Node {
    const n = new Node(this, id, fileCapable);
    this.nodes.set(id, n);
    return n;
  }
}

class Node {
  views: TransferView[] = [];
  ctl: { to: string; m: FileCtl }[] = [];
  channels: { to: string; ch: FakeChannel }[] = [];
  hold = false;
  /** Nächste Aufrufe von openFileChannel scheitern: null liefern oder werfen. */
  openFail: ('null' | 'throw')[] = [];
  t: Transfers;
  constructor(readonly net: Net, readonly id: string, public fileCapable: boolean) {
    const mesh: TransferMesh = {
      peers: () => [...net.nodes.values()].filter((n) => n !== this).map((n) => ({ peerId: n.id, fileCapable: n.fileCapable })),
      sendFileCtl: (peerId, m) => {
        this.ctl.push({ to: peerId, m });
        const peer = net.nodes.get(peerId);
        // Peers außerhalb des Netzes nehmen nur entgegen (für Tests mit Kanal von Hand).
        if (!peer) return true;
        queueMicrotask(() => peer.t.onFileCtl(this.id, structuredClone(m)));
        return true;
      },
      openFileChannel: (peerId, id) => {
        const fail = this.openFail.shift();
        if (fail === 'null') return null;
        if (fail === 'throw') throw new DOMException('pc zu', 'InvalidStateError');
        const peer = net.nodes.get(peerId);
        if (!peer) return null;
        const local = new FakeChannel(`file:${id}`);
        const remote = new FakeChannel(`file:${id}`);
        local.remote = remote;
        remote.remote = local;
        local.hold = this.hold;
        this.channels.push({ to: peerId, ch: local });
        queueMicrotask(() => {
          local.readyState = 'open';
          remote.readyState = 'open';
          peer.t.onFileChannel(this.id, id, remote as unknown as RTCDataChannel);
          local.dispatchEvent(new Event('open'));
        });
        return local as unknown as RTCDataChannel;
      },
    };
    this.t = new Transfers({ mesh, onChange: (v) => this.views.push(v), setTimer: net.clock.set, clearTimer: net.clock.clear, flow: net.flow });
  }
  /** Letzter gemeldeter Stand einer Übertragung. */
  last(id: string): TransferView | undefined {
    return this.views.filter((v) => v.id === id).at(-1);
  }
  states(id: string): string[] {
    return this.views.filter((v) => v.id === id).map((v) => v.state).filter((s, i, a) => a[i - 1] !== s);
  }
  sentCtl(type: FileCtl['type']): { to: string; m: FileCtl }[] {
    return this.ctl.filter((c) => c.m.type === type);
  }
}

/** Lässt Mikrotasks und Blob-Lesen durchlaufen. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

function bytes(n: number): Uint8Array<ArrayBuffer> {
  const a = new Uint8Array(n);
  for (let i = 0; i < n; i++) a[i] = i % 251;
  return a;
}

const png = (n: number) => new Blob([bytes(n)], { type: 'image/png' });
const zip = (n: number) => new Blob([bytes(n)], { type: 'application/zip' });

/** Ein Ende eines Kanals ohne Gegenstück, für Tests mit nur einem Transfers. */
function loneChannel(id: string): FakeChannel {
  const ch = new FakeChannel(`file:${id}`);
  ch.readyState = 'open';
  return ch;
}
function message(ch: FakeChannel, data: ArrayBuffer) {
  const e = new Event('message');
  Object.assign(e, { data });
  ch.dispatchEvent(e);
}

/** Datei-Ziel-Attrappe: protokolliert Aufrufe; defer: write wartet, bis release() es erfüllt; failWrite: n-tes write wirft. */
class FakeSink implements FileSink {
  readonly label = 'Downloads/x (2).zip';
  calls: string[] = [];
  written: number[] = [];
  defer = false;
  failWrite = -1;
  /** close wartet auf releaseClose() bzw. wirft. */
  deferClose = false;
  failClose = false;
  private waiting: (() => void)[] = [];
  private closing: (() => void) | null = null;
  write(chunk: ArrayBuffer): Promise<void> {
    const i = this.written.length;
    this.calls.push('write');
    this.written.push(chunk.byteLength);
    if (i === this.failWrite) return Promise.reject(new Error('Platte voll'));
    if (!this.defer) return Promise.resolve();
    return new Promise((r) => this.waiting.push(r));
  }
  close(): Promise<void> {
    this.calls.push('close');
    if (this.failClose) return Promise.reject(new Error('Umbenennen gescheitert'));
    if (!this.deferClose) return Promise.resolve();
    return new Promise((r) => (this.closing = r));
  }
  releaseClose() {
    this.closing?.();
    this.closing = null;
  }
  abort(): Promise<void> {
    this.calls.push('abort');
    return Promise.resolve();
  }
  get pending(): number {
    return this.waiting.length;
  }
  /** Erfüllt das älteste ausstehende write. */
  release() {
    this.waiting.shift()?.();
  }
}

describe('Transfers', () => {
  test('an alle: Angebot nur an fähige Peers; niemand fähig → null', async () => {
    const net = new Net();
    const a = net.add('a');
    net.add('b');
    net.add('c', false);
    const v = a.t.send(zip(10), 'x.zip', null)!;
    expect(v).not.toBeNull();
    expect(v.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(v).toMatchObject({ dir: 'out', name: 'x.zip', size: 10, mime: 'application/zip', priv: false, peers: ['b'], state: 'waiting', done: 0 });
    expect(a.sentCtl('file-offer').map((c) => c.to)).toEqual(['b']);
    expect(a.t.send(zip(10), 'y.zip', 'c')).toBeNull();
    net.nodes.get('b')!.fileCapable = false;
    expect(a.t.send(zip(10), 'z.zip', null)).toBeNull();
    const priv = net.add('d');
    const p = a.t.send(zip(10), 'p.zip', 'd')!;
    expect(p).toMatchObject({ priv: true, peers: ['d'] });
    await settle();
    expect(priv.last(p.id)).toMatchObject({ dir: 'in', priv: true, peers: ['a'], state: 'offered' });
  });

  test('kleines Bild wird automatisch angenommen und kommt als Blob an', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const size = 3 * CHUNK + 17;
    const v = a.t.send(png(size), 'bild.png', null)!;
    expect(v.auto).toBe(true);
    await settle();
    expect(b.sentCtl('file-accept')).toEqual([{ to: 'a', m: { type: 'file-accept', id: v.id } }]);
    expect(b.states(v.id)).toEqual(['running', 'done']);
    const got = b.last(v.id)!;
    expect(got.auto).toBe(true);
    expect(got.done).toBe(size);
    expect(got.blob!.size).toBe(size);
    expect(got.blob!.type).toBe('image/png');
    expect(new Uint8Array(await got.blob!.arrayBuffer())).toEqual(bytes(size));
    expect(a.last(v.id)).toMatchObject({ state: 'done', done: size });
    expect(a.channels[0].ch.bufferedAmountLowThreshold).toBe(BUFFER_LOW);
  });

  test('Datei ohne Bild: offered, nach accept done; nach decline declined beim Absender', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(1000), 'x.zip', 'b')!;
    expect(v.auto).toBe(false);
    await settle();
    expect(b.last(v.id)).toMatchObject({ state: 'offered', auto: false, blob: null });
    expect(a.channels).toHaveLength(0);
    b.t.accept(v.id);
    await settle();
    expect(b.states(v.id)).toEqual(['offered', 'running', 'done']);
    expect(b.last(v.id)!.blob!.size).toBe(1000);
    expect(a.states(v.id)).toEqual(['waiting', 'running', 'done']);

    const w = a.t.send(zip(1000), 'y.zip', 'b')!;
    await settle();
    b.t.decline(w.id);
    await settle();
    expect(b.last(w.id)!.state).toBe('declined');
    expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: w.id } }]);
    expect(a.last(w.id)!.state).toBe('declined');
    b.t.accept(w.id);
    await settle();
    expect(b.last(w.id)!.state).toBe('declined');
  });

  test('Ende: der Empfänger schließt nach genau size Bytes, nicht der Absender', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(2 * CHUNK + 3), 'x.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    await settle();
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: 2 * CHUNK + 3 });
    expect(a.last(v.id)!.state).toBe('done');
    // Der Empfänger hat geschlossen; schlösse der Absender zuerst, gingen die Blöcke verloren (Fake wie Chrome).
    expect(a.channels[0].ch.remote!.closeCalls).toBe(1);
  });

  test('Ende: schließt der Empfänger nicht, schließt der Absender nach END_WAIT_MS', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(10), 'x.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    b.t.onFileChannel = () => {};
    await settle();
    expect(a.last(v.id)!.state).toBe('running');
    net.clock.advance(END_WAIT_MS);
    await settle();
    expect(a.last(v.id)!.state).toBe('done');
    expect(a.channels[0].ch.closeCalls).toBe(1);
  });

  test('Ende: die Frist läuft erst, wenn der Sendepuffer leer ist', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const v = a.t.send(zip(2 * CHUNK), 'x.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    await settle();
    const ch = a.channels[0].ch;
    expect(ch.bufferedAmount).toBe(2 * CHUNK);
    net.clock.advance(END_WAIT_MS);
    await settle();
    expect(ch.closeCalls).toBe(0);
    expect(a.last(v.id)!.state).toBe('running');
    ch.drain();
    await settle();
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: 2 * CHUNK });
    expect(a.last(v.id)!.state).toBe('done');
  });

  test('Ende: schließt der Empfänger, solange noch Blöcke im Puffer liegen, gilt das als abgebrochen', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const v = a.t.send(zip(2 * CHUNK), 'x.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    await settle();
    const ch = a.channels[0].ch;
    expect(ch.bufferedAmount).toBeGreaterThan(0);
    ch.remote!.close();
    await settle();
    expect(a.last(v.id)!.state).toBe('cancelled');
  });

  test('0 Byte werden fertig, nicht unvollständig', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(0), 'leer.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    await settle();
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: 0 });
    expect(b.last(v.id)!.blob!.size).toBe(0);
    expect(a.last(v.id)!.state).toBe('done');
  });

  test('mehr Bytes als angeboten: Abbruch und file-cancel', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'x1', name: 'a.png', size: 10, mime: 'image/png', priv: false });
    expect(b.last('x1')!.state).toBe('running');
    const ch = loneChannel('x1');
    b.t.onFileChannel('a', 'x1', ch as unknown as RTCDataChannel);
    message(ch, bytes(6).buffer);
    message(ch, bytes(5).buffer);
    expect(b.last('x1')!.state).toBe('incomplete');
    expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'x1' } }]);
    expect(ch.closeCalls).toBe(1);
    await settle();
    expect(b.last('x1')!.state).toBe('incomplete');
  });

  test('Kanal schließt zu früh: incomplete', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'x2', name: 'a.png', size: 10, mime: 'image/png', priv: false });
    const ch = loneChannel('x2');
    b.t.onFileChannel('a', 'x2', ch as unknown as RTCDataChannel);
    message(ch, bytes(5).buffer);
    expect(b.last('x2')).toMatchObject({ state: 'running', done: 5 });
    ch.close();
    await settle();
    expect(b.last('x2')).toMatchObject({ state: 'incomplete', blob: null });
  });

  test('cancel des Absenders während running: Empfänger cancelled; cancel des Empfängers: Absender-Peer cancelled', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const v = a.t.send(png(100), 'a.png', 'b')!;
    await settle();
    expect(a.last(v.id)!.state).toBe('running');
    expect(b.last(v.id)!.state).toBe('running');
    a.t.cancel(v.id);
    await settle();
    expect(a.last(v.id)!.state).toBe('cancelled');
    expect(b.last(v.id)!.state).toBe('cancelled');
    expect(a.channels[0].ch.readyState).toBe('closed');

    const w = a.t.send(png(100), 'b.png', 'b')!;
    await settle();
    expect(b.last(w.id)!.state).toBe('running');
    b.t.cancel(w.id);
    await settle();
    expect(b.last(w.id)!.state).toBe('cancelled');
    expect(a.last(w.id)!.state).toBe('cancelled');
  });

  test('peerGone während running: beide Seiten cancelled', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const v = a.t.send(png(100), 'a.png', 'b')!;
    await settle();
    a.t.peerGone('b');
    b.t.peerGone('a');
    expect(a.last(v.id)!.state).toBe('cancelled');
    expect(b.last(v.id)!.state).toBe('cancelled');
    await settle();
    expect(a.last(v.id)!.state).toBe('cancelled');
    expect(b.last(v.id)!.state).toBe('cancelled');
  });

  test('Gegendruck: über BUFFER_HIGH wird bis bufferedamountlow gewartet', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const size = BUFFER_HIGH + 2 * CHUNK + 5;
    const v = a.t.send(zip(size), 'gross.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    await settle();
    const ch = a.channels[0].ch;
    expect(ch.sent.length).toBe(BUFFER_HIGH / CHUNK);
    expect(ch.bufferedAmount).toBeLessThanOrEqual(BUFFER_HIGH);
    await settle();
    expect(ch.sent.length).toBe(BUFFER_HIGH / CHUNK);
    expect(a.last(v.id)!.state).toBe('running');
    while (a.last(v.id)!.state === 'running') {
      ch.drain();
      await settle();
    }
    expect(a.last(v.id)!.state).toBe('done');
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: size });
  });

  test('höchstens 3 gleichzeitig je Peer, die vierte startet, wenn eine fertig ist', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const ids = [1, 2, 3, 4].map((i) => a.t.send(zip(10), `${i}.zip`, 'b')!.id);
    await settle();
    for (const id of ids) b.t.accept(id);
    await settle();
    expect(a.channels).toHaveLength(3);
    expect(ids.map((id) => a.last(id)!.state)).toEqual(['running', 'running', 'running', 'running']);
    expect(b.last(ids[3])!.state).toBe('running');
    a.channels[1].ch.drain();
    await settle();
    expect(a.last(ids[1])!.state).toBe('done');
    expect(a.channels).toHaveLength(4);
    expect(a.channels[3].ch.label).toBe(`file:${ids[3]}`);
  });

  test('Budget: drittes gleichzeitiges Auto-Bild wird offered; 21. offenes Angebot wird mit file-cancel abgelehnt', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const imgs = [1, 2, 3].map((i) => a.t.send(png(10), `${i}.png`, 'b')!.id);
    await settle();
    expect(imgs.map((id) => b.last(id)!.state)).toEqual(['running', 'running', 'offered']);
    expect(b.last(imgs[2])!.auto).toBe(false);
    a.channels[0].ch.drain();
    await settle();
    expect(b.last(imgs[0])!.state).toBe('done');

    const net2 = new Net();
    const c = net2.add('c');
    const d = net2.add('d');
    const offers = Array.from({ length: 21 }, (_, i) => c.t.send(zip(10), `${i}.zip`, 'd')!.id);
    await settle();
    expect(offers.slice(0, 20).every((id) => d.last(id)!.state === 'offered')).toBe(true);
    expect(d.last(offers[20])).toBeUndefined();
    expect(d.sentCtl('file-cancel')).toEqual([{ to: 'c', m: { type: 'file-cancel', id: offers[20] } }]);
    expect(c.last(offers[20])!.state).toBe('declined');
    d.t.decline(offers[0]);
    const late = c.t.send(zip(10), 'spät.zip', 'd')!.id;
    await settle();
    expect(d.last(late)!.state).toBe('offered');
  });

  test('Angebot verfällt nach 10 Minuten auf beiden Seiten', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(10), 'x.zip', 'b')!;
    await settle();
    net.clock.advance(OFFER_TTL_MS - 1);
    expect(a.last(v.id)!.state).toBe('waiting');
    expect(b.last(v.id)!.state).toBe('offered');
    net.clock.advance(1);
    await settle();
    expect(a.last(v.id)!.state).toBe('expired');
    expect(b.last(v.id)!.state).toBe('expired');
    b.t.accept(v.id);
    await settle();
    expect(b.last(v.id)!.state).toBe('expired');
    expect(a.channels).toHaveLength(0);
  });

  test('openFileChannel liefert null oder wirft: Übertragung cancelled, die nächste in der Schlange startet', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const net = new Net();
      const a = net.add('a');
      const b = net.add('b');
      a.hold = true;
      a.openFail = ['null', 'throw'];
      const ids = [1, 2, 3, 4, 5].map((i) => a.t.send(zip(10), `${i}.zip`, 'b')!.id);
      await settle();
      for (const id of ids) b.t.accept(id);
      await settle();
      expect(ids.map((id) => a.last(id)!.state)).toEqual(['cancelled', 'cancelled', 'running', 'running', 'running']);
      expect(a.channels.map((c) => c.ch.label)).toEqual(ids.slice(2).map((id) => `file:${id}`));
      expect(a.sentCtl('file-cancel').map((c) => c.m.id)).toEqual(ids.slice(0, 2));
      expect(b.last(ids[0])!.state).toBe('cancelled');
      expect(b.last(ids[1])!.state).toBe('cancelled');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('Datenkanal');
    } finally {
      warn.mockRestore();
    }
  });

  test('Empfänger: kommt nach der Annahme kein Kanal, verfällt die Übertragung und gibt das Budget frei', () => {
    const net = new Net();
    const b = net.add('b');
    const offer = (id: string, mime = 'image/png') =>
      b.t.onFileCtl('a', { type: 'file-offer', id, name: `${id}.png`, size: 10, mime, priv: false });
    offer('i1');
    offer('i2');
    offer('i3');
    expect(['i1', 'i2', 'i3'].map((id) => b.last(id)!.state)).toEqual(['running', 'running', 'offered']);
    b.t.onFileChannel('a', 'i2', loneChannel('i2') as unknown as RTCDataChannel);
    net.clock.advance(OFFER_TTL_MS - 1);
    expect(b.last('i1')!.state).toBe('running');
    net.clock.advance(1);
    expect(b.last('i1')!.state).toBe('expired');
    expect(b.last('i2')!.state).toBe('running');
    expect(b.last('i3')!.state).toBe('expired');
    expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'i1' } }]);
    offer('i4');
    expect(b.last('i4')).toMatchObject({ state: 'running', auto: true });

    offer('z1', 'application/zip');
    b.t.accept('z1');
    expect(b.last('z1')!.state).toBe('running');
    net.clock.advance(OFFER_TTL_MS);
    // Von Hand Angenommenes hat keine Frist (es belegt kein Budget).
    expect(b.last('z1')!.state).toBe('running');
    expect(b.last('i2')!.state).toBe('running');
  });

  test('angenommene Datei verfällt nicht, während sie beim Absender in der Schlange wartet', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const ids = [1, 2, 3, 4].map((i) => a.t.send(zip(10), `${i}.zip`, 'b')!.id);
    await settle();
    for (const id of ids) b.t.accept(id);
    await settle();
    expect(a.channels).toHaveLength(3);
    net.clock.advance(OFFER_TTL_MS * 3);
    await settle();
    expect(b.last(ids[3])!.state).toBe('running');
    expect(b.sentCtl('file-cancel')).toEqual([]);
    // Ein Platz wird frei: die vierte startet und kommt an.
    a.t.cancel(ids[0]);
    await settle();
    expect(a.channels.map((c) => c.ch.label)).toContain(`file:${ids[3]}`);
    for (const c of a.channels) c.ch.drain();
    await settle();
    expect(b.last(ids[3])!.state).toBe('done');
  });

  test('spätes file-accept nach Verfall wird mit file-cancel beantwortet', async () => {
    const net = new Net();
    const a = net.add('a');
    net.add('b');
    const v = a.t.send(zip(10), 'x.zip', 'b')!;
    await settle();
    net.clock.advance(OFFER_TTL_MS);
    expect(a.last(v.id)!.state).toBe('expired');
    a.t.onFileCtl('b', { type: 'file-accept', id: v.id });
    expect(a.sentCtl('file-cancel')).toEqual([{ to: 'b', m: { type: 'file-cancel', id: v.id } }]);
    expect(a.channels).toHaveLength(0);
    expect(a.last(v.id)!.state).toBe('expired');
  });

  test('file-cancel/file-accept vom falschen Peer wird ignoriert', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(10), 'x.zip', 'b')!;
    await settle();
    a.t.onFileCtl('z', { type: 'file-cancel', id: v.id });
    a.t.onFileCtl('z', { type: 'file-accept', id: v.id });
    await settle();
    expect(a.last(v.id)!.state).toBe('waiting');
    expect(a.channels).toHaveLength(0);
    b.t.onFileCtl('z', { type: 'file-cancel', id: v.id });
    b.t.onFileCtl('z', { type: 'file-accept', id: v.id });
    expect(b.last(v.id)!.state).toBe('offered');
    b.t.accept(v.id);
    await settle();
    expect(b.last(v.id)!.state).toBe('done');
    expect(a.last(v.id)!.state).toBe('done');
  });

  test('Kanal zu unbekannter id wird geschlossen', () => {
    const net = new Net();
    const b = net.add('b');
    const unknown = loneChannel('nope');
    b.t.onFileChannel('a', 'nope', unknown as unknown as RTCDataChannel);
    expect(unknown.closeCalls).toBe(1);
    b.t.onFileCtl('a', { type: 'file-offer', id: 'q1', name: 'x.zip', size: 10, mime: 'application/zip', priv: false });
    const notAccepted = loneChannel('q1');
    b.t.onFileChannel('a', 'q1', notAccepted as unknown as RTCDataChannel);
    expect(notAccepted.closeCalls).toBe(1);
    const otherPeer = loneChannel('q1');
    b.t.accept('q1');
    b.t.onFileChannel('z', 'q1', otherPeer as unknown as RTCDataChannel);
    expect(otherPeer.closeCalls).toBe(1);
  });

  test('too-big kann nicht angenommen werden', () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'big1', name: 'riesig.iso', size: MEMORY_MAX + 1, mime: 'application/octet-stream', priv: false });
    b.t.accept('big1');
    expect(b.last('big1')!.state).toBe('offered');
    expect(b.sentCtl('file-accept')).toEqual([]);
    b.t.decline('big1');
    expect(b.last('big1')!.state).toBe('declined');
  });

  test('mit Ziel: Blöcke gehen der Reihe nach ins Ziel, done nach close, kein Blob, savedAs = label', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const size = 2 * CHUNK + 7;
    const v = a.t.send(zip(size), 'x.zip', 'b')!;
    expect(v.savedAs).toBeNull();
    await settle();
    expect(b.last(v.id)!.savedAs).toBeNull();
    const sink = new FakeSink();
    b.t.accept(v.id, sink);
    await settle();
    expect(sink.calls).toEqual(['write', 'write', 'write', 'close']);
    expect(sink.written).toEqual([CHUNK, CHUNK, 7]);
    expect(b.states(v.id)).toEqual(['offered', 'running', 'done']);
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: size, blob: null, savedAs: 'Downloads/x (2).zip' });
    expect(a.last(v.id)!.state).toBe('done');
  });

  test('mit Ziel: auch über 2 GB annehmbar', () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'huge', name: 'riesig.iso', size: 3 * 1024 ** 3, mime: 'application/octet-stream', priv: false });
    const sink = new FakeSink();
    b.t.accept('huge', sink);
    expect(b.last('huge')!.state).toBe('running');
    expect(b.sentCtl('file-accept')).toEqual([{ to: 'a', m: { type: 'file-accept', id: 'huge' } }]);
  });

  test('mit Ziel: langsames write — done erst, wenn alle Schreibvorgänge und close durch sind', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 's1', name: 's.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    sink.defer = true;
    b.t.accept('s1', sink);
    const ch = loneChannel('s1');
    b.t.onFileChannel('a', 's1', ch as unknown as RTCDataChannel);
    message(ch, bytes(6).buffer);
    message(ch, bytes(4).buffer);
    await settle();
    // Alles empfangen, Kanal zu, aber das Ziel schreibt noch.
    expect(ch.closeCalls).toBe(1);
    expect(sink.calls).toEqual(['write']);
    expect(b.last('s1')).toMatchObject({ state: 'running', done: 10 });
    sink.release();
    await settle();
    expect(sink.calls).toEqual(['write', 'write']);
    expect(b.last('s1')!.state).toBe('running');
    sink.release();
    await settle();
    expect(sink.calls).toEqual(['write', 'write', 'close']);
    expect(b.last('s1')).toMatchObject({ state: 'done', savedAs: sink.label, blob: null });
  });

  test('mit Ziel: write wirft → file-cancel an den Absender, abort aufgerufen, Zustand cancelled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const net = new Net();
      const b = net.add('b');
      b.t.onFileCtl('a', { type: 'file-offer', id: 'f1', name: 'f.zip', size: 10, mime: 'application/zip', priv: false });
      const sink = new FakeSink();
      sink.failWrite = 0;
      b.t.accept('f1', sink);
      const ch = loneChannel('f1');
      b.t.onFileChannel('a', 'f1', ch as unknown as RTCDataChannel);
      message(ch, bytes(5).buffer);
      await settle();
      expect(b.last('f1')).toMatchObject({ state: 'cancelled', savedAs: null });
      expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'f1' } }]);
      expect(sink.calls).toEqual(['write', 'abort']);
      expect(ch.closeCalls).toBe(1);
      message(ch, bytes(5).buffer);
      await settle();
      expect(sink.calls).toEqual(['write', 'abort']);
    } finally {
      warn.mockRestore();
    }
  });

  test('mit Ziel: Absender bricht ab, während Schreibvorgänge ausstehen → abort nach dem laufenden write, nie close', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'c1', name: 'c.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    sink.defer = true;
    b.t.accept('c1', sink);
    const ch = loneChannel('c1');
    b.t.onFileChannel('a', 'c1', ch as unknown as RTCDataChannel);
    message(ch, bytes(3).buffer);
    message(ch, bytes(3).buffer);
    await settle();
    expect(sink.pending).toBe(1);
    b.t.onFileCtl('a', { type: 'file-cancel', id: 'c1' });
    expect(b.last('c1')!.state).toBe('cancelled');
    await settle();
    // Das laufende write ist noch nicht durch: kein abort.
    expect(sink.calls).toEqual(['write']);
    sink.release();
    await settle();
    // Das schon eingereihte zweite write entfällt (es würde ohnehin verworfen), dann abort.
    expect(sink.calls).toEqual(['write', 'abort']);
    expect(sink.calls.filter((c) => c === 'abort')).toHaveLength(1);
    expect(sink.calls).not.toContain('close');
    expect(sink.pending).toBe(0);
  });

  test('mit Ziel: alles empfangen, aber write scheitert vor close → abort statt close, cancelled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const net = new Net();
      const b = net.add('b');
      b.t.onFileCtl('a', { type: 'file-offer', id: 'g1', name: 'g.zip', size: 10, mime: 'application/zip', priv: false });
      const sink = new FakeSink();
      sink.defer = true;
      sink.failWrite = 1;
      b.t.accept('g1', sink);
      const ch = loneChannel('g1');
      b.t.onFileChannel('a', 'g1', ch as unknown as RTCDataChannel);
      message(ch, bytes(6).buffer);
      message(ch, bytes(4).buffer);
      await settle();
      sink.release();
      await settle();
      expect(sink.calls).toEqual(['write', 'write', 'abort']);
      expect(b.last('g1')).toMatchObject({ state: 'cancelled', savedAs: null });
    } finally {
      warn.mockRestore();
    }
  });

  test('mit Ziel: Absender geht nach vollständigem Empfang, während noch geschrieben wird → close, done', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'h1', name: 'h.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    sink.defer = true;
    b.t.accept('h1', sink);
    const ch = loneChannel('h1');
    b.t.onFileChannel('a', 'h1', ch as unknown as RTCDataChannel);
    message(ch, bytes(10).buffer);
    await settle();
    expect(b.last('h1')!.state).toBe('running');
    b.t.peerGone('a');
    b.t.onFileCtl('a', { type: 'file-cancel', id: 'h1' });
    expect(b.last('h1')!.state).toBe('running');
    sink.release();
    await settle();
    expect(sink.calls).toEqual(['write', 'close']);
    expect(b.last('h1')).toMatchObject({ state: 'done', savedAs: sink.label });
    expect(b.sentCtl('file-cancel')).toEqual([]);
  });

  test('mit Ziel: Abbrechen während close läuft → bleibt done, kein abort', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'k1', name: 'k.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    sink.deferClose = true;
    b.t.accept('k1', sink);
    const ch = loneChannel('k1');
    b.t.onFileChannel('a', 'k1', ch as unknown as RTCDataChannel);
    message(ch, bytes(10).buffer);
    await settle();
    expect(sink.calls).toEqual(['write', 'close']);
    b.t.cancel('k1');
    expect(b.last('k1')!.state).toBe('running');
    sink.releaseClose();
    await settle();
    expect(sink.calls).toEqual(['write', 'close']);
    expect(b.last('k1')).toMatchObject({ state: 'done', savedAs: sink.label });
    expect(b.sentCtl('file-cancel')).toEqual([]);
  });

  test('mit Ziel: dispose nach vollständigem Empfang → das eingereihte close läuft, kein abort', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'p1', name: 'p.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    sink.defer = true;
    b.t.accept('p1', sink);
    const ch = loneChannel('p1');
    b.t.onFileChannel('a', 'p1', ch as unknown as RTCDataChannel);
    message(ch, bytes(10).buffer);
    await settle();
    b.t.dispose();
    sink.release();
    await settle();
    expect(sink.calls).toEqual(['write', 'close']);
    expect(b.sentCtl('file-cancel')).toEqual([]);
  });

  test('mit Ziel: close wirft → cancelled, file-cancel, kein abort', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const net = new Net();
      const b = net.add('b');
      b.t.onFileCtl('a', { type: 'file-offer', id: 'q1', name: 'q.zip', size: 10, mime: 'application/zip', priv: false });
      const sink = new FakeSink();
      sink.failClose = true;
      b.t.accept('q1', sink);
      const ch = loneChannel('q1');
      b.t.onFileChannel('a', 'q1', ch as unknown as RTCDataChannel);
      message(ch, bytes(10).buffer);
      await settle();
      expect(sink.calls).toEqual(['write', 'close']);
      expect(b.last('q1')).toMatchObject({ state: 'cancelled', savedAs: null });
      expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'q1' } }]);
    } finally {
      warn.mockRestore();
    }
  });

  test('mit Ziel: mehr Bytes als angeboten → abort, incomplete', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'm1', name: 'm.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    b.t.accept('m1', sink);
    const ch = loneChannel('m1');
    b.t.onFileChannel('a', 'm1', ch as unknown as RTCDataChannel);
    message(ch, bytes(6).buffer);
    message(ch, bytes(5).buffer);
    expect(b.last('m1')!.state).toBe('incomplete');
    await settle();
    // Das eingereihte, noch nicht begonnene write entfällt.
    expect(sink.calls).toEqual(['abort']);
    expect(sink.written).toEqual([]);
    expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'm1' } }]);
  });

  test('mit Ziel: dispose während running → abort', async () => {
    const net = new Net();
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'd1', name: 'd.zip', size: 10, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    b.t.accept('d1', sink);
    const ch = loneChannel('d1');
    b.t.onFileChannel('a', 'd1', ch as unknown as RTCDataChannel);
    message(ch, bytes(4).buffer);
    b.t.dispose();
    await settle();
    expect(sink.calls).toEqual(['abort']);
    expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'd1' } }]);
  });

  test('mit Ziel: 0 Byte → close, done', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    const v = a.t.send(zip(0), 'leer.zip', 'b')!;
    await settle();
    const sink = new FakeSink();
    b.t.accept(v.id, sink);
    await settle();
    expect(sink.calls).toEqual(['close']);
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: 0, blob: null, savedAs: sink.label });
    expect(a.last(v.id)!.state).toBe('done');
  });

  test('langsames Ziel: Empfänger pausiert ab 32 MB und setzt unter 8 MB fort, nie mehr als ~32 MB + Puffer in der Schlange', async () => {
    const net = new Net();
    // Verkleinert: pause ↔ 32 MB, resume ↔ 8 MB, max ↔ 256 MB.
    net.flow = { pause: 8 * CHUNK, resume: 2 * CHUNK, max: 64 * CHUNK };
    const a = net.add('a');
    const b = net.add('b');
    const size = 40 * CHUNK + 9;
    const v = a.t.send(zip(size), 'langsam.zip', 'b')!;
    await settle();
    const sink = new FakeSink();
    sink.defer = true;
    b.t.accept(v.id, sink);
    await settle();
    let maxQueued = 0;
    let written = 0;
    for (let i = 0; i < 1000 && b.last(v.id)!.state === 'running'; i++) {
      const queued = b.last(v.id)!.done - written;
      maxQueued = Math.max(maxQueued, queued);
      // Grenze plus was schon unterwegs war, als file-pause losging (hier wenige Blöcke).
      expect(queued).toBeLessThanOrEqual(8 * CHUNK + 4 * CHUNK);
      if (sink.pending > 0) {
        written += sink.written.at(-1)!;
        sink.release();
      }
      await settle();
    }
    expect(b.last(v.id)).toMatchObject({ state: 'done', done: size });
    expect(sink.written.reduce((x, y) => x + y, 0)).toBe(size);
    expect(sink.calls.at(-1)).toBe('close');
    expect(a.last(v.id)!.state).toBe('done');
    expect(maxQueued).toBeGreaterThan(8 * CHUNK);
    // Abwechselnd pause, resume, … (jeweils einmal je Überschreiten), immer mit pause beginnend.
    const flow = b.ctl.filter((c) => c.m.type === 'file-pause' || c.m.type === 'file-resume').map((c) => c.m.type);
    expect(flow.length).toBeGreaterThanOrEqual(2);
    flow.forEach((t, i) => expect(t).toBe(i % 2 === 0 ? 'file-pause' : 'file-resume'));
    expect(b.sentCtl('file-cancel')).toEqual([]);
  });

  test('Absender ignoriert Pause → Abbruch bei Obergrenze mit Grund', async () => {
    const net = new Net();
    net.flow = { pause: 4 * CHUNK, resume: CHUNK, max: 16 * CHUNK };
    const b = net.add('b');
    b.t.onFileCtl('a', { type: 'file-offer', id: 'm1', name: 'm.zip', size: 100 * CHUNK, mime: 'application/zip', priv: false });
    const sink = new FakeSink();
    sink.defer = true;
    b.t.accept('m1', sink);
    const ch = loneChannel('m1');
    b.t.onFileChannel('a', 'm1', ch as unknown as RTCDataChannel);
    // Ein alter Absender sendet einfach weiter.
    for (let i = 0; i < 16; i++) message(ch, bytes(CHUNK).buffer);
    await settle();
    expect(b.sentCtl('file-pause')).toEqual([{ to: 'a', m: { type: 'file-pause', id: 'm1' } }]);
    expect(b.last('m1')!.state).toBe('running');
    message(ch, bytes(CHUNK).buffer);
    await settle();
    expect(b.last('m1')).toMatchObject({ state: 'cancelled', reason: SINK_TOO_SLOW, done: 16 * CHUNK });
    expect(b.sentCtl('file-cancel')).toEqual([{ to: 'a', m: { type: 'file-cancel', id: 'm1' } }]);
    expect(b.sentCtl('file-resume')).toEqual([]);
    expect(ch.closeCalls).toBe(1);
    // Das laufende write endet noch, die übrigen entfallen, dann abort.
    sink.release();
    await settle();
    expect(sink.calls).toEqual(['write', 'abort']);
    expect(sink.calls).not.toContain('close');
  });

  test('Pause hält den Absender an, Abbruch während Pause beendet sauber', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const size = 3 * BUFFER_HIGH;
    const v = a.t.send(zip(size), 'p.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    await settle();
    const ch = a.channels[0].ch;
    expect(ch.sent.length).toBe(BUFFER_HIGH / CHUNK);
    a.t.onFileCtl('b', { type: 'file-pause', id: v.id });
    ch.drain();
    await settle();
    // Puffer leer, aber pausiert: nichts Neues, und keine Frist schlägt zu.
    expect(ch.sent.length).toBe(BUFFER_HIGH / CHUNK);
    net.clock.advance(10 * END_WAIT_MS);
    await settle();
    expect(ch.sent.length).toBe(BUFFER_HIGH / CHUNK);
    expect(a.last(v.id)!.state).toBe('running');
    // file-pause vom falschen Peer oder zu fremder id: ohne Wirkung, wirft nicht.
    a.t.onFileCtl('c', { type: 'file-resume', id: v.id });
    a.t.onFileCtl('b', { type: 'file-resume', id: 'unbekannt' });
    await settle();
    expect(ch.sent.length).toBe(BUFFER_HIGH / CHUNK);

    a.t.onFileCtl('b', { type: 'file-resume', id: v.id });
    await settle();
    const resumed = ch.sent.length;
    expect(resumed).toBeGreaterThan(BUFFER_HIGH / CHUNK);

    a.t.onFileCtl('b', { type: 'file-pause', id: v.id });
    ch.drain();
    await settle();
    const paused = ch.sent.length;
    expect(paused).toBeLessThan(size / CHUNK);
    a.t.cancel(v.id);
    await settle();
    expect(a.last(v.id)!.state).toBe('cancelled');
    expect(b.last(v.id)!.state).toBe('cancelled');
    expect(ch.sent.length).toBe(paused);
    expect(ch.readyState).toBe('closed');
    // Nach dem Ende ändern Pause und Fortsetzen nichts mehr.
    a.t.onFileCtl('b', { type: 'file-resume', id: v.id });
    await settle();
    expect(ch.sent.length).toBe(paused);
  });

  test('Pause: Weggang des Empfängers und dispose wecken den wartenden Absender', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    a.hold = true;
    const v = a.t.send(zip(BUFFER_HIGH + 4 * CHUNK), 'q.zip', 'b')!;
    const w = a.t.send(zip(BUFFER_HIGH + 4 * CHUNK), 'r.zip', 'b')!;
    await settle();
    b.t.accept(v.id);
    b.t.accept(w.id);
    await settle();
    a.t.onFileCtl('b', { type: 'file-pause', id: v.id });
    a.t.onFileCtl('b', { type: 'file-pause', id: w.id });
    for (const { ch } of a.channels) ch.drain();
    await settle();
    a.t.peerGone('b');
    await settle();
    expect(a.last(v.id)!.state).toBe('cancelled');
    a.t.dispose();
    await settle();
    for (const { ch } of a.channels) expect(ch.readyState).toBe('closed');
  });
});
