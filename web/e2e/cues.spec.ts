import { expect, test } from '@playwright/test';
import { closeContexts, expectMesh, join, newContext, open, roomHash } from './helpers';

test.afterEach(closeContexts);

const cues = (p: import('@playwright/test').Page) => p.evaluate(() => window.plaudr!.cues());

test('Töne: kommt, geht, stumm an und aus; wer schon da ist, kommt nicht', async ({ browser }) => {
  const h = roomHash('toene');
  const [a, b] = [await open(browser, h), await open(browser, h)];
  await join(a, 'Anna');
  // Erst nach der Ruhezeit des eigenen Beitritts zählt ein Neuer als „kommt“.
  await a.waitForTimeout(3200);
  await join(b, 'Bert');
  await expectMesh([a, b], 1);
  await expect.poll(() => cues(a)).toEqual(['join']);
  expect(await cues(b)).toEqual([]);

  await a.click('#mode-muted');
  await a.click('#mode-ptt');
  await a.click('#mode-vad');
  expect(await cues(a)).toEqual(['join', 'mute-on', 'mute-off']);

  await b.click('#leave');
  await expect(b.locator('#start')).toBeVisible();
  await expect.poll(() => cues(a), { timeout: 10_000 }).toEqual(['join', 'mute-on', 'mute-off', 'leave']);
});

test('Töne: Klangfarbe in den Einstellungen, Glas vorgewählt', async ({ browser }) => {
  const page = await (await newContext(browser)).newPage();
  await page.goto('/');
  await page.click('#start-settings');
  await expect(page.locator('#sound-glas')).toHaveAttribute('aria-pressed', 'true');
  await page.click('#sound-holz');
  await expect(page.locator('#sound-holz')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#sound-glas')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('plaudr.ui')!).sounds)).toBe('holz');
});
