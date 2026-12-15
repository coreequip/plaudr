import { expect, test, type Page } from '@playwright/test';
import { closeContexts, expectMesh, join, newContext, open, openIn, roomHash } from './helpers';

test.afterEach(closeContexts);

// Schmales Fenster: Nachrichten sind ein Tab (ab 760 px stehen sie neben den Teilnehmern, siehe unten).
test.use({ viewport: { width: 480, height: 900 } });

const selfId = (p: Page) => p.evaluate(() => window.plaudr!.selfId);
const texts = (p: Page) => p.locator('#chat-list .msg-text').allTextContents();

test('Kurznachrichten: an alle, an eine Person per Klick auf die Karte, Zähler, Links', async ({ browser }) => {
  const h = roomHash('chat');
  const [a, b, c] = [await open(browser, h), await open(browser, h), await open(browser, h)];
  await join(a, 'Anna');
  await join(b, 'Bert');
  await join(c, 'Cem');
  await expectMesh([a, b, c], 2);

  await a.locator('#chat-toggle').click();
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
  await b.locator('#chat-toggle').click();
  await expect(b.locator('#chat-unread')).toBeHidden();

  // Leertaste und M im Eingabefeld sind Text, kein Push-to-Talk und kein Stumm.
  await a.fill('#chat-text', '');
  await a.type('#chat-text', 'm m');
  await expect(a.locator('#mode-vad')).toHaveAttribute('aria-pressed', 'true');
  await a.fill('#chat-text', '');

  // Nachrichten sind ein Tab: Bei offenen Nachrichten sind die Karten weg, kleine Avatare stehen oben.
  await expect(a.locator('#peers')).toBeHidden();
  await expect(a.locator('#chat-peers .mini')).toHaveCount(2);
  await expect(a.locator('#chat-peers-text')).toContainText('2 im Raum');
  await a.click('#chat-toggle');
  await expect(a.locator('#chat-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(a.locator('#chat-list')).toBeHidden();

  // Klick auf Cems Namen: Nachrichten gehen auf, an Cem, privat.
  await a.locator(`#peers li[data-peer="${await selfId(c)}"] .name`).click();
  await expect(a.locator('#chat-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(a.locator('#chat-to')).toHaveAttribute('data-to', await selfId(c));
  await expect(a.locator('#chat-to')).toHaveClass(/\bchosen\b/);
  await expect(a.locator('#chat-text')).toHaveAttribute('placeholder', 'Nachricht nur an Cem');
  await expect(a.locator('#chat-text')).toBeFocused();
  await a.keyboard.type('nur für Cem');
  await a.keyboard.press('Enter');
  await expect.poll(() => texts(c)).toEqual(['Hallo zusammen https://plaudr.room.ws/', 'nur für Cem']);
  await expect(c.locator('#chat-list .msg-tag')).toHaveText('nur an dich');
  await expect(a.locator('#chat-list .msg-tag')).toHaveText('nur an Cem');
  await b.waitForTimeout(500);
  expect(await texts(b)).toEqual(['Hallo zusammen https://plaudr.room.ws/']);
  expect(await c.evaluate(() => window.plaudr!.cues().filter((x) => x === 'message'))).toEqual(['message', 'message']);

  // Empfänger über das Menü: Bert wählt Anna, Escape schließt das Menü, „Alle im Raum“ setzt zurück.
  await b.click('#chat-to');
  const menu = b.locator('#chat-to-menu');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.chat-to-item')).toHaveText(['*Alle im Raum', 'AAnna', 'CCem']);
  await expect(menu.locator('[aria-checked="true"]')).toHaveText('*Alle im Raum');
  await menu.locator(`[data-peer="${await selfId(a)}"]`).click();
  await expect(menu).toBeHidden();
  await expect(b.locator('#chat-to')).toHaveAttribute('aria-label', 'Empfänger: nur Anna');
  await expect(b.locator('#chat-text')).toHaveAttribute('placeholder', 'Nachricht nur an Anna');
  await b.click('#chat-to');
  await b.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await b.click('#chat-to');
  await menu.locator('.chat-to-item').first().click();
  await expect(b.locator('#chat-to')).toHaveAttribute('data-to', '');
  await expect(b.locator('#chat-to')).not.toHaveClass(/\bchosen\b/);

  // Cem geht: Empfänger springt auf Alle zurück.
  await c.click('#leave');
  await expect(a.locator('#chat-to')).toHaveAttribute('data-to', '', { timeout: 10_000 });
});

test('Kurznachrichten: allein im Raum bekommt sie niemand', async ({ browser }) => {
  const a = await open(browser, roomHash('chatallein'));
  await join(a, 'Anna');
  await a.locator('#chat-toggle').click();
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
  await a.locator('#chat-toggle').click();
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

  await b.locator('#chat-toggle').tap();
  await expect.poll(() => b.locator('#chat-list .msg').count()).toBe(2);
  await expect.poll(() => opacity(b, 1)).toBe('0');
  await b.locator('#chat-list .msg-text').nth(1).tap();
  await expect.poll(() => opacity(b, 1)).toBe('1');
  await b.locator('#chat-list .msg-text').nth(0).tap();
  await expect.poll(() => opacity(b, 0)).toBe('1');
  await expect.poll(() => opacity(b, 1)).toBe('0');
});

test.describe('Breites Fenster', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Teilnehmer und Nachrichten nebeneinander, schmal ein Tab', async ({ browser }) => {
    const h = roomHash('chatbreit');
    const [a, b] = [await open(browser, h), await open(browser, h)];
    await join(a, 'Anna');
    await join(b, 'Bert');
    await expectMesh([a, b], 1);
    const box = async (p: Page, sel: string) => (await p.locator(sel).boundingBox())!;

    await expect(a.locator('#peers')).toBeVisible();
    await expect(a.locator('#chat-list')).toBeVisible();
    await expect(a.locator('#chat-toggle')).toBeHidden();
    expect((await box(a, '#chat')).x).toBeGreaterThan((await box(a, '#peers')).x + (await box(a, '#peers')).width - 1);
    expect((await box(a, '.call-head')).width).toBeLessThanOrEqual(1120);

    // Sichtbare Nachrichten gelten als gelesen.
    await b.fill('#chat-text', 'hallo breit');
    await b.press('#chat-text', 'Enter');
    await expect.poll(() => texts(a)).toEqual(['hallo breit']);
    await expect(a.locator('#chat-unread')).toBeHidden();

    // Schmal gezogen: wieder ein Tab.
    await a.setViewportSize({ width: 500, height: 800 });
    await expect(a.locator('#chat-toggle')).toBeVisible();
    await expect(a.locator('#chat-list')).toBeHidden();
    await expect(a.locator('#peers')).toBeVisible();

    // Ultrabreit: höchstens 1120 px, mittig.
    await a.setViewportSize({ width: 2560, height: 1440 });
    const head = await box(a, '.call-head');
    expect(head.width).toBeLessThanOrEqual(1120);
    expect(Math.abs(head.x - (2560 - head.x - head.width))).toBeLessThanOrEqual(2);
  });
});
