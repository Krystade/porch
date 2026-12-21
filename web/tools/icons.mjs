// Renders the app icon (doorbell on black) to public/icon-{180,192,512}.png with headless WebKit.
import { webkit } from '@playwright/test';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#000"/>
<rect x="166" y="86" width="180" height="340" rx="64" fill="#1C1C1E" stroke="#1C9BE6" stroke-width="18"/>
<circle cx="256" cy="200" r="38" fill="#1C9BE6"/><circle cx="256" cy="330" r="26" fill="none" stroke="#8E8E93" stroke-width="14"/></svg>`;
const b = await webkit.launch();
for (const s of [180, 192, 512]) {
  const p = await b.newPage({ viewport: { width: s, height: s } });
  await p.setContent(`<html><body style="margin:0">${svg.replace('<svg ', `<svg width="${s}" height="${s}" `)}</body></html>`);
  await p.screenshot({ path: `public/icon-${s}.png` });
}
await b.close();
