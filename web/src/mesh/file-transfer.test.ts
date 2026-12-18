import { describe, expect, test } from 'vitest';
import { decideIncoming, formatSize, memoryVerdict, pastedName } from './file-transfer';

const free = { openOffers: 0, autoActive: 0, autoBytes: 0 };

describe('Dateitransfer-Regeln', () => {
  test('kleines Bild: auto, sonst ask', () => {
    expect(decideIncoming({ size: 10 * 1024 * 1024, mime: 'image/png' }, free)).toBe('auto');
    expect(decideIncoming({ size: 10 * 1024 * 1024 + 1, mime: 'image/png' }, free)).toBe('ask');
    expect(decideIncoming({ size: 10, mime: 'image/svg+xml' }, free)).toBe('ask');
    expect(decideIncoming({ size: 10, mime: 'application/zip' }, free)).toBe('ask');
  });
  test('Budget erschöpft: wieder fragen; zu viele Angebote: ablehnen', () => {
    expect(decideIncoming({ size: 10, mime: 'image/png' }, { ...free, autoActive: 2 })).toBe('ask');
    expect(decideIncoming({ size: 2, mime: 'image/png' }, { ...free, autoBytes: 100 * 1024 * 1024 - 1 })).toBe('ask');
    expect(decideIncoming({ size: 10, mime: 'image/png' }, { ...free, openOffers: 20 })).toBe('reject');
  });
  test('Speicher-Grenzen', () => {
    expect(memoryVerdict(500 * 1024 * 1024)).toBe('ok');
    expect(memoryVerdict(500 * 1024 * 1024 + 1)).toBe('warn');
    expect(memoryVerdict(2 * 1024 ** 3 + 1)).toBe('too-big');
  });
  test('Größen deutsch', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(1536)).toBe('1,5 KB');
    expect(formatSize(312 * 1024 * 1024)).toBe('312 MB');
    expect(formatSize(1.2 * 1024 ** 3)).toBe('1,2 GB');
  });
  test('Name eingefügter Bilder', () => {
    expect(pastedName(new Date(2026, 11, 18, 14, 2, 5), 'image/png')).toBe('bild-2026-12-18-140205.png');
    expect(pastedName(new Date(2026, 11, 18, 9, 0, 0), 'image/jpeg')).toBe('bild-2026-12-18-090000.jpg');
  });
});
