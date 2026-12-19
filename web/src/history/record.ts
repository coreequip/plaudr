/** Abbildung der Chat-Ereignisse (Nachrichten, Dateiübertragungen) auf Verlaufseinträge. */
import { IMAGE_MIMES } from '../mesh/file-transfer';
import type { TransferView } from '../mesh/transfers';
import type { FileOutcome, HistoryEntry } from './store';

/** Aufbewahrung in Tagen; 0 = nie löschen. */
export const HISTORY_DAYS = [7, 30, 90, 0] as const;
export type HistoryDays = (typeof HISTORY_DAYS)[number];
export const DAY_MS = 86_400_000;

/** Älter als diese Zeit wird gelöscht; null, wenn nie gelöscht wird. */
export function pruneBefore(days: HistoryDays, now: number): number | null {
  return days === 0 ? null : now - days * DAY_MS;
}

export function msgEntry(
  roomId: string,
  id: string,
  ts: number,
  m: { mine: boolean; who: string; priv: boolean; toName: string | null; text: string },
): HistoryEntry {
  return { key: `${roomId}:m:${id}`, roomId, ts, mine: m.mine, who: m.who, priv: m.priv, toName: m.toName, text: m.text };
}

function outcomeOf(v: TransferView): FileOutcome | null {
  switch (v.state) {
    case 'done': return v.dir === 'out' ? 'sent' : 'received';
    case 'declined': return 'declined';
    case 'cancelled':
    case 'expired': return 'cancelled';
    case 'incomplete': return 'failed';
    default: return null;
  }
}

/** null, solange die Übertragung nicht beendet ist ('offered' | 'waiting' | 'running'). */
export function transferEntry(roomId: string, ts: number, v: TransferView, who: string, toName: string | null): HistoryEntry | null {
  const outcome = outcomeOf(v);
  if (!outcome) return null;
  const e: HistoryEntry = {
    key: `${roomId}:f:${v.id}`, roomId, ts, mine: v.dir === 'out', who, priv: v.priv, toName,
    file: { name: v.name, size: v.size, mime: v.mime, outcome },
  };
  if (v.state === 'done' && v.blob && (v.auto || IMAGE_MIMES.includes(v.mime))) e.image = v.blob;
  return e;
}
