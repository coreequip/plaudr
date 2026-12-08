import { expect, test, type Page } from '@playwright/test';
import { closeContexts, expectMesh, join, newContext, open, openIn, roomHash } from './helpers';

test.afterEach(closeContexts);

const selfId = (p: Page) => p.evaluate(() => window.plaudr!.selfId);
const texts = (p: Page) => p.locator('#chat-list .msg-text').allTextContents();

test('Kurznachrichten: an alle, an eine Person per Klick auf die Karte, Zähler, Links', async ({ browser }) => {
  const h = roomHash('chat');
  const [a, b, c] = [await open(browser, h), await open(browser, h), await open(browser, h)];
  await join(a, 'Anna');
  await join(b, 'Bert');
  await join(c, 'Cem');
  await expectMesh([a, b, c], 2);

  await a.locator('#chat summary').click();
  await a.fill('#chat-text', 'Hallo zusammen https://plaudr.room.ws/');
  await a.press('#chat-text', 'Enter');
  await expect(a.locator('#chat-text')).toHaveValue('');
  for (const p of [b, c]) {
    await expect(p.locator('#chat-unread')).toHaveText('1');
    await expect.poll(() => texts(p)).toEqual(['Hallo zusammen https://plaudr.room.ws/']);
    await expect(p.locator('#chat-list .msg-name')).toHaveText('Anna');
  }
  // Im Browser ist der Link anklickbar und öffnet einen neuen Tab ohne Verweis zurück.
  await expect(b.locator('#chat-list a')).toHaveAttribute('href', 'https://plaudr.room.ws/');
  await expect(b.locator('#chat-list a')).toHaveAttribute('rel', 'noopener noreferrer');
  await b.locator('#chat summary').click();
  await expect(b.locator('#chat-unread')).toBeHidden();

  // Leertaste und M im Eingabefeld sind Text, kein Push-to-Talk und kein Stumm.
  await a.fill('#chat-text', '');
  await a.type('#chat-text', 'm m');
  await expect(a.locator('#mode-vad')).toHaveAttribute('aria-pressed', 'true');
  await a.fill('#chat-text', '');

  // Klick auf Cems Namen: an Cem, privat.
  await a.locator(`#peers li[data-peer="${await selfId(c)}"] .name`).click();
  await expect(a.locator('#chat-to')).toHaveValue(await selfId(c));
  await expect(a.locator('#chat-text')).toBeFocused();
  await a.keyboard.type('nur für Cem');
  await a.keyboard.press('Enter');
  await expect.poll(() => texts(c)).toEqual(['Hallo zusammen https://plaudr.room.ws/', 'nur für Cem']);
  await expect(c.locator('#chat-list .msg-tag')).toHaveText('nur an dich');
  await expect(a.locator('#chat-list .msg-tag')).toHaveText('nur an Cem');
  await b.waitForTimeout(500);
  expect(await texts(b)).toEqual(['Hallo zusammen https://plaudr.room.ws/']);
  expect(await c.evaluate(() => window.plaudr!.cues().filter((x) => x === 'message'))).toEqual(['message', 'message']);

  // Cem geht: Empfänger springt auf Alle zurück.
  await c.click('#leave');
  await expect.poll(() => a.locator('#chat-to').inputValue(), { timeout: 10_000 }).toBe('');
});

test('Kurznachrichten: allein im Raum bekommt sie niemand', async ({ browser }) => {
  const a = await open(browser, roomHash('chatallein'));
  await join(a, 'Anna');
  await a.locator('#chat summary').click();
  await a.fill('#chat-text', 'hallo?');
  await a.press('#chat-text', 'Enter');
  await expect(a.locator('#chat-error')).toHaveText('Die Nachricht hat niemand bekommen.');
  expect(await texts(a)).toEqual([]);
  await expect(a.locator('#chat-text')).toHaveValue('hallo?');
});

test('Kopieren erscheint beim Darüberfahren, auf Touch nach einem Tippen', async ({ browser }) => {
  const h = roomHash('chatkopie');
  const a = await open(browser, h);
  const b = await openIn(await newContext(browser, { hasTouch: true }), h);
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);
  await a.locator('#chat summary').click();
  for (const t of ['eins', 'zwei']) {
    await a.fill('#chat-text', t);
    await a.press('#chat-text', 'Enter');
  }
  const opacity = (p: Page, i: number) => p.locator('#chat-list .msg-copy').nth(i).evaluate((e) => getComputedStyle(e).opacity);
  // Nachrichten wechseln sich im Hintergrund ab.
  const bg = (i: number) => a.locator('#chat-list .msg').nth(i).evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await bg(0)).not.toBe(await bg(1));

  await expect.poll(() => opacity(a, 0)).toBe('0');
  await a.locator('#chat-list .msg').first().hover();
  await expect.poll(() => opacity(a, 0)).toBe('1');

  await b.locator('#chat summary').tap();
  await expect.poll(() => b.locator('#chat-list .msg').count()).toBe(2);
  await expect.poll(() => opacity(b, 1)).toBe('0');
  await b.locator('#chat-list .msg-text').nth(1).tap();
  await expect.poll(() => opacity(b, 1)).toBe('1');
  await b.locator('#chat-list .msg-text').nth(0).tap();
  await expect.poll(() => opacity(b, 0)).toBe('1');
  await expect.poll(() => opacity(b, 1)).toBe('0');
});
