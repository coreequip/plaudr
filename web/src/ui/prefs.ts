import { SOUND_STYLES, type SoundStyle } from '../audio/cues';
import { HISTORY_DAYS, type HistoryDays } from '../history/record';
import { SCREEN_MODES, type ScreenMode } from '../mesh/screen';

export interface UiPrefs {
  theme: 'system' | 'light' | 'dark';
  hue: number | null;
  autoJoin: boolean;
  /** Klangfarbe der Signaltöne (Spec §14.3), off: keine. */
  sounds: SoundStyle;
  /** Voreinstellung der Bildschirmfreigabe (Spec §14.5). */
  screenMode: ScreenMode;
  /** Chat-Verlauf auf dem Gerät mitschreiben. */
  history: boolean;
  /** Aufbewahrung in Tagen, 0 = nie löschen. */
  historyDays: HistoryDays;
}

export const DEFAULT_PREFS: UiPrefs = { theme: 'system', hue: null, autoJoin: true, sounds: 'glas', screenMode: 'text', history: true, historyDays: 30 };

const KEY = 'plaudr.ui';
const THEMES: readonly UiPrefs['theme'][] = ['system', 'light', 'dark'];

// Farbton ganzzahlig 0 bis 359; 360 zählt als 0, alles andere ist "kein Farbton".
function normalizeHue(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const h = Math.round(v);
  if (h === 360) return 0;
  return h >= 0 && h <= 359 ? h : null;
}

export function loadPrefs(storage?: Storage): UiPrefs {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse((storage ?? localStorage).getItem(KEY) ?? '{}');
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch {
    /* kaputt oder nicht lesbar: Standard */
  }
  const d = DEFAULT_PREFS;
  return {
    theme: THEMES.includes(raw.theme as UiPrefs['theme']) ? (raw.theme as UiPrefs['theme']) : d.theme,
    hue: normalizeHue(raw.hue),
    autoJoin: typeof raw.autoJoin === 'boolean' ? raw.autoJoin : d.autoJoin,
    sounds: SOUND_STYLES.includes(raw.sounds as SoundStyle) ? (raw.sounds as SoundStyle) : d.sounds,
    screenMode: SCREEN_MODES.includes(raw.screenMode as ScreenMode) ? (raw.screenMode as ScreenMode) : d.screenMode,
    history: typeof raw.history === 'boolean' ? raw.history : d.history,
    historyDays: HISTORY_DAYS.includes(raw.historyDays as HistoryDays) ? (raw.historyDays as HistoryDays) : d.historyDays,
  };
}

export function savePrefs(p: UiPrefs, storage?: Storage): void {
  try {
    (storage ?? localStorage).setItem(KEY, JSON.stringify(p));
  } catch {
    /* privater Modus: Einstellungen werden nicht gemerkt */
  }
}
