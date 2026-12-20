// Run from the repo root: `npm run e2e` (emulators + seed + this). Headless WebKit only, no audio.
import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: 'e2e', timeout: 30_000, workers: 1, reporter: 'list',
  use: { ...devices['iPhone 13 Mini'], browserName: 'webkit', baseURL: 'http://127.0.0.1:5291/porch/', headless: true },
  webServer: { command: 'npx vite --host 127.0.0.1', url: 'http://127.0.0.1:5291/porch/', reuseExistingServer: false, env: { VITE_EMU: '1' }, timeout: 60_000 },
});
