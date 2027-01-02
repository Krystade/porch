// Against the seeded emulators (recorder/src/seed-demo.ts): 3 events today (ready ring, ready motion, recording),
// 3 yesterday (failed motion, ready ring, knock). Synthetic data only. Serial: the last test changes the recorder status.
import { test, expect, type Page } from '@playwright/test';

const FS = 'http://127.0.0.1:8180/v1/projects/demo-porch/databases/(default)/documents';
const OWNER = { Authorization: 'Bearer owner' };

test.describe.configure({ mode: 'serial' });

// The one-time 'Add to Home Screen' sheet (the test phone is an iPhone Safari tab) is marked seen unless a test wants it.
async function login(page: Page, code = 'porch-test-1', { sheet = false } = {}) {
  if (!sheet) await page.addInitScript(() => localStorage.setItem('porch.installSheet', 'seen'));
  await page.goto('./');
  await page.getByLabel('Household code').fill(code);
  await page.getByRole('button', { name: 'Open Porch' }).click();
}

test('a wrong code says so and stays on the code screen', async ({ page }) => {
  await login(page, 'nope-nope');
  await expect(page.getByRole('status')).toHaveText("That code isn't right.");
  await expect(page.getByRole('button', { name: 'Open Porch' })).toBeVisible();
  await expect(page.getByTestId('event-row')).toHaveCount(0);
});

test("today's visits: newest first, the recording one on top shows it is still recording", async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('day-title')).toHaveText(/^Today, /);
  const rows = page.getByTestId('event-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Recording…');
  await expect(rows.nth(1).locator('.nm')).toHaveText('Sam & Alex');   // Ring named Sam, our own face groups Alex
  await expect(rows.nth(1)).toContainText('Motion · package · 0:30');
  await expect(rows.nth(2).locator('.nm')).toHaveText('Someone');
  await expect(page.getByTestId('player')).toContainText('Recording — plays when saved');
  await expect(page.getByTestId('recorder-state')).toHaveText('Recorder on · Battery 82%');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await rows.nth(1).click();
  await expect(page.getByTestId('desc')).toHaveText('Sam leaves a box by the door.');
  await rows.nth(2).click();
  await expect(rows.nth(2)).toContainText('Ring · 0:30');
  await expect(page.getByTestId('desc')).toHaveCount(0);
});

test('tapping a saved visit loads its clip in the player', async ({ page }) => {
  await login(page);
  await page.getByTestId('event-row').nth(2).click();
  const video = page.getByTestId('clip');
  await expect(video).toHaveAttribute('src', /clip\.mp4/);
  await expect(video).toHaveAttribute('poster', /snapshot\.jpg/);
  const res = await page.request.get((await video.getAttribute('src'))!);   // the emulator really serves the file
  expect(res.status()).toBe(200);
  expect((await res.body()).subarray(4, 8).toString()).toBe('ftyp');
});

test('yesterday: day nav steps back, a failed clip says why', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await expect(page.locator('.daynav button').last()).toBeDisabled();
  await page.locator('.daynav button').first().click();
  await expect(page.getByTestId('day-title')).toHaveText(/^Yesterday, /);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await page.getByTestId('event-row').first().click();
  await expect(page.getByTestId('player')).toContainText("Clip didn't save: stream did not start");
  await expect(page.locator('.daynav button').last()).toBeEnabled();
});

test('a tick on the day strip selects that visit', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await page.locator('.lane').getByRole('button', { name: /^Someone at/ }).click();
  await expect(page.getByTestId('event-row').nth(2)).toHaveClass(/sel/);
  await expect(page.getByTestId('clip')).toHaveAttribute('src', /clip\.mp4/);
});

test('the day strip shows part of the day: a visit out of view peeks out beside it, a tap or a drag brings it in', async ({ page }) => {
  await login(page);
  await page.locator('.daynav button').first().click();   // yesterday: 12:40 PM, 6:15 PM and 8:52 PM
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  const lane = page.getByTestId('lane'), earlier = page.getByTestId('peek-earlier'), later = page.getByTestId('peek-later');
  const noon = lane.getByRole('button', { name: /at 12:40 PM/ }), night = lane.getByRole('button', { name: /at 8:52 PM/ });
  await expect(earlier).toHaveAccessibleName('1 earlier');
  await expect(later).toBeDisabled();
  await expect(night).toBeInViewport();
  await expect(noon).not.toBeInViewport();
  const color = (l: typeof noon) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await color(earlier.locator('i'))).toBe(await color(noon));
  await earlier.click();
  await expect(noon).toBeInViewport();
  await expect(earlier).toBeDisabled();
  await expect(later).toHaveAccessibleName('2 later');
  await expect(night).toHaveClass(/sel/);   // looking around picks nothing
  await page.waitForTimeout(400);   // the scroll settles
  const b = (await lane.boundingBox())!, y = b.y + 20;
  await page.mouse.move(b.x + b.width - 20, y);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 - 20, y, { steps: 8 });   // three hours: 6:15 PM is in, 8:52 PM is not
  await page.mouse.up();
  await expect(later).toHaveAccessibleName('1 later');
  await expect(night).toHaveClass(/sel/);
  await page.getByTestId('event-row').nth(2).click();   // picking 12:40 in the list brings it into view
  await expect(noon).toBeInViewport();
  await expect(page.getByTestId('lane-time')).toHaveText('12:40p');
  await page.waitForTimeout(400);
  await page.getByTestId('event-row').first().evaluate((el: HTMLElement) => el.click());
  await expect(night).toHaveClass(/sel/);
  await earlier.click();
  await expect(noon).toBeInViewport();
  await page.waitForTimeout(400);
  const m = (await noon.boundingBox())!;
  await page.mouse.click(m.x + m.width + 14, m.y + 5);   // beside a thin mark still picks it
  await expect(noon).toHaveClass(/sel/);
});

test('pinching the day strip shows more or fewer hours, around the spot between the fingers', async ({ page }) => {
  await login(page);
  await page.locator('.daynav button').first().click();
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  const lane = page.getByTestId('lane'), night = lane.getByRole('button', { name: /at 8:52 PM/ });
  await expect(page.getByTestId('peek-earlier')).toHaveAccessibleName('1 earlier');
  // Playwright has no two-finger touch, so the events are made by hand; `at` is where the middle is, 0 to 1.
  const pinch = (from: number, to: number, at: number) => lane.evaluate(async (el, [from, to, at]) => {
    const r = el.getBoundingClientRect(), mid = r.left + r.width * at, y = r.top + 20;
    const fire = (type: string, gap: number, n = 2) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: [{ clientX: mid - gap / 2, clientY: y }, { clientX: mid + gap / 2, clientY: y }].slice(0, n) }); el.dispatchEvent(e); return e.defaultPrevented; };
    fire('touchstart', from);
    let held = true;
    for (let i = 1; i <= 6; i++) { held = fire('touchmove', from + ((to - from) * i) / 6) && held; await new Promise(requestAnimationFrame); }
    fire('touchend', to, 1);
    return held;   // the page itself must not zoom
  }, [from, to, at]);
  const x = async () => { const b = (await night.boundingBox())!, l = (await lane.boundingBox())!; return (b.x + b.width / 2 - l.x) / l.width; };
  const was = await x();
  expect(await pinch(100, 200, was)).toBe(true);   // 6 h to 3 h
  expect(await x()).toBeCloseTo(was, 1);
  await expect(page.getByTestId('peek-earlier')).toHaveAccessibleName('2 earlier');
  await expect(lane.getByText('7:30', { exact: true })).toHaveCount(2);   // morning and evening
  await pinch(240, 24, 0.5);   // all the way out
  for (const p of ['peek-earlier', 'peek-later']) await expect(page.getByTestId(p)).toBeDisabled();
  await expect(lane.getByText('7:30', { exact: true })).toHaveCount(0);
  expect(await lane.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
  await page.locator('.daynav button').last().click();   // the zoom stays from day to day
  await expect(page.getByTestId('day-title')).toHaveText(/^Today/);
  expect(await lane.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
});

test("each person has a color: a visit wears its person's, two people one in between, and picking another changes it", async ({ page, request }) => {
  const edge = (i: number) => page.getByTestId('event-row').nth(i).evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
  const tick = () => page.locator('.lane').getByRole('button', { name: /^Sam & Alex at/ }).evaluate((el) => getComputedStyle(el).backgroundColor);
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await expect(page.locator('.nm.known')).toHaveText('Sam & Alex');
  const both = await edge(1);
  expect(both).toBe(await tick());
  expect(await edge(2)).toBe('rgb(142, 142, 147)');   // nobody known
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByTestId('people').getByRole('button', { name: /Sam/ }).click();
  await page.getByRole('radio', { name: 'Pink' }).click();
  await expect(page.getByRole('radio', { name: 'Pink' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await (await request.get(`${FS}/people/p-sam`, { headers: OWNER })).json()).fields.color?.stringValue).toBe('#FF6FAE');
  await page.getByTestId('person-sheet').getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.locator('.nm.known')).toHaveText('Sam & Alex');
  await expect.poll(() => edge(1)).not.toBe(both);
  for (const own of ['rgb(255, 111, 174)', 'rgb(77, 163, 255)']) expect(await edge(1)).not.toBe(own);
});

test('keep a clip: the button flips, the row is marked, it survives a reload, and un-keeping works', async ({ page }) => {
  await login(page);
  await page.getByTestId('event-row').nth(2).click();
  const keep = page.getByTestId('keep');
  await expect(keep).toHaveText('Keep');
  await keep.click();
  await expect(keep).toHaveText('Kept');
  await expect(page.getByTestId('event-row').nth(2).getByLabel('kept')).toBeVisible();
  await page.reload();
  await page.getByTestId('event-row').nth(2).click();
  await expect(page.getByTestId('keep')).toHaveText('Kept');
  await page.getByTestId('keep').click();
  await expect(page.getByTestId('keep')).toHaveText('Keep');
  await expect(page.getByTestId('event-row').nth(2).getByLabel('kept')).toHaveCount(0);
});

test('no Keep button on a clip that is still recording', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await expect(page.getByTestId('player')).toContainText('Recording');
  await expect(page.getByTestId('keep')).toHaveCount(0);
});

test('settings shows the recorder and the account; sign out', async ({ page }) => {
  // A picture's link that arrives while signing out, after the saved links are wiped: clearing Firestore's copy is slowed down to leave room for it.
  await page.addInitScript(() => {
    const del = IDBFactory.prototype.deleteDatabase;
    IDBFactory.prototype.deleteDatabase = function (name) {
      const f = {} as IDBOpenDBRequest;
      document.title = 'wiping';
      setTimeout(() => { const r = del.call(this, name); r.onsuccess = (e) => f.onsuccess?.call(r, e); r.onerror = (e) => f.onerror?.call(r, e); r.onblocked = (e) => f.onblocked?.call(r, e); }, 1500);
      return f;
    };
  });
  let letGo = () => {};
  const signingOut = new Promise<void>((r) => { letGo = r; }), asked = page.waitForRequest(/people%2Fdemo\.jpg/);
  await page.route(/people%2Fdemo\.jpg/, async (r) => { const answer = await r.fetch(); await signingOut; await r.fulfill({ response: answer }).catch(() => {}); });
  await login(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText('Battery Doorbell Plus')).toBeVisible();
  await expect(page.getByText('Household code')).toBeVisible();
  await expect(page.getByText('1.2 GB of 3.0 GB')).toBeVisible();
  await expect(page.getByText('41 MB of 1.0 GB')).toBeVisible();
  await expect(page.getByRole('switch', { name: /Rings/ })).toBeVisible();
  await expect(page.getByTestId('people').getByRole('button', { name: /Sam/ })).toBeVisible();
  await asked;
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveTitle('wiping');
  letGo();
  await reloaded;
  await expect(page.getByRole('button', { name: 'Open Porch' })).toBeVisible();
  // Nothing of the household stays on the phone: Firestore's saved copy and the saved clip links are gone.
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n?.startsWith('firestore')))).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('porch.urls'))).toBeNull();
});

test('Live before any tap: the latest picture, the door and its time, a play button', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: 'Live' }).last().click();
  await expect(page.getByTestId('live-status')).toContainText(/Front Door · picture from \d/);
  await expect(page.locator('.live-poster')).toBeVisible();
  await expect(page.getByTestId('live-start')).toBeEnabled();
});

test('a recorder that stopped checking in shows the offline banner', async ({ page, request }) => {
  // Rules forbid clients writing status; the emulator's owner token bypasses them (test-only).
  const at = Date.now() - 47 * 60_000;
  const r = await request.patch('http://127.0.0.1:8180/v1/projects/demo-porch/databases/(default)/documents/status/recorder?updateMask.fieldPaths=at',
    { headers: { Authorization: 'Bearer owner' }, data: { fields: { at: { integerValue: String(at) } } } });
  expect(r.ok()).toBe(true);
  await login(page);
  // The banner waits for the PC's status to load (no 'never checked in' flash); emulator long polling in WebKit takes ~4-5 s.
  await expect(page.getByRole('alert')).toContainText('PC recorder offline since', { timeout: 15_000 });
  await expect(page.getByTestId('recorder-state')).toHaveText('Recorder offline');
  await page.getByRole('button', { name: 'Live' }).last().click();
  await expect(page.getByTestId('live-status')).toContainText('Recorder offline since');
  await expect(page.getByTestId('live-start')).toBeDisabled();
});

test('search: words match descriptions and names, chips filter, picking a hit opens it on its day', async ({ page }) => {
  await login(page);
  await page.getByTestId('search-open').click();
  await expect(page.getByTestId('search-hit')).toHaveCount(6);
  await page.getByTestId('search-input').fill('box');
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  await expect(page.getByTestId('search-hit')).toContainText('Sam leaves a box by the door.');
  await page.getByTestId('search-input').fill('');
  await page.getByRole('button', { name: 'Rings' }).click();
  await expect(page.getByTestId('search-hit')).toHaveCount(2);
  await page.getByTestId('search-input').fill('zebra');
  await expect(page.getByText('No visits match in the last 30 days.')).toBeVisible();
  await page.getByTestId('search-input').fill('sam');
  await page.getByRole('button', { name: 'Rings' }).click();
  await page.getByTestId('search-hit').click();
  await expect(page.getByTestId('desc')).toHaveText('Sam leaves a box by the door.');
  await expect(page.getByTestId('day-title')).toHaveText(/^Today, /);
});

test('a saved clip has a share button; a recording one does not', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('share')).toHaveCount(0);
  await page.getByTestId('event-row').nth(1).click();
  await expect(page.getByTestId('share')).toBeVisible();
});

test('mode: picking Home in Settings shows on the Activity header and survives a reload', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'Home' }).click();
  await expect(page.getByTestId('mode-note')).toContainText('nobody gets a motion alert');
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('radio', { name: 'Home' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByTestId('recorder-state')).toContainText('Home');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'Away' }).click();
  await expect.poll(async () => (await (await page.request.get(`${FS}/status/mode`, { headers: OWNER })).json()).fields.mode.stringValue).toBe('away');   // later tests count on it
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByTestId('recorder-state')).not.toContainText('Home');
});

test('snapshots: hourly stills under the day lane; tapping one shows it, tapping a visit goes back', async ({ page }) => {
  await login(page);
  await page.locator('.daynav button').first().click();
  await expect(page.getByTestId('snap-thumb')).toHaveCount(13);
  // The alerts card pushes the stills under the tab bar, and the sticky player covers the top half of this Safari-tab
  // viewport, so Playwright's own scroll-into-view lands them under one or the other. Scroll as a thumb would: just
  // enough to lift the row above the tab bar.
  const noon = page.getByRole('button', { name: 'Snapshot at 12:00 PM' });
  await noon.evaluate((el) => scrollBy(0, el.getBoundingClientRect().bottom - document.querySelector('.tabbar')!.getBoundingClientRect().top + 8));
  await noon.click();
  await expect(page.getByTestId('still')).toContainText('Snapshot · 12:00 PM');
  await expect(page.getByTestId('still').locator('img')).toBeVisible();
  await page.getByTestId('event-row').first().click();
  await expect(page.getByTestId('still')).toHaveCount(0);
  await expect(page.getByTestId('player')).toBeVisible();
});

test('an unusual visit is labelled in the list', async ({ page }) => {
  await login(page);
  await page.locator('.daynav button').first().click();
  await expect(page.getByTestId('event-row').first()).toContainText('Unusual');
  await expect(page.getByTestId('event-row').nth(1)).not.toContainText('Unusual');
});

test('a ring alert (?live=1) opens Live already connecting, and drops the flag so a reload does not redial', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await page.goto('./?e=x&live=1');
  // It dialled by itself. Headless WebKit on Windows has no RTCPeerConnection: then (only then) the browser message is right.
  const rtc = await page.evaluate(() => typeof RTCPeerConnection !== 'undefined');
  await expect(page.getByTestId('live-frame')).toContainText(rtc ? /Connecting to|Waiting for picture|didn't answer/ : "This browser can't do live view.");
  await expect(page).not.toHaveURL(/live=1/);
  await page.reload();
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await expect(page.getByTestId('live-frame')).toHaveCount(0);
});

test('a ring alert dials once: after Stop, Activity and back to Live does not call Ring again', async ({ page }) => {
  // A stand-in peer connection that counts how often Live dials and never finishes its offer (so nothing is written).
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __pcs: number };
    w.__pcs = 0;
    w.RTCPeerConnection = class {
      iceGatheringState = 'new'; connectionState = 'new'; localDescription = null; remoteDescription = null;
      constructor() { w.__pcs++; }
      addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
      createOffer() { return new Promise(() => {}); }
      getStats() { return Promise.resolve(new Map()); }
      close() {}
    };
    if (typeof MediaStream === 'undefined') w.MediaStream = class { addTrack() {} getTracks() { return []; } };
  });
  await login(page);
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await page.goto('./?e=x&live=1');
  await expect(page.getByTestId('live-frame')).toContainText('Connecting to');
  // The peer connection is made once the relay settings are read (up to 2 s), so wait for it rather than snapshot.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __pcs: number }).__pcs)).toBe(1);
  await page.getByTestId('live-stop').click();
  await expect(page.getByTestId('live-start')).toBeVisible();
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(page.getByTestId('live-frame')).toHaveCount(0);
  await page.getByRole('button', { name: 'Live' }).last().click();
  await expect(page.getByTestId('live-start')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __pcs: number }).__pcs)).toBe(1);
  await expect(page.getByTestId('live-frame')).not.toContainText('Connecting to');
});

test('heard: a ring shows what was said, search finds words and knocks, a knock is labelled', async ({ page }) => {
  await login(page);
  await page.getByTestId('event-row').nth(2).click();
  await expect(page.getByTestId('transcript')).toHaveText('“Hi, is Alex home? I brought the charger back.”');
  await page.getByTestId('search-open').click();
  await page.getByTestId('search-input').fill('charger');
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  await page.getByTestId('search-input').fill('');
  await page.getByRole('button', { name: 'Knocks' }).click();
  await expect(page.getByTestId('search-hit')).toHaveCount(1);
  await page.getByTestId('search-hit').click();
  await expect(page.locator('.vcard.sel')).toContainText('Knock');
});

test('a network failure at login says no connection, not a wrong code', async ({ page }) => {
  await page.route(/127\.0\.0\.1:9119/, (r) => r.abort('internetdisconnected'));
  await login(page);
  await expect(page.getByRole('status')).toHaveText(/^No connection/);
  await expect(page.getByRole('status')).not.toHaveText("That code isn't right.");
});

test('a cold start with no signal says it cannot reach Porch (never "Not in the household"), and Retry gets in', async ({ page, browser }) => {
  test.setTimeout(60_000);
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  // Keep only the sign-in (Firebase Auth's IndexedDB), not Firestore's saved copy: a phone that never cached the household.
  const state = await page.context().storageState({ indexedDB: true });
  for (const o of state.origins as { localStorage: { name: string }[]; indexedDB?: { name: string }[] }[]) {
    o.indexedDB = (o.indexedDB ?? []).filter((d) => d.name === 'firebaseLocalStorageDb');
    o.localStorage = o.localStorage.filter((x) => !x.name.startsWith('firestore'));
  }
  const ctx = await browser.newContext({ ...test.info().project.use, storageState: state });
  const p2 = await ctx.newPage();
  await p2.route(/127\.0\.0\.1:8180/, (r) => r.abort());
  await p2.goto('./');
  await expect(p2.getByRole('heading', { name: "Can't reach Porch" })).toBeVisible({ timeout: 30_000 });
  await expect(p2.getByText('Not in the household')).toHaveCount(0);
  await expect(p2.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await p2.unroute(/127\.0\.0\.1:8180/);
  await p2.getByRole('button', { name: 'Retry' }).click();
  await expect(p2.getByTestId('event-row')).toHaveCount(3, { timeout: 20_000 });
  await ctx.close();
});

test('losing signal shows a grey no-connection bar and the saved visits, not the red PC banner', async ({ page, context }) => {
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await context.setOffline(true);
  await expect(page.getByTestId('offline-bar')).toContainText('No connection');
  await expect(page.getByTestId('recorder-state')).toHaveText('No connection');
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('Nobody has come by today.')).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.getByTestId('offline-bar')).toHaveCount(0, { timeout: 15_000 });
});

test('a clip that cannot be fetched says so with Retry, and Retry loads it', async ({ page }) => {
  test.setTimeout(60_000);
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await page.route(/127\.0\.0\.1:9219/, (r) => r.abort());
  await page.evaluate(() => localStorage.removeItem('porch.urls'));
  await page.reload();
  await page.getByTestId('event-row').nth(2).click();
  await expect(page.getByTestId('media-error')).toContainText("Couldn't load this clip.", { timeout: 25_000 });
  await page.unroute(/127\.0\.0\.1:9219/);
  await page.getByTestId('media-error').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId('clip')).toHaveAttribute('src', /clip\.mp4/, { timeout: 15_000 });
  await expect(page.getByTestId('media-error')).toHaveCount(0);
});

test('search with no signal labels the saved results instead of claiming they are all', async ({ page, context }) => {
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await context.setOffline(true);
  await page.getByTestId('search-open').click();
  await expect(page.getByTestId('search-cached')).toContainText('Showing visits saved on this phone');
  await expect(page.getByTestId('search-hit')).toHaveCount(3);
  await expect(page.getByTestId('search-input')).toHaveAttribute('placeholder', 'Search visits');
  await context.setOffline(false);
});

test('in a Safari tab, a one-time sheet explains Add to Home Screen', async ({ page }) => {
  // It shows before the code screen on purpose: the Home Screen app has its own storage, so the code is typed there.
  await page.goto('./');
  const sheet = page.getByTestId('install-sheet');
  await expect(sheet).toContainText('Add to Home Screen');
  await expect(sheet).toContainText('Open as Web App');
  await expect(sheet).toContainText('type the household code there');
  await sheet.getByRole('button', { name: 'Got it' }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByLabel('Household code').fill('porch-test-1');
  await page.getByRole('button', { name: 'Open Porch' }).click();
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await expect(page.getByTestId('install-sheet')).toHaveCount(0);
  await expect(page.getByTestId('install-sheet')).toHaveCount(0);
  // With the sheet gone, Activity still says why there are no alerts, and can be put away.
  const card = page.getByTestId('alerts-card');
  await expect(card).toContainText('Alerts are off in Safari');
  await card.getByRole('button', { name: 'Show me how' }).click();
  await expect(page.getByTestId('install-sheet')).toBeVisible();
  await page.getByTestId('install-sheet').getByRole('button', { name: 'Got it' }).click();
  await card.getByRole('button', { name: 'Not now' }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await expect(page.getByTestId('alerts-card')).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Show me how' }).click();
  await expect(page.getByTestId('install-sheet')).toBeVisible();
});

test('left open past midnight, the day view moves on to the new today', async ({ page }) => {
  const late = new Date(); late.setHours(23, 59, 0, 0);
  await page.clock.install({ time: late });
  await login(page);
  await expect(page.getByTestId('event-row')).toHaveCount(3);
  await page.clock.fastForward('02:00');
  await expect(page.getByTestId('day-title')).toHaveText(/^Today, /);
  await expect(page.getByTestId('day-title')).not.toHaveText(`Today, ${late.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`);
  await expect(page.getByText('Nobody has come by today.')).toBeVisible({ timeout: 15_000 });
});

test('home-screen app: one tap turns on ring alerts and sends a first test alert; Settings counts the phone and shows what the PC said', async ({ page, request, context }) => {
  test.setTimeout(90_000);
  // Stand-ins for what headless WebKit lacks: Home Screen mode, notification permission, a push subscription.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    let perm = 'default';
    (window as any).Notification = { get permission() { return perm; }, requestPermission: async () => (perm = 'granted') };
    (window as any).PushManager = function PushManager() {};
    let sub: any = null;
    const pushManager = {
      getSubscription: async () => sub,
      subscribe: async () => (sub = { endpoint: 'https://web.push.apple.com/e2e-phone', toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p', auth: 'a' } }; }, unsubscribe: async () => { sub = null; return true; } }),
    };
    const sw = { ready: Promise.resolve({ pushManager }), addEventListener() {}, removeEventListener() {}, startMessages() {}, register: async () => ({}) };
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  });
  await login(page);
  const card = page.getByTestId('alerts-card');
  await expect(card).toContainText('Get ring alerts on this phone');
  await card.getByRole('button', { name: 'Turn on ring alerts' }).click();
  await expect(card).toHaveCount(0);
  // The recorder isn't running here: the test does what the PC does. It waits for a new request (no answer on it yet),
  // checks it, and writes the answer back on it.
  let name = '', by = '';
  const nextRequest = async () => {
    await expect.poll(async () => {
      const docs = (await (await request.get(`${FS}/pushtest`, { headers: OWNER })).json()).documents ?? [];
      const d = docs.find((x: any) => !x.fields.reason);
      name = d?.name ?? ''; by = d?.fields.by.stringValue ?? '';
      return d ? Object.keys(d.fields).sort() : null;
    }, { timeout: 15_000 }).toEqual(['at', 'by']);
  };
  const answer = (reason: string, status: number) => request.patch(
    `http://127.0.0.1:8180/v1/${name}?updateMask.fieldPaths=reason&updateMask.fieldPaths=sent&updateMask.fieldPaths=status&updateMask.fieldPaths=mine`,
    { headers: OWNER, data: { fields: { reason: { stringValue: reason }, sent: { integerValue: reason === 'sent' ? '1' : '0' }, status: { integerValue: String(status) }, mine: { booleanValue: true } } } });
  await nextRequest();   // turning alerts on sent a first test alert by itself
  await answer('sent', 201);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('switch', { name: /Rings/ })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('phones')).toHaveText('1 phone gets alerts.');
  // Motion: off, near the door or anything, saved for this phone. Near the door has a line to drag.
  const saved = async () => { const f = (await (await request.get(`${FS}/members/${by}/devices`, { headers: OWNER })).json()).documents?.[0]?.fields; return [f?.motion?.booleanValue, f?.nearOnly?.booleanValue, f?.nearLine?.doubleValue]; };
  await expect(page.getByTestId('alerts-group').getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: /^Distance/ })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Near the door' }).click();
  await expect.poll(saved).toEqual([true, true, undefined]);
  await page.getByRole('button', { name: /^Distance/ }).click();
  const line = page.getByRole('slider', { name: 'How near the door' });
  await expect(line).toHaveAttribute('aria-valuenow', '85');
  await expect(line).toHaveAttribute('aria-disabled', 'false');
  const pic = (await page.locator('.porchpic').boundingBox())!, grip = (await line.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 22);
  await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2, grip.y + 22 - pic.height * 0.15, { steps: 5 }); await page.mouse.up();
  await expect.poll(saved).toEqual([true, true, 0.7]);
  await expect(page.locator('.porchpic')).toHaveAttribute('style', /url\(/);
  await expect(page.getByRole('button', { name: /^Distance/ })).toContainText('Farther');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(saved).toEqual([true, true, 0.85]);
  // Quiet for people picked by name.
  const quiet = async () => { const f = (await (await request.get(`${FS}/members/${by}/devices`, { headers: OWNER })).json()).documents?.[0]?.fields; return f?.quietFor?.arrayValue?.values?.length ?? 0; };
  const who = page.getByRole('group', { name: 'Stay quiet for' }).getByRole('checkbox').first();
  await who.click();
  await expect.poll(quiet).toBe(1);
  await expect(who).toBeChecked();
  if (process.env.SHOT2) { await who.scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT2 }); }
  await who.click();
  await expect.poll(quiet).toBe(0);
  await page.getByRole('radio', { name: 'Anything' }).click();
  await expect.poll(saved).toEqual([true, false, 0.85]);
  await expect(line).toHaveCount(0);
  await page.getByTestId('test-alert').click();
  await nextRequest();
  await answer('sent', 201);
  await expect(page.getByTestId('test-result')).toHaveText(/^Sent to this phone/);
  // A push Apple refused says so, with the code, though the PC then deletes the request.
  await page.getByTestId('test-alert').click();
  await nextRequest();
  await answer('gone', 410);
  await expect(page.getByTestId('test-result')).toHaveText(/expired \(410\)/);
  await request.delete(`http://127.0.0.1:8180/v1/${name}`, { headers: OWNER });
  await expect(page.getByTestId('test-result')).toHaveText(/expired \(410\)/);
  // No signal: it says so instead of spinning on "Sending test alert…".
  await context.setOffline(true);
  await page.getByTestId('test-alert').click();
  await expect(page.getByTestId('test-result')).toHaveText(/^No connection/, { timeout: 25_000 });
  await context.setOffline(false);
  // Clean up the request and the device so later runs start with no phones.
  await request.delete(`http://127.0.0.1:8180/v1/${name}`, { headers: OWNER });
  const devs = await (await request.get(`${FS}/members/${by}/devices`, { headers: OWNER })).json();
  for (const d of devs.documents ?? []) await request.delete(`http://127.0.0.1:8180/v1/${d.name}`, { headers: OWNER });
});

test('the front door: two taps or a hold ask the PC to unlock, its answer shows, and the switch turns arrivals off', async ({ page, request }) => {
  const patch = (fields: Record<string, unknown>) => request.patch(`${FS}/status/door?${Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join('&')}`, { headers: OWNER, data: { fields } });
  const asked = async (what: string) => {
    let id = '';
    await expect.poll(async () => { const f = (await (await request.get(`${FS}/door/do`, { headers: OWNER })).json()).fields; id = f?.id.stringValue ?? ''; return f?.do.stringValue; }).toBe(what);
    await request.delete(`${FS}/door/do`, { headers: OWNER });
    return id;
  };
  const answer = (id: string, result: string, more = {}) => patch({ answer: { mapValue: { fields: { id: { stringValue: id }, result: { stringValue: result } } } }, ...more });
  await request.delete(`${FS}/door/do`, { headers: OWNER });
  await patch({ at: { integerValue: String(Date.now()) }, auto: { booleanValue: true }, locked: { booleanValue: true }, relocks: { booleanValue: false } });
  await login(page);
  const bar = page.getByTestId('door-bar');
  await expect(bar).toContainText('Locked');
  await bar.getByRole('button', { name: 'Unlock' }).click();
  await expect(bar.getByRole('button')).toHaveText('Tap to confirm');
  expect((await request.get(`${FS}/door/do`, { headers: OWNER })).status()).toBe(404);   // one tap asks for nothing
  await bar.getByRole('button').click();
  let id = await asked('unlock');
  await expect(bar).toContainText('Unlocking');
  await answer(id, 'ok', { locked: { booleanValue: false }, relocks: { booleanValue: true } });
  await expect(bar).toContainText('Locks 15 s after nobody is in view');
  await bar.getByRole('button', { name: 'Lock now' }).click();
  id = await asked('lock');
  await answer(id, 'ok', { locked: { booleanValue: true }, relocks: { booleanValue: false } });
  await expect(bar).toContainText('Locked');
  await page.getByRole('button', { name: 'Live' }).last().click();
  const hold = page.getByTestId('door-row').getByRole('button');
  await hold.click();   // a tap is not a hold
  await page.waitForTimeout(1000);
  expect((await request.get(`${FS}/door/do`, { headers: OWNER })).status()).toBe(404);
  await hold.dispatchEvent('pointerdown');
  id = await asked('unlock');
  await answer(id, 'failed');
  await expect(page.getByTestId('door-row')).toContainText("didn't confirm");
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('switch', { name: /Unlock on arrival/ }).click();
  id = await asked('auto-off');
  await answer(id, 'ok', { auto: { booleanValue: false } });
  await expect(page.getByRole('switch', { name: /Unlock on arrival/ })).toHaveAttribute('aria-checked', 'false');
  await patch({ at: { integerValue: '1000' } });   // the PC went quiet
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByTestId('door-bar').getByRole('button')).toBeDisabled();
});

test('an alert opens its visit once, and one that is gone says so', async ({ page }) => {
  await login(page);
  await expect(page.getByTestId('event-row').first()).toBeVisible();
  await page.goto('./?e=20200102-030405000-1');
  await expect(page.getByTestId('gone-bar')).toContainText("That visit isn't here");
  expect(page.url()).not.toContain('e=');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByTestId('day-title')).toContainText('Today');
  await expect(page.getByTestId('gone-bar')).toHaveCount(0);
});

test('what the door is doing, and trouble reaching Ring, show in the app', async ({ page, request }) => {
  const patch = (path: string, fields: Record<string, unknown>) => request.patch(`${FS}/${path}?${Object.keys(fields).map((k) => `updateMask.fieldPaths=${k}`).join('&')}`, { headers: OWNER, data: { fields } });
  await patch('status/door', { at: { integerValue: String(Date.now()) }, locked: { booleanValue: true }, auto: { booleanValue: true }, hears: { booleanValue: true }, doing: { nullValue: null }, who: { arrayValue: { values: [{ stringValue: 'Sam' }] } } });
  await login(page);
  const bar = page.getByTestId('door-bar');
  await expect(bar).toContainText('Unlocks for Sam on arrival');
  await patch('status/door', { doing: { stringValue: 'looking' } });
  await expect(bar).toContainText('Looking for a face');
  await patch('status/door', { doing: { stringValue: 'unlocking' } });
  await expect(bar).toContainText('Unlocking');
  await expect(bar.getByRole('button')).toBeDisabled();
  await patch('status/door', { doing: { nullValue: null }, hears: { booleanValue: false } });
  await expect(bar).toContainText('Lock not answering');
  await patch('status/door', { hears: { booleanValue: true } });
  await patch('status/recorder', { at: { integerValue: String(Date.now()) }, ringOk: { booleanValue: false }, lastError: { stringValue: 'Ring sign-in needed' } });
  await expect(page.getByTestId('recorder-state')).toHaveText('Ring sign-in needed');
  await expect(page.getByRole('alert')).toContainText("New visits won't show here");
  await patch('status/recorder', { ringOk: { booleanValue: true }, lastError: { nullValue: null } });
  await expect(page.getByTestId('recorder-state')).toContainText('Recorder on');
  const camera = (await (await request.get(`${FS}/status/recorder`, { headers: OWNER })).json()).fields.cameras;
  const lost = structuredClone(camera); lost.arrayValue.values[0].mapValue.fields.offline = { booleanValue: true };
  await patch('status/recorder', { cameras: lost });
  await expect(page.getByTestId('recorder-state')).toHaveText('Doorbell offline');
  await expect(page.getByRole('alert')).toContainText("until it's back on the Wi-Fi");
  await patch('status/recorder', { cameras: camera });
  await expect(page.getByTestId('recorder-state')).toContainText('Recorder on');
});

test('sort faces: select all and a person, undo, drag one, a new name, delete', async ({ page, request }) => {
  const to = async () => Object.fromEntries((((await (await request.get(`${FS}/faces`, { headers: OWNER })).json()).documents ?? []) as any[]).map((d) => [d.name.split('/').pop(), `${d.fields.to.stringValue ?? ''}${d.fields.name ? ` ${d.fields.name.stringValue}` : ''}`]));
  await login(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByTestId('people').getByRole('button', { name: /^Sort faces 8/ }).click();
  const sort = page.getByTestId('sort-faces'), faces = sort.getByTestId('face'), sam = sort.getByRole('region', { name: 'Probably Sam' });
  await expect(faces).toHaveCount(8);
  await expect(sort.getByRole('region', { name: 'No idea' }).getByTestId('face')).toHaveCount(3);
  await expect(sort.getByRole('button', { name: 'Delete' })).toBeDisabled();
  await sam.getByRole('button', { name: 'Select all' }).click();
  await expect(sort).toContainText('2 selected. Who is it?');
  await sort.getByRole('button', { name: 'Sam', exact: true }).click();
  await expect(sort.getByRole('status')).toContainText('2 pictures added to Sam');
  await expect(faces).toHaveCount(6);
  await expect.poll(to).toMatchObject({ f0: 'p-sam', f1: 'p-sam', f2: '' });
  await sort.getByRole('button', { name: 'Undo' }).click();
  await expect(faces).toHaveCount(8);
  await expect.poll(to).toMatchObject({ f0: '', f1: '' });
  // Hold one and drag it onto Alex; a quick swipe over a face must not pick it up or select it.
  const box = (l: typeof faces) => l.boundingBox().then((b) => [b!.x + b!.width / 2, b!.y + b!.height / 2] as const);
  const [x, y] = await box(faces.nth(2)), [bx, by] = await box(sort.getByRole('button', { name: 'Alex', exact: true }));
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y - 40, { steps: 3 }); await page.mouse.up();
  await expect(faces).toHaveCount(8);
  // A swipe sideways takes every face it passes, gives back what it returns over, and unselects from a selected one.
  await sort.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  const [x3, y3] = await box(faces.nth(5)), [x5] = await box(faces.nth(7)), [x4] = await box(faces.nth(6)), chosen = sort.locator('[data-testid=face][aria-pressed=true]');
  await page.mouse.move(x3, y3); await page.mouse.down(); await page.mouse.move(x5, y3, { steps: 5 });
  await expect(chosen).toHaveCount(3);
  await page.mouse.move(x4, y3, { steps: 3 });
  await expect(chosen).toHaveCount(2);
  await page.mouse.move(x5, y3, { steps: 3 }); await page.mouse.up();
  await expect(sort).toContainText('3 selected. Who is it?');
  await page.mouse.move(x5, y3); await page.mouse.down(); await page.mouse.move(x3, y3, { steps: 5 }); await page.mouse.up();
  await expect(chosen).toHaveCount(0);
  await sort.evaluate((e) => { e.scrollTop = 0; });
  await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.move(bx, by, { steps: 6 });
  await expect(sort.locator('.bucket.over')).toHaveText('Alex');
  await page.mouse.up();
  await expect.poll(to).toMatchObject({ f2: 'p-alex' });
  await faces.last().click();
  await sort.getByRole('button', { name: 'New' }).click();
  await sort.getByLabel('Name').fill('Kim');
  await sort.getByRole('button', { name: 'Save' }).click();
  await expect.poll(to).toMatchObject({ f5: 'new Kim' });
  await faces.last().click();
  await sort.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(to).toMatchObject({ f4: 'no', f3: '' });
  // Strangers who look alike are together, and can be kept under their number without typing a name.
  await sort.getByRole('region', { name: 'Person 1' }).getByRole('button', { name: 'Select all' }).click();
  await sort.getByRole('button', { name: 'New' }).click();
  await expect(sort.getByLabel('Name')).toHaveAttribute('placeholder', 'Person 1');
  await sort.getByRole('button', { name: 'Save' }).click();
  await expect.poll(to).toMatchObject({ f6: 'new Person 1', f7: 'new Person 1' });
  await expect(faces).toHaveCount(3);
  await sort.getByRole('button', { name: /Settings/ }).click();
  await expect(page.getByTestId('people')).toContainText("3 the home PC isn't sure about");
});

test('sorted faces: check the ones that confuse, move a picture to the right person, keep, delete, undo', async ({ page, request }) => {
  const to = async () => Object.fromEntries((((await (await request.get(`${FS}/pictures`, { headers: OWNER })).json()).documents ?? []) as any[]).map((d) => [d.name.split('/').pop(), `${d.fields.to.stringValue ?? ''}${d.fields.name ? ` ${d.fields.name.stringValue}` : ''}`]));
  await login(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('people')).toContainText('2 to check');
  await page.getByTestId('people').getByRole('button', { name: /^Alex/ }).click();
  await page.getByRole('button', { name: 'See and fix their pictures' }).click();
  const sort = page.getByTestId('sort-faces'), check = sort.getByRole('region', { name: 'Check these' }), alex = sort.getByRole('region', { name: 'Alex' });
  await expect(sort.getByRole('tab', { name: 'Sorted' })).toHaveAttribute('aria-selected', 'true');
  await expect(check.getByTestId('face')).toHaveCount(2);
  await expect(check.locator('.why').first()).toHaveText("RobinLooks a lot like Sam and Alex. 8 of their pictures aren't used because of it.");
  await expect(alex.getByTestId('face')).toHaveCount(5);
  await alex.getByTestId('face').first().click();
  await expect(alex).toContainText('1 of 5');
  await sort.getByRole('button', { name: 'Sam', exact: true }).click();
  await expect(sort.getByRole('status')).toContainText('1 picture moved to Sam');
  await expect.poll(async () => Object.values(await to()).filter(Boolean)).toEqual(['p-sam']);
  await sort.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => Object.values(await to()).filter(Boolean)).toEqual([]);
  await expect(alex.getByTestId('face')).toHaveCount(5);
  await check.getByRole('button', { name: 'Keep' }).last().click();
  await expect.poll(to).toMatchObject({ c15: 'keep', c14: '' });
  await check.getByTestId('face').click();
  await sort.getByRole('button', { name: 'New' }).click();
  await sort.getByLabel('Name').fill('Kim');
  await sort.getByRole('button', { name: 'Save' }).click();
  await expect.poll(to).toMatchObject({ c14: 'new Kim' });
  await expect(check).toHaveCount(0);
  await sort.getByRole('button', { name: /^Alex/ }).first().click();
  await expect(alex.getByTestId('face')).toHaveCount(0);
  await sort.getByRole('tab', { name: 'To sort' }).click();
  await expect(sort.getByRole('region', { name: 'Probably Sam' })).toBeVisible();
});

test('access times and people: name someone, add a time for a ready person, switch it off, delete it', async ({ page, request }) => {
  const list = async (c: string) => ((await (await request.get(`${FS}/${c}`, { headers: OWNER })).json()).documents ?? []) as any[];
  await login(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const times = page.getByTestId('access'), people = page.getByTestId('people');
  await expect(times).toContainText('Mondays, 6:30–10 PM');
  await expect(times).toContainText('Alex, Sam');
  await people.getByRole('button', { name: /Robin/ }).click();
  await page.getByTestId('person-sheet').getByLabel('Name').fill('Kim');
  await page.getByTestId('person-sheet').getByRole('button', { name: 'Save' }).click();
  await expect(people).toContainText('Kim');
  await expect(people).not.toContainText('Robin');
  await page.getByRole('button', { name: 'Add a time' }).click();
  const sheet = page.getByTestId('time-sheet');
  await expect(sheet.getByRole('checkbox', { name: /Kim/ })).toBeDisabled();   // too few visits
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toContainText('Pick at least one day.');
  await sheet.getByRole('button', { name: 'Friday' }).click();
  await sheet.getByLabel('From').fill('11:00');
  await sheet.getByLabel('To').fill('13:30');
  await sheet.getByRole('checkbox', { name: 'Sam' }).click();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(times).toContainText('Fridays, 11 AM–1:30 PM');
  await times.getByRole('switch', { name: /Fridays/ }).click();
  await expect.poll(async () => (await list('access')).map((d) => [d.fields.from.integerValue, d.fields.on.booleanValue]).sort()).toEqual([['1110', true], ['660', false]]);
  await times.getByRole('button', { name: /Fridays/ }).click();
  await page.getByRole('button', { name: 'Delete this time' }).click();
  await expect.poll(async () => (await list('access')).length).toBe(1);
  await people.getByRole('button', { name: /Kim/ }).click();
  await page.getByRole('button', { name: 'Remove this person' }).click();
  await page.getByRole('button', { name: /Tap again/ }).click();
  await expect(people).not.toContainText('Kim');
});
