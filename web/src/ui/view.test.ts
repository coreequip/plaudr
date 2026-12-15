import { describe, expect, it } from 'vitest';
import { chatPeersText, initial, peerStateText } from './view';

describe('peerStateText', () => {
  it('Verbindungsprobleme stehen vor stumm geschaltet', () => {
    expect(peerStateText({ state: 'disconnected', muted: true, speaking: false, afk: true })).toBe('unterbrochen');
    expect(peerStateText({ state: 'disconnected', muted: true, speaking: false })).toBe('unterbrochen');
    expect(peerStateText({ state: 'failed', muted: true, speaking: false })).toBe('fehlgeschlagen');
    expect(peerStateText({ state: 'connecting', muted: true, speaking: true })).toBe('verbindet …');
  });
  it('verbunden: stumm geschaltet vor spricht vor verbunden', () => {
    expect(peerStateText({ state: 'connected', muted: true, speaking: true, afk: true })).toBe('abwesend');
    expect(peerStateText({ state: 'connected', muted: true, speaking: true })).toBe('stumm geschaltet');
    expect(peerStateText({ state: 'connected', muted: false, speaking: true })).toBe('spricht');
    expect(peerStateText({ state: 'connected', muted: false, speaking: false })).toBe('verbunden');
  });
});

describe('peerStateText mit Bildschirmfreigabe', () => {
  it('„teilt Bildschirm“ steht hinter spricht, verbunden und stumm, nicht bei Problemen oder abwesend', () => {
    expect(peerStateText({ state: 'connected', muted: false, speaking: false, screen: true })).toBe('verbunden · teilt Bildschirm');
    expect(peerStateText({ state: 'connected', muted: false, speaking: true, screen: true })).toBe('spricht · teilt Bildschirm');
    expect(peerStateText({ state: 'connected', muted: true, speaking: false, screen: true })).toBe('stumm geschaltet · teilt Bildschirm');
    expect(peerStateText({ state: 'connected', muted: true, speaking: false, afk: true, screen: true })).toBe('abwesend');
    expect(peerStateText({ state: 'disconnected', muted: false, speaking: false, screen: true })).toBe('unterbrochen');
  });
});

describe('initial', () => {
  it('nimmt den ersten Buchstaben groß', () => {
    expect(initial(' anna')).toBe('A');
    expect(initial('')).toBe('?');
  });
});

describe('chatPeersText', () => {
  it('nennt Sprecher und Zahl der Teilnehmer', () => {
    expect(chatPeersText([], 0)).toBe('Noch niemand da');
    expect(chatPeersText([], 2)).toBe('2 im Raum');
    expect(chatPeersText(['Bert'], 2)).toBe('Bert spricht · 2 im Raum');
    expect(chatPeersText(['Bert', 'Cem'], 3)).toBe('Bert, Cem sprechen · 3 im Raum');
  });
});
