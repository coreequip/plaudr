import { describe, expect, it } from 'vitest';
import { SPEAKING_HOLD_MS, SpeakingHold } from './speaking';

describe('SpeakingHold', () => {
  it('schaltet sofort ein', () => {
    expect(new SpeakingHold().update({ a: 0.2 }, 0)).toEqual(new Set(['a']));
  });

  it('übersteht kurze Pausen beim Sprechen, ohne zu flackern', () => {
    const h = new SpeakingHold();
    const levels = [0.2, 0.001, 0.003, 0.15, 0, 0, 0, 0.3, 0.002];
    const on = levels.map((l, i) => h.update({ a: l }, i * 100).has('a'));
    expect(on.every(Boolean)).toBe(true);
  });

  it('geht nach dem Nachlauf aus', () => {
    const h = new SpeakingHold();
    h.update({ a: 0.2 }, 0);
    expect(h.update({ a: 0 }, SPEAKING_HOLD_MS - 1).has('a')).toBe(true);
    expect(h.update({ a: 0 }, SPEAKING_HOLD_MS).has('a')).toBe(false);
  });

  it('bleibt in Stille aus und vergisst Gegangene', () => {
    const h = new SpeakingHold();
    expect(h.update({ a: 0 }, 0).size).toBe(0);
    h.update({ a: 0.2, b: 0.2 }, 100);
    // b ist weg und kommt mit Stille zurück: kein alter Nachlauf.
    h.update({ a: 0.2 }, 200);
    expect(h.update({ a: 0.2, b: 0 }, 300)).toEqual(new Set(['a']));
  });
});
