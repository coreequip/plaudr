import { describe, expect, test } from 'vitest';
import { CUES, cueLength, playCue, presenceCues, type CueId } from './cues';

/** Zeichnet die Aufrufe einer Web-Audio-Attrappe auf: je Oszillator Typ, Startfrequenz und Startzeit. */
function fakeCtx() {
  const oscs: { type: string; freq: number; start: number }[] = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => ({ gain: param(), connect: (n: unknown) => n });
  const ctx = {
    currentTime: 10,
    state: 'running',
    destination: {},
    createGain: node,
    createOscillator() {
      const o = {
        type: 'sine',
        frequency: { ...param(), setValueAtTime: (f: number) => void (o.f = f) },
        f: 0,
        connect: (n: unknown) => n,
        start: (t: number) => oscs.push({ type: o.type, freq: o.f, start: t }),
        stop() {},
      };
      return o;
    },
  };
  return { ctx: ctx as unknown as AudioContext, oscs };
}

describe('Töne', () => {
  test('jeder Ton ist kurz und unterscheidbar', () => {
    const ids = Object.keys(CUES) as CueId[];
    const shapes = ids.map((id) => JSON.stringify(CUES[id].map((n) => [n.f, n.to ?? n.f, n.t])));
    expect(new Set(shapes).size).toBe(ids.length);
    for (const id of ids) expect(cueLength(id)).toBeLessThanOrEqual(450);
  });
  test('kommen steigt, gehen fällt, auflegen hat drei Töne abwärts', () => {
    expect(CUES.join[1].f).toBeGreaterThan(CUES.join[0].f);
    expect(CUES.leave[1].f).toBeLessThan(CUES.leave[0].f);
    expect(CUES.hangup.map((n) => n.f)).toEqual([...CUES.hangup.map((n) => n.f)].sort((a, b) => b - a));
    expect(CUES.hangup).toHaveLength(3);
  });
  test('Glas: Dreieck mit Oktave; Weich: nur Sinus; Aus spielt nichts', () => {
    const glas = fakeCtx();
    playCue(glas.ctx, 'join', 'glas');
    expect(glas.oscs.map((o) => [o.type, o.freq])).toEqual([['triangle', 659], ['triangle', 1318], ['triangle', 880], ['triangle', 1760]]);
    const weich = fakeCtx();
    playCue(weich.ctx, 'join', 'weich');
    expect(weich.oscs.map((o) => o.type)).toEqual(['sine', 'sine']);
    expect(weich.oscs[1].start - weich.oscs[0].start).toBeCloseTo(0.11);
    const aus = fakeCtx();
    playCue(aus.ctx, 'join', 'off');
    expect(aus.oscs).toEqual([]);
  });
});

describe('presenceCues', () => {
  test('kommen und gehen je einmal, auch bei mehreren zugleich', () => {
    expect(presenceCues(new Set(['a']), new Set(['a', 'b', 'c']))).toEqual(['join']);
    expect(presenceCues(new Set(['a', 'b']), new Set([]))).toEqual(['leave']);
    expect(presenceCues(new Set(['a']), new Set(['b']))).toEqual(['join', 'leave']);
    expect(presenceCues(new Set(['a']), new Set(['a']))).toEqual([]);
  });
});
