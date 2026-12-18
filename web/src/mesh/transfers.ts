/** Laufende Dateiübertragungen beider Richtungen (Entwurf Dateitransfer; Empfang im Speicher oder in ein Datei-Ziel). */
import type { FileCtl } from './ctl';
import {
  BUFFER_HIGH, BUFFER_LOW, CHUNK, END_WAIT_MS, FLOW_MAX, FLOW_PAUSE, FLOW_RESUME, IMAGE_MIMES, OFFER_TTL_MS, SEND_PARALLEL,
  decideIncoming, memoryVerdict, safeName, type PeerBudget,
} from './file-transfer';
import { randomBase64url } from '../util/base64url';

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
  /** Fertiger Inhalt: out sofort (Quelle), in nach 'done' (nur ohne Datei-Ziel). */
  blob: Blob | null;
  /** in mit Datei-Ziel: nach 'done' dessen label, sonst null. */
  savedAs: string | null;
  /** Warum die Übertragung endete, wenn die Zustandszeile allein es nicht sagt (etwa zu langsame Platte). */
  reason?: string;
}
/** Grenzen der Flusssteuerung beim Empfang auf die Platte (Bytes empfangen, aber noch nicht geschrieben). */
export interface FlowLimits {
  pause: number;
  resume: number;
  max: number;
}
/** Grund, wenn das Ziel weit hinter dem Netz zurückliegt und der Absender nicht bremst. */
export const SINK_TOO_SLOW = 'Die Platte kommt nicht hinterher, Übertragung abgebrochen.';
/** Ziel für den Empfang auf die Platte. write wird nie parallel aufgerufen. */
export interface FileSink {
  write(chunk: ArrayBuffer): Promise<void>;
  /** Fertig: Datei endgültig machen (z. B. .part umbenennen). Wirft close, räumt das Ziel selbst auf (kein abort folgt). */
  close(): Promise<void>;
  /** Abbruch: Unfertiges verwerfen. Wirft nie. */
  abort(): Promise<void>;
  /** Wo es landet, für die Anzeige (z. B. „Downloads/a (2).zip“ oder der gewählte Name). */
  readonly label: string;
}
export interface TransferMesh {
  peers(): { peerId: string; fileCapable: boolean }[];
  sendFileCtl(peerId: string, m: FileCtl): boolean;
  openFileChannel(peerId: string, id: string): RTCDataChannel | null;
}

/** Zustand je Empfänger; queued = angenommen, wartet auf einen freien Sendeplatz. */
type OutPeerState = 'waiting' | 'queued' | 'running' | 'done' | 'declined' | 'cancelled' | 'expired';
/**
 * end: Frist, bis der Empfänger nach dem letzten Block schließt. paused: der Empfänger hat file-pause geschickt;
 * resume erfüllt das Warten in pushData (bei file-resume und bei jedem Ende).
 */
type OutPeer = { state: OutPeerState; sent: number; ch: RTCDataChannel | null; end: unknown; paused: boolean; resume: (() => void) | null };
type Out = { dir: 'out'; v: TransferView; to: Map<string, OutPeer>; timer: unknown };
type In = {
  dir: 'in';
  v: TransferView;
  peer: string;
  ch: RTCDataChannel | null;
  chunks: ArrayBuffer[];
  /** Datei-Ziel statt chunks; writing: Kette der Schritte daran, nacheinander. */
  sink: FileSink | null;
  writing: Promise<void>;
  /** close oder abort ist eingereiht; danach kein write mehr. Ein noch nicht begonnenes close weicht einem abort. */
  sinkEnd: 'close' | 'abort' | null;
  /** close läuft oder ist durch: dann kein abort mehr (nie beides). */
  closeCalled: boolean;
  /** Ein Schritt ist gescheitert: weitere write/close entfallen. */
  sinkFailed: boolean;
  /** Empfangen, aber noch nicht ins Ziel geschrieben (Bytes); paused: file-pause ist geschickt. */
  queued: number;
  paused: boolean;
  timer: unknown;
  /** Zählt gerade als offenes Angebot bzw. als laufendes Auto-Bild im Budget. */
  open: boolean;
  autoActive: boolean;
};
type Entry = Out | In;

const OUT_FINAL: OutPeerState[] = ['done', 'declined', 'cancelled', 'expired'];
const IN_FINAL: TransferState[] = ['done', 'declined', 'cancelled', 'incomplete', 'expired'];

export class Transfers {
  private readonly entries = new Map<string, Entry>();
  private readonly budgets = new Map<string, PeerBudget>();
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  /** Nach dispose wird nichts mehr gemeldet (ein noch laufendes close endet still). */
  private disposed = false;

  private readonly flow: FlowLimits;

  constructor(private readonly o: {
    mesh: TransferMesh;
    onChange: (v: TransferView) => void;
    setTimer?: typeof setTimeout;
    clearTimer?: typeof clearTimeout;
    /** Nur für Tests: kleinere Grenzen der Flusssteuerung. */
    flow?: FlowLimits;
  }) {
    // Gebunden: Als Methode aufgerufen, wirft der Browser sonst „Illegal invocation“ (this wäre Transfers).
    this.setTimer = o.setTimer ?? setTimeout.bind(globalThis);
    this.clearTimer = o.clearTimer ?? clearTimeout.bind(globalThis);
    this.flow = o.flow ?? { pause: FLOW_PAUSE, resume: FLOW_RESUME, max: FLOW_MAX };
  }

  /** Liefert die neue Übertragung oder null, wenn kein Empfänger file kann. to = null: alle Fähigen. */
  send(blob: Blob, name: string, to: string | null): TransferView | null {
    const capable = this.o.mesh.peers().filter((p) => p.fileCapable).map((p) => p.peerId);
    const targets = to === null ? capable : capable.filter((p) => p === to);
    if (targets.length === 0) return null;
    let id = randomBase64url(12);
    while (this.entries.has(id)) id = randomBase64url(12);
    const mime = blob.type || 'application/octet-stream';
    const priv = to !== null;
    const e: Out = {
      dir: 'out',
      v: { id, dir: 'out', name, size: blob.size, mime, priv, peers: targets, state: 'waiting', done: 0, auto: IMAGE_MIMES.includes(mime), blob, savedAs: null },
      to: new Map(),
      timer: null,
    };
    this.entries.set(id, e);
    for (const p of targets) {
      const ok = this.o.mesh.sendFileCtl(p, { type: 'file-offer', id, name, size: blob.size, mime, priv });
      e.to.set(p, { state: ok ? 'waiting' : 'cancelled', sent: 0, ch: null, end: null, paused: false, resume: null });
    }
    if ([...e.to.values()].some((t) => t.state === 'waiting')) {
      e.timer = this.setTimer(() => this.expireOut(e), OFFER_TTL_MS);
    }
    return this.updateOut(e);
  }

  /** Nur in/offered; ohne Ziel bleibt angeboten, was zu groß für den Speicher ist. */
  accept(id: string, sink?: FileSink): void {
    const e = this.entries.get(id);
    if (e?.dir !== 'in' || e.v.state !== 'offered' || (!sink && memoryVerdict(e.v.size) === 'too-big')) return;
    this.releaseOffer(e);
    e.sink = sink ?? null;
    if (!this.o.mesh.sendFileCtl(e.peer, { type: 'file-accept', id })) {
      this.finishIn(e, 'cancelled');
      return;
    }
    // Keine Frist: Der Absender kann die Datei in seiner Schlange halten (SEND_PARALLEL). Abbrechen bleibt möglich,
    // und geht der Absender, räumt peerGone auf.
    e.v.state = 'running';
    this.changed(e);
  }

  /** Nur in/offered. */
  decline(id: string): void {
    const e = this.entries.get(id);
    if (e?.dir !== 'in' || e.v.state !== 'offered') return;
    this.o.mesh.sendFileCtl(e.peer, { type: 'file-cancel', id });
    this.finishIn(e, 'declined');
  }

  /** Beide Richtungen, laufend oder wartend. */
  cancel(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (e.dir === 'in') {
      if (IN_FINAL.includes(e.v.state) || this.committed(e)) return;
      this.o.mesh.sendFileCtl(e.peer, { type: 'file-cancel', id });
      this.finishIn(e, 'cancelled');
      return;
    }
    for (const [p, t] of e.to) {
      if (OUT_FINAL.includes(t.state)) continue;
      this.o.mesh.sendFileCtl(p, { type: 'file-cancel', id });
      this.endOut(e, p, 'cancelled');
    }
    this.updateOut(e);
  }

  onFileCtl(peerId: string, m: FileCtl): void {
    const e = this.entries.get(m.id);
    if (m.type === 'file-offer') {
      if (e) {
        // Gleiche id schon vergeben: Wiederholung desselben Absenders still übergehen, fremde ablehnen.
        if (!(e.dir === 'in' && e.peer === peerId)) this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id: m.id });
        return;
      }
      this.incoming(peerId, m);
      return;
    }
    if (m.type === 'file-pause' || m.type === 'file-resume') {
      const t = e?.dir === 'out' ? e.to.get(peerId) : undefined;
      if (!t || OUT_FINAL.includes(t.state)) return;
      if (m.type === 'file-pause') t.paused = true;
      else this.unpause(t);
      return;
    }
    if (m.type === 'file-cancel') {
      if (e?.dir === 'in' && e.peer === peerId && !IN_FINAL.includes(e.v.state) && !this.committed(e)) this.finishIn(e, 'cancelled');
      if (e?.dir === 'out') {
        const t = e.to.get(peerId);
        if (!t || OUT_FINAL.includes(t.state)) return;
        this.endOut(e, peerId, t.state === 'waiting' ? 'declined' : 'cancelled');
        this.updateOut(e);
      }
      return;
    }
    // file-accept
    const t = e?.dir === 'out' ? e.to.get(peerId) : undefined;
    if (e?.dir !== 'out' || !t || t.state !== 'waiting') {
      // Zu spät (verfallen, abgebrochen) oder unbekannt: Der Empfänger soll nicht auf einen Kanal warten.
      if (!t || OUT_FINAL.includes(t.state)) this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id: m.id });
      return;
    }
    t.state = 'queued';
    if (![...e.to.values()].some((x) => x.state === 'waiting')) this.stopTimer(e);
    this.updateOut(e);
    this.pump(peerId);
  }

  onFileChannel(peerId: string, id: string, ch: RTCDataChannel): void {
    const e = this.entries.get(id);
    if (e?.dir !== 'in' || e.peer !== peerId || e.v.state !== 'running' || e.ch) {
      ch.close();
      return;
    }
    e.ch = ch;
    this.stopTimer(e);
    ch.binaryType = 'arraybuffer';
    // Das Ende bestimmt der Empfänger: Schlösse der Absender, verwürfe Chrome hier noch Ungelesenes.
    const complete = () => {
      if (!e.sink) {
        e.v.blob = new Blob(e.chunks, { type: e.v.mime });
        this.finishIn(e, 'done');
        return;
      }
      // Alles da: Kanal zu (der Absender ist fertig), 'done' erst, wenn das Ziel geschrieben und geschlossen ist.
      e.sinkEnd = 'close';
      this.closeChannel(e.ch);
      this.changed(e);
      const sink = e.sink;
      this.toSink(e, async () => {
        if (e.sinkFailed || e.sinkEnd === 'abort') return;
        e.closeCalled = true;
        await sink.close();
        e.v.savedAs = sink.label;
        this.finishIn(e, 'done');
      });
    };
    if (e.v.size === 0) {
      complete();
      return;
    }
    ch.addEventListener('message', (ev) => {
      if (e.v.state !== 'running' || e.sinkEnd) return;
      const data = (ev as MessageEvent).data;
      const n = data instanceof ArrayBuffer ? data.byteLength : -1;
      if (n < 0 || e.v.done + n > e.v.size) {
        // Mehr als angeboten (oder kein Binärblock): sofort Schluss, nichts davon behalten.
        this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id });
        this.finishIn(e, 'incomplete');
        return;
      }
      if (e.sink) {
        if (e.queued + n > this.flow.max) {
          // Der Absender bremst nicht (ältere Version): lieber abbrechen, als den Speicher zu füllen.
          this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id });
          e.v.reason = SINK_TOO_SLOW;
          this.finishIn(e, 'cancelled');
          return;
        }
        const sink = e.sink;
        e.queued += n;
        this.toSink(e, async () => {
          if (e.sinkFailed || e.sinkEnd === 'abort') return;
          await sink.write(data as ArrayBuffer);
          e.queued -= n;
          this.resumeIfDrained(e);
        });
        if (!e.paused && e.queued > this.flow.pause) {
          e.paused = true;
          this.o.mesh.sendFileCtl(peerId, { type: 'file-pause', id });
        }
      } else {
        e.chunks.push(data as ArrayBuffer);
      }
      e.v.done += n;
      if (e.v.done === e.v.size) complete();
      else this.changed(e);
    });
    ch.addEventListener('close', () => {
      if (e.v.state === 'running' && !e.sinkEnd) this.finishIn(e, 'incomplete');
    });
  }

  peerGone(peerId: string): void {
    for (const e of [...this.entries.values()]) {
      if (e.dir === 'in') {
        if (e.peer === peerId && !IN_FINAL.includes(e.v.state) && !this.committed(e)) this.finishIn(e, 'cancelled');
        continue;
      }
      const t = e.to.get(peerId);
      if (!t || OUT_FINAL.includes(t.state)) continue;
      this.endOut(e, peerId, 'cancelled');
      this.updateOut(e);
    }
  }

  /** Beim Verlassen: alles abbrechen, Timer löschen, Blobs freigeben. */
  dispose(): void {
    this.disposed = true;
    for (const e of this.entries.values()) {
      this.stopTimer(e);
      if (e.dir === 'in') {
        // Fertig empfangen: Das eingereihte close läuft noch zu Ende (ohne Meldung), nichts wird verworfen.
        if (!this.committed(e)) {
          if (!IN_FINAL.includes(e.v.state)) this.o.mesh.sendFileCtl(e.peer, { type: 'file-cancel', id: e.v.id });
          if (e.v.state === 'offered' || e.v.state === 'running') e.v.state = 'cancelled';
          this.abortSink(e);
        }
        this.closeChannel(e.ch);
        e.ch = null;
        e.chunks = [];
      } else {
        for (const [p, t] of e.to) {
          if (!OUT_FINAL.includes(t.state)) {
            this.o.mesh.sendFileCtl(p, { type: 'file-cancel', id: e.v.id });
            t.state = 'cancelled';
          }
          this.unpause(t);
          if (t.end !== null) this.clearTimer(t.end as ReturnType<typeof setTimeout>);
          t.end = null;
          this.closeChannel(t.ch);
          t.ch = null;
        }
      }
      e.v.blob = null;
    }
    this.entries.clear();
    this.budgets.clear();
  }

  // --- Empfang ---

  private budget(peerId: string): PeerBudget {
    let b = this.budgets.get(peerId);
    if (!b) this.budgets.set(peerId, (b = { openOffers: 0, autoActive: 0, autoBytes: 0 }));
    return b;
  }

  private incoming(peerId: string, m: Extract<FileCtl, { type: 'file-offer' }>): void {
    const b = this.budget(peerId);
    const verdict = decideIncoming(m, b);
    if (verdict === 'reject') {
      this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id: m.id });
      return;
    }
    const e: In = {
      dir: 'in',
      v: { id: m.id, dir: 'in', name: safeName(m.name), size: m.size, mime: m.mime, priv: m.priv, peers: [peerId], state: 'offered', done: 0, auto: false, blob: null, savedAs: null },
      peer: peerId,
      ch: null,
      chunks: [],
      sink: null,
      writing: Promise.resolve(),
      sinkEnd: null,
      closeCalled: false,
      sinkFailed: false,
      queued: 0,
      paused: false,
      timer: null,
      open: false,
      autoActive: false,
    };
    this.entries.set(m.id, e);
    if (verdict === 'auto') {
      e.v.auto = true;
      e.autoActive = true;
      b.autoActive++;
      b.autoBytes += m.size;
      if (!this.o.mesh.sendFileCtl(peerId, { type: 'file-accept', id: m.id })) {
        this.finishIn(e, 'cancelled');
        return;
      }
      e.v.state = 'running';
      this.awaitChannel(e);
    } else {
      e.open = true;
      b.openOffers++;
      e.timer = this.setTimer(() => {
        e.timer = null;
        if (e.v.state === 'offered') this.finishIn(e, 'expired');
      }, OFFER_TTL_MS);
    }
    this.changed(e);
  }

  /** Nur für auto-angenommene Bilder (sie belegen Budget): Kommt kein Kanal, verfällt die Übertragung und gibt es frei. */
  private awaitChannel(e: In): void {
    e.timer = this.setTimer(() => {
      e.timer = null;
      if (e.v.state !== 'running' || e.ch) return;
      this.o.mesh.sendFileCtl(e.peer, { type: 'file-cancel', id: e.v.id });
      this.finishIn(e, 'expired');
    }, OFFER_TTL_MS);
  }

  private releaseOffer(e: In): void {
    this.stopTimer(e);
    if (!e.open) return;
    e.open = false;
    this.budget(e.peer).openOffers--;
  }

  /** Endzustand für eine eingehende Übertragung; der erste gewinnt. */
  private finishIn(e: In, state: TransferState): void {
    if (IN_FINAL.includes(e.v.state)) return;
    this.releaseOffer(e);
    e.v.state = state;
    if (e.autoActive) {
      e.autoActive = false;
      const b = this.budget(e.peer);
      b.autoActive--;
      // Fertige Bilder bleiben im Speicher und zählen weiter; alles andere gibt seine Bytes frei.
      if (state !== 'done') b.autoBytes -= e.v.size;
    }
    if (state !== 'done') this.abortSink(e);
    e.chunks = [];
    this.closeChannel(e.ch);
    this.changed(e);
  }

  /** Hängt einen Schritt an die Kette des Ziels; scheitert er, endet die Übertragung als cancelled (einmal). */
  private toSink(e: In, step: () => Promise<void>): void {
    e.writing = e.writing.then(step).catch((err) => {
      e.sinkFailed = true;
      if (IN_FINAL.includes(e.v.state)) return;
      console.warn('[plaudr] Datei nicht zu speichern', err);
      this.o.mesh.sendFileCtl(e.peer, { type: 'file-cancel', id: e.v.id });
      this.finishIn(e, 'cancelled');
    });
  }

  /** Nach einem geschriebenen Block: Ist die Schlange klein genug, darf der Absender weitersenden. */
  private resumeIfDrained(e: In): void {
    if (!e.paused || e.queued >= this.flow.resume || e.v.state !== 'running' || e.sinkEnd) return;
    e.paused = false;
    this.o.mesh.sendFileCtl(e.peer, { type: 'file-resume', id: e.v.id });
  }

  /** Alle Bytes sind da und close ist eingereiht: Abbruch von außen (Nutzer, Absender, Weggang) gilt nicht mehr. */
  private committed(e: In): boolean {
    return e.sinkEnd === 'close' && !e.sinkFailed;
  }

  /** Verwirft das Ziel nach den ausstehenden Schritten; nicht mehr, sobald close begonnen hat. */
  private abortSink(e: In): void {
    const sink = e.sink;
    if (!sink || e.sinkEnd === 'abort' || e.closeCalled) return;
    e.sinkEnd = 'abort';
    e.writing = e.writing.then(() => sink.abort()).catch(() => {});
  }

  // --- Senden ---

  private expireOut(e: Out): void {
    e.timer = null;
    for (const [p, t] of e.to) if (t.state === 'waiting') this.endOut(e, p, 'expired');
    this.updateOut(e);
  }

  /** Endzustand für einen Empfänger; Kanal zu, Sendeplatz frei. */
  private endOut(e: Out, peerId: string, state: OutPeerState): void {
    const t = e.to.get(peerId);
    if (!t || OUT_FINAL.includes(t.state)) return;
    const wasRunning = t.state === 'running';
    t.state = state;
    this.unpause(t);
    if (t.end !== null) this.clearTimer(t.end as ReturnType<typeof setTimeout>);
    t.end = null;
    this.closeChannel(t.ch);
    t.ch = null;
    if (![...e.to.values()].some((x) => x.state === 'waiting')) this.stopTimer(e);
    if (wasRunning) queueMicrotask(() => this.pump(peerId));
  }

  /** Startet angenommene Übertragungen an peerId, solange Sendeplätze frei sind (Reihenfolge des Anbietens). */
  private pump(peerId: string): void {
    let running = 0;
    const queued: Out[] = [];
    for (const e of this.entries.values()) {
      if (e.dir !== 'out') continue;
      const s = e.to.get(peerId)?.state;
      if (s === 'running') running++;
      else if (s === 'queued') queued.push(e);
    }
    // Ein Fehlstart belegt keinen Platz; die nächste aus der Schlange rückt nach.
    for (const e of queued) {
      if (running >= SEND_PARALLEL) break;
      if (this.start(e, peerId)) running++;
    }
  }

  /** true, wenn die Übertragung läuft; false, wenn kein Kanal zu bekommen war (dann cancelled). */
  private start(e: Out, peerId: string): boolean {
    const t = e.to.get(peerId)!;
    let ch: RTCDataChannel | null = null;
    try {
      ch = this.o.mesh.openFileChannel(peerId, e.v.id);
    } catch (err) {
      // z. B. InvalidStateError, wenn die Verbindung schon zu ist
      console.warn('[plaudr] Datenkanal für Datei nicht zu öffnen', err);
    }
    if (!ch) {
      this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id: e.v.id });
      t.state = 'cancelled';
      this.updateOut(e);
      return false;
    }
    t.state = 'running';
    t.ch = ch;
    ch.bufferedAmountLowThreshold = BUFFER_LOW;
    ch.addEventListener('close', () => {
      // Nach dem letzten Block schließt der Empfänger: fertig. Vorher: von der Gegenseite oder durch Verbindungsverlust.
      if (t.ch !== ch || t.state !== 'running') return;
      // Alles übergeben und raus (bei 0 Byte sofort): fertig, auch wenn der Empfänger schon vor „open“ schließt.
      this.endOut(e, peerId, t.sent === e.v.size && ch.bufferedAmount === 0 ? 'done' : 'cancelled');
      this.updateOut(e);
    });
    const go = () => {
      void this.pushData(e, peerId, t, ch).catch((err) => {
        if (t.ch !== ch || t.state !== 'running') return;
        console.warn('[plaudr] Dateiübertragung gescheitert', err);
        this.o.mesh.sendFileCtl(peerId, { type: 'file-cancel', id: e.v.id });
        this.endOut(e, peerId, 'cancelled');
        this.updateOut(e);
      });
    };
    if (ch.readyState === 'open') go();
    else ch.addEventListener('open', go, { once: true });
    this.updateOut(e);
    return true;
  }

  private async pushData(e: Out, peerId: string, t: OutPeer, ch: RTCDataChannel): Promise<void> {
    const live = () => t.ch === ch && t.state === 'running';
    const blob = e.v.blob!;
    for (let off = 0; off < e.v.size; off += CHUNK) {
      // Gegendruck: nie mehr als BUFFER_HIGH im Sendepuffer. Hat der Empfänger gebremst, warten bis file-resume
      // oder Ende (ohne Frist: die Platte darf langsam sein).
      for (;;) {
        if (t.paused) await new Promise<void>((r) => (t.resume = r));
        else if (ch.bufferedAmount + CHUNK > BUFFER_HIGH) await this.bufferLow(ch);
        else break;
        if (!live()) return;
      }
      const buf = await blob.slice(off, off + CHUNK).arrayBuffer();
      if (!live()) return;
      ch.send(buf);
      t.sent += buf.byteLength;
      this.updateOut(e);
    }
    // Erst wenn der Puffer leer ist, läuft die Frist: Auf langsamen Wegen dauert das Leeren selbst länger.
    if (ch.bufferedAmount > 0) {
      ch.bufferedAmountLowThreshold = 0;
      while (ch.bufferedAmount > 0) {
        await this.bufferLow(ch);
        if (!live()) return;
      }
    }
    if (!live()) return;
    // Alles ist raus: Jetzt schließt der Empfänger, sobald er size Bytes hat. Sonst nach der Frist selbst.
    t.end = this.setTimer(() => {
      t.end = null;
      if (!live()) return;
      this.endOut(e, peerId, 'done');
      this.updateOut(e);
    }, END_WAIT_MS);
  }

  /** Hebt file-pause auf und weckt ein wartendes pushData. */
  private unpause(t: OutPeer): void {
    t.paused = false;
    const r = t.resume;
    t.resume = null;
    r?.();
  }

  /** Wartet auf bufferedamountlow oder das Ende des Kanals. */
  private bufferLow(ch: RTCDataChannel): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        ch.removeEventListener('bufferedamountlow', done);
        ch.removeEventListener('close', done);
        resolve();
      };
      ch.addEventListener('bufferedamountlow', done);
      ch.addEventListener('close', done);
    });
  }

  /** Gesamtzustand aus den Zuständen je Empfänger, dann melden. */
  private updateOut(e: Out): TransferView {
    const s = [...e.to.values()].map((t) => t.state);
    const has = (x: OutPeerState) => s.includes(x);
    e.v.state =
      has('running') || has('queued') ? 'running'
      : has('waiting') ? 'waiting'
      : has('done') ? 'done'
      : s.every((x) => x === 'declined') ? 'declined'
      : has('cancelled') ? 'cancelled'
      : 'expired';
    e.v.done = [...e.to.values()].reduce((n, t) => n + t.sent, 0);
    return this.changed(e);
  }

  // --- Gemeinsam ---

  private stopTimer(e: Entry): void {
    if (e.timer === null) return;
    this.clearTimer(e.timer as ReturnType<typeof setTimeout>);
    e.timer = null;
  }

  private closeChannel(ch: RTCDataChannel | null): void {
    if (!ch) return;
    try {
      ch.close();
    } catch {
      // schon zu
    }
  }

  /** Meldet eine Kopie, damit die Oberfläche keinen inneren Zustand festhält. */
  private changed(e: Entry): TransferView {
    const v = { ...e.v, peers: [...e.v.peers] };
    if (!this.disposed) this.o.onChange(v);
    return v;
  }
}
