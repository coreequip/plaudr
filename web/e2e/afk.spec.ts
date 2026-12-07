import { expect, test, type Page } from '@playwright/test';
import { closeContexts, expectMesh, join, open, roomHash } from './helpers';

test.afterEach(closeContexts);

const selfId = (p: Page) => p.evaluate(() => window.plaudr!.selfId);
const audioMuted = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLAudioElement>('#audio audio')].map((a) => a.muted));

test('Abwesend: Mikrofon und Ton aus, die anderen sehen „abwesend“, Wieder da und Moduswahl beenden es', async ({ browser }) => {
  const h = roomHash('afk');
  const [a, b] = [await open(browser, h), await open(browser, h)];
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);
  const aCard = b.locator(`#peers li[data-peer="${await selfId(a)}"] .state`);
  await expect(aCard).toHaveText(/verbunden|spricht/);
  await a.click('#mode-ptt');

  await a.click('#afk');
  await expect(a.locator('#afk-banner')).toBeVisible();
  await expect(a.locator('#afk')).toBeHidden();
  await expect(a.locator('#ptt')).toBeHidden();
  for (const m of ['vad', 'ptt', 'muted']) await expect(a.locator(`#mode-${m}`)).toHaveAttribute('aria-pressed', 'false');
  expect(await audioMuted(a)).toEqual([true]);
  await expect(aCard).toHaveText('abwesend');

  await a.click('#afk-back');
  await expect(a.locator('#afk-banner')).toBeHidden();
  await expect(a.locator('#mode-ptt')).toHaveAttribute('aria-pressed', 'true');
  expect(await audioMuted(a)).toEqual([false]);
  await expect(aCard).toHaveText(/verbunden|spricht/);

  // Ein Modus wählen beendet abwesend ebenfalls; die Taste M auch.
  await a.click('#afk');
  await a.click('#mode-vad');
  await expect(a.locator('#afk-banner')).toBeHidden();
  await expect(aCard).toHaveText(/verbunden|spricht/);
  await a.click('#afk');
  await a.locator('body').click({ position: { x: 5, y: 5 } });
  await a.keyboard.press('m');
  await expect(a.locator('#afk-banner')).toBeHidden();
  await expect(a.locator('#mode-vad')).toHaveAttribute('aria-pressed', 'true');
  expect(await a.evaluate(() => window.plaudr!.cues())).toEqual(['afk-on', 'afk-off', 'afk-on', 'afk-off', 'afk-on', 'afk-off']);
});
