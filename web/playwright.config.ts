// Run from the repo root: `npm run e2e` (emulators + seed + this). Headless WebKit only, no audio.
import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: 'e2e', timeout: 30_000, workers: 1, reporter: 'list',
  // Firestore's saved copy (IndexedDB) is slow in Playwright's Windows WebKit: about 12 ms a cursor step against well under
  // 1 ms in Chromium, so a first load after login or a reload takes 4-6 s here (Chromium: under 0.3 s). Late, not absent.
  expect: { timeout: 15_000 },
  use: { ...devices['iPhone 13 Mini'], browserName: 'webkit', baseURL: 'http://127.0.0.1:5291/porch/', headless: true },
  webServer: { command: 'npx vite --host 127.0.0.1', url: 'http://127.0.0.1:5291/porch/', reuseExistingServer: false, env: { VITE_EMU: '1' }, timeout: 60_000 },
});
