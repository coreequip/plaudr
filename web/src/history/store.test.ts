import { describe, expect, it } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { entryBytes, openHistory, type HistoryEntry } from './store';

// Im Browser global vorhanden, in der Node-Testumgebung nicht.
globalThis.IDBKeyRange = IDBKeyRange;

const entry = (roomId: string, id: string, ts: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  key: `${roomId}:${id}`,
  roomId,
  ts,
  mine: false,
  who: 'anna',
  priv: false,
  toName: null,
  text: id,
  ...extra,
});

async function fresh() {
  return openHistory(new IDBFactory());
}

async function filled() {
  const h = await fresh();
  await h.put(entry('r1', 'b', 20));
  await h.put(entry('r1', 'a', 10));
  await h.put(entry('r1', 'c', 30));
  await h.put(entry('r2', 'x', 15));
  return h;
}

describe('HistoryStore', () => {
  it('put/list liefert einen Raum aufsteigend nach ts', async () => {
    const h = await filled();
    expect((await h.list('r1', 300)).map((e) => e.text)).toEqual(['a', 'b', 'c']);
    expect((await h.list('r2', 300)).map((e) => e.text)).toEqual(['x']);
  });

  it('list mit limit liefert die neuesten, before blättert weiter zurück', async () => {
    const h = await filled();
    const newest = await h.list('r1', 2);
    expect(newest.map((e) => e.text)).toEqual(['b', 'c']);
    expect((await h.list('r1', 2, newest[0].ts)).map((e) => e.text)).toEqual(['a']);
  });

  it('put mit gleichem key überschreibt', async () => {
    const h = await fresh();
    await h.put(entry('r1', 'a', 10, { text: 'alt' }));
    await h.put(entry('r1', 'a', 10, { text: 'neu' }));
    const l = await h.list('r1', 300);
    expect(l).toHaveLength(1);
    expect(l[0].text).toBe('neu');
  });

  it('prune entfernt ts < t in allen Räumen, ts = t bleibt', async () => {
    const h = await filled();
    await h.prune(20);
    expect((await h.list('r1', 300)).map((e) => e.text)).toEqual(['b', 'c']);
    expect(await h.list('r2', 300)).toEqual([]);
  });

  it('clearRoom lässt andere Räume stehen, clearAll leert alles', async () => {
    const h = await filled();
    await h.clearRoom('r1');
    expect(await h.list('r1', 300)).toEqual([]);
    expect(await h.list('r2', 300)).toHaveLength(1);
    await h.clearAll();
    expect(await h.list('r2', 300)).toEqual([]);
  });

  it('usage summiert entryBytes und zählt Räume', async () => {
    const h = await fresh();
    // Gezählt werden: text, who, toName, file.name (je UTF-16-Länge × 2), dazu image.size und 200 je Eintrag.
    const a = entry('r1', 'a', 1, { text: 'hallo', who: 'du', mine: true, image: new Blob([new Uint8Array(1000)]) });
    const b = entry('r2', 'b', 2, { text: undefined, who: 'anna', priv: true, toName: 'bob', file: { name: 'a.txt', size: 5, mime: 'text/plain', outcome: 'received' } });
    await h.put(a);
    await h.put(b);
    const bytesA = 10 + 4 + 1000 + 200; // hallo, du, Bild, Pauschale
    const bytesB = 8 + 6 + 10 + 200; // anna, bob, a.txt, Pauschale (file.size zählt nicht)
    expect(entryBytes(a)).toBe(bytesA);
    expect(entryBytes(b)).toBe(bytesB);
    expect(await h.usage()).toEqual({ bytes: bytesA + bytesB, rooms: 2 });
  });

  it('kaputte Factory: list leer, usage 0, Schreiben lehnt ab, openHistory löst auf', async () => {
    const kaputt = {
      open() {
        throw new Error('kaputt');
      },
    } as unknown as IDBFactory;
    const h = await openHistory(kaputt);
    expect(await h.list('r1', 10)).toEqual([]);
    expect(await h.usage()).toEqual({ bytes: 0, rooms: 0 });
    await expect(h.put(entry('r1', 'a', 1))).rejects.toThrow();
    await expect(h.prune(1)).rejects.toThrow();
    await expect(h.clearRoom('r1')).rejects.toThrow();
    await expect(h.clearAll()).rejects.toThrow();
  });
});
