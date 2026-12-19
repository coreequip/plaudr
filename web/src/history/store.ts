export type FileOutcome = 'sent' | 'received' | 'declined' | 'cancelled' | 'failed';

export interface HistoryEntry {
  /** `${roomId}:${id}`, Primärschlüssel. */
  key: string;
  roomId: string;
  /** ms seit Epoche. */
  ts: number;
  mine: boolean;
  /** Anzeigename des Absenders zum Zeitpunkt; bei mine 'du'. */
  who: string;
  priv: boolean;
  /** Nur bei mine && priv. */
  toName: string | null;
  text?: string;
  file?: { name: string; size: number; mime: string; outcome: FileOutcome };
  /** Nur bei Inline-Bildern. */
  image?: Blob;
}

export interface HistoryUsage {
  bytes: number;
  rooms: number;
}

export interface HistoryStore {
  /** Überschreibt einen Eintrag mit gleichem key. */
  put(e: HistoryEntry): Promise<void>;
  /** Neueste zuerst bis `limit`, nur ts < before (Standard: unendlich); Rückgabe aufsteigend nach ts. */
  list(roomId: string, limit: number, before?: number): Promise<HistoryEntry[]>;
  /** Löscht ts < olderThan in allen Räumen. */
  prune(olderThan: number): Promise<void>;
  clearRoom(roomId: string): Promise<void>;
  clearAll(): Promise<void>;
  usage(): Promise<HistoryUsage>;
}

const DB_NAME = 'plaudr-history';
const STORE = 'entries';
const ENTRY_OVERHEAD = 200;

/** Grobe Größe eines Eintrags: Textfelder (UTF-16) × 2, Bild, plus Pauschale für Schlüssel und Verwaltung. */
export function entryBytes(e: HistoryEntry): number {
  const chars = (e.text?.length ?? 0) + e.who.length + (e.toName?.length ?? 0) + (e.file?.name.length ?? 0);
  return chars * 2 + (e.image?.size ?? 0) + ENTRY_OVERHEAD;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Führt `fn` in einer Transaktion aus und löst erst nach `oncomplete` auf. */
function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T> | T): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    let result: T;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('Transaktion abgebrochen'));
    Promise.resolve(fn(t.objectStore(STORE))).then((r) => {
      result = r;
    }, (err) => {
      reject(err);
      try {
        t.abort();
      } catch {
        // schon beendet
      }
    });
  });
}

/** Geht den Cursor durch; `visit` liefert false zum Abbrechen. */
function walk(r: IDBRequest<IDBCursorWithValue | null>, visit: (c: IDBCursorWithValue) => boolean | void): Promise<void> {
  return new Promise((resolve, reject) => {
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const c = r.result;
      if (!c || visit(c) === false) return resolve();
      c.continue();
    };
  });
}

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore(STORE, { keyPath: 'key' });
      s.createIndex('room_ts', ['roomId', 'ts']);
      s.createIndex('ts', 'ts');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('IndexedDB blockiert'));
  });
}

/** Speicher ohne Datenbank: Schreiben lehnt ab, Lesen liefert leer. */
function unavailable(): HistoryStore {
  const fail = () => Promise.reject(new Error('Verlauf nicht verfügbar'));
  return {
    put: fail,
    list: async () => [],
    prune: fail,
    clearRoom: fail,
    clearAll: fail,
    usage: async () => ({ bytes: 0, rooms: 0 }),
  };
}

/** Öffnet den Verlauf; scheitert das, kommt ein Speicher ohne Wirkung zurück. Lehnt nie ab. */
export async function openHistory(idb?: IDBFactory): Promise<HistoryStore> {
  let db: IDBDatabase;
  try {
    db = await openDb(idb ?? indexedDB);
  } catch {
    return unavailable();
  }
  // Wird die Datenbank von außen geschlossen (z. B. Löschen der Websitedaten), nicht weiter benutzen.
  db.onversionchange = () => db.close();

  const deleteRange = (index: string, range: IDBKeyRange) =>
    tx(db, 'readwrite', (s) => walk(s.index(index).openCursor(range), (c) => void c.delete()));

  return {
    put: (e) => tx(db, 'readwrite', (s) => req(s.put(e)).then(() => undefined)),
    async list(roomId, limit, before = Infinity) {
      const out: HistoryEntry[] = [];
      if (limit <= 0) return out;
      const range = IDBKeyRange.bound([roomId, -Infinity], [roomId, before], false, true);
      await tx(db, 'readonly', (s) =>
        walk(s.index('room_ts').openCursor(range, 'prev'), (c) => {
          out.push(c.value as HistoryEntry);
          return out.length < limit;
        }),
      );
      return out.reverse();
    },
    prune: (olderThan) => deleteRange('ts', IDBKeyRange.upperBound(olderThan, true)),
    clearRoom: (roomId) => deleteRange('room_ts', IDBKeyRange.bound([roomId, -Infinity], [roomId, Infinity])),
    clearAll: () => tx(db, 'readwrite', (s) => req(s.clear()).then(() => undefined)),
    async usage() {
      let bytes = 0;
      const rooms = new Set<string>();
      await tx(db, 'readonly', (s) =>
        walk(s.openCursor(), (c) => {
          const e = c.value as HistoryEntry;
          bytes += entryBytes(e);
          rooms.add(e.roomId);
        }),
      );
      return { bytes, rooms: rooms.size };
    },
  };
}
