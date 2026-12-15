/** Bildschirmfreigabe (Spec §14.5): Modi, Codec-Reihenfolge und Sender-Werte an einer Stelle. */

/** text: scharfer Text (Auflösung vor Bildrate), motion: Spiele (Bildrate vor Auflösung). */
export type ScreenMode = 'text' | 'motion';
export const SCREEN_MODES: readonly ScreenMode[] = ['text', 'motion'];

/** cap: höchstens je Empfänger, budget: gesamter Upload, auf die Empfänger verteilt (bit/s). */
export const SCREEN_LIMITS = {
  text: { fps: 15, cap: 2_500_000, budget: 6_000_000, degradation: 'maintain-resolution' },
  motion: { fps: 60, cap: 4_000_000, budget: 8_000_000, degradation: 'maintain-framerate' },
} as const satisfies Record<ScreenMode, { fps: number; cap: number; budget: number; degradation: RTCDegradationPreference }>;

export function displayConstraints(mode: ScreenMode): DisplayMediaStreamOptions {
  return { video: { frameRate: { ideal: SCREEN_LIMITS[mode].fps } }, audio: false };
}

export function contentHint(mode: ScreenMode): 'text' | 'motion' {
  return mode;
}

export function isFirefox(ua: string = navigator.userAgent): boolean {
  return /\bFirefox\//.test(ua);
}

/** Rang eines Codecs; kleiner kommt zuerst. Hilfscodecs (rtx, red, ulpfec) bleiben hinten. */
function rank(codec: RTCRtpCodec, firefox: boolean): number {
  const mime = codec.mimeType.toLowerCase();
  const vp9 = mime === 'video/vp9';
  const profile2 = vp9 && /profile-id=2/.test(codec.sdpFmtpLine ?? '');
  if (/\/(rtx|red|ulpfec|flexfec-03)$/.test(mime)) return 9;
  // Firefox drosselt AV1 auf den ausgehandelten Level (etwa 720p), deshalb dort VP9 zuerst.
  if (mime === 'video/av1') return firefox ? 2 : 0;
  if (profile2) return firefox ? 0 : 1;
  if (vp9) return firefox ? 1 : 2;
  return 5;
}

/** AV1, VP9 Profil 2, übriges VP9, Rest; in Firefox VP9 vor AV1. Sonst bleibt die Reihenfolge erhalten. */
export function orderCodecs(codecs: RTCRtpCodec[], firefox: boolean): RTCRtpCodec[] {
  return codecs
    .map((codec, i) => ({ codec, i, r: rank(codec, firefox) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.codec);
}

export function perReceiverBitrate(mode: ScreenMode, receivers: number): number {
  const { cap, budget } = SCREEN_LIMITS[mode];
  return Math.min(cap, Math.floor(budget / Math.max(1, receivers)));
}

/** Setzt Bildrate, Bitrate, Vorrang (niedrig, der Ton hat Vorrang) und was bei Engpass nachgibt. */
export function applySenderParams(p: RTCRtpSendParameters, mode: ScreenMode, receivers: number): RTCRtpSendParameters {
  const lim = SCREEN_LIMITS[mode];
  // Vor dem Aushandeln liefern manche Engines (WebKit) keine Encodings; ein erfundenes lehnt setParameters ab.
  // Dann gilt nur degradationPreference, den Rest holt der Aufrufer nach dem Aushandeln nach.
  p.encodings = p.encodings.map((e) => ({ ...e, maxFramerate: lim.fps, maxBitrate: perReceiverBitrate(mode, receivers), priority: 'low', networkPriority: 'low' }));
  (p as RTCRtpSendParameters & { degradationPreference?: RTCDegradationPreference }).degradationPreference = lim.degradation;
  return p;
}
