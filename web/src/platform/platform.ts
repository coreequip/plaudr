import type { SpeakMode } from '../audio/gate';
import type { FileSink } from '../mesh/transfers';
import { webPlatform } from './web';

export interface AppState {
  inCall: boolean;
  roomTitle: string | null;
  peerCount: number;
  mode: SpeakMode;
  sending: boolean;
  hasMic: boolean;
  /** Abwesend: Mikrofon und Wiedergabe aus (Spec §14.2). */
  afk: boolean;
}

export interface AppActions {
  setMode(m: SpeakMode): void;
  setPressed(b: boolean): void;
  /** Stumm an, oder zurück in den Modus davor (Tray, globale Stummtaste). */
  toggleMute(): void;
  /** Abwesend an oder aus (Tray). */
  toggleAfk(): void;
  /** Verlässt den Raum und löst danach auf, ohne die Seite zu wechseln. */
  leave(): Promise<void>;
  showWindow?(): void;
}

/** Globale Taste (nur Desktop): Push-to-Talk oder Stumm umschalten. */
export interface Shortcut {
  /** Gespeicherte Taste im Tauri-Format, auch wenn sie sich nicht belegen ließ. */
  current(): string | null;
  /** false: Die gespeicherte Taste ist von einem anderen Programm vergeben und wirkt nicht. */
  registered(): boolean;
  label(accel: string): string;
  /** Belegt und speichert die Taste (null entfernt). ok: false heißt vergeben; die bisherige bleibt. */
  set(accel: string | null): Promise<{ ok: boolean }>;
  /** Wird nach jeder Änderung aufgerufen, auch wenn die Registrierung beim Start erst später fertig wird. */
  onChange(cb: () => void): void;
  /** Erfüllt, sobald die gespeicherte Taste beim Start belegt (oder als vergeben erkannt) ist. */
  readonly ready: Promise<void>;
}

/** Beim Anmelden starten (im Tray), nur Desktop. */
export interface Autostart {
  isEnabled(): Promise<boolean>;
  set(on: boolean): Promise<void>;
}

export interface Platform {
  readonly kind: 'web' | 'desktop';
  readonly os: 'mac' | 'windows' | 'other';
  /** false = abgebrochen. */
  saveText(fileName: string, text: string): Promise<boolean>;
  /** Speichert beliebige Bytes unter dem Namen; false = abgebrochen. */
  saveBlob(fileName: string, blob: Blob): Promise<boolean>;
  /**
   * Datei-Ziel für den Empfang direkt auf die Platte; null = Nutzer hat abgebrochen. Fehlt die Methode, gibt
   * es kein Datei-Ziel und der Empfang läuft in den Speicher.
   */
  openSink?(fileName: string, size: number): Promise<FileSink | null>;
  openText(accept: string[]): Promise<{ name: string; text: string } | null>;
  /** Wird bei jedem Wechsel des App-Zustands aufgerufen (Tray, globale Taste). Im Browser leer. */
  update(s: AppState): void;
  /** Nur im Desktop-Client. */
  readonly pttShortcut?: Shortcut;
  /** Nur im Desktop-Client: globale Taste zum Umschalten von Stumm. */
  readonly muteShortcut?: Shortcut;
  /** Nur im Desktop-Client. */
  readonly autostart?: Autostart;
  /**
   * Nur im Desktop-Client: erfüllt, sobald ein Link, mit dem die App gestartet wurde, übernommen ist (das
   * Fragment steht dann schon). Lehnt nie ab. Der erste Seitenaufbau wartet darauf, damit der Link vor dem
   * Auto-Beitritt in den letzten Raum gilt.
   */
  readonly linkReady?: Promise<void>;
  /** Nur im Desktop-Client: öffnet eine http(s)-Adresse im Standardbrowser. */
  openUrl?(url: string): Promise<void>;
}

/** Bezeichnung der wirksamen globalen Taste für den Hinweis am PTT-Knopf; null ohne (oder ohne wirksame) Taste. */
export function activeShortcutLabel(p: Pick<Platform, 'pttShortcut'> | null): string | null {
  const k = p?.pttShortcut;
  const a = k?.current();
  return k && a && k.registered() ? k.label(a) : null;
}

export function isDesktop(w: Window = window): boolean {
  return '__TAURI_INTERNALS__' in w;
}

export function detectOs(userAgent: string = navigator.userAgent): Platform['os'] {
  if (/Mac OS X/.test(userAgent)) return 'mac';
  if (/Windows/.test(userAgent)) return 'windows';
  return 'other';
}

/**
 * Der Desktop-Zweig ist ein eigener Chunk: Das Web-Bündel enthält keinen Tauri-Code. Schlägt das Laden fehl
 * (veralteter Chunk nach einem Deploy, Netz), bleibt es bei der Browser-Plattform; loadPlatform lehnt nie ab.
 */
export async function loadPlatform(actions: AppActions, w: Window = window): Promise<Platform> {
  if (isDesktop(w)) {
    try {
      return (await import('./desktop')).desktopPlatform(actions);
    } catch (err) {
      console.warn('[plaudr] Desktop-Anbindung nicht ladbar, Browser-Verhalten', err);
    }
  }
  return webPlatform();
}
