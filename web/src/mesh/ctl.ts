/** muted: Modus Stumm oder kein Mikrofon; afk: abwesend; screen: teilt den Bildschirm (ältere Gegenstellen ignorieren beides). */
export type CtlState = { type: 'state'; muted: boolean; afk: boolean; screen: boolean };
/** Kurznachricht (Spec §14.4); priv: nur an diesen Empfänger. */
export type CtlMsg = { type: 'msg'; id: string; text: string; priv: boolean };
/** Dateiangebot; priv: nur an diesen Empfänger. */
export type CtlFileOffer = { type: 'file-offer'; id: string; name: string; size: number; mime: string; priv: boolean };
/** Antwort des Empfängers auf ein Angebot (annehmen oder ablehnen/abbrechen). */
export type CtlFileAnswer = { type: 'file-accept' | 'file-cancel'; id: string };
/** Empfänger bremst den Absender (das Datei-Ziel kommt nicht hinterher) bzw. lässt ihn weitersenden. */
export type CtlFileFlow = { type: 'file-pause' | 'file-resume'; id: string };
export type FileCtl = CtlFileOffer | CtlFileAnswer | CtlFileFlow;
export type CtlMessage = CtlState | CtlMsg | FileCtl;

/** Längste Kurznachricht in Zeichen (UTF-16), wie das Eingabefeld. */
export const MSG_MAX = 2000;
const ID_MAX = 32;
const FILE_ID = /^[A-Za-z0-9_-]{1,32}$/;
const NAME_MAX = 255;
const MIME_MAX = 127;
/** Grenze für die ganze Nachricht: 2000 Zeichen, auch als \u-Escapes, passen hinein. */
const MAX_LENGTH = 16_384;

/** Liest eine Nachricht vom Kontrollkanal; null bei allem Unbekannten oder Kaputten, wirft nie. */
export function parseCtl(data: unknown): CtlMessage | null {
  if (typeof data !== 'string' || data.length > MAX_LENGTH) return null;
  try {
    const m: unknown = JSON.parse(data);
    if (typeof m !== 'object' || m === null) return null;
    const { type, muted, afk, screen, id, text, priv, name, size, mime } = m as Record<string, unknown>;
    if (type === 'state' && typeof muted === 'boolean') return { type, muted, afk: afk === true, screen: screen === true };
    if (
      type === 'msg' &&
      typeof id === 'string' && id.length > 0 && id.length <= ID_MAX &&
      typeof text === 'string' && text.length > 0 && text.length <= MSG_MAX
    ) {
      return { type, id, text, priv: priv === true };
    }
    if (
      (type === 'file-accept' || type === 'file-cancel' || type === 'file-pause' || type === 'file-resume') &&
      typeof id === 'string' && FILE_ID.test(id)) return { type, id };
    if (
      type === 'file-offer' &&
      typeof id === 'string' && FILE_ID.test(id) &&
      typeof name === 'string' && name.length > 0 && name.length <= NAME_MAX &&
      typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 &&
      (mime === undefined || (typeof mime === 'string' && mime.length <= MIME_MAX))
    ) {
      return { type, id, name, size, mime: mime || 'application/octet-stream', priv: priv === true };
    }
  } catch {
    // kein JSON
  }
  return null;
}

export function encodeCtl(m: CtlMessage): string {
  // screen nur, wenn wahr: So sieht der Zustand ohne Freigabe genau aus wie bisher.
  if (m.type === 'state' && !m.screen) {
    const { screen: _, ...rest } = m;
    return JSON.stringify(rest);
  }
  return JSON.stringify(m);
}
