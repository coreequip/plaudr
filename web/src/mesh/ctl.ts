/** muted: Modus Stumm oder kein Mikrofon; afk: abwesend; screen: teilt den Bildschirm (ältere Gegenstellen ignorieren beides). */
export type CtlState = { type: 'state'; muted: boolean; afk: boolean; screen: boolean };
/** Kurznachricht (Spec §14.4); priv: nur an diesen Empfänger. */
export type CtlMsg = { type: 'msg'; id: string; text: string; priv: boolean };
export type CtlMessage = CtlState | CtlMsg;

/** Längste Kurznachricht in Zeichen (UTF-16), wie das Eingabefeld. */
export const MSG_MAX = 2000;
const ID_MAX = 32;
/** Grenze für die ganze Nachricht: 2000 Zeichen, auch als \u-Escapes, passen hinein. */
const MAX_LENGTH = 16_384;

/** Liest eine Nachricht vom Kontrollkanal; null bei allem Unbekannten oder Kaputten, wirft nie. */
export function parseCtl(data: unknown): CtlMessage | null {
  if (typeof data !== 'string' || data.length > MAX_LENGTH) return null;
  try {
    const m: unknown = JSON.parse(data);
    if (typeof m !== 'object' || m === null) return null;
    const { type, muted, afk, screen, id, text, priv } = m as Record<string, unknown>;
    if (type === 'state' && typeof muted === 'boolean') return { type, muted, afk: afk === true, screen: screen === true };
    if (
      type === 'msg' &&
      typeof id === 'string' && id.length > 0 && id.length <= ID_MAX &&
      typeof text === 'string' && text.length > 0 && text.length <= MSG_MAX
    ) {
      return { type, id, text, priv: priv === true };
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
