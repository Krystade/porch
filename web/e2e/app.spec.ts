// Against the seeded emulators (recorder/src/seed-demo.ts): 3 events today (ready ring, ready motion, recording),
// 3 yesterday (failed motion, ready ring, knock). Synthetic data only. Serial: the last test changes the recorder status.
import { test, expect, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function login(page: Page, code = 'porch-test-1') {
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
  await expect(rows.nth(1)).toContainText('Motion');
  await expect(rows.nth(1)).toContainText('0:30 · Sam · package');
  await expect(rows.nth(2)).toContainText('Ring');
  await expect(page.getByTestId('player')).toContainText('Recording — plays when saved');
  await expect(page.getByTestId('recorder-state')).toHaveText('Recorder on · Battery 82%');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await rows.nth(1).click();
  await expect(page.getByTestId('desc')).toHaveText('Sam leaves a box by the door.');
  await rows.nth(2).click();
  await expect(rows.nth(2)).toContainText('0:30 · Person');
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
  await page.locator('.lane .tick.ring').click();
  await expect(page.getByTestId('event-row').nth(2)).toHaveClass(/sel/);
  await expect(page.getByTestId('clip')).toHaveAttribute('src', /clip\.mp4/);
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
  await login(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText('Battery Doorbell Plus')).toBeVisible();
  await expect(page.getByText('Household code')).toBeVisible();
  await expect(page.getByText('1.2 GB of 3.0 GB')).toBeVisible();
  await expect(page.getByText('41 MB of 1.0 GB')).toBeVisible();
  await expect(page.getByRole('switch', { name: /Rings/ })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Open Porch' })).toBeVisible();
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
  await expect(page.getByRole('alert')).toContainText('PC recorder offline since');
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
  await page.getByRole('button', { name: 'Activity' }).click();
  await expect(page.getByTestId('recorder-state')).not.toContainText('Home');
});

test('snapshots: hourly stills under the day lane; tapping one shows it, tapping a visit goes back', async ({ page }) => {
  await login(page);
  await page.locator('.daynav button').first().click();
  await expect(page.getByTestId('snap-thumb')).toHaveCount(13);
  await page.getByRole('button', { name: 'Snapshot at 12:00 PM' }).click();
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
  expect(await page.evaluate(() => (window as unknown as { __pcs: number }).__pcs)).toBe(1);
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
  await expect(page.locator('.row.sel')).toContainText('0:30 · Knock');
});
