import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const fs = vi.hoisted(() => ({
  open: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  exists: vi.fn(),
  writeFile: vi.fn(),
  writeTextFile: vi.fn(),
  readTextFile: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-fs', () => fs);
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock('@tauri-apps/api/path', () => ({
  downloadDir: async () => '/home/u/Downloads',
  join: async (...p: string[]) => p.join('/'),
}));

/** FileHandle-Attrappe: sammelt Geschriebenes, schreibt höchstens `step` Bytes je Aufruf. */
function fakeHandle(step = Infinity) {
  const parts: Uint8Array[] = [];
  return {
    get data() {
      return parts.flatMap((p) => [...p]);
    },
    get length() {
      return parts.reduce((s, p) => s + p.byteLength, 0);
    },
    write: vi.fn(async (b: Uint8Array) => {
      const n = Math.min(step, b.byteLength);
      parts.push(b.slice(0, n));
      return n;
    }),
    close: vi.fn(async () => {}),
  };
}

const bytes = (...b: number[]) => new Uint8Array(b).buffer;

beforeEach(() => {
  for (const f of Object.values(fs)) f.mockReset();
  fs.exists.mockResolvedValue(false);
});
afterEach(() => vi.unstubAllGlobals());

describe('Desktop: Download-Ordner', () => {
  test('downloadSink: schreibt nach <Downloads>/<name>.part und benennt beim close um', async () => {
    const h = fakeHandle(2);
    fs.open.mockResolvedValue(h);
    const { downloadSink } = await import('./desktop');
    const sink = await downloadSink('a.zip');
    expect(sink.label).toBe('Downloads/a.zip');
    expect(fs.open).toHaveBeenCalledWith('/home/u/Downloads/a.zip.part', { write: true, create: true, truncate: true });
    await sink.write(bytes(1, 2, 3));
    await sink.write(bytes(4, 5));
    await sink.close();
    expect(h.data).toEqual([1, 2, 3, 4, 5]);
    expect(h.close).toHaveBeenCalled();
    expect(fs.rename).toHaveBeenCalledWith('/home/u/Downloads/a.zip.part', '/home/u/Downloads/a.zip');
    expect(h.close.mock.invocationCallOrder[0]).toBeLessThan(fs.rename.mock.invocationCallOrder[0]);
  });

  test('downloadSink: Name vergeben (Datei oder .part existiert) → „ (2)“, „ (3)“', async () => {
    const taken = new Set(['/home/u/Downloads/a.zip', '/home/u/Downloads/a (2).zip.part']);
    fs.exists.mockImplementation(async (p: string) => taken.has(p));
    fs.open.mockResolvedValue(fakeHandle());
    const { downloadSink } = await import('./desktop');
    const sink = await downloadSink('a.zip');
    expect(sink.label).toBe('Downloads/a (3).zip');
    expect(fs.open).toHaveBeenCalledWith('/home/u/Downloads/a (3).zip.part', expect.anything());
    await sink.close();
    expect(fs.rename).toHaveBeenCalledWith('/home/u/Downloads/a (3).zip.part', '/home/u/Downloads/a (3).zip');
  });

  test('downloadSink: zwei Ziele zugleich bekommen verschiedene Namen', async () => {
    fs.open.mockImplementation(async () => fakeHandle());
    const { downloadSink } = await import('./desktop');
    const [a, b] = await Promise.all([downloadSink('x.txt'), downloadSink('x.txt')]);
    expect(new Set([a.label, b.label])).toEqual(new Set(['Downloads/x.txt', 'Downloads/x (2).txt']));
    await a.abort();
    await b.abort();
  });

  test('downloadSink: abort schließt und löscht .part, wirft nie', async () => {
    const h = fakeHandle();
    h.close.mockRejectedValue(new Error('schon zu'));
    fs.open.mockResolvedValue(h);
    fs.remove.mockRejectedValue(new Error('weg'));
    const { downloadSink } = await import('./desktop');
    const sink = await downloadSink('a.zip');
    await sink.write(bytes(1));
    await expect(sink.abort()).resolves.toBeUndefined();
    expect(h.close).toHaveBeenCalled();
    expect(fs.remove).toHaveBeenCalledWith('/home/u/Downloads/a.zip.part');
    expect(fs.rename).not.toHaveBeenCalled();
  });

  test('downloadSink: scheitert close, wird .part gelöscht und der Fehler weitergereicht', async () => {
    const h = fakeHandle();
    fs.open.mockResolvedValue(h);
    fs.rename.mockRejectedValue(new Error('voll'));
    const { downloadSink } = await import('./desktop');
    const sink = await downloadSink('a.zip');
    await sink.write(bytes(1));
    await expect(sink.close()).rejects.toThrow('voll');
    expect(fs.remove).toHaveBeenCalledWith('/home/u/Downloads/a.zip.part');
  });

  test('downloadSink: sammelt kleine Blöcke und schreibt sie gebündelt', async () => {
    const h = fakeHandle();
    fs.open.mockResolvedValue(h);
    const { downloadSink } = await import('./desktop');
    const sink = await downloadSink('a.bin');
    for (let i = 0; i < 20; i++) await sink.write(new ArrayBuffer(65_536));
    expect(h.write).toHaveBeenCalledTimes(1);
    await sink.close();
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.length).toBe(20 * 65_536);
  });
});

describe('Web: Speichern-Dialog', () => {
  test('ohne showSaveFilePicker kein openSink', async () => {
    vi.stubGlobal('window', {});
    const { webPlatform } = await import('./web');
    expect(webPlatform().openSink).toBeUndefined();
  });

  test('openSink: Dialog abgebrochen (AbortError) → null', async () => {
    const picker = vi.fn().mockRejectedValue(new DOMException('abgebrochen', 'AbortError'));
    vi.stubGlobal('window', { showSaveFilePicker: picker });
    const { webPlatform } = await import('./web');
    expect(await webPlatform().openSink!('a.zip', 10)).toBeNull();
    expect(picker).toHaveBeenCalledWith({ suggestedName: 'a.zip' });
  });

  test('openSink: andere Fehler werden weitergereicht', async () => {
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn().mockRejectedValue(new DOMException('nein', 'SecurityError')) });
    const { webPlatform } = await import('./web');
    await expect(webPlatform().openSink!('a.zip', 10)).rejects.toThrow('nein');
  });

  test('openSink: schreibt über createWritable, close schließt, abort bricht ab', async () => {
    const writable = { write: vi.fn(async () => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) };
    const handle = { name: 'gewählt.zip', createWritable: vi.fn(async () => writable) };
    vi.stubGlobal('window', { showSaveFilePicker: vi.fn(async () => handle) });
    const { webPlatform } = await import('./web');
    const sink = (await webPlatform().openSink!('a.zip', 10))!;
    expect(sink.label).toBe('gewählt.zip');
    const chunk = bytes(1, 2);
    await sink.write(chunk);
    expect(writable.write).toHaveBeenCalledWith(chunk);
    await sink.close();
    expect(writable.close).toHaveBeenCalled();

    const other = (await webPlatform().openSink!('b.zip', 10))!;
    await other.abort();
    expect(writable.abort).toHaveBeenCalled();
  });

  test('openSink: scheitert close, wird abgebrochen und der Fehler weitergereicht; abort wirft nie', async () => {
    const writable = {
      write: vi.fn(async () => {}),
      close: vi.fn().mockRejectedValue(new Error('voll')),
      abort: vi.fn().mockRejectedValue(new Error('egal')),
    };
    vi.stubGlobal('window', { showSaveFilePicker: async () => ({ name: 'a', createWritable: async () => writable }) });
    const { webPlatform } = await import('./web');
    const sink = (await webPlatform().openSink!('a', 1))!;
    await expect(sink.close()).rejects.toThrow('voll');
    expect(writable.abort).toHaveBeenCalled();
    await expect(sink.abort()).resolves.toBeUndefined();
  });

  test('openSink: abort entfernt die im Dialog angelegte Datei, wo remove() da ist; Fehler darin werfen nicht', async () => {
    const writable = { write: vi.fn(async () => {}), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) };
    const handle = { name: 'a.zip', createWritable: async () => writable, remove: vi.fn(async () => {}) };
    vi.stubGlobal('window', { showSaveFilePicker: async () => handle });
    const { webPlatform } = await import('./web');
    const sink = (await webPlatform().openSink!('a.zip', 10))!;
    await sink.abort();
    expect(writable.abort).toHaveBeenCalled();
    expect(handle.remove).toHaveBeenCalledTimes(1);

    handle.remove.mockRejectedValueOnce(new Error('weg'));
    const again = (await webPlatform().openSink!('a.zip', 10))!;
    await expect(again.abort()).resolves.toBeUndefined();

    const done = (await webPlatform().openSink!('a.zip', 10))!;
    await done.close();
    expect(handle.remove).toHaveBeenCalledTimes(2);
  });
});
