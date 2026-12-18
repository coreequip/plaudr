import { describe, expect, test } from 'vitest';
import type { TransferView } from '../mesh/transfers';
import { entryActions, filesFromClipboard, incapableNotice, offerWarning, pasteName, pasteSendsFiles, saveName, transferLabel } from './chat-files';

const MB = 1024 * 1024;
const view = (p: Partial<TransferView>): TransferView => ({
  id: 'a', dir: 'in', name: 'x.zip', size: 312 * MB, mime: 'application/zip', priv: true,
  peers: ['b'], state: 'offered', done: 0, auto: false, blob: null, savedAs: null, ...p,
});
const nameOf = (id: string) => ({ b: 'Bert', c: 'Cem' })[id] ?? 'Unbekannt';

describe('filesFromClipboard', () => {
  const file = { name: 'image.png' } as File;
  test('nur Text: keine Dateien', () => {
    const dt = { items: [{ kind: 'string', getAsFile: () => null }] } as unknown as DataTransfer;
    expect(filesFromClipboard(dt)).toEqual([]);
  });
  test('Text und Bild: liefert nur die Datei (ob gesendet wird, entscheidet pasteSendsFiles)', () => {
    const dt = { items: [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => file }] } as unknown as DataTransfer;
    expect(filesFromClipboard(dt)).toEqual([file]);
  });
  test('null → []', () => {
    expect(filesFromClipboard(null)).toEqual([]);
  });
});

describe('pasteSendsFiles', () => {
  test('ohne Text: Dateien gehen raus', () => {
    expect(pasteSendsFiles('', ['image.png'])).toBe(true);
    expect(pasteSendsFiles('  \n ', ['image.png'])).toBe(true);
  });
  test('nur eine URL (wie „Bild kopieren“ in Safari/Firefox): Dateien gehen raus', () => {
    expect(pasteSendsFiles(' https://example.org/a/bild.png?x=1 ', ['image.png'])).toBe(true);
    expect(pasteSendsFiles('http://example.org/', ['image.png'])).toBe(true);
  });
  test('nur der Dateiname (Finder-Kopie): Dateien gehen raus', () => {
    expect(pasteSendsFiles('bericht.pdf', ['bericht.pdf'])).toBe(true);
  });
  test('Liste der Dateinamen: Dateien gehen raus', () => {
    expect(pasteSendsFiles('a.pdf\nb c.zip\r\n', ['a.pdf', 'b c.zip'])).toBe(true);
  });
  test('echter Satz: Text wird eingefügt', () => {
    expect(pasteSendsFiles('Hallo Bild', ['image.png'])).toBe(false);
    expect(pasteSendsFiles('siehe https://example.org/', ['image.png'])).toBe(false);
    expect(pasteSendsFiles('ftp://example.org/', ['image.png'])).toBe(false);
  });
  test('mehrzeiliger Text: Text wird eingefügt', () => {
    expect(pasteSendsFiles('Erste Zeile.\nZweite Zeile mit Bild.', ['image.png'])).toBe(false);
    expect(pasteSendsFiles('a.pdf\nnoch was', ['a.pdf'])).toBe(false);
  });
});

describe('transferLabel', () => {
  test('Label je Zustand', () => {
    expect(transferLabel(view({ state: 'running', done: 181 * MB }), nameOf)).toBe('312 MB · 58 %');
    expect(transferLabel(view({ state: 'declined' }), nameOf)).toBe('abgelehnt');
    expect(transferLabel(view({ state: 'cancelled' }), nameOf)).toBe('abgebrochen');
    expect(transferLabel(view({ state: 'cancelled', reason: 'Die Platte kommt nicht hinterher, Übertragung abgebrochen.' }), nameOf))
      .toBe('Die Platte kommt nicht hinterher, Übertragung abgebrochen.');
    expect(transferLabel(view({ state: 'incomplete' }), nameOf)).toBe('unvollständig');
    expect(transferLabel(view({ state: 'expired' }), nameOf)).toBe('verfallen');
    expect(transferLabel(view({ dir: 'out', priv: false, peers: ['b', 'c'], state: 'running', done: 362 * MB }), nameOf)).toBe('an 2 · 58 %');
  });
  test('angeboten, wartend, fertig', () => {
    expect(transferLabel(view({ state: 'offered' }), nameOf)).toBe('312 MB');
    expect(transferLabel(view({ dir: 'out', state: 'waiting' }), nameOf)).toBe('312 MB · wartet auf Bert');
    expect(transferLabel(view({ dir: 'out', priv: false, peers: ['b', 'c'], state: 'waiting' }), nameOf)).toBe('an 2 · wartet');
    expect(transferLabel(view({ state: 'done' }), nameOf)).toBe('312 MB');
    expect(transferLabel(view({ dir: 'out', state: 'done' }), nameOf)).toBe('312 MB · gesendet');
  });
  test('leere Datei: kein Teilen durch null', () => {
    expect(transferLabel(view({ size: 0, state: 'running' }), nameOf)).toBe('0 B · 0 %');
  });
});

describe('entryActions', () => {
  test('je Zustand', () => {
    expect(entryActions(view({ state: 'offered' }))).toEqual(['accept', 'decline']);
    expect(entryActions(view({ state: 'offered', size: 3 * 1024 * MB }))).toEqual(['decline']);
    expect(entryActions(view({ state: 'running' }))).toEqual(['cancel']);
    expect(entryActions(view({ dir: 'out', state: 'waiting' }))).toEqual(['cancel']);
    expect(entryActions(view({ state: 'done' }))).toEqual(['save']);
    for (const state of ['declined', 'cancelled', 'incomplete', 'expired'] as const) expect(entryActions(view({ state }))).toEqual([]);
  });
});

describe('mit Datei-Ziel (Stufe 2)', () => {
  test('mit Ziel: 3 GB annehmbar, keine Warnung', () => {
    const offer3GB = view({ state: 'offered', size: 3 * 1024 * MB });
    expect(entryActions(offer3GB, true)).toEqual(['accept', 'decline']);
    expect(offerWarning(3 * 1024 * MB, true)).toBeNull();
    expect(offerWarning(600 * MB, true)).toBeNull();
    expect(entryActions(offer3GB, false)).toEqual(['decline']);
    expect(offerWarning(3 * 1024 * MB, false)).toBe('Zu groß für diesen Browser.');
  });
  test('gespeichert: kein Speichern-Knopf, Label nennt den Ort', () => {
    const app = view({ state: 'done', done: 312 * MB, savedAs: 'Downloads/x (2).zip' });
    expect(entryActions(app, true)).toEqual([]);
    expect(transferLabel(app, nameOf)).toBe('312 MB · gespeichert in Downloads/x (2).zip');
    const web = view({ state: 'done', done: 312 * MB, savedAs: 'x.zip' });
    expect(entryActions(web, true)).toEqual([]);
    expect(transferLabel(web, nameOf)).toBe('312 MB · gespeichert');
  });
  test('alles empfangen, Ziel wird noch geschrieben: kein Abbrechen mehr', () => {
    const closing = view({ state: 'running', done: 312 * MB });
    expect(entryActions(closing, true)).toEqual([]);
    expect(transferLabel(closing, nameOf)).toBe('312 MB · wird gespeichert …');
    expect(entryActions(view({ state: 'running', done: 1 }), true)).toEqual(['cancel']);
    expect(entryActions(view({ state: 'running', size: 0, done: 0 }), true)).toEqual(['cancel']);
  });
});

describe('offerWarning', () => {
  test('Warnung nach Größe', () => {
    expect(offerWarning(600 * MB)).toBe('Bleibt im Arbeitsspeicher.');
    expect(offerWarning(3 * 1024 * MB)).toBe('Zu groß für diesen Browser.');
    expect(offerWarning(10 * MB)).toBeNull();
  });
});

describe('incapableNotice', () => {
  test('einer, mehrere, keiner', () => {
    expect(incapableNotice(['Bert'])).toBe('Bert bekommt keine Dateien (ältere Version)');
    expect(incapableNotice(['Bert', 'Cem'])).toBe('Bert, Cem bekommen keine Dateien (ältere Version)');
    expect(incapableNotice([])).toBeNull();
  });
});

describe('pasteName', () => {
  const d = new Date(2026, 11, 18, 14, 2, 5);
  test('Zwischenablage ohne echten Namen bekommt bild-…', () => {
    expect(pasteName({ name: 'image.png', type: 'image/png' }, d)).toBe('bild-2026-12-18-140205.png');
    expect(pasteName({ name: '', type: 'image/jpeg' }, d)).toBe('bild-2026-12-18-140205.jpg');
  });
  test('echter Name bleibt', () => {
    expect(pasteName({ name: 'urlaub.jpg', type: 'image/jpeg' }, d)).toBe('urlaub.jpg');
  });
});

describe('saveName', () => {
  test('dekodiertes Bild: Endung passt zum MIME', () => {
    expect(saveName('foto', 'image/png', true)).toBe('foto.png');
    expect(saveName('foto.exe', 'image/png', true)).toBe('foto.exe.png');
    expect(saveName('foto.PNG', 'image/png', true)).toBe('foto.PNG');
    expect(saveName('foto.jpeg', 'image/jpeg', true)).toBe('foto.jpeg');
  });
  test('sonst bleibt der Name', () => {
    expect(saveName('a.bin', 'image/png', false)).toBe('a.bin');
    expect(saveName('a.zip', 'application/zip', true)).toBe('a.zip');
  });
});
