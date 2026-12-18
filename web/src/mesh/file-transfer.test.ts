import { describe, expect, test } from 'vitest';
import { decideIncoming, formatSize, memoryVerdict, numberedName, pastedName, safeName } from './file-transfer';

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
  test('safeName: nur der letzte Pfadteil, beide Trenner', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('/Users/x/.ssh/id_rsa')).toBe('id_rsa');
    expect(safeName('..\\..\\Windows\\system32\\evil.dll')).toBe('evil.dll');
    expect(safeName('C:\\Users\\x\\a.txt')).toBe('a.txt');
  });
  test('safeName: Richtungs- und Steuerzeichen fallen weg', () => {
    expect(safeName('rechnung\u202efdp.exe')).toBe('rechnungfdp.exe');
    expect(safeName('a\u200e\u2066b\u2069\u200f.txt')).toBe('ab.txt');
    expect(safeName('zei\u0000le\nnbr\u007fuch\u009f.txt')).toBe('zeilenbruch.txt');
  });
  test('safeName: leer oder nur Punkte → datei; führende Punkte weg; Länge gedeckelt', () => {
    expect(safeName('')).toBe('datei');
    expect(safeName('...')).toBe('datei');
    expect(safeName('..')).toBe('datei');
    expect(safeName('a/')).toBe('datei');
    expect(safeName('   ')).toBe('datei');
    expect(safeName('.bashrc')).toBe('bashrc');
    expect(safeName('x'.repeat(300))).toHaveLength(200);
  });
  test('safeName: normaler Name bleibt', () => {
    expect(safeName('Urlaub 2026 (final).tar.gz')).toBe('Urlaub 2026 (final).tar.gz');
    expect(safeName('bild-2026-12-18-101500.png')).toBe('bild-2026-12-18-101500.png');
  });

  test('Windows-Sonderzeichen werden ersetzt', () => {
    expect(safeName('a:b<c>d"e|f?g*h.txt')).toBe('a_b_c_d_e_f_g_h.txt');
  });
  test('Gerätenamen bekommen einen Unterstrich', () => {
    expect(safeName('CON')).toBe('_CON');
    expect(safeName('nul.txt')).toBe('_nul.txt');
    expect(safeName('Com1.tar.gz')).toBe('_Com1.tar.gz');
    expect(safeName('lpt9')).toBe('_lpt9');
    expect(safeName('console.txt')).toBe('console.txt');
    expect(safeName('com0.txt')).toBe('com0.txt');
    expect(safeName('nul .txt')).toBe('_nul .txt');
    expect(safeName('CON  .log')).toBe('_CON  .log');
    expect(safeName('con x.txt')).toBe('con x.txt');
  });
  test('Punkt und Leerzeichen am Ende entfallen', () => {
    expect(safeName('bericht.pdf. . ')).toBe('bericht.pdf');
    expect(safeName('name...')).toBe('name');
    expect(safeName('aux. ')).toBe('_aux');
  });
  test('safeName: höchstens 200 Bytes UTF-8, Endung bleibt, kein halbes Zeichen', () => {
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    const long = safeName('ä'.repeat(300) + '.zip');
    expect(long.endsWith('.zip')).toBe(true);
    expect(bytes(long)).toBeLessThanOrEqual(200);
    expect(long).toBe('ä'.repeat(98) + '.zip');
    const emoji = safeName('😀'.repeat(100));
    expect(bytes(emoji)).toBeLessThanOrEqual(200);
    expect(emoji).toBe('😀'.repeat(50));
    // Endung über 16 Bytes zählt nicht als Endung: es wird einfach hinten gekürzt.
    const longExt = safeName('a.' + 'b'.repeat(300));
    expect(bytes(longExt)).toBe(200);
    expect(longExt.startsWith('a.bbb')).toBe(true);
  });

  test('numberedName', () => {
    expect(numberedName('a.zip', 1)).toBe('a.zip');
    expect(numberedName('a.zip', 2)).toBe('a (2).zip');
    expect(numberedName('archiv.tar.gz', 3)).toBe('archiv.tar (3).gz');
    expect(numberedName('datei', 2)).toBe('datei (2)');
  });
});
