/**
 * Signaltöne (Spec §14.3): kurze Blips, lokal per Web Audio erzeugt, ohne Audiodateien. Sie gehen auf das
 * Ausgabegerät, nie in die Aufnahmekette.
 */

/** Ein Ton: Frequenz f (Hz), optional gleitend nach to, Start t und Dauer d in ms. */
export interface CueNote {
  f: number;
  to?: number;
  t: number;
  d: number;
}

export type CueId = 'mute-on' | 'mute-off' | 'afk-on' | 'afk-off' | 'join' | 'leave' | 'hangup' | 'message';
export type SoundStyle = 'weich' | 'glas' | 'holz' | 'off';
export const SOUND_STYLES: readonly SoundStyle[] = ['weich', 'glas', 'holz', 'off'];

export const CUES: Record<CueId, CueNote[]> = {
  'mute-on': [{ f: 520, to: 390, t: 0, d: 90 }],
  'mute-off': [{ f: 390, to: 520, t: 0, d: 90 }],
  'afk-on': [{ f: 520, to: 390, t: 0, d: 80 }, { f: 520, to: 390, t: 130, d: 90 }],
  'afk-off': [{ f: 390, to: 520, t: 0, d: 80 }, { f: 390, to: 520, t: 130, d: 90 }],
  join: [{ f: 659, t: 0, d: 90 }, { f: 880, t: 110, d: 130 }],
  leave: [{ f: 880, t: 0, d: 90 }, { f: 659, t: 110, d: 130 }],
  hangup: [{ f: 784, t: 0, d: 90 }, { f: 659, t: 110, d: 90 }, { f: 523, t: 220, d: 180 }],
  message: [{ f: 1175, t: 0, d: 60 }, { f: 1568, t: 70, d: 150 }],
};

/** Klangfarben: Wellenform, Pegel, Ausklang (Faktor auf d) und Anteil der Oktave darüber. */
const STYLES: Record<Exclude<SoundStyle, 'off'>, { wave: OscillatorType; gain: number; decay: number; octave: number }> = {
  weich: { wave: 'sine', gain: 0.5, decay: 1, octave: 0 },
  glas: { wave: 'triangle', gain: 0.35, decay: 1.4, octave: 0.12 },
  holz: { wave: 'sine', gain: 0.6, decay: 0.55, octave: 0.3 },
};

/** Gesamtpegel: leise, die Töne sollen das Gespräch nicht übertönen. */
const LEVEL = 0.2;

/** Länge eines Tons in ms ohne Ausklang. */
export function cueLength(id: CueId): number {
  return CUES[id].reduce((m, n) => Math.max(m, n.t + n.d), 0);
}

/** Spielt einen Ton auf ctx; mit Klangfarbe off nichts. */
export function playCue(ctx: AudioContext, id: CueId, style: SoundStyle): void {
  if (style === 'off') return;
  const v = STYLES[style];
  const out = ctx.createGain();
  out.gain.value = LEVEL * v.gain;
  out.connect(ctx.destination);
  const t0 = ctx.currentTime + 0.02;
  for (const n of CUES[id]) {
    const start = t0 + n.t / 1000;
    const dur = (n.d / 1000) * v.decay;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(1, start + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    env.connect(out);
    const parts: [number, number][] = v.octave ? [[1, 1], [2, v.octave]] : [[1, 1]];
    for (const [mul, amp] of parts) {
      const o = ctx.createOscillator();
      const a = ctx.createGain();
      a.gain.value = amp;
      o.type = v.wave;
      o.frequency.setValueAtTime(n.f * mul, start);
      if (n.to) o.frequency.exponentialRampToValueAtTime(n.to * mul, start + n.d / 1000);
      o.connect(a).connect(env);
      o.start(start);
      o.stop(start + dur + 0.02);
    }
  }
}

let shared: AudioContext | null = null;

/**
 * Spielt einen Ton auf einem gemeinsamen AudioContext der Seite, erst beim ersten Ton angelegt. Ohne Nutzergeste
 * bleibt er angehalten, dann fällt der Ton still aus. Wirft nie.
 */
export function playSound(id: CueId, style: SoundStyle): void {
  if (style === 'off') return;
  try {
    shared ??= new AudioContext();
    if (shared.state === 'suspended') void shared.resume().catch(() => {});
    playCue(shared, id, style);
  } catch (err) {
    console.warn('[plaudr] Ton nicht abspielbar', err);
  }
}

/** Töne für eine geänderte Teilnehmerliste: einmal „kommt“, einmal „geht“, egal wie viele es sind. */
export function presenceCues(before: ReadonlySet<string>, after: ReadonlySet<string>): CueId[] {
  const cues: CueId[] = [];
  if ([...after].some((id) => !before.has(id))) cues.push('join');
  if ([...before].some((id) => !after.has(id))) cues.push('leave');
  return cues;
}
