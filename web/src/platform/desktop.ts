import { listen } from '@tauri-apps/api/event';
import { downloadDir, join } from '@tauri-apps/api/path';
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem } from '@tauri-apps/api/menu';
import { TrayIcon } from '@tauri-apps/api/tray';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { disable as disableAutostart, enable as enableAutostart, isEnabled as autostartEnabled } from '@tauri-apps/plugin-autostart';
import { getCurrent as currentLinks, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { exists, open as openFile, readTextFile, remove, rename, writeFile, writeTextFile } from '@tauri-apps/plugin-fs';
import { openUrl as openInBrowser } from '@tauri-apps/plugin-opener';
import { register, unregister } from '@tauri-apps/plugin-global-shortcut';
import { exit, relaunch } from '@tauri-apps/plugin-process';
import { check as checkUpdate } from '@tauri-apps/plugin-updater';
import macIdlePng from '../../../desktop/src-tauri/icons/tray-mac@2x.png?inline';
import macSendingPng from '../../../desktop/src-tauri/icons/tray-mac-sending@2x.png?inline';
import winIdlePng from '../../../desktop/src-tauri/icons/tray-win.png?inline';
import winSendingPng from '../../../desktop/src-tauri/icons/tray-win-sending.png?inline';
import { numberedName } from '../mesh/file-transfer';
import type { FileSink } from '../mesh/transfers';
import { secretFromHash } from '../room/link';
import { secretFromDeepLink } from './deep-link';
import { createShortcut, loadDesktopPrefs, saveDesktopPrefs } from './desktop-prefs';
import { activeShortcutLabel, detectOs, type AppActions, type AppState, type Autostart, type Platform } from './platform';
import { GlobalPtt, GlobalToggle, type ShortcutApi } from './shortcut';
import { trayModel, type TrayItemId, type TrayModel } from './tray-model';
import { startUpdater, UPDATE_BUTTON, UPDATE_FAILED, updateText } from './updater';
import { webPlatform } from './web';

/** Anbindung an tauri-plugin-global-shortcut. Nur dieser Chunk darf @tauri-apps laden. */
const shortcutApi: ShortcutApi = {
  async register(accel, cb) {
    // Nach einem Neuladen der Seite hält die App die Taste noch fest; ohne Abmelden scheitert die Registrierung.
    await unregister(accel).catch(() => {});
    await register(accel, (e) => cb(e.state));
  },
  unregister: (accel) => unregister(accel),
};

/** Ereignis aus lib.rs: Cmd+Q, Beenden über das Dock oder Abmelden des Systems. */
const QUIT_EVENT = 'plaudr://quit';
/** So lange darf das Verlassen des Raums das Beenden oder den Wechsel zu den Räumen höchstens aufhalten. */
const LEAVE_TIMEOUT_MS = 1000;
/** So lange bleibt das Fenster beim ersten Schließen mit dem Hinweis offen. */
const NOTICE_MS = 2000;
const TRAY_ID = 'plaudr';
/** So lange steht der Hinweis zu einem ungültigen Link im Fenster. */
const LINK_NOTICE_MS = 4000;
/** sessionStorage: zuletzt übernommene Links. getCurrent liefert sie nach jedem Neuladen der Seite wieder. */
const HANDLED_LINKS_KEY = 'plaudr.deepLink';
export const INVALID_LINK = 'Das ist kein plaudr-Link.';
const BACKUP_FILTER = 'plaudr-Sicherung';

/** Autostart über tauri-plugin-autostart; lib.rs startet ihn mit --hidden (im Tray). */
const autostart: Autostart = {
  isEnabled: () => autostartEnabled(),
  set: (on) => (on ? enableAutostart() : disableAutostart()),
};

/** Fragt nach dem Ziel (ohne Filter, der Name ist nur der Vorschlag) und schreibt die Bytes; false = abgebrochen. */
export async function saveBlobDialog(fileName: string, blob: Blob): Promise<boolean> {
  const path = await saveDialog({ defaultPath: fileName });
  if (!path) return false;
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  return true;
}

/** So viel sammelt downloadSink, bevor es schreibt: ein IPC-Aufruf je 64-KB-Block wäre zu langsam. */
const SINK_BATCH = 1 << 20;
/** Höchste Nummer für „ (n)“; darüber scheitert das Ziel statt endlos zu suchen. */
const NAME_TRIES = 1000;
/** Endgültige Pfade laufender Empfänge: Zwei gleichnamige Dateien zugleich bekommen verschiedene Namen. */
const reservedPaths = new Set<string>();
/** Aufräumen, das nie wirft (auch nicht synchron). */
async function quietly(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch {
    // schon zu oder schon weg
  }
}

/**
 * Datei-Ziel im Download-Ordner, ohne Dialog: schreibt nach „<Name>.part“ und benennt beim close um.
 * Ist der Name (oder sein .part) vergeben, kommt „ (2)“, „ (3)“ … vor die letzte Endung.
 */
export async function downloadSink(
  fileName: string,
  deps = { downloadDir, join, exists, open: openFile, rename, remove },
): Promise<FileSink> {
  const dir = await deps.downloadDir();
  let name = '';
  let path = '';
  for (let n = 1; ; n++) {
    if (n > NAME_TRIES) throw new Error(`kein freier Name für ${fileName}`);
    name = numberedName(fileName, n);
    path = await deps.join(dir, name);
    if (reservedPaths.has(path)) continue;
    // Vor dem ersten await vormerken, sonst greift ein zweiter Empfang denselben Namen.
    reservedPaths.add(path);
    if (!(await deps.exists(path)) && !(await deps.exists(`${path}.part`))) break;
    reservedPaths.delete(path);
  }
  const part = `${path}.part`;
  const finalPath = path;
  let handle: Awaited<ReturnType<typeof openFile>>;
  try {
    handle = await deps.open(part, { write: true, create: true, truncate: true });
  } catch (err) {
    reservedPaths.delete(finalPath);
    throw err;
  }
  let buffered: Uint8Array[] = [];
  let bufferedBytes = 0;

  async function flush() {
    if (bufferedBytes === 0) return;
    const batch = new Uint8Array(bufferedBytes);
    let at = 0;
    for (const b of buffered) {
      batch.set(b, at);
      at += b.byteLength;
    }
    buffered = [];
    bufferedBytes = 0;
    // write darf weniger schreiben als übergeben; dann den Rest nachschieben.
    for (let off = 0; off < batch.byteLength; ) {
      const n = await handle.write(batch.subarray(off));
      if (!(n > 0)) throw new Error('Schreiben in die Datei stockt');
      off += n;
    }
  }
  /** Schließt und löscht das .part; wirft nie. */
  async function discard() {
    await quietly(() => handle.close());
    await quietly(() => deps.remove(part));
    reservedPaths.delete(finalPath);
  }

  return {
    label: `Downloads/${name}`,
    async write(chunk) {
      buffered.push(new Uint8Array(chunk));
      bufferedBytes += chunk.byteLength;
      if (bufferedBytes >= SINK_BATCH) await flush();
    },
    async close() {
      try {
        await flush();
        await handle.close();
      } catch (err) {
        await discard();
        throw err;
      }
      try {
        await deps.rename(part, finalPath);
      } catch (err) {
        await quietly(() => deps.remove(part));
        throw err;
      } finally {
        reservedPaths.delete(finalPath);
      }
    },
    async abort() {
      buffered = [];
      bufferedBytes = 0;
      await discard();
    },
  };
}

/** Dateiname am Ende eines Pfads (macOS „/“, Windows „\\“). */
const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

const OUT_OF_CALL: AppState = { inCall: false, roomTitle: null, peerCount: 0, mode: 'ptt', sending: false, hasMic: false, afk: false };

/** PNG aus einer data:-URL als Zahlenliste, wie sie JsImage::Bytes über die IPC erwartet. */
function pngBytes(dataUrl: string): number[] {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  return Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Desktop-Client: globale Push-to-Talk-Taste, Tray, Fenster schließen in den Tray, plaudr://-Links,
 * Autostart, die Sicherungsdatei über native Dialoge und Updates.
 */
export function desktopPlatform(actions: AppActions): Platform {
  const web = webPlatform();
  const os = detectOs();
  let state: AppState | null = null;
  const ptt = new GlobalPtt(shortcutApi, (b) => actions.setPressed(b), () => !!state?.inCall && state.mode === 'ptt' && !state.afk);
  const pttShortcut = createShortcut(ptt, os, 'pttShortcut');
  const mute = new GlobalToggle(shortcutApi, () => actions.toggleMute(), () => !!state?.inCall && state.hasMic);
  const muteShortcut = createShortcut(mute, os, 'muteShortcut');
  const win = getCurrentWindow();
  const hide = () => void win.hide().catch((err) => console.warn('[plaudr] Fenster verstecken fehlgeschlagen', err));

  // Fenster schließen = in den Tray. Beim ersten Mal bleibt es kurz mit einem Hinweis offen.
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  const dropNotice = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    document.querySelector('.tray-notice')?.remove();
  };
  const hideToTray = () => {
    if (loadDesktopPrefs().trayNoticeShown) return hide();
    saveDesktopPrefs({ trayNoticeShown: true });
    const n = document.createElement('div');
    n.className = 'tray-notice';
    n.setAttribute('role', 'status');
    n.textContent = 'plaudr läuft im Tray weiter.';
    document.body.append(n);
    hideTimer = setTimeout(() => {
      dropNotice();
      hide();
    }, NOTICE_MS);
  };
  void win
    .onCloseRequested((e) => {
      e.preventDefault();
      // Ein zweites Schließen während des Hinweises versteckt sofort.
      if (hideTimer) {
        dropNotice();
        return hide();
      }
      hideToTray();
    })
    .catch((err) => console.warn('[plaudr] Schließen in den Tray nicht verfügbar', err));

  const showWindow = () => {
    dropNotice();
    void (async () => {
      await win.show();
      await win.unminimize();
      await win.setFocus();
    })().catch((err) => console.warn('[plaudr] Fenster zeigen fehlgeschlagen', err));
  };

  /** Verlässt den Raum, wartet darauf aber höchstens LEAVE_TIMEOUT_MS; lehnt nie ab. */
  const leaveAtMost = () =>
    Promise.race([
      actions.leave().catch((err) => console.warn('[plaudr] Verlassen fehlgeschlagen', err)),
      new Promise<void>((r) => setTimeout(r, LEAVE_TIMEOUT_MS)),
    ]);

  // Beenden: erst den Raum verlassen, damit die anderen dich sofort gehen sehen (keine Gnadenfrist), höchstens 1 s.
  let quitting: Promise<void> | null = null;
  const quit = () =>
    (quitting ??= (async () => {
      await leaveAtMost();
      await exit(0);
    })().catch((err) => {
      // Ohne Beenden bliebe jeder weitere Klick wirkungslos: beim nächsten Mal neu versuchen.
      console.warn('[plaudr] Beenden fehlgeschlagen', err);
      quitting = null;
    }));

  // Raum verlassen aus dem Tray endet wie „Verlassen“ im Fenster bei den Räumen, auch wenn das Verlassen hängt.
  const leaveRoom = async () => {
    await leaveAtMost();
    location.assign(location.pathname);
  };

  void listen(QUIT_EVENT, () => void quit()).catch((err) => console.warn('[plaudr] Beenden-Ereignis nicht verfügbar', err));

  const tray = createTray(os, () => activeShortcutLabel({ pttShortcut }), {
    mute: () => actions.toggleMute(),
    afk: () => actions.toggleAfk(),
    auto: () => actions.setMode((state ?? OUT_OF_CALL).mode === 'vad' ? 'ptt' : 'vad'),
    show: showWindow,
    leave: () => void leaveRoom(),
    quit: () => void quit(),
  });
  pttShortcut.onChange(() => tray.refresh());

  // Deep-Links (Spec §8, Link-Übernahme). Eine zweite Instanz gibt ihren Link über lib.rs an diese weiter,
  // er kommt also immer hier an. Gültig: Fenster nach vorn und in den Raum; ein laufendes Gespräch wird erst
  // verlassen, der Fragmentwechsel lädt dann neu (main.ts). Ungültig, auch plaudr://quit: nur ein Hinweis.
  let linkNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  const linkNotice = () => {
    document.querySelector('.link-notice')?.remove();
    if (linkNoticeTimer) clearTimeout(linkNoticeTimer);
    const n = document.createElement('div');
    n.className = 'link-notice';
    n.setAttribute('role', 'status');
    n.textContent = INVALID_LINK;
    document.body.append(n);
    linkNoticeTimer = setTimeout(() => n.remove(), LINK_NOTICE_MS);
  };
  const markHandled = (key: string) => {
    try {
      sessionStorage.setItem(HANDLED_LINKS_KEY, key);
    } catch {
      /* ohne sessionStorage: nach einem Neuladen käme der Startlink noch einmal, er führt in denselben Raum */
    }
  };
  const wasHandled = (key: string) => {
    try {
      return sessionStorage.getItem(HANDLED_LINKS_KEY) === key;
    } catch {
      return false;
    }
  };
  // Nacheinander, damit zwei schnelle Links nicht beide ein Verlassen anstoßen; der letzte gewinnt.
  let linkQueue: Promise<void> = Promise.resolve();
  // Während ein Update installiert wird, kein Gespräch beginnen: Der letzte Link wartet, scheitert das Update,
  // wird er danach übernommen; sonst geht er mit dem Neustart verloren.
  let updating = false;
  let deferredLinks: string[] | null = null;
  const openLinks = (urls: string[]) =>
    (linkQueue = linkQueue.then(async () => {
      if (updating) return void (deferredLinks = urls);
      markHandled(JSON.stringify(urls));
      const secret = urls.map(secretFromDeepLink).find((x) => x !== null) ?? null;
      showWindow();
      if (!secret) return linkNotice();
      if (secretFromHash(location.hash) === secret) return;
      if (state?.inCall) await leaveAtMost();
      location.hash = secret;
    }));
  void onOpenUrl((urls) => void openLinks(urls)).catch((err) => console.warn('[plaudr] Deep-Links nicht verfügbar', err));
  // Link vom Start der App (macOS: Apple-Ereignis, Windows: Argument). Nach einem Neuladen derselbe wie zuvor:
  // dann nicht noch einmal, sonst führte etwa „Verlassen“ gleich wieder in den Raum.
  const linkReady = currentLinks()
    .then((urls) => {
      if (urls?.length && !wasHandled(JSON.stringify(urls))) return openLinks(urls);
    })
    .catch((err) => console.warn('[plaudr] Startlink nicht lesbar', err));

  // Updates: Hinweis mit Knopf auf dem Startbildschirm, nie im Gespräch. Installiert wird erst auf Klick.
  const updater = startUpdater({
    check: checkUpdate,
    relaunch,
    // Der Gesprächsbildschirm steht schon, bevor main.ts den ersten Zustand meldet (Mikrofon, TURN).
    inCall: () => !!state?.inCall || document.getElementById('call')?.hidden === false,
    leave: leaveAtMost,
    show: showUpdate,
    failed: () => {
      const card = document.getElementById('update');
      if (!card || document.getElementById('update-error')) return;
      const err = document.createElement('span');
      err.id = 'update-error';
      err.className = 'field-error';
      err.setAttribute('role', 'alert');
      err.textContent = UPDATE_FAILED;
      card.append(err);
    },
    busy: (on) => {
      updating = on;
      const b = document.querySelector<HTMLButtonElement>('#update-install');
      if (b) b.disabled = on;
      // Ein neuer Versuch nimmt den alten Fehlerhinweis weg.
      if (on) document.getElementById('update-error')?.remove();
      // Alles sperren (Klick und Tastatur), damit bis zum Neustart niemand einem Raum beitritt.
      const main = document.querySelector('main');
      if (main) main.inert = on;
      document.querySelector('.update-overlay')?.remove();
      if (on) {
        const o = document.createElement('div');
        o.className = 'update-overlay';
        o.setAttribute('role', 'status');
        o.textContent = 'Update wird installiert …';
        document.body.append(o);
      } else if (deferredLinks) {
        const urls = deferredLinks;
        deferredLinks = null;
        void openLinks(urls);
      }
    },
  });
  function showUpdate(version: string | null): void {
    let card = document.getElementById('update');
    if (!version) return void card?.remove();
    if (!card) {
      card = document.createElement('div');
      card.id = 'update';
      card.className = 'card update-card';
      card.setAttribute('role', 'status');
      const text = document.createElement('span');
      text.id = 'update-text';
      const button = document.createElement('button');
      button.id = 'update-install';
      button.className = 'primary';
      button.textContent = UPDATE_BUTTON;
      button.onclick = () => void updater.install();
      card.append(text, button);
      document.querySelector('#start > header')?.after(card);
    }
    card.querySelector('#update-text')!.textContent = updateText(version);
  }

  return {
    ...web,
    kind: 'desktop',
    os,
    pttShortcut,
    muteShortcut,
    autostart,
    linkReady,
    async openUrl(url) {
      // Die Rechte erlauben ohnehin nur http und https; hier fällt alles andere schon vor dem Aufruf weg.
      if (/^https?:\/\//i.test(url)) await openInBrowser(url);
    },
    async saveText(fileName, text) {
      const path = await saveDialog({ defaultPath: fileName, filters: [{ name: BACKUP_FILTER, extensions: ['plaudr-key'] }] });
      if (!path) return false;
      await writeTextFile(path, text);
      return true;
    },
    saveBlob: saveBlobDialog,
    openSink: (fileName) => downloadSink(fileName),
    async openText(accept) {
      const extensions = accept.map((a) => a.replace(/^\./, ''));
      const path = await openDialog({ multiple: false, directory: false, filters: [{ name: BACKUP_FILTER, extensions }] });
      if (typeof path !== 'string') return null;
      return { name: baseName(path), text: await readTextFile(path) };
    },
    update(s) {
      state = s;
      // Moduswechsel oder Gespräch verlassen: Die Taste darf nicht „gedrückt“ hängen bleiben.
      if (!s.inCall || s.mode !== 'ptt' || s.afk) ptt.release();
      tray.update(s);
      updater.refresh();
    },
  };
}

interface TrayUi {
  tray: TrayIcon;
  menu: Menu;
  header: MenuItem;
  status: MenuItem;
  statusShown: boolean;
  items: Record<TrayItemId, MenuItem | CheckMenuItem>;
  /** Häkchen an „Automatisch sprechen“ zuletzt gesetzt; null erzwingt das nächste Setzen. */
  autoChecked: boolean | null;
}

/**
 * Tray-Symbol mit Menü. Änderungen laufen nacheinander und setzen nur, was sich gegenüber dem
 * zuletzt angezeigten Stand geändert hat. Fehler (etwa ohne Tray) bleiben Warnungen.
 */
function createTray(
  os: Platform['os'],
  pttLabel: () => string | null,
  on: Record<TrayItemId, () => void>,
) {
  let state: AppState = OUT_OF_CALL;
  let ui: TrayUi | null = null;
  let shown: TrayModel | null = null;
  let busy = false;
  let dirty = false;

  const icons =
    os === 'mac'
      ? { idle: pngBytes(macIdlePng), sending: pngBytes(macSendingPng) }
      : { idle: pngBytes(winIdlePng), sending: pngBytes(winSendingPng) };

  async function build(): Promise<TrayUi> {
    const m = trayModel(state, pttLabel());
    const header = await MenuItem.new({ id: 'tray-header', text: m.header, enabled: false });
    const status = await MenuItem.new({ id: 'tray-status', text: m.status || ' ', enabled: false });
    const items = {} as TrayUi['items'];
    for (const it of m.items) {
      const opts = { id: `tray-${it.id}`, text: it.label, enabled: it.enabled, action: () => clicked(it.id) };
      items[it.id] = it.id === 'auto' ? await CheckMenuItem.new({ ...opts, checked: state.mode === 'vad' }) : await MenuItem.new(opts);
    }
    const sep = () => PredefinedMenuItem.new({ item: 'Separator' });
    const menu = await Menu.new({
      items: [
        header,
        ...(m.status ? [status] : []),
        await sep(),
        items.mute,
        items.auto,
        items.afk,
        items.show,
        await sep(),
        items.leave,
        items.quit,
      ],
    });
    // Nach einem Neuladen der Seite steht das Symbol der vorigen noch da; seine Menü-Rückrufe sind tot.
    await TrayIcon.removeById(TRAY_ID).catch(() => {});
    const tray = await TrayIcon.new({
      id: TRAY_ID,
      menu,
      icon: icons[m.icon],
      iconAsTemplate: os === 'mac' && m.icon === 'idle',
      tooltip: m.tooltip,
      // Unter Windows zeigt der Linksklick das Fenster, das Menü kommt mit Rechtsklick.
      showMenuOnLeftClick: os !== 'windows',
      action: (e) => {
        if (os === 'windows' && e.type === 'Click' && e.button === 'Left' && e.buttonState === 'Up') on.show();
      },
    });
    shown = m;
    return { tray, menu, header, status, statusShown: !!m.status, items, autoChecked: state.mode === 'vad' };
  }

  function clicked(id: TrayItemId): void {
    // Ein Häkchen setzt das System beim Klick selbst; der Zustand entscheidet beim nächsten Abgleich.
    if (ui) ui.autoChecked = null;
    on[id]();
    void sync();
  }

  async function apply(u: TrayUi, m: TrayModel, autoChecked: boolean): Promise<void> {
    const p = shown;
    if (!p || p.header !== m.header) await u.header.setText(m.header);
    if (!p || p.status !== m.status) {
      if (m.status) {
        await u.status.setText(m.status);
        if (!u.statusShown) {
          await u.menu.insert(u.status, 1);
          u.statusShown = true;
        }
      } else if (u.statusShown) {
        await u.menu.remove(u.status);
        u.statusShown = false;
      }
    }
    for (const it of m.items) {
      const old = p?.items.find((o) => o.id === it.id);
      if (!old || old.label !== it.label) await u.items[it.id].setText(it.label);
      if (!old || old.enabled !== it.enabled) await u.items[it.id].setEnabled(it.enabled);
    }
    if (u.autoChecked !== autoChecked) {
      await (u.items.auto as CheckMenuItem).setChecked(autoChecked);
      u.autoChecked = autoChecked;
    }
    if (!p || p.tooltip !== m.tooltip) await u.tray.setTooltip(m.tooltip);
    if (!p || p.icon !== m.icon) {
      // macOS: Ruhe als Template (das System färbt), Senden in Farbe; beides in einem Aufruf ohne Flackern.
      if (os === 'mac') await u.tray.setIconWithAsTemplate(icons[m.icon], m.icon === 'idle');
      else await u.tray.setIcon(icons[m.icon]);
    }
    shown = m;
  }

  async function sync(): Promise<void> {
    if (!ui) return;
    if (busy) return void (dirty = true);
    busy = true;
    try {
      do {
        dirty = false;
        await apply(ui, trayModel(state, pttLabel()), state.mode === 'vad');
      } while (dirty);
    } catch (err) {
      console.warn('[plaudr] Tray-Abgleich fehlgeschlagen', err);
    } finally {
      busy = false;
    }
  }

  void build()
    .then((u) => {
      ui = u;
      return sync();
    })
    .catch((err) => console.warn('[plaudr] Tray nicht verfügbar', err));

  return {
    update(s: AppState) {
      state = s;
      void sync();
    },
    refresh: () => void sync(),
  };
}
