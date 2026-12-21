// The production build (CSP, frame guard), served by `vite preview`. No emulators, no real Firebase: every external
// request is aborted in the test. Run after `npm run build`: `npm -w web run e2e:build`. Headless WebKit only.
import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: 'e2e-build', timeout: 60_000, workers: 1, reporter: 'list',
  use: { ...devices['iPhone 13 Mini'], browserName: 'webkit', baseURL: 'http://127.0.0.1:5293/porch/', headless: true, serviceWorkers: 'block' },
  webServer: { command: 'npx vite preview --host 127.0.0.1 --port 5293 --strictPort', url: 'http://127.0.0.1:5293/porch/', reuseExistingServer: false, timeout: 60_000 },
});
