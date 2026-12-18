/** Bühne für geteilte Bildschirme (Spec §14.5): ein großes Bild, Umschalten per Chip, Vollbild, Bild-im-Bild. */

/**
 * Eine laufende Freigabe; id 'self' ist die eigene. since: Startzeit, für „die jüngste“. stalled: die Verbindung zum
 * Teilenden ist unterbrochen, das Bild steht; die Freigabe bleibt, damit sie nach der Rückkehr weiterläuft.
 */
export type Share = { id: string; name: string; stream: MediaStream; since: number; mine: boolean; stalled?: boolean };

/** Beschriftung unten links im Bild. */
export function whoText(s: Share): string {
  if (s.mine) return 'Du teilst';
  return s.stalled ? `${s.name} teilt · Verbindung unterbrochen` : `${s.name} teilt`;
}

/**
 * Welche Freigabe groß ist: Eine neue fremde wird groß; die eigene nur, wenn sonst niemand teilt; endet die
 * gewählte, wird die jüngste verbleibende fremde groß.
 */
export function pickShown(current: string | null, shares: Share[], added: Share | null): string | null {
  if (shares.length === 0) return null;
  if (added && !added.mine && shares.some((s) => s.id === added.id)) return added.id;
  if (current !== null && shares.some((s) => s.id === current)) return current;
  const foreign = shares.filter((s) => !s.mine).sort((a, b) => b.since - a.since);
  return (foreign[0] ?? shares[0]).id;
}

export interface Stage {
  /** Laufende Freigaben; added: die gerade neu hinzugekommene (für die Auswahl). */
  set(shares: Share[], added: Share | null): void;
  /** Teilnehmer, die die eigene Freigabe nicht sehen (ältere Version). */
  setBlind(names: string[]): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function initStage(): Stage {
  const call = $('call');
  const stage = $('stage');
  const screen = stage.querySelector<HTMLElement>('.stage-screen')!;
  const video = $<HTMLVideoElement>('stage-video');
  const who = $('stage-who');
  const chips = $('stage-chips');
  const blind = $('stage-blind');
  const full = $<HTMLButtonElement>('stage-fullscreen');
  const pip = $<HTMLButtonElement>('stage-pip');
  let shares: Share[] = [];
  let shown: string | null = null;
  let blindNames: string[] = [];

  // Vollbild und Bild-im-Bild nur, wo die Umgebung sie kann (etwa kein Element-Vollbild in mancher WebView).
  full.hidden = !document.fullscreenEnabled;
  pip.hidden = !('pictureInPictureEnabled' in document && document.pictureInPictureEnabled);
  full.onclick = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void screen.requestFullscreen().catch((err) => console.warn('[plaudr] Vollbild abgelehnt', err));
  };
  pip.onclick = () => {
    if (document.pictureInPictureElement === video) void document.exitPictureInPicture();
    else void video.requestPictureInPicture().catch((err) => console.warn('[plaudr] Bild-im-Bild abgelehnt', err));
  };

  const render = () => {
    const current = shares.find((s) => s.id === shown) ?? null;
    stage.hidden = current === null;
    call.classList.toggle('sharing', current !== null);
    if (!current) {
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {});
      if (document.fullscreenElement === screen) void document.exitFullscreen().catch(() => {});
      video.srcObject = null;
      screen.classList.remove('stalled');
      chips.replaceChildren();
      chips.hidden = true;
      blind.hidden = true;
      return;
    }
    // Ein einziges <video>: Umschalten tauscht nur die Quelle, ein offenes Bild-im-Bild folgt.
    if (video.srcObject !== current.stream) video.srcObject = current.stream;
    who.textContent = whoText(current);
    screen.classList.toggle('stalled', current.stalled === true);
    chips.hidden = shares.length < 2;
    chips.replaceChildren(
      ...shares.map((s) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'stage-chip';
        b.dataset.share = s.id;
        b.textContent = s.mine ? 'Du' : s.name;
        b.setAttribute('aria-pressed', String(s.id === shown));
        b.onclick = () => {
          shown = s.id;
          render();
        };
        return b;
      }),
    );
    const mineRunning = shares.some((s) => s.mine);
    blind.hidden = !mineRunning || blindNames.length === 0;
    blind.textContent = `${blindNames.join(', ')} ${blindNames.length === 1 ? 'sieht' : 'sehen'} die Freigabe nicht (ältere Version)`;
  };

  return {
    set(next, added) {
      shares = next;
      shown = pickShown(shown, shares, added);
      render();
    },
    setBlind(names) {
      blindNames = names;
      render();
    },
  };
}
