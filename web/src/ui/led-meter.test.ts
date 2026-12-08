import { describe, expect, it } from 'vitest';
import { ledState, MeterModel, PEAK_HOLD_MS } from './led-meter';

describe('MeterModel', () => {
  it('steigt sofort und fällt gleitend', () => {
    const m = new MeterModel();
    expect(m.update(0.8, 0).level).toBe(0.8);
    const { level } = m.update(0, 100);
    expect(level).toBeLessThan(0.8);
    expect(level).toBeGreaterThan(0.5);
  });

  it('hält die Spitze eine Sekunde und lässt sie dann fallen', () => {
    const m = new MeterModel();
    m.update(0.9, 0);
    let t = 0;
    while (t < PEAK_HOLD_MS) {
      t += 100;
      m.update(0.1, t);
    }
    expect(m.peak).toBe(0.9);
    m.update(0.1, t + 100);
    expect(m.peak).toBeLessThan(0.9);
    for (let i = 0; i < 30; i++) m.update(0.1, t + 200 + i * 100);
    expect(m.peak).toBeCloseTo(0.1);
  });

  it('eine neue, höhere Spitze ersetzt die gehaltene', () => {
    const m = new MeterModel();
    m.update(0.5, 0);
    m.update(0.7, 200);
    expect(m.peak).toBe(0.7);
  });

  it('übersteht ungültige Werte', () => {
    const m = new MeterModel();
    expect(m.update(Number.NaN, 0).level).toBe(0);
    expect(m.update(3, 10).level).toBe(1);
  });
});

describe('ledState', () => {
  it('zählt leuchtende LEDs und markiert die Schwelle', () => {
    expect(ledState(0.5, 0.5, 0.85, 32)).toEqual({ lit: 16, peak: -1, hiFrom: 27 });
  });

  it('zeigt die Spitze nur rechts vom Balken', () => {
    expect(ledState(0.25, 0.9, 0.85, 32).peak).toBe(28);
    expect(ledState(0.9, 0.9, 0.85, 32).peak).toBe(-1);
  });

  it('lässt in Stille keine Spitzen-LED glimmen', () => {
    expect(ledState(0, 0.02, 0.85, 32).peak).toBe(-1);
  });
});
