import { describe, expect, it } from 'vitest';
import { accentFor, contrast } from './theme';
import { acceleratorFrom } from '../platform/shortcut';
import { DEFAULT_HUE, historyUsageText, previewColors, pruneDays, pttInvalid, wordsLine } from './settings-view';

describe('Einstellungen', () => {
  it('setzt die vier Wörter mit Mittelpunkt zusammen', () => {
    expect(wordsLine(['tiger', 'anker', 'blume', 'regen'])).toBe('tiger · anker · blume · regen');
  });
  it('Vorschau ohne Farbton zeigt das Standardgrün beider Helligkeiten', () => {
    const p = previewColors(null);
    expect(p.light.accent).toBe('#0f5c1a');
    expect(p.dark.accent).toBe('#4caf5c');
  });
  it('Vorschau mit Farbton nimmt die Akzente aus dem Farbthema, lesbar auf der Kachel', () => {
    const p = previewColors(200);
    expect(p.light.accent).toBe(accentFor(200).light.accent);
    expect(p.dark.accent).toBe(accentFor(200).dark.accent);
    expect(contrast(p.light.accent, p.light.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p.dark.accent, p.dark.bg)).toBeGreaterThanOrEqual(4.5);
  });
  it('Standardfarbton liegt beim Standardgrün', () => {
    expect(DEFAULT_HUE).toBe(128);
  });
  it('Hinweis bei ungültiger Taste nennt die Modifikatoren des Systems', () => {
    expect(pttInvalid('mac')).toBe('Nimm eine Taste mit ⌥, ⌘, Strg oder Umschalt, oder F13 bis F24.');
    expect(pttInvalid('windows')).toBe('Nimm eine Taste mit Strg, Alt, Umschalt oder Win, oder F13 bis F24.');
    expect(pttInvalid('other')).toBe(pttInvalid('windows'));
  });
  it('unter Windows nimmt acceleratorFrom genau Strg, Alt, Umschalt und Win an', () => {
    const k = { key: 'p', code: 'KeyP', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
    expect(acceleratorFrom({ ...k, ctrlKey: true }, 'windows')).toBe('CommandOrControl+KeyP');
    expect(acceleratorFrom({ ...k, altKey: true }, 'windows')).toBe('Alt+KeyP');
    expect(acceleratorFrom({ ...k, shiftKey: true }, 'windows')).toBe('Shift+KeyP');
    expect(acceleratorFrom({ ...k, metaKey: true }, 'windows')).toBe('Super+KeyP');
    expect(acceleratorFrom(k, 'windows')).toBeNull();
    expect(acceleratorFrom({ ...k, code: 'F13', key: 'F13' }, 'windows')).toBe('F13');
  });
  it('Belegung des Verlaufs: Größe und Räume, Singular, leer', () => {
    expect(historyUsageText({ bytes: 34 * 1024 * 1024, rooms: 6 })).toBe('Belegt: 34 MB in 6 Räumen');
    expect(historyUsageText({ bytes: 1536, rooms: 1 })).toBe('Belegt: 1,5 KB in 1 Raum');
    expect(historyUsageText({ bytes: 0, rooms: 0 })).toBe('Noch kein Verlauf gespeichert.');
  });
  it('„Älter als N Tage löschen“ folgt der Auswahl, bei „nie“ 30', () => {
    expect([7, 30, 90, 0].map((d) => pruneDays(d as 7 | 30 | 90 | 0))).toEqual([7, 30, 90, 30]);
  });
});
