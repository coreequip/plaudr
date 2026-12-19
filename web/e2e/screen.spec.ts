import { expect, test, type Browser, type Page } from '@playwright/test';
import { closeContexts, expectMesh, join, newContext, open, openIn, roomHash } from './helpers';

test.afterEach(closeContexts);

const selfId = (p: Page) => p.evaluate(() => window.plaudr!.selfId);
const videoWidth = (p: Page) => p.locator('#stage-video').evaluate((v) => (v as HTMLVideoElement).videoWidth);

/** Teilt über Knopf und Menü; mode ist der Menüeintrag. */
async function share(p: Page, mode: 'Scharfer Text' | 'Spiele' = 'Scharfer Text') {
  await p.click('#share');
  await p.locator('#share-menu .share-item', { hasText: mode }).click();
  await expect(p.locator('#share')).toHaveAttribute('aria-pressed', 'true');
}

/** Sieht p eine laufende Freigabe von name, mit echtem Bild? */
async function expectSees(p: Page, who: string) {
  await expect(p.locator('#stage')).toBeVisible({ timeout: 15_000 });
  await expect(p.locator('#stage-who')).toHaveText(who);
  await expect.poll(() => videoWidth(p), { timeout: 15_000 }).toBeGreaterThan(0);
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

test('A teilt: B und C sehen das Bild, A die Vorschau, Ton läuft weiter; Stopp per Knopf', async ({ browser }) => {
  const { pages: [a, b, c] } = await room(browser, 'teilen', ['Anna', 'Bert', 'Cem']);
  await a.click('#share');
  await expect(a.locator('#share-menu [aria-checked="true"]')).toContainText('Scharfer Text');
  await a.locator('#share-menu .share-item', { hasText: 'Scharfer Text' }).click();
  await expect(a.locator('#share')).toHaveAttribute('aria-label', 'Freigabe beenden');
  await expectSees(a, 'Du teilst');
  await expectSees(b, 'Anna teilt');
  await expectSees(c, 'Anna teilt');
  await expect(b.locator(`#peers li[data-peer="${await selfId(a)}"] .state`)).toContainText('teilt Bildschirm');
  await expect(b.locator('#stage-chips')).toBeHidden();
  await expectAudioFlows([a, b, c]);
  // Debug-Panel zeigt die Bildschirmspur.
  await b.locator('#debug summary').click();
  await expect(b.locator('#debug-table td[data-k="screen"]').first()).toContainText('↓', { timeout: 10_000 });

  await a.click('#share');
  for (const p of [a, b, c]) await expect(p.locator('#stage')).toBeHidden({ timeout: 10_000 });
  await expect(a.locator('#share')).toHaveAttribute('aria-pressed', 'false');
  await expect(b.locator(`#peers li[data-peer="${await selfId(a)}"] .state`)).not.toContainText('teilt Bildschirm');
});

test('Ende über die Leiste des Browsers beendet die Freigabe überall', async ({ browser }) => {
  const { pages: [a, b] } = await room(browser, 'teilenende', ['Anna', 'Bert']);
  await share(a);
  await expectSees(b, 'Anna teilt');
  await a.evaluate(() => {
    const t = (document.getElementById('stage-video') as HTMLVideoElement).srcObject as MediaStream;
    for (const track of t.getTracks()) {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    }
  });
  await expect(a.locator('#share')).toHaveAttribute('aria-pressed', 'false');
  await expect(b.locator('#stage')).toBeHidden({ timeout: 10_000 });
  expect(await a.evaluate(() => window.plaudr!.sharing())).toBe(false);
});

test('wer während einer Freigabe beitritt, sieht sie', async ({ browser }) => {
  const { h, pages: [a, b] } = await room(browser, 'teilenspaet', ['Anna', 'Bert']);
  await share(a);
  await expectSees(b, 'Anna teilt');
  const c = await open(browser, h);
  await join(c, 'Cem');
  await expectMesh([a, b, c], 2);
  await expectSees(c, 'Anna teilt');
  await expectAudioFlows([a, b, c]);
});

test('zwei teilen gleichzeitig: Chips schalten um, Ton läuft weiter', async ({ browser }) => {
  const { pages: [a, b, c] } = await room(browser, 'teilenzwei', ['Anna', 'Bert', 'Cem']);
  await share(a);
  await share(b);
  await expectSees(c, 'Bert teilt');
  // Die Reihenfolge der Chips folgt der Teilnehmerliste; bei C entscheidet, wessen Angebot zuerst ankommt.
  await expect.poll(async () => (await c.locator('#stage-chips .stage-chip').allTextContents()).sort()).toEqual(['Anna', 'Bert']);
  await c.locator('#stage-chips .stage-chip', { hasText: 'Anna' }).click();
  await expect(c.locator('#stage-who')).toHaveText('Anna teilt');
  await expect(c.locator('#stage-chips [aria-pressed="true"]')).toHaveText('Anna');
  // Bei A ist das fremde Bild groß, die eigene Vorschau steht als „Du“ daneben.
  await expect(a.locator('#stage-who')).toHaveText('Bert teilt');
  await expect(a.locator('#stage-chips .stage-chip')).toHaveText(['Du', 'Bert']);
  await expectAudioFlows([a, b, c]);
});

test('Abwesend beendet die Freigabe', async ({ browser }) => {
  const { pages: [a, b] } = await room(browser, 'teilenafk', ['Anna', 'Bert']);
  await share(a);
  await expectSees(b, 'Anna teilt');
  await a.click('#afk');
  await expect(a.locator('#share')).toHaveAttribute('aria-pressed', 'false');
  await expect(b.locator('#stage')).toBeHidden({ timeout: 10_000 });
});

test('Voreinstellung Spiele aus den Einstellungen ist im Menü vorausgewählt', async ({ browser }) => {
  const { pages: [a, b] } = await room(browser, 'teilenspiele', ['Anna', 'Bert']);
  await a.click('#call-settings');
  await expect(a.locator('#screen-text')).toHaveAttribute('aria-pressed', 'true');
  await a.click('#screen-motion');
  await expect(a.locator('#screen-motion')).toHaveAttribute('aria-pressed', 'true');
  await a.click('#settings-back');
  await a.click('#share');
  await expect(a.locator('#share-menu [aria-checked="true"]')).toContainText('Spiele');
  await a.locator('#share-menu .share-item', { hasText: 'Spiele' }).click();
  await expectSees(b, 'Anna teilt');
  expect(await a.evaluate(() => ((document.getElementById('stage-video') as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0].contentHint)).toBe('motion');
});

test('ältere Version ohne screen: bekommt kein Bild, hört weiter; der Teilende sieht den Hinweis', async ({ browser }) => {
  const h = roomHash('teilenalt');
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
  await join(a, 'Anna');
  await join(b, 'Bert');
  await expectMesh([a, b], 1);
  await share(a);
  await expect(a.locator('#stage-blind')).toHaveText('Bert sieht die Freigabe nicht (ältere Version)');
  await b.waitForTimeout(2000);
  await expect(b.locator('#stage')).toBeHidden();
  expect(await b.evaluate(() => document.querySelectorAll('audio').length)).toBe(1);
  await expectAudioFlows([a, b]);
});

test.describe('Layout mit Freigabe', () => {
  test('ab 1400 px steht das Bild zwischen Teilnehmern und Nachrichten, bei 900 px rechts über den Nachrichten', async ({ browser }) => {
    const { pages: [a, b] } = await room(browser, 'teilenlayout', ['Anna', 'Bert']);
    await share(a);
    await b.setViewportSize({ width: 1500, height: 900 });
    await expectSees(b, 'Anna teilt');
    const box = async (sel: string) => (await b.locator(sel).boundingBox())!;
    let [peers, stage, chat] = [await box('#peers'), await box('#stage'), await box('#chat')];
    expect(stage.x).toBeGreaterThan(peers.x + peers.width - 1);
    expect(chat.x).toBeGreaterThan(stage.x + stage.width - 1);

    await b.setViewportSize({ width: 900, height: 700 });
    await expect.poll(async () => (await box('#stage')).y).toBeLessThan((await box('#chat')).y);
    [peers, stage, chat] = [await box('#peers'), await box('#stage'), await box('#chat')];
    expect(Math.abs(stage.x - chat.x)).toBeLessThanOrEqual(2);
    expect(stage.x).toBeGreaterThan(peers.x + peers.width - 1);
    expect(stage.height).toBeLessThanOrEqual(700 * 0.42 + 80);
  });
});
