import { createHash } from 'node:crypto';
import { expect, test, type Browser, type Download, type Page } from '@playwright/test';
import { closeContexts, expectMesh, join, newContext, open, openIn, roomHash } from './helpers';

test.afterEach(closeContexts);

// Dateitransfer Stufe 2 im Browser: Chromium hat showSaveFilePicker, Annehmen schreibt über den Speichern-Dialog
// direkt in die Datei. Der Dialog ist hier ein Stub, der die geschriebenen Bytes in window.__written sammelt.

const MB = 1024 * 1024;
/** Gültiges PNG, 1×1 Pixel. */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const entries = (p: Page) => p.locator('#chat-list li[data-transfer]');
const act = (p: Page, text: 'Annehmen' | 'Ablehnen' | 'Abbrechen' | 'Speichern') =>
  entries(p).first().locator('button.file-act', { hasText: text });

declare global {
  interface Window {
    __written?: Uint8Array[];
    __pickerCalls?: number;
    __closed?: boolean;
  }
}

type Picker = 'save' | 'abort' | 'none';

/** Raum aus Anna (Absenderin) und Bert, dessen Speichern-Dialog per Stub ersetzt (oder entfernt) ist. */
async function room(browser: Browser, label: string, picker: Picker) {
  const h = roomHash(label);
  const a = await open(browser, h);
  const ctx = await newContext(browser);
  if (picker === 'none') {
    await ctx.addInitScript(() => {
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
  } else {
    await ctx.addInitScript((mode) => {
      window.__written = [];
      window.__pickerCalls = 0;
      window.__closed = false;
      (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (opts: { suggestedName: string }) => {
        window.__pickerCalls!++;
        if (mode === 'abort') throw new DOMException('Abgebrochen', 'AbortError');
        return {
          name: opts.suggestedName,
          createWritable: async () => ({
            write: async (d: ArrayBuffer) => void window.__written!.push(new Uint8Array(d.slice(0))),
            close: async () => void (window.__closed = true),
            abort: async () => {},
          }),
        };
      };
    }, picker);
  }
  const b = await openIn(ctx, h);
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);
  return { a, b };
}

/** Prüfbare Bytes statt lauter gleicher: (i * 31 + 7) mod 251. */
const pattern = (size: number) => Buffer.from(Uint8Array.from({ length: size }, (_, i) => (i * 31 + 7) % 251));

test('Chromium: angenommene Datei geht in den Speichern-Dialog, Bytes vollständig, kein Speichern-Knopf', async ({ browser }) => {
  const { a, b } = await room(browser, 'dateiplatte', 'save');
  const size = 5 * MB;
  await a.setInputFiles('#chat-file', { name: 'gross.bin', mimeType: 'application/octet-stream', buffer: pattern(size) });
  await expect(entries(b)).toHaveAttribute('data-state', 'offered');
  await act(b, 'Annehmen').click();
  await expect(entries(b)).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await expect(entries(b).locator('.file-label')).toHaveText(/ · gespeichert$/);
  await expect(entries(b).locator('button.file-act')).toHaveCount(0);
  await expect(entries(a)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });

  // Prüfsumme beidseitig per crypto.subtle: Quelle bei Anna neu erzeugt, Ziel aus den gesammelten Blöcken bei Bert.
  const source = await a.evaluate(async (n) => {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) % 251);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
  }, size);
  const written = await b.evaluate(async () => {
    const parts = window.__written!;
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    for (const p of parts) {
      all.set(p, off);
      off += p.length;
    }
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map((x) => x.toString(16).padStart(2, '0')).join('');
    return { length: all.length, digest, calls: window.__pickerCalls, closed: window.__closed };
  });
  expect(written).toEqual({ length: 5_242_880, digest: source, calls: 1, closed: true });
  // Gegenprobe in Node: Das Muster selbst hat diese Prüfsumme.
  expect(createHash('sha256').update(pattern(size)).digest('hex')).toBe(source);
});

test('Speichern-Dialog abgebrochen → abgelehnt beim Absender', async ({ browser }) => {
  const { a, b } = await room(browser, 'dateidialog', 'abort');
  await a.setInputFiles('#chat-file', { name: 'a.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(1024, 7) });
  await act(b, 'Annehmen').click();
  await expect(entries(b)).toHaveAttribute('data-state', 'declined');
  await expect(entries(b).locator('.file-label')).toHaveText('abgelehnt');
  await expect(entries(a)).toHaveAttribute('data-state', 'declined', { timeout: 15_000 });
  await expect(b.locator('#chat-list .msg-notice')).toHaveCount(0);
  expect(await b.evaluate(() => window.__pickerCalls)).toBe(1);
});

test('eingefügtes Bild bleibt Vorschau, nicht im Dialog', async ({ browser }) => {
  const { a, b } = await room(browser, 'dateibildplatte', 'save');
  await a.locator('#chat-text').evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_1X1);
  await expect(b.locator('#chat-list img.file-preview')).toBeVisible({ timeout: 10_000 });
  await expect(entries(b)).toHaveAttribute('data-state', 'done');
  expect(await b.evaluate(() => window.__pickerCalls)).toBe(0);
});

async function downloadSize(d: Download): Promise<number> {
  let n = 0;
  for await (const c of await d.createReadStream()) n += (c as Buffer).length;
  return n;
}

test('ohne showSaveFilePicker (wie Firefox): Annehmen landet im Speicher, Speichern-Knopf erscheint', async ({ browser }) => {
  const { a, b } = await room(browser, 'dateispeicher', 'none');
  expect(await b.evaluate(() => 'showSaveFilePicker' in window)).toBe(false);
  await a.setInputFiles('#chat-file', { name: 'a.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(300 * 1024, 7) });
  await act(b, 'Annehmen').click();
  await expect(act(b, 'Speichern')).toBeVisible({ timeout: 15_000 });
  await expect(entries(b)).toHaveAttribute('data-state', 'done');
  const [download] = await Promise.all([b.waitForEvent('download'), act(b, 'Speichern').click()]);
  expect(download.suggestedFilename()).toBe('a.bin');
  expect(await downloadSize(download)).toBe(300 * 1024);
});
