import { expect, test } from 'vitest';
import { applySenderParams, contentHint, displayConstraints, isFirefox, orderCodecs, perReceiverBitrate } from './screen';

const c = (mimeType: string, sdpFmtpLine?: string): RTCRtpCodec => ({ mimeType, clockRate: 90000, ...(sdpFmtpLine ? { sdpFmtpLine } : {}) });
const H264 = c('video/H264', 'profile-level-id=42e01f');
const VP8 = c('video/VP8');
const VP9_0 = c('video/VP9', 'profile-id=0');
const VP9_2 = c('video/VP9', 'profile-id=2');
const AV1 = c('video/AV1');
const RTX = c('video/rtx', 'apt=96');

test('Codec-Reihenfolge: AV1, VP9 Profil 2, VP9, Rest; rtx bleibt am Ende', () => {
  expect(orderCodecs([H264, VP8, VP9_0, VP9_2, AV1, RTX], false)).toEqual([AV1, VP9_2, VP9_0, H264, VP8, RTX]);
});

test('Codec-Reihenfolge in Firefox: VP9 vor AV1', () => {
  expect(orderCodecs([H264, VP8, VP9_0, VP9_2, AV1, RTX], true)).toEqual([VP9_2, VP9_0, AV1, H264, VP8, RTX]);
});

test('Bitrate je Empfänger: Budget geteilt, nach oben begrenzt', () => {
  expect(perReceiverBitrate('text', 1)).toBe(2_500_000);
  expect(perReceiverBitrate('text', 3)).toBe(2_000_000);
  expect(perReceiverBitrate('motion', 1)).toBe(4_000_000);
  expect(perReceiverBitrate('motion', 3)).toBe(2_666_666);
  expect(perReceiverBitrate('text', 0)).toBe(2_500_000);
});

test('Sender-Werte für Spiele', () => {
  const p = applySenderParams({ encodings: [{}] } as unknown as RTCRtpSendParameters, 'motion', 2);
  expect(p.degradationPreference).toBe('maintain-framerate');
  expect(p.encodings[0]).toEqual({ maxFramerate: 60, maxBitrate: 4_000_000, priority: 'low', networkPriority: 'low' });
});

test('Sender-Werte für scharfen Text', () => {
  const p = applySenderParams({ encodings: [{}] } as unknown as RTCRtpSendParameters, 'text', 1);
  expect(p.degradationPreference).toBe('maintain-resolution');
  expect(p.encodings[0]).toMatchObject({ maxFramerate: 15, maxBitrate: 2_500_000 });
});

test('Aufnahme-Wünsche und Inhaltshinweis je Modus, ohne Ton', () => {
  expect(displayConstraints('text')).toEqual({ video: { frameRate: { ideal: 15 } }, audio: false });
  expect(displayConstraints('motion')).toEqual({ video: { frameRate: { ideal: 60 } }, audio: false });
  expect(contentHint('text')).toBe('text');
  expect(contentHint('motion')).toBe('motion');
});

test('Firefox erkennen', () => {
  expect(isFirefox('Mozilla/5.0 (Macintosh; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe(true);
  expect(isFirefox('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0 Safari/537.36')).toBe(false);
});

test('ohne Encodings (vor dem Aushandeln) wird keins erfunden', () => {
  const p = applySenderParams({ encodings: [] } as unknown as RTCRtpSendParameters, 'text', 1);
  expect(p.encodings).toEqual([]);
});
