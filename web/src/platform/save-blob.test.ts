import { afterEach, describe, expect, test, vi } from 'vitest';

const save = vi.fn();
const writeFile = vi.fn();
vi.mock('@tauri-apps/plugin-dialog', () => ({ save, open: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile, writeTextFile: vi.fn(), readTextFile: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  save.mockReset();
  writeFile.mockReset();
});

describe('saveBlob', () => {
  test('Web: saveBlob löst einen Download mit Dateinamen aus', async () => {
    vi.useFakeTimers();
    const a = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => a });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const { webPlatform } = await import('./web');
    const blob = new Blob(['abc']);
    expect(await webPlatform().saveBlob('foto.png', blob)).toBe(true);
    expect(create).toHaveBeenCalledWith(blob);
    expect(a.download).toBe('foto.png');
    expect(a.href).toBe('blob:x');
    expect(a.click).toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(revoke).toHaveBeenCalledWith('blob:x');
    vi.useRealTimers();
  });

  test('saveBlob schreibt Bytes an den gewählten Pfad, ohne Filter', async () => {
    save.mockResolvedValue('/tmp/ziel.bin');
    const { saveBlobDialog } = await import('./desktop');
    expect(await saveBlobDialog('a.bin', new Blob([new Uint8Array([1, 2, 3])]))).toBe(true);
    expect(save).toHaveBeenCalledWith({ defaultPath: 'a.bin' });
    expect(writeFile).toHaveBeenCalledWith('/tmp/ziel.bin', new Uint8Array([1, 2, 3]));
  });

  test('saveBlob: Abbruch im Dialog schreibt nichts', async () => {
    save.mockResolvedValue(null);
    const { saveBlobDialog } = await import('./desktop');
    expect(await saveBlobDialog('a.bin', new Blob(['x']))).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });
});
