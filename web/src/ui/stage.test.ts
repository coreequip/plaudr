import { expect, test } from 'vitest';
import { pickShown, whoText, type Share } from './stage';

const sh = (id: string, since: number, mine = false): Share => ({ id, name: id, stream: {} as MediaStream, since, mine });
const self = (since = 1) => sh('self', since, true);

test('ohne Freigabe nichts', () => {
  expect(pickShown(null, [], null)).toBeNull();
  expect(pickShown('B', [], null)).toBeNull();
});

test('nur die eigene: sie ist groß', () => {
  expect(pickShown(null, [self()], self())).toBe('self');
});

test('eine fremde kommt dazu: sie wird groß, auch wenn die eigene lief', () => {
  const b = sh('B', 2);
  expect(pickShown('self', [self(), b], b)).toBe('B');
});

test('die eigene kommt dazu: die gewählte fremde bleibt', () => {
  expect(pickShown('B', [sh('B', 1), self(2)], self(2))).toBe('B');
});

test('eine weitere fremde kommt dazu: sie wird groß', () => {
  const c = sh('C', 3);
  expect(pickShown('B', [sh('B', 1), c], c)).toBe('C');
});

test('die gewählte endet: die jüngste verbleibende fremde wird groß, die eigene nur ohne fremde', () => {
  expect(pickShown('B', [self(1), sh('C', 5)], null)).toBe('C');
  expect(pickShown('B', [self(9), sh('C', 5), sh('D', 7)], null)).toBe('D');
  expect(pickShown('B', [self(9)], null)).toBe('self');
});

test('ohne Änderung bleibt die gewählte', () => {
  expect(pickShown('B', [sh('B', 1), sh('C', 5)], null)).toBe('B');
});

test('Beschriftung: eigene, fremde, fremde mit unterbrochener Verbindung', () => {
  expect(whoText(self())).toBe('Du teilst');
  expect(whoText(sh('Bea', 1))).toBe('Bea teilt');
  expect(whoText({ ...sh('Bea', 1), stalled: true })).toBe('Bea teilt · Verbindung unterbrochen');
});
