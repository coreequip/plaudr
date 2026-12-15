import { expect, test } from 'vitest';
import { startShare } from './share';
import { displayConstraints } from '../mesh/screen';

const fakeStream = () => {
  const track = { contentHint: '' };
  return { track, stream: { getVideoTracks: () => [track] } as unknown as MediaStream };
};

test('startShare fragt mit den Wünschen des Modus und setzt den Inhaltshinweis', async () => {
  const { track, stream } = fakeStream();
  const asked: unknown[] = [];
  const got = await startShare('motion', async (c) => (asked.push(c), stream));
  expect(got).toBe(stream);
  expect(asked).toEqual([displayConstraints('motion')]);
  expect(track.contentHint).toBe('motion');
});

test('Abbruch im Auswahldialog ist kein Fehler: null', async () => {
  expect(await startShare('text', async () => { throw new DOMException('weg', 'NotAllowedError'); })).toBeNull();
  expect(await startShare('text', async () => { throw new DOMException('weg', 'AbortError'); })).toBeNull();
});

test('andere Fehler werden weitergereicht', async () => {
  await expect(startShare('text', async () => { throw new TypeError('kaputt'); })).rejects.toThrow('kaputt');
});

test('oncePending: solange eine Anfrage läuft, werden weitere ignoriert', async () => {
  const { oncePending } = await import('./share');
  let release!: () => void;
  let calls = 0;
  const f = oncePending(async () => {
    calls++;
    await new Promise<void>((r) => (release = r));
  });
  const first = f();
  void f();
  void f();
  expect(calls).toBe(1);
  release();
  await first;
  void f();
  expect(calls).toBe(2);
  release();
});
