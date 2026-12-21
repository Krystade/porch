// Phone renders of the real app on seeded emulators: `npm run shots` from the repo root. Writes docs/shots/*.png.
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
const { openPhone } = await import(pathToFileURL(process.env.PHONE_SIM ?? join(homedir(), '.claude/skills/phone-sim/phone.mjs')).href);
const out = '../docs/shots';
import { createRequire } from 'node:module';
const viteBin = join(createRequire(import.meta.url).resolve('vite/package.json'), '..', 'bin', 'vite.js');
const vite = spawn(process.execPath, [viteBin, '--host', '127.0.0.1'], { env: { ...process.env, VITE_EMU: '1' }, windowsHide: true });
const url = 'http://127.0.0.1:5291/porch/';
for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
try {
  const { page, shot, close } = await openPhone(url, { out });
  await page.getByLabel('Household code').waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  if (await page.getByTestId('install-sheet').count()) { await shot('install-sheet'); await page.getByTestId('install-sheet').getByRole('button', { name: 'Got it' }).click(); }
  await page.waitForTimeout(400);
  await shot('login');
  await page.getByLabel('Household code').fill('porch-test-1');
  await page.getByRole('button', { name: 'Open Porch' }).click();
  await page.getByTestId('event-row').nth(2).waitFor({ timeout: 15000 });
  await page.waitForTimeout(1200);
  await shot('activity-recording');
  await page.getByTestId('event-row').nth(2).click();
  await page.getByTestId('clip').waitFor();
  await page.waitForTimeout(1500);
  await shot('activity-clip');
  await page.getByTestId('event-row').nth(1).click();
  await page.waitForTimeout(1200);
  await shot('activity-described');
  await page.getByTestId('event-row').nth(2).click();
  await page.waitForTimeout(1200);
  await shot('activity-transcript');
  await page.getByTestId('search-open').click();
  await page.getByTestId('search-input').fill('box');
  await page.waitForTimeout(800);
  await shot('search');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.daynav button').first().click();
  await page.getByTestId('event-row').first().click();
  await page.waitForTimeout(1200);
  await shot('activity-yesterday-failed');
  await page.getByRole('button', { name: 'Snapshot at 2:00 PM' }).click();
  await page.waitForTimeout(800);
  await shot('snapshots');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.waitForTimeout(800);
  await shot('settings');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(500);
  await shot('settings-bottom');
  await page.getByRole('button', { name: 'Live' }).click();
  await page.waitForTimeout(2500);
  await shot('live');
  await close();
} finally { vite.kill(); }
