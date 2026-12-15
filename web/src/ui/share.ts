import { contentHint, displayConstraints, type ScreenMode } from '../mesh/screen';

type GetDisplay = (c: DisplayMediaStreamOptions) => Promise<MediaStream>;

/**
 * Fragt den Bildschirm an (Spec §14.5). null, wenn der Nutzer den Auswahldialog abbricht oder ablehnt; das ist
 * kein Fehler. Andere Fehler werden weitergereicht.
 */
export async function startShare(mode: ScreenMode, getDisplay: GetDisplay = (c) => navigator.mediaDevices.getDisplayMedia(c)): Promise<MediaStream | null> {
  let stream: MediaStream;
  try {
    stream = await getDisplay(displayConstraints(mode));
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError')) return null;
    throw err;
  }
  for (const t of stream.getVideoTracks()) t.contentHint = contentHint(mode);
  return stream;
}

/** Solange ein Aufruf läuft (etwa der Auswahldialog offen ist), werden weitere ignoriert. */
export function oncePending<A extends unknown[]>(fn: (...a: A) => Promise<void>): (...a: A) => Promise<void> {
  let pending = false;
  return async (...a) => {
    if (pending) return;
    pending = true;
    try {
      await fn(...a);
    } finally {
      pending = false;
    }
  };
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface ShareButtonOptions {
  /** Voreinstellung aus den Einstellungen, im Menü vorausgewählt. */
  mode(): ScreenMode;
  start(mode: ScreenMode): void;
  stop(): void;
}

const LABEL: Record<ScreenMode, [string, string]> = {
  text: ['Scharfer Text', 'Code, Dokumente'],
  motion: ['Spiele', 'flüssige Bewegung'],
};

/** Schließt das Menü bei Klick daneben oder Escape; die Listener hängen einmal je Seite, nicht je Gespräch. */
let closeMenu: (() => void) | null = null;
let guarded = false;
function guardMenu(): void {
  if (guarded) return;
  guarded = true;
  document.addEventListener('pointerdown', (e) => {
    if (!(e.target as Element | null)?.closest('#share, #share-menu')) closeMenu?.();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu?.();
  });
}

/** Knopf „Bildschirm teilen“ in der Fußzeile mit Menü Scharfer Text / Spiele; beim Teilen beendet er ohne Menü. */
export function initShareButton(o: ShareButtonOptions): { setSharing(on: boolean): void } {
  const btn = $<HTMLButtonElement>('share');
  const menu = $('share-menu');
  let sharing = false;
  btn.hidden = !navigator.mediaDevices?.getDisplayMedia;

  const close = () => {
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  const open = () => {
    const pre = o.mode();
    menu.replaceChildren(
      ...(['text', 'motion'] as const).map((m) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'chat-to-item share-item';
        item.dataset.mode = m;
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(m === pre));
        const text = document.createElement('span');
        text.className = 'share-item-text';
        const title = document.createElement('span');
        title.textContent = LABEL[m][0];
        const sub = document.createElement('span');
        sub.className = 'share-item-sub';
        sub.textContent = LABEL[m][1];
        text.append(title, sub);
        item.append(text);
        item.onclick = () => {
          close();
          o.start(m);
        };
        return item;
      }),
    );
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  };
  btn.onclick = () => {
    if (sharing) return o.stop();
    if (menu.hidden) open();
    else close();
  };
  closeMenu = close;
  guardMenu();

  return {
    setSharing(on) {
      sharing = on;
      close();
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
      const label = on ? 'Freigabe beenden' : 'Bildschirm teilen';
      btn.setAttribute('aria-label', label);
      btn.title = label;
      btn.querySelector('.ico-share')!.toggleAttribute('hidden', on);
      btn.querySelector('.ico-share-off')!.toggleAttribute('hidden', !on);
    },
  };
}
