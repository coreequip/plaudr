/** Zahl der LEDs im Sprachpegel. */
export const LED_COUNT = 32;
/** So lange bleibt die Spitzen-LED stehen, bevor sie fällt. */
export const PEAK_HOLD_MS = 1000;
/** Fallgeschwindigkeit der Spitze nach der Haltezeit, Anteil der Skala je Sekunde. */
const PEAK_FALL_PER_S = 0.9;
/** Rücklauf des Pegels, Anteil der Skala je Sekunde; der Anstieg folgt sofort. */
const RELEASE_PER_S = 1.6;
/** Darunter zeigt die Spitze nichts, damit in Stille keine einzelne LED glimmt. */
const PEAK_MIN = 0.04;

const clamp01 = (x: number) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));

/** Ballistik eines LED-Pegels: sofortiger Anstieg, gleitender Rücklauf, Spitze mit Haltezeit. */
export class MeterModel {
  level = 0;
  peak = 0;
  private peakAt = 0;
  private last: number | null = null;

  update(target: number, now: number): { level: number; peak: number } {
    const t = clamp01(target);
    const dt = this.last === null ? 0 : Math.min(0.1, Math.max(0, now - this.last) / 1000);
    this.last = now;
    this.level = t >= this.level ? t : Math.max(t, this.level - RELEASE_PER_S * dt);
    if (this.level >= this.peak) {
      this.peak = this.level;
      this.peakAt = now;
    } else if (now - this.peakAt > PEAK_HOLD_MS) {
      this.peak = Math.max(this.level, this.peak - PEAK_FALL_PER_S * dt);
    }
    return { level: this.level, peak: this.peak };
  }
}

export interface LedState {
  /** So viele LEDs von links leuchten. */
  lit: number;
  /** Index der Spitzen-LED rechts vom Balken, sonst -1. */
  peak: number;
  /** Ab diesem Index liegen die LEDs auf oder über der Schwelle (gelb). */
  hiFrom: number;
}

export function ledState(level: number, peak: number, threshold: number, n = LED_COUNT): LedState {
  const lit = Math.round(clamp01(level) * n);
  const pi = Math.ceil(clamp01(peak) * n) - 1;
  // Eine LED zählt zur Schwelle, wenn ihre Mitte darauf oder darüber liegt.
  const hiFrom = Math.max(0, Math.ceil(clamp01(threshold) * n - 0.5));
  return { lit, peak: pi >= lit && peak > PEAK_MIN ? pi : -1, hiFrom };
}

export interface LedMeter {
  /** Neuer Messwert (0 bis 1). */
  show(level: number, now?: number): void;
  setThreshold(t: number): void;
}

/** Baut den LED-Pegel in `root`: eine Reihe schmaler LEDs, darunter ein Dreieck an der Schwelle. */
export function createLedMeter(root: HTMLElement, n = LED_COUNT): LedMeter {
  const panel = document.createElement('div');
  panel.className = 'leds-panel';
  const leds = Array.from({ length: n }, () => panel.appendChild(document.createElement('span')));
  for (const l of leds) l.className = 'led';
  const row = document.createElement('div');
  row.className = 'leds-mark-row';
  const mark = row.appendChild(document.createElement('span'));
  mark.className = 'leds-mark';
  root.replaceChildren(panel, row);

  const model = new MeterModel();
  let threshold = 0.85;
  const paint = () => {
    const s = ledState(model.level, model.peak, threshold, n);
    leds.forEach((l, i) => {
      l.classList.toggle('on', i < s.lit);
      l.classList.toggle('peak', i === s.peak);
      l.classList.toggle('hi', i >= s.hiFrom);
    });
    root.dataset.level = model.level.toFixed(2);
  };
  return {
    show(level, now = performance.now()) {
      model.update(level, now);
      paint();
    },
    setThreshold(t) {
      threshold = clamp01(t);
      mark.style.left = `${threshold * 100}%`;
      paint();
    },
  };
}
