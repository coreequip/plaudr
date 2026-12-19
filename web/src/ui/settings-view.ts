import type { CaptureActivity } from '../audio/messages';
import { listMics, micChoices } from '../audio/devices';
import type { AudioSettings } from '../audio/settings';
import type { Identity } from '../crypto/identity';
import type { PeerView } from '../mesh/mesh';
import { detectOs, type Autostart, type Platform, type Shortcut } from '../platform/platform';
import { recordKey } from '../platform/shortcut';
import { playSound, SOUND_STYLES } from '../audio/cues';
import { SCREEN_MODES } from '../mesh/screen';
import { fingerprintWords } from '../crypto/words';
import { formatSize } from '../mesh/file-transfer';
import { HISTORY_DAYS, type HistoryDays } from '../history/record';
import type { HistoryUsage } from '../history/store';
import { mountBackupPanel, showBackupState } from './backup-panel';
import type { UiPrefs } from './prefs';
import { accentFor } from './theme';
import { wordsOf } from './view';
import { createLedMeter } from './led-meter';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface SettingsOptions {
  audio(): AudioSettings;
  setAudio(p: Partial<AudioSettings>): Promise<void>;
  /** null: kein Pegel verfügbar. */
  activity(): CaptureActivity | null;
  prefs(): UiPrefs;
  /** Vollständige Einstellungen; die Ansicht hält sie selbst, falls der Speicher nichts behält. */
  setPrefs(p: UiPrefs): void;
  name(): string;
  setName(n: string): void;
  identity(): Identity | null;
  /** Die Identität, mit der das laufende Gespräch signiert; außerhalb eines Gesprächs dieselbe wie identity(). */
  identityInUse(): Identity | null;
  /** Andere Teilnehmer des laufenden Gesprächs; leer außerhalb. */
  peers(): PeerView[];
  /** Im Gespräch gilt ein neuer Name erst beim nächsten Beitritt. */
  inCall(): boolean;
  /** Globale Push-to-Talk-Taste; null im Browser. */
  pttShortcut(): Shortcut | null;
  /** Globale Stummtaste; null im Browser. */
  muteShortcut(): Shortcut | null;
  /** Beim Anmelden starten; null im Browser. */
  autostart(): Autostart | null;
  /** Chat-Verlauf auf dem Gerät: Belegung und Löschen von Hand. */
  history(): { usage(): Promise<HistoryUsage>; prune(days: number): Promise<void>; clearAll(): Promise<void> };
  back(): void;
}

export interface SettingsView {
  show(): void;
  hide(): void;
  /** Mikrofonliste neu laden, etwa sobald die Freigabe da ist und es Gerätenamen gibt. */
  refreshMics(): Promise<void>;
  /** Identität hat sich geändert (geladen, gesichert, aus einer Sicherung übernommen). */
  refreshIdentity(): void;
  /** Teilnehmer haben sich geändert (Liste „Im Raum“ mit ihren Wörtern). */
  refreshPeers(): void;
}

/** Farbton des Standardgrüns (#0f5c1a); steht auf dem Regler, solange keiner gewählt ist. */
export const DEFAULT_HUE = 128;

/** „tiger · anker · blume · regen“ */
export const wordsLine = (words: string[]): string => words.join(' · ');

interface PreviewColors {
  bg: string;
  line: string;
  muted: string;
  accent: string;
  accentFg: string;
}

/** Farben der beiden Vorschaukacheln; Flächen wie die Tokens in style.css, Akzent nach Farbton. */
export function previewColors(hue: number | null): { light: PreviewColors; dark: PreviewColors } {
  const light = { bg: '#f6f5f2', line: '#dedcd6', muted: '#6b6a66', accent: '#0f5c1a', accentFg: '#ffffff' };
  const dark = { bg: '#161615', line: '#34332f', muted: '#9b9a95', accent: '#4caf5c', accentFg: '#0d0d0c' };
  if (hue === null) return { light, dark };
  const p = accentFor(hue);
  return {
    light: { ...light, accent: p.light.accent, accentFg: p.light.accentFg },
    dark: { ...dark, accent: p.dark.accent, accentFg: p.dark.accentFg },
  };
}

/** Hinweis bei ungültiger Taste; nennt die Modifikatoren, die acceleratorFrom auf diesem System annimmt. */
export const pttInvalid = (os: Platform['os']): string =>
  os === 'mac'
    ? 'Nimm eine Taste mit ⌥, ⌘, Strg oder Umschalt, oder F13 bis F24.'
    : 'Nimm eine Taste mit Strg, Alt, Umschalt oder Win, oder F13 bis F24.';
export const PTT_TAKEN = 'Diese Taste ist schon vergeben. Nimm eine andere.';
export const PTT_TAKEN_BY_OTHER = 'Diese Taste ist schon für Push-to-Talk belegt.';
export const MUTE_TAKEN_BY_OTHER = 'Diese Taste ist schon für Stumm belegt.';
export const AUTOSTART_READ_FAILED = 'Ob plaudr beim Anmelden startet, ließ sich nicht abfragen.';
export const AUTOSTART_SET_FAILED = 'Das System hat den Start beim Anmelden nicht übernommen.';

const pct = (t: number) => `${Math.round(t * 100)} %`;

/** „Belegt: 34 MB in 6 Räumen“; ohne Einträge ein Hinweis. */
export function historyUsageText(u: HistoryUsage): string {
  if (u.rooms === 0) return 'Noch kein Verlauf gespeichert.';
  return `Belegt: ${formatSize(u.bytes)} in ${u.rooms === 1 ? '1 Raum' : `${u.rooms} Räumen`}`;
}

/** Tage für „Älter als N Tage löschen“: die Auswahl, bei „nie“ 30. */
export const pruneDays = (d: HistoryDays): number => (d === 0 ? 30 : d);
const THEMES: UiPrefs['theme'][] = ['system', 'light', 'dark'];

/** Bildschirm „Einstellungen“ (Spec §7): Push-to-Talk-Hinweis, Mikrofon, Darstellung, Identität, Start. */
export function initSettings(o: SettingsOptions): SettingsView {
  const mic = $<HTMLSelectElement>('mic-select');
  const threshold = $<HTMLInputElement>('vad-threshold');
  const meter = createLedMeter($('settings-leds'));
  const denoise = $<HTMLInputElement>('settings-denoise');
  const hue = $<HTMLInputElement>('hue');
  const nameInput = $<HTMLInputElement>('settings-name');
  const done = $('settings-identity-done');
  const backup = $('backup');
  const restore = $<HTMLDetailsElement>('restore');
  let timer: ReturnType<typeof setInterval> | null = null;
  // Verhindert, dass eine ältere Wortberechnung eine neuere Identität überschreibt.
  let wordsFor: Identity | null = null;
  // Was zuletzt angestoßen wurde, damit die Bestätigung passt.
  let pending: 'backup' | 'restore' | null = null;
  // Einstellungen im Speicher der Ansicht: Wirft localStorage, springen Regler und Knöpfe nicht auf Standard zurück.
  let prefs: UiPrefs = o.prefs();
  const setPrefs = (p: Partial<UiPrefs>) => {
    prefs = { ...prefs, ...p };
    o.setPrefs(prefs);
  };

  const showThreshold = (t: number) => {
    $('vad-threshold-value').textContent = pct(t);
    meter.setThreshold(t);
  };

  // Beim Ziehen am Farbton schreibt die Ansicht den Regler nicht zurück, sonst springt der Griff.
  const renderPrefs = (fromHue = false) => {
    const p = prefs;
    for (const t of THEMES) $(`theme-${t}`).setAttribute('aria-pressed', String(p.theme === t));
    const h = p.hue ?? DEFAULT_HUE;
    if (!fromHue) hue.value = String(h);
    $('hue-value').textContent = `Farbton ${h}°`;
    const colors = previewColors(p.hue);
    for (const [id, c] of [['preview-light', colors.light], ['preview-dark', colors.dark]] as const) {
      const s = $(id).style;
      s.setProperty('--p-bg', c.bg);
      s.setProperty('--p-line', c.line);
      s.setProperty('--p-muted', c.muted);
      s.setProperty('--p-accent', c.accent);
      s.setProperty('--p-accent-fg', c.accentFg);
    }
    $<HTMLInputElement>('auto-join').checked = p.autoJoin;
    for (const t of SOUND_STYLES) $(`sound-${t}`).setAttribute('aria-pressed', String(p.sounds === t));
    for (const m of SCREEN_MODES) $(`screen-${m}`).setAttribute('aria-pressed', String(p.screenMode === m));
    $<HTMLInputElement>('history-on').checked = p.history;
    $<HTMLSelectElement>('history-days').value = String(p.historyDays);
    $('history-prune').textContent = `Älter als ${pruneDays(p.historyDays)} Tage löschen`;
  };

  // Belegung des Verlaufs; eine ältere Abfrage überschreibt keine neuere.
  let usageToken = 0;
  const renderUsage = () => {
    const token = ++usageToken;
    void o.history().usage().catch(() => ({ bytes: 0, rooms: 0 })).then((u) => {
      if (token === usageToken) $('history-usage').textContent = historyUsageText(u);
    });
  };
  const historyDelete = (run: () => Promise<void>) => {
    void run().catch((err) => console.warn('[plaudr] Verlauf nicht gelöscht', err)).then(renderUsage);
  };

  const renderAudio = () => {
    const s = o.audio();
    threshold.value = String(Math.round(s.threshold * 100));
    showThreshold(s.threshold);
    denoise.checked = s.denoise;
  };

  const renderIdentity = () => {
    const stored = o.identity();
    const id = o.identityInUse();
    const words = $('my-words');
    for (const b of ['settings-backup', 'settings-restore']) $<HTMLButtonElement>(b).disabled = !stored;
    // Im Gespräch geladene Sicherung: Das Gespräch signiert weiter mit dem alten Schlüssel, dessen Wörter bleiben stehen.
    $('settings-restore-hint').hidden = !(o.inCall() && stored && id && stored.pub !== id.pub);
    if (!id) {
      wordsFor = null;
      words.textContent = '';
      return;
    }
    if (wordsFor === id) return;
    wordsFor = id;
    void fingerprintWords(id.pub).then((w) => {
      if (wordsFor === id) words.textContent = wordsLine(w);
    });
  };

  // Zum Vergleichen am Telefon: Name und vier Wörter jedes anderen im Gespräch (Spec §4, §7).
  let peersToken = 0;
  const renderPeerWords = () => {
    const peers = o.inCall() ? o.peers().filter((p) => p.pub) : [];
    $('room-words').hidden = peers.length === 0;
    const token = ++peersToken;
    void Promise.all(peers.map((p) => wordsOf(p.pub))).then((all) => {
      if (token !== peersToken) return;
      $('room-words-list').replaceChildren(
        ...peers.map((p, i) => {
          const li = document.createElement('li');
          li.dataset.peer = p.peerId;
          const name = document.createElement('span');
          name.className = 'name';
          name.textContent = p.name || 'Unbekannt';
          const words = document.createElement('span');
          words.className = 'words';
          words.textContent = all[i];
          li.append(name, words);
          return li;
        }),
      );
    });
  };

  const refreshMics = async () => {
    const choices = micChoices(await listMics(), o.audio().deviceId);
    mic.replaceChildren(
      ...choices.map((c) => {
        const opt = document.createElement('option');
        opt.value = c.value;
        opt.textContent = c.label;
        opt.selected = c.selected;
        return opt;
      }),
    );
  };

  mic.onchange = () => void o.setAudio({ deviceId: mic.value || null });
  threshold.oninput = () => {
    const t = Number(threshold.value) / 100;
    showThreshold(t);
    void o.setAudio({ threshold: t });
  };
  denoise.onchange = () => void o.setAudio({ denoise: denoise.checked });

  for (const t of THEMES) {
    $(`theme-${t}`).onclick = () => {
      setPrefs({ theme: t });
      renderPrefs();
    };
  }
  hue.oninput = () => {
    setPrefs({ hue: Number(hue.value) });
    renderPrefs(true);
  };
  $('hue-reset').onclick = () => {
    setPrefs({ hue: null });
    renderPrefs();
  };
  // Eine Klangfarbe wählen spielt sie gleich vor.
  for (const t of SOUND_STYLES) {
    $(`sound-${t}`).onclick = () => {
      setPrefs({ sounds: t });
      renderPrefs();
      playSound('join', t);
    };
  }
  for (const m of SCREEN_MODES) {
    $(`screen-${m}`).onclick = () => {
      setPrefs({ screenMode: m });
      renderPrefs();
    };
  }
  $<HTMLInputElement>('auto-join').onchange = (e) => setPrefs({ autoJoin: (e.target as HTMLInputElement).checked });
  $<HTMLInputElement>('history-on').onchange = (e) => setPrefs({ history: (e.target as HTMLInputElement).checked });
  $<HTMLSelectElement>('history-days').onchange = (e) => {
    const d = Number((e.target as HTMLSelectElement).value) as HistoryDays;
    if (!HISTORY_DAYS.includes(d)) return;
    setPrefs({ historyDays: d });
    renderPrefs();
  };
  $('history-prune').onclick = () => historyDelete(() => o.history().prune(pruneDays(prefs.historyDays)));
  $('history-clear').onclick = () => historyDelete(() => o.history().clearAll());

  // Leer wird nicht übernommen: dann steht wieder der gespeicherte Name da.
  nameInput.onchange = () => {
    const n = nameInput.value.trim();
    if (n) o.setName(n);
    nameInput.value = o.name();
  };

  const openPanel = (what: 'backup' | 'restore') => {
    mountBackupPanel($('backup-slot'));
    pending = what;
    done.hidden = true;
    backup.hidden = false;
    restore.open = what === 'restore';
    // Auf dem Desktop ist das Dateifeld versteckt, dort wählt „Datei wählen“ über den nativen Dialog.
    const file = $<HTMLInputElement>('restore-file').hidden ? 'restore-pick' : 'restore-file';
    $(what === 'backup' ? 'backup-pw' : file).focus();
  };
  $('settings-backup').onclick = () => openPanel('backup');
  $('settings-restore').onclick = () => openPanel('restore');

  // Globale Tasten: im Browser nur der Hinweis (Leertaste, M), im Desktop-Client aufnehmbar. Es läuft höchstens
  // eine Aufnahme; eine Taste, die die andere schon hat, wird nicht genommen.
  const pickers: KeyPicker[] = [];
  const ptt: KeyPicker = keyPicker('ptt', () => o.pttShortcut(), true, () => pickers);
  const muteKey: KeyPicker = keyPicker('mute', () => o.muteShortcut(), false, () => pickers);
  pickers.push(ptt, muteKey);
  ptt.otherTaken = () => muteKey.current();
  ptt.takenText = MUTE_TAKEN_BY_OTHER;
  muteKey.otherTaken = () => ptt.current();
  muteKey.takenText = PTT_TAKEN_BY_OTHER;

  // Start: auf dem Desktop zusätzlich „Beim Anmelden starten (im Tray)“, Zustand vom System.
  const autoBox = $<HTMLInputElement>('autostart');
  const autoError = $('autostart-error');
  const showAutoError = (text: string | null) => {
    autoError.textContent = text ?? '';
    autoError.hidden = !text;
  };
  let autoToken = 0;
  const renderAutostart = () => {
    const a = o.autostart();
    $('autostart-row').hidden = !a;
    if (!a) return;
    const token = ++autoToken;
    autoBox.disabled = true;
    showAutoError(null);
    a.isEnabled()
      .then((on) => {
        if (token === autoToken) autoBox.checked = on;
      })
      .catch((err) => {
        console.warn('[plaudr] Autostart nicht abfragbar', err);
        if (token === autoToken) showAutoError(AUTOSTART_READ_FAILED);
      })
      .finally(() => {
        if (token === autoToken) autoBox.disabled = false;
      });
  };
  autoBox.onchange = () => {
    const a = o.autostart();
    if (!a) return;
    const on = autoBox.checked;
    const token = ++autoToken;
    autoBox.disabled = true;
    showAutoError(null);
    a.set(on)
      .catch((err) => {
        console.warn('[plaudr] Autostart nicht änderbar', err);
        if (token !== autoToken) return;
        autoBox.checked = !on;
        showAutoError(AUTOSTART_SET_FAILED);
      })
      .finally(() => {
        if (token === autoToken) autoBox.disabled = false;
      });
  };

  $('settings-back').onclick = () => o.back();

  return {
    show() {
      renderAudio();
      renderPrefs();
      renderIdentity();
      renderPeerWords();
      for (const p of pickers) p.show();
      renderAutostart();
      renderUsage();
      nameInput.value = o.name();
      $('settings-name-hint').hidden = !o.inCall();
      done.hidden = true;
      void refreshMics();
      if (timer) clearInterval(timer);
      timer = setInterval(() => {
        meter.show(o.activity()?.vad ?? 0);
      }, 50);
    },
    hide() {
      if (timer) clearInterval(timer);
      timer = null;
      pending = null;
      for (const p of pickers) p.stop();
      // Zurück in die Lobby, mit dem Zustand, den sie dort braucht (Pflicht oder Angebot).
      $('lobby-notice').after(backup);
      restore.open = false;
      const id = o.identity();
      if (id) showBackupState(id);
      else backup.hidden = true;
    },
    refreshMics,
    refreshPeers() {
      if (!$('settings').hidden) renderPeerWords();
    },
    refreshIdentity() {
      renderIdentity();
      // Die Karte versteckt sich nach Erfolg selbst (gleich nach diesem Aufruf, daher Microtask);
      // statt einer leeren Stelle steht dann eine kurze Bestätigung da.
      queueMicrotask(() => {
        if (!pending || !backup.hidden || backup.parentElement !== $('backup-slot')) return;
        done.textContent = pending === 'backup' ? 'Schlüssel gesichert.' : 'Sicherung geladen.';
        done.hidden = false;
        pending = null;
      });
    },
  };
}

interface KeyPicker {
  show(): void;
  stop(): void;
  /** Die gespeicherte Taste; null ohne oder im Browser. */
  current(): string | null;
  /** Taste der jeweils anderen Belegung; die nimmt diese nicht. */
  otherTaken: () => string | null;
  takenText: string;
}

/**
 * Aufnahme einer globalen Taste mit den Elementen `${id}-key`, `-record`, `-remove`, `-key-error`, `-desktop` und
 * `-info`. hideInfo: Im Desktop-Client ersetzt die globale Taste den Hinweis für den Browser.
 */
function keyPicker(id: string, shortcut: () => Shortcut | null, hideInfo: boolean, all: () => KeyPicker[]): KeyPicker {
  const keyEl = $(`${id}-key`);
  const record = $<HTMLButtonElement>(`${id}-record`);
  const remove = $<HTMLButtonElement>(`${id}-remove`);
  const keyError = $(`${id}-key-error`);
  let stopRecording: (() => void) | null = null;
  const showKeyError = (text: string | null) => {
    keyError.textContent = text ?? '';
    keyError.hidden = !text;
  };
  const render = () => {
    const k = shortcut();
    if (hideInfo) $(`${id}-info`).hidden = !!k;
    $(`${id}-desktop`).hidden = !k;
    if (!k || stopRecording) return;
    const a = k.current();
    keyEl.textContent = a ? k.label(a) : 'keine Taste';
    keyEl.classList.remove('recording');
    record.textContent = 'Neue Taste aufnehmen';
    record.setAttribute('aria-pressed', 'false');
    remove.disabled = !a;
  };
  const choose = async (k: Shortcut, accel: string | null) => {
    if (accel !== null && accel === self.otherTaken()) return showKeyError(self.takenText);
    record.disabled = remove.disabled = true;
    try {
      const r = await k.set(accel);
      showKeyError(r.ok ? null : PTT_TAKEN);
    } finally {
      record.disabled = false;
      render();
    }
  };
  // Aufnahme: das nächste gültige keydown im Fenster. Abgefangen in der Capture-Phase, damit die Leertaste
  // dabei weder sendet noch den Knopf erneut auslöst.
  const startRecording = (k: Shortcut) => {
    if (stopRecording) return;
    for (const p of all()) if (p !== self) p.stop();
    showKeyError(null);
    keyEl.textContent = '…';
    keyEl.classList.add('recording');
    record.textContent = 'Drück die neue Taste';
    record.setAttribute('aria-pressed', 'true');
    let lastCode = '';
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const step = recordKey(e);
      if (step.kind === 'wait') return;
      if (step.kind === 'invalid') return showKeyError(pttInvalid(detectOs()));
      lastCode = e.code;
      stop();
      addEventListener('keyup', onKeyUp, true);
      if (step.kind === 'key') void choose(k, step.accel);
      else showKeyError(null);
    };
    // Das Loslassen der aufgenommenen Taste soll den fokussierten Knopf nicht wieder auslösen. Danach weg damit,
    // spätestens wenn keine Modifikatortaste mehr gehalten wird: Mit ⌘ gedrückt liefert macOS kein keyup der
    // Haupttaste, und ein hängender Zuhörer würde sonst ein späteres Loslassen der Leertaste verschlucken.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === lastCode) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (e.code === lastCode || !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)) removeEventListener('keyup', onKeyUp, true);
    };
    const stop = () => {
      removeEventListener('keydown', onKeyDown, true);
      stopRecording = null;
      render();
    };
    addEventListener('keydown', onKeyDown, true);
    stopRecording = () => {
      stop();
      removeEventListener('keyup', onKeyUp, true);
    };
  };
  record.onclick = () => {
    const k = shortcut();
    if (k) startRecording(k);
  };
  remove.onclick = () => {
    const k = shortcut();
    stopRecording?.();
    showKeyError(null);
    if (k) void choose(k, null);
  };
  const self: KeyPicker = {
    show() {
      showKeyError(null);
      render();
      // Beim Start von einem anderen Programm belegt: Die Taste bleibt gespeichert, wirkt aber nicht.
      const k = shortcut();
      void k?.ready.then(() => {
        if (!$('settings').hidden && !stopRecording && k.current() && !k.registered()) showKeyError(PTT_TAKEN);
      });
    },
    stop: () => stopRecording?.(),
    current: () => shortcut()?.current() ?? null,
    otherTaken: () => null,
    takenText: PTT_TAKEN,
  };
  return self;
}
