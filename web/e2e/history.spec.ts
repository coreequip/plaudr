import { expect, test, type Browser, type Page } from '@playwright/test';
import { closeContexts, expectDirectCall, expectMesh, join, open, roomHash } from './helpers';

test.afterEach(closeContexts);

// Schmales Fenster: Nachrichten sind ein Tab, der Ungelesen-Zähler ist sichtbar, solange der Tab zu ist.
test.use({ viewport: { width: 480, height: 900 } });

/** Gültiges PNG, 1×1 Pixel (wie in files.spec.ts). */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const past = (p: Page) => p.locator('#chat-list li.msg.past');
const live = (p: Page) => p.locator('#chat-list li.msg:not(.past) .msg-text');

async function pair(browser: Browser, label: string) {
  const h = roomHash(label);
  const a = await open(browser, h);
  const b = await open(browser, h);
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);
  return { h, a, b };
}

async function say(p: Page, text: string) {
  if ((await p.locator('#chat-toggle').getAttribute('aria-pressed')) !== 'true') await p.click('#chat-toggle');
  await p.fill('#chat-text', text);
  await p.press('#chat-text', 'Enter');
  await expect(p.locator('#chat-text')).toHaveValue('');
}

/** Neu laden: ohne Lobby wieder im Raum. */
async function rejoin(p: Page) {
  await p.reload();
  await expectDirectCall(p);
}

/** Der Verlauf lädt nach dem Beitritt; ohne Verlauf kurz warten, bevor „nichts da“ gilt. */
async function expectNoPast(p: Page) {
  await p.waitForTimeout(1000);
  await expect(past(p)).toHaveCount(0);
}

async function openSettings(p: Page) {
  await p.click('#call-settings');
  await expect(p.locator('#settings')).toBeVisible();
}

test('Verlauf: beim Neubetreten gedimmt da, zählt nicht als ungelesen, ganz löschbar', async ({ browser }) => {
  const { a, b } = await pair(browser, 'verlauf');
  await say(a, 'hallo verlauf');
  await expect.poll(() => live(b).allTextContents()).toEqual(['hallo verlauf']);
  await say(b, 'zurück');
  await expect.poll(() => live(a).allTextContents()).toEqual(['hallo verlauf', 'zurück']);

  await rejoin(a);
  await expect(past(a)).toHaveCount(2);
  await expect(past(a).locator('.msg-text')).toHaveText(['hallo verlauf', 'zurück']);
  await expect(past(a).locator('.msg-name')).toHaveText(['du', 'Bert']);
  await expect(a.locator('#chat-list li.msg-day')).toHaveCount(1);
  await expect(a.locator('#chat-unread')).toBeHidden();

  await openSettings(a);
  await expect(a.locator('#history-usage')).toContainText('in 1 Raum');
  await expect(a.locator('#history-prune')).toHaveText('Älter als 30 Tage löschen');
  await a.selectOption('#history-days', '7');
  await expect(a.locator('#history-prune')).toHaveText('Älter als 7 Tage löschen');
  await a.selectOption('#history-days', '0');
  await expect(a.locator('#history-prune')).toHaveText('Älter als 30 Tage löschen');
  await a.click('#history-clear');
  await expect(a.locator('#history-usage')).toHaveText('Noch kein Verlauf gespeichert.');
  await a.click('#settings-back');

  await rejoin(a);
  await expectNoPast(a);
});

test('Verlauf: schmal steht beim Öffnen der Nachrichten der neueste Eintrag im Bild', async ({ browser }) => {
  const { a, b } = await pair(browser, 'verlaufende');
  await say(a, 'neueste');
  await expect.poll(() => live(b).allTextContents()).toEqual(['neueste']);
  // Viele ältere Einträge direkt in den Speicher, damit die Liste überläuft (Raum aus dem eben gespeicherten).
  await expect.poll(() => a.evaluate(() => new Promise<number>((resolve) => {
    const r = indexedDB.open('plaudr-history');
    r.onsuccess = () => {
      const g = r.result.transaction('entries').objectStore('entries').count();
      g.onsuccess = () => { resolve(g.result); r.result.close(); };
    };
  }))).toBe(1);
  await a.evaluate(() => new Promise<void>((resolve, reject) => {
    const r = indexedDB.open('plaudr-history');
    r.onsuccess = () => {
      const db = r.result;
      const t = db.transaction('entries', 'readwrite');
      const s = t.objectStore('entries');
      const g = s.getAll();
      g.onsuccess = () => {
        const { roomId, ts } = g.result[0] as { roomId: string; ts: number };
        for (let i = 0; i < 60; i++) {
          s.put({ key: `${roomId}:m:alt${i}`, roomId, ts: ts - 60_000 + i * 100, mine: false, who: 'Bert', priv: false, toName: null, text: `alt ${i}` });
        }
      };
      t.oncomplete = () => { db.close(); resolve(); };
      t.onerror = () => reject(t.error);
    };
  }));

  await rejoin(a);
  await expect(past(a)).toHaveCount(61);
  await a.click('#chat-toggle');
  await expect(past(a).last()).toHaveText(/neueste/);
  await expect(past(a).last()).toBeInViewport();
  await expect(past(a).first()).not.toBeInViewport();
});

test('Verlauf: gesendetes Bild ist nach dem Neubetreten als Vorschau da', async ({ browser }) => {
  const { a, b } = await pair(browser, 'verlaufbild');
  await a.setInputFiles('#chat-file', { name: 'punkt.png', mimeType: 'image/png', buffer: Buffer.from(PNG_1X1, 'base64') });
  await expect(b.locator('#chat-list img.file-preview')).toHaveCount(1, { timeout: 10_000 });
  await expect(a.locator('#chat-list li[data-transfer]')).toHaveAttribute('data-state', 'done');

  await rejoin(a);
  await a.click('#chat-toggle');
  await expect(past(a).locator('img.file-preview')).toBeVisible();
});

test('Verlauf: ausgeschaltet wird nichts gespeichert', async ({ browser }) => {
  const { a, b } = await pair(browser, 'verlaufaus');
  await openSettings(a);
  await expect(a.locator('#history-on')).toBeChecked();
  await a.uncheck('#history-on');
  await a.click('#settings-back');
  await say(a, 'nicht merken');
  await expect.poll(() => live(b).allTextContents()).toEqual(['nicht merken']);
  await say(b, 'auch nicht');
  await expect.poll(() => live(a).allTextContents()).toEqual(['nicht merken', 'auch nicht']);

  // Nichts geschrieben: Belegung leer, und auch wieder eingeschaltet kommt beim Neubetreten nichts.
  await openSettings(a);
  await expect(a.locator('#history-usage')).toHaveText('Noch kein Verlauf gespeichert.');
  await a.check('#history-on');
  await a.click('#settings-back');
  await rejoin(a);
  await expectNoPast(a);
});

test('Verlauf: je Raum getrennt, Entfernen aus der Liste löscht ihn', async ({ browser }) => {
  const { a, b } = await pair(browser, 'verlaufeins');
  await say(a, 'im ersten Raum');
  await expect.poll(() => live(b).allTextContents()).toEqual(['im ersten Raum']);
  await a.click('#leave');
  await expect(a.locator('#start')).toBeVisible();

  await a.goto('/' + roomHash('verlaufzwei'));
  await expectDirectCall(a);
  await expectNoPast(a);
  await a.click('#leave');
  await expect(a.locator('#start')).toBeVisible();

  await a.click('#start-settings');
  await expect(a.locator('#history-usage')).toContainText('in 1 Raum');
  await a.click('#settings-back');

  const first = a.locator(`#rooms-list li[data-room="${roomHash('verlaufeins').slice(1)}"]`);
  await first.locator('.room-rename').click();
  await first.locator('.room-remove').click();
  await expect(a.locator('#rooms-list li')).toHaveCount(1);

  await a.click('#start-settings');
  await expect(a.locator('#history-usage')).toHaveText('Noch kein Verlauf gespeichert.');
});
