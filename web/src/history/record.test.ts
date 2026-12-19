import { describe, expect, it } from 'vitest';
import { DAY_MS, msgEntry, pruneBefore, transferEntry } from './record';
import type { TransferView } from '../mesh/transfers';

function view(o: Partial<TransferView> = {}): TransferView {
  return {
    id: 'abc', dir: 'in', name: 'a.png', size: 10, mime: 'image/png', priv: false, peers: ['p1'],
    state: 'done', done: 10, auto: true, blob: null, savedAs: null, ...o,
  };
}

describe('msgEntry', () => {
  it('bildet Nachricht mit key, Text und Absender ab', () => {
    const e = msgEntry('r1', 'm9', 5, { mine: true, who: 'du', priv: true, toName: 'Anna', text: 'hi' });
    expect(e).toEqual({ key: 'r1:m:m9', roomId: 'r1', ts: 5, mine: true, who: 'du', priv: true, toName: 'Anna', text: 'hi' });
  });
});

describe('transferEntry', () => {
  it('liefert null, solange die Übertragung nicht beendet ist', () => {
    for (const state of ['offered', 'waiting', 'running'] as const) {
      expect(transferEntry('r1', 1, view({ state }), 'Bo', null)).toBeNull();
    }
  });
  it('Empfang mit Blob und auto: received, Bild ist der Blob', () => {
    const blob = new Blob(['x']);
    const e = transferEntry('r1', 1, view({ blob }), 'Bo', null)!;
    expect(e.file).toEqual({ name: 'a.png', size: 10, mime: 'image/png', outcome: 'received' });
    expect(e.image).toBe(blob);
    expect(e.mine).toBe(false);
    expect(e.who).toBe('Bo');
  });
  it('Versand: sent, mine, Empfängername aus Parameter', () => {
    const e = transferEntry('r1', 1, view({ dir: 'out', priv: true }), 'du', 'Anna')!;
    expect(e.file!.outcome).toBe('sent');
    expect(e.mine).toBe(true);
    expect(e.priv).toBe(true);
    expect(e.toName).toBe('Anna');
  });
  it('Bild nur bei Bildtyp oder auto', () => {
    const blob = new Blob(['x']);
    expect(transferEntry('r1', 1, view({ blob, auto: false, mime: 'application/zip' }), 'Bo', null)!.image).toBeUndefined();
    expect(transferEntry('r1', 1, view({ blob, auto: false }), 'Bo', null)!.image).toBe(blob);
    expect(transferEntry('r1', 1, view({ blob, auto: true, mime: 'application/zip' }), 'Bo', null)!.image).toBe(blob);
  });
  it('Empfang mit savedAs und ohne Blob: kein Bild', () => {
    const e = transferEntry('r1', 1, view({ savedAs: 'Downloads/a.png' }), 'Bo', null)!;
    expect(e.image).toBeUndefined();
  });
  it('declined, expired, cancelled, incomplete: ohne Bild', () => {
    const blob = new Blob(['x']);
    const o = (state: TransferView['state']) => transferEntry('r1', 1, view({ state, blob }), 'Bo', null)!;
    expect(o('declined').file!.outcome).toBe('declined');
    expect(o('declined').image).toBeUndefined();
    expect(o('expired').file!.outcome).toBe('cancelled');
    expect(o('cancelled').file!.outcome).toBe('cancelled');
    expect(o('incomplete').file!.outcome).toBe('failed');
    expect(o('incomplete').image).toBeUndefined();
  });
  it('gleicher key für dieselbe Übertragung', () => {
    const a = transferEntry('r1', 1, view({ state: 'cancelled' }), 'Bo', null)!;
    const b = transferEntry('r1', 2, view({ state: 'done' }), 'Bo', null)!;
    expect(a.key).toBe('r1:f:abc');
    expect(b.key).toBe(a.key);
  });
});

describe('pruneBefore', () => {
  it('rechnet Tage in eine Grenze um, 0 heißt nie', () => {
    expect(pruneBefore(30, 1_000_000_000)).toBe(1_000_000_000 - 30 * DAY_MS);
    expect(pruneBefore(0, 5)).toBeNull();
  });
});
