import type { FileSink } from '../mesh/transfers';
import { detectOs, type Platform } from './platform';

/** Das Nötige aus der File System Access API (nur Chromium; nicht in jeder DOM-Typbibliothek). */
interface WritableFile {
  write(data: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
interface SaveFileHandle {
  readonly name: string;
  createWritable(): Promise<WritableFile>;
  /** Nicht in jedem Chromium: löscht die im Dialog angelegte (leere) Datei. */
  remove?(): Promise<void>;
}
type SaveFilePicker = (opts: { suggestedName: string }) => Promise<SaveFileHandle>;

/** Speichern-Dialog, dann Blöcke über einen FileSystemWritableFileStream; null = Dialog abgebrochen. */
async function pickerSink(picker: SaveFilePicker, fileName: string): Promise<FileSink | null> {
  let handle: SaveFileHandle;
  try {
    handle = await picker({ suggestedName: fileName });
  } catch (err) {
    if ((err as { name?: unknown } | null)?.name === 'AbortError') return null;
    throw err;
  }
  const writable = await handle.createWritable();
  // Der Dialog legt die Datei schon leer an: beim Verwerfen auch sie entfernen, wo der Browser das kann.
  const discard = async () => {
    await writable.abort().catch(() => {});
    try {
      await handle.remove?.();
    } catch {
      // bleibt eben liegen
    }
  };
  return {
    label: handle.name,
    write: (chunk) => writable.write(chunk),
    async close() {
      try {
        await writable.close();
      } catch (err) {
        await discard();
        throw err;
      }
    },
    abort: discard,
  };
}

/** Browser: Dateien über Download und Dateiwahl, kein Zustand nach außen. */
export function webPlatform(): Platform {
  const w = typeof window === 'undefined' ? undefined : (window as unknown as { showSaveFilePicker?: SaveFilePicker });
  const picker = w && 'showSaveFilePicker' in w ? w.showSaveFilePicker!.bind(w) : undefined;
  return {
    kind: 'web',
    os: detectOs(),
    async saveText(fileName, text) {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    },
    async saveBlob(fileName, blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    },
    // Nur für Aufrufer ohne sichtbares Dateifeld; die Sicherungskarte im Browser liest #restore-file selbst.
    openText(accept) {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept.join(',');
        input.hidden = true;
        input.onchange = async () => {
          const f = input.files?.[0];
          input.remove();
          resolve(f ? { name: f.name, text: await f.text() } : null);
        };
        input.oncancel = () => {
          input.remove();
          resolve(null);
        };
        document.body.append(input);
        input.click();
      });
    },
    update() {},
    ...(picker && { openSink: (fileName: string) => pickerSink(picker, fileName) }),
  };
}
