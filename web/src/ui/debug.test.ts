import { describe, expect, it } from 'vitest';
import { outputText, playbackText } from './debug';

const ok = { paused: false, muted: false, volume: 1, readyState: 4, track: { readyState: 'live', enabled: true, muted: false } } as const;

describe('playbackText', () => {
  it('meldet laufende Wiedergabe mit Lautstärke', () => {
    expect(playbackText(ok)).toBe('läuft · 100 %');
    expect(playbackText({ ...ok, volume: 0.3 })).toBe('läuft · 30 %');
  });
  it('nennt, was die Wiedergabe verhindert', () => {
    expect(playbackText(null)).toBe('kein Element');
    expect(playbackText({ ...ok, track: null })).toBe('keine Spur');
    expect(playbackText({ ...ok, track: { ...ok.track, readyState: 'ended' } })).toBe('Spur beendet');
    expect(playbackText({ ...ok, paused: true })).toBe('pausiert');
    expect(playbackText({ ...ok, muted: true })).toBe('stumm (Element)');
    expect(playbackText({ ...ok, volume: 0 })).toBe('Lautstärke 0');
    expect(playbackText({ ...ok, readyState: 1 })).toBe('wartet auf Daten · 100 %');
    expect(playbackText({ ...ok, track: { ...ok.track, muted: true } })).toBe('läuft, Spur ohne Daten · 100 %');
  });
});

describe('outputText', () => {
  it('nennt Standard- und Kommunikationsgerät, wenn sie sich unterscheiden', () => {
    const d = (deviceId: string, label: string) => ({ kind: 'audiooutput', deviceId, label }) as MediaDeviceInfo;
    expect(outputText([d('default', 'Standard - Lautsprecher (Realtek)'), d('communications', 'Kommunikation - Headset (Jabra)'), d('x', 'Headset (Jabra)')]))
      .toBe('Ausgabe: Standard - Lautsprecher (Realtek) · Kommunikation - Headset (Jabra)');
    expect(outputText([d('default', 'Standard - Lautsprecher')])).toBe('Ausgabe: Standard - Lautsprecher');
    expect(outputText([d('', '')])).toBe('Ausgabe: Gerätename n. v.');
    expect(outputText([])).toBe('Ausgabe: n. v.');
  });
});
