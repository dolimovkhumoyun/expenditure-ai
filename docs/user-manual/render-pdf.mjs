// One-off renderer: docs/user-manual/user-manual.html → user-manual.pdf
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('file://' + path.join(dir, 'user-manual.html'), { waitUntil: 'networkidle' });
await page.pdf({
  path: path.join(dir, 'user-manual.pdf'),
  format: 'A4',
  printBackground: true,
  margin: { top: 0, bottom: 0, left: 0, right: 0 },
});
await browser.close();
console.log('PDF written');
