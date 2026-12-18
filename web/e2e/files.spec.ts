import { writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Download, type Page } from '@playwright/test';
import { closeContexts, expectMesh, join, newContext, open as openAny, openIn as openInAny, roomHash } from './helpers';

test.afterEach(closeContexts);

// Stufe 1: Annehmen landet im Speicher. Chromium hat showSaveFilePicker (Stufe 2, siehe files-disk.spec.ts);
// hier wird es entfernt, damit „Speichern“ und Download weiter geprüft werden.
const open = (browser: Browser, h: string) => openAny(browser, h, { noSavePicker: true });
const openIn = (ctx: BrowserContext, h: string) => openInAny(ctx, h, { noSavePicker: true });

// Breites Fenster (Voreinstellung 1280 px): Nachrichten stehen neben den Teilnehmern, ohne Tab.

const MB = 1024 * 1024;
/** Gültiges PNG, 1×1 Pixel. */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const entries = (p: Page) => p.locator('#chat-list li[data-transfer]');
const act = (p: Page, text: 'Annehmen' | 'Ablehnen' | 'Abbrechen' | 'Speichern') =>
  entries(p).first().locator('button.file-act', { hasText: text });

async function room(browser: Browser, label: string, names: string[]) {
  const h = roomHash(label);
  const pages: Page[] = [];
  for (const n of names) {
    const p = await open(browser, h);
    await join(p, n);
    pages.push(p);
  }
  await expectMesh(pages, names.length - 1);
  return { h, pages };
}

/** Datei über die Büroklammer anbieten (an alle). */
const sendFile = (p: Page, name: string, size: number, mimeType = 'application/octet-stream') =>
  p.setInputFiles('#chat-file', { name, mimeType, buffer: Buffer.alloc(size, 7) });

/** Große Datei (über 50 MB nimmt setInputFiles keinen Puffer): als Datei im Ausgabeordner des Tests. */
function bigFile(name: string, size: number): string {
  const path = test.info().outputPath(name);
  writeFileSync(path, Buffer.alloc(size, 7));
  return path;
}

async function downloadSize(d: Download): Promise<number> {
  let n = 0;
  for await (const c of await d.createReadStream()) n += (c as Buffer).length;
  return n;
}

/** Der Ton läuft weiter: Bei allen steigen die empfangenen Audio-Bytes von jedem anderen. */
async function expectAudioFlows(pages: Page[]) {
  const sums = () => Promise.all(pages.map((p) => p.evaluate(() => window.plaudr!.bytesReceived())));
  const before = await sums();
  await pages[0].waitForTimeout(1500);
  const after = await sums();
  for (const [i, b] of before.entries()) {
    expect(Object.keys(b).length).toBe(pages.length - 1);
    for (const id of Object.keys(b)) expect(after[i][id]).toBeGreaterThan(b[id]);
  }
}

test('Bild einfügen: B und C sehen die Vorschau ohne Rückfrage', async ({ browser }) => {
  const { pages: [a, b, c] } = await room(browser, 'dateibild', ['Anna', 'Bert', 'Cem']);
  await a.locator('#chat-text').evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_1X1);
  for (const p of [b, c]) {
    const img = p.locator('#chat-list img.file-preview');
    await expect(img).toBeVisible({ timeout: 10_000 });
    expect(await img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(img).toHaveAttribute('alt', /^bild-\d{4}-\d\d-\d\d-\d{6}\.png$/);
    await expect(act(p, 'Annehmen')).toHaveCount(0);
  }
  await expect(entries(a)).toHaveAttribute('data-state', 'done');
});

test('Datei: B nimmt an und speichert, C lehnt ab', async ({ browser }) => {
  const { pages: [a, b, c] } = await room(browser, 'dateinehmen', ['Anna', 'Bert', 'Cem']);
  await sendFile(a, 'a.bin', 300 * 1024);
  for (const p of [b, c]) await expect(entries(p)).toHaveAttribute('data-state', 'offered');
  await expect(entries(b).locator('.file-row')).toContainText('a.bin');

  await act(b, 'Annehmen').click();
  await expect(act(b, 'Speichern')).toBeVisible({ timeout: 15_000 });
  await expect(entries(b)).toHaveAttribute('data-state', 'done');
  const [download] = await Promise.all([b.waitForEvent('download'), act(b, 'Speichern').click()]);
  expect(download.suggestedFilename()).toBe('a.bin');
  expect(await downloadSize(download)).toBe(300 * 1024);

  await act(c, 'Ablehnen').click();
  await expect(entries(c)).toHaveAttribute('data-state', 'declined');
  await expect(entries(c).locator('.file-label')).toHaveText('abgelehnt');
  // Beim Absender hängt nichts: B fertig, C abgelehnt → insgesamt fertig.
  await expect(entries(a)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
  await expect(entries(a).locator('.file-label')).toHaveText('an 2 · gesendet');
  await expect(act(a, 'Abbrechen')).toHaveCount(0);
});

test('Abbruch während der Übertragung', async ({ browser }) => {
  const { pages: [a, b] } = await room(browser, 'dateiabbruch', ['Anna', 'Bert']);
  // Groß genug, dass sie auch auf einer schnellen Maschine beim Klick noch läuft.
  await a.setInputFiles('#chat-file', bigFile('gross.bin', 200 * MB));
  await act(b, 'Annehmen').click();
  await expect(entries(a)).toHaveAttribute('data-state', 'running', { timeout: 15_000 });
  await expect(entries(b)).toHaveAttribute('data-state', 'running', { timeout: 15_000 });
  await act(a, 'Abbrechen').click();
  await expect(entries(a)).toHaveAttribute('data-state', 'cancelled');
  await expect(entries(b)).toHaveAttribute('data-state', 'cancelled', { timeout: 15_000 });
  await expect(entries(b).locator('.file-label')).toHaveText('abgebrochen');
  await expect(act(b, 'Speichern')).toHaveCount(0);
});

test('ältere Version ohne file: bekommt nichts, Absender sieht Hinweis', async ({ browser }) => {
  const h = roomHash('dateialt');
  const a = await open(browser, h);
  const ctx = await newContext(browser);
  // Wie eine ältere Version: hello ohne Fähigkeiten.
  await ctx.addInitScript(() => {
    const orig = JSON.stringify;
    JSON.stringify = function (v: unknown, ...rest: unknown[]) {
      const x = v as { kind?: string; body?: { caps?: unknown } } | null;
      if (x && x.kind === 'hello' && x.body && Array.isArray(x.body.caps)) v = { ...x, body: { ...x.body, caps: [] } };
      return orig.call(JSON, v, ...(rest as [])) as string;
    } as typeof JSON.stringify;
  });
  const b = await openIn(ctx, h);
  const c = await open(browser, h);
  await join(a, 'Anna');
  await join(b, 'Bert');
  await join(c, 'Cem');
  await expectMesh([a, b, c], 2);

  await sendFile(a, 'a.bin', 1024);
  await expect(a.locator('#chat-list .msg-notice')).toHaveText('Bert bekommt keine Dateien (ältere Version)');
  // Cems Angebot ging zugleich raus: Hätte Bert eins bekommen, stünde es jetzt da.
  await expect(entries(c)).toHaveAttribute('data-state', 'offered');
  await expect(entries(b)).toHaveCount(0);

  // Nur noch Bert im Raum: Die Datei kann niemand empfangen, der Hinweis kommt nicht noch einmal.
  await c.context().close();
  await expectMesh([a, b], 1);
  await sendFile(a, 'b.bin', 1024);
  await expect(a.locator('#chat-error')).toHaveText('Die Datei kann niemand empfangen.');
  await expect(a.locator('#chat-list .msg-notice')).toHaveCount(1);
  await expect(entries(b)).toHaveCount(0);
});

test('Zwischenablage mit Text und Bild: Text landet im Feld, kein Eintrag', async ({ browser }) => {
  const h = roomHash('dateitext');
  const opts = { permissions: ['microphone', 'clipboard-read', 'clipboard-write'] };
  const a = await openIn(await newContext(browser, opts), h);
  const b = await open(browser, h);
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);

  // Echte Zwischenablage (wie aus einem Browser kopiert), echtes Einfügen per Tastatur.
  await a.evaluate(async (b64) => {
    const png = new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob(['Hallo Bild'], { type: 'text/plain' }), 'image/png': png })]);
  }, PNG_1X1);
  await a.locator('#chat-text').focus();
  await a.keyboard.press('ControlOrMeta+V');
  await expect(a.locator('#chat-text')).toHaveValue('Hallo Bild');
  // Gesendet wird synchron im paste-Handler: ohne Eintrag bei A ging nichts raus.
  for (const p of [a, b]) await expect(entries(p)).toHaveCount(0);
});

test('Bild mit URL als Text (wie Safari/Firefox): Bild wird gesendet', async ({ browser }) => {
  const h = roomHash('dateiurl');
  const opts = { permissions: ['microphone', 'clipboard-read', 'clipboard-write'] };
  const a = await openIn(await newContext(browser, opts), h);
  const b = await open(browser, h);
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);

  await a.evaluate(async (b64) => {
    const png = new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: 'image/png' });
    const url = new Blob(['https://example.org/bilder/katze.png'], { type: 'text/plain' });
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': url, 'image/png': png })]);
  }, PNG_1X1);
  await a.locator('#chat-text').focus();
  await a.keyboard.press('ControlOrMeta+V');
  const img = b.locator('#chat-list img.file-preview');
  await expect(img).toBeVisible({ timeout: 10_000 });
  expect(await img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(entries(a)).toHaveCount(1);
  await expect(a.locator('#chat-text')).toHaveValue('');
});

test('nicht dekodierbares Bild: Dateieintrag mit Speichern statt Vorschau', async ({ browser }) => {
  const { pages: [a, b] } = await room(browser, 'dateikaputt', ['Anna', 'Bert']);
  await a.setInputFiles('#chat-file', {
    name: 'kaputt.png', mimeType: 'image/png', buffer: Buffer.from(Array.from({ length: 4096 }, () => Math.floor(Math.random() * 256))),
  });
  // Bild-MIME unter 10 MB: ohne Rückfrage angenommen.
  await expect(entries(b)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
  await expect(act(b, 'Speichern')).toBeVisible();
  await expect(entries(b).locator('.file-row')).toContainText('kaputt.png');
  await expect(entries(b)).toHaveAttribute('data-preview', 'none');
  await expect(entries(b).locator('.file-row')).toBeVisible();
  await expect(b.locator('#chat-list img.file-preview')).toHaveCount(0);
});

test('Ton läuft während einer großen Übertragung weiter', async ({ browser }) => {
  const { pages: [a, b, c] } = await room(browser, 'dateiton', ['Anna', 'Bert', 'Cem']);
  await a.setInputFiles('#chat-file', bigFile('gross.bin', 200 * MB));
  await act(b, 'Annehmen').click();
  await act(c, 'Annehmen').click();
  for (const p of [b, c]) await expect(entries(p)).toHaveAttribute('data-state', 'running', { timeout: 15_000 });
  await expectAudioFlows([a, b, c]);
  // Gemessen wurde während der Übertragung, nicht danach.
  expect(await entries(a).getAttribute('data-state')).toBe('running');
  for (const p of [b, c]) await expect(entries(p)).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  await expect(entries(a)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
});
