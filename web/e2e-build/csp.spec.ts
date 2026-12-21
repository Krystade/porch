// Built app under its meta CSP. Every https request is aborted, so nothing reaches Firebase.
import { test, expect } from '@playwright/test';

test('the CSP lets Firebase through and blocks other hosts and inline script; the login still renders', async ({ page }) => {
  const reached: string[] = [];
  await page.route(/^https:\/\//, (r) => { reached.push(new URL(r.request().url()).host); return r.abort(); });
  await page.goto('./');
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
  await expect(page.getByLabel('Household code')).toBeVisible();
  await page.evaluate(async () => {
    for (const u of ['https://firestore.googleapis.com/x', 'https://firebasestorage.googleapis.com/x', 'https://evil.example/x']) await fetch(u).catch(() => {});
    const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s);
  });
  // A request the CSP allows reaches the route (and is aborted there); a blocked one never does.
  await expect.poll(() => reached).toContain('firestore.googleapis.com');
  expect(reached).toContain('firebasestorage.googleapis.com');
  expect(reached).not.toContain('evil.example');
  expect(await page.evaluate(() => (window as { __inline?: number }).__inline)).toBeUndefined();
});

test("inside another site's frame Porch draws nothing", async ({ page, baseURL }) => {
  await page.route(/^https:\/\//, (r) => r.abort());
  await page.route('http://attacker.test/', (r) => r.fulfill({ contentType: 'text/html', body: `<iframe src="${baseURL}"></iframe>` }));
  await page.goto('http://attacker.test/');
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('#root')).toBeAttached();
  await page.waitForTimeout(1500);
  await expect(frame.locator('#root > *')).toHaveCount(0);
});
