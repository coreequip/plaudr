/** Regeln und Grenzen für den Dateitransfer (Spec Dateitransfer Stufe 1); reine Funktionen, kein DOM. */

/** Blockgröße beim Senden. */
export const CHUNK = 65_536;
/** bufferedAmountLowThreshold: darunter wird weitergesendet. */
export const BUFFER_LOW = 1 << 20;
/** Höchstens so viel im Sendepuffer. */
export const BUFFER_HIGH = 4 << 20;
/** Größtes Bild, das ohne Rückfrage angenommen wird. */
export const AUTO_IMAGE_MAX = 10 * 1024 * 1024;
/** Je Peer höchstens so viele auto-angenommene Bilder gleichzeitig in Übertragung. */
export const AUTO_ACTIVE_MAX = 2;
/** Je Peer höchstens so viele Bytes auto-angenommener Bilder im Speicher. */
export const AUTO_BYTES_MAX = 100 * 1024 * 1024;
/** Je Peer höchstens so viele offene Angebote; weitere werden abgelehnt. */
export const OPEN_OFFERS_MAX = 20;
/** Je Peer höchstens so viele gleichzeitig sendende Übertragungen. */
export const SEND_PARALLEL = 3;
/** Ab hier Warnung: die Datei bleibt im Arbeitsspeicher. */
export const MEMORY_WARN = 500 * 1024 * 1024;
/** Darüber ist Annehmen gesperrt. */
export const MEMORY_MAX = 2 * 1024 ** 3;
/** Angebote ohne Antwort verfallen nach 10 Minuten. */
export const OFFER_TTL_MS = 600_000;
/** Ende: Der Empfänger schließt den Kanal nach genau size Bytes; tut er es nicht, schließt der Absender nach dieser Frist. */
export const END_WAIT_MS = 30_000;
/** MIME-Typen, die als Bild ohne Rückfrage in Frage kommen. */
export const IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Buchführung des Empfängers je Peer. */
export type PeerBudget = { openOffers: number; autoActive: number; autoBytes: number };

export function decideIncoming(o: { size: number; mime: string }, b: PeerBudget): 'auto' | 'ask' | 'reject' {
  if (b.openOffers >= OPEN_OFFERS_MAX) return 'reject';
  if (
    IMAGE_MIMES.includes(o.mime) && o.size <= AUTO_IMAGE_MAX &&
    b.autoActive < AUTO_ACTIVE_MAX && b.autoBytes + o.size <= AUTO_BYTES_MAX
  ) return 'auto';
  return 'ask';
}

export function memoryVerdict(size: number): 'ok' | 'warn' | 'too-big' {
  if (size > MEMORY_MAX) return 'too-big';
  return size > MEMORY_WARN ? 'warn' : 'ok';
}

/** Größe deutsch: Basis 1024, unter 10 eine Nachkommastelle mit Komma, Bytes ganzzahlig. */
export function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  if (i === 0) return `${Math.round(v)} B`;
  const text = v < 10 ? (Math.round(v * 10) / 10).toFixed(1).replace('.', ',') : String(Math.round(v));
  return `${text} ${units[i]}`;
}

export function extFor(mime: string): string | null {
  switch (mime) {
    case 'image/png': return 'png';
    case 'image/jpeg': return 'jpg';
    case 'image/gif': return 'gif';
    case 'image/webp': return 'webp';
    default: return null;
  }
}

/** Name für eingefügte Bilder ohne Namen: bild-JJJJ-MM-TT-HHMMSS.<ext>. */
export function pastedName(d: Date, mime: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `bild-${stamp}.${extFor(mime) ?? 'png'}`;
}

/** Längster erlaubter Dateiname (gängige Dateisysteme). */
const NAME_MAX = 255;

/**
 * Dateiname vom Gegenüber, bereinigt für Anzeige und Speichern: nur der letzte Pfadteil, ohne Steuer- und
 * Richtungszeichen (sonst täuscht etwa U+202E eine andere Endung vor), ohne führende Punkte; leer → „datei“.
 */
export function safeName(name: string): string {
  const last = name.split(/[/\\]/).pop() ?? '';
  const clean = last
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .replace(/^\.+/, '')
    .trim();
  return [...clean].slice(0, NAME_MAX).join('') || 'datei';
}

/** Name für den n-ten Versuch bei Kollision: „ (n)“ vor der letzten Endung; n ≤ 1 → unverändert. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}
