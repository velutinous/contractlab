// Renders the real demo reports in Chromium, fails on any page error or CSP
// violation, and saves the README screenshots. Needs Playwright with a
// Chromium build (not a project dependency):
//   npm run demo && NODE_PATH=$(npm root -g) node scripts/screenshots.mjs
// CI (.github/workflows/pages.yml) runs this on every push to main and publishes
// the images with the static demo on GitHub Pages; they are not committed.
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/images');
await mkdir(out, { recursive: true });

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const problems = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });

async function shot(file, name, prep) {
  await page.goto(pathToFileURL(path.join(root, file)).href);
  await page.waitForSelector('.tabs');
  if (prep) await prep();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(out, name) });
  console.log(`saved docs/images/${name}`);
}
const tab = (label) => page.getByRole('tab', { name: label }).click();

await shot('examples/orders/out/v2.html', 'report-findings.png');
await shot('examples/orders/out/v2.html', 'report-diff.png', async () => {
  // Follow the link from the enum finding to its exact line in the contract diff.
  await page.locator('.card.s-breaking', { hasText: 'CL042' }).first().locator('.card-head').click();
  await page.locator('.card.s-breaking', { hasText: 'CL042' }).first().locator('a.loc.new').first().click();
});
await shot('examples/orders/out/v2.html', 'report-runtime.png', async () => {
  await tab('Runtime evidence');
  await page.locator('.card.s-breaking .card-head').first().click();
});
await shot('examples/orders/out/v2.html', 'report-consumers.png', () => tab('Consumers'));
await shot('examples/orders/out/v2-fixed.html', 'report-fixed.png');
if (process.argv.includes('--graphql')) await shot(process.argv[process.argv.indexOf('--graphql') + 1], 'report-graphql.png');

// Terminal output of the demo, rendered from the real captured ANSI text.
// Progress lines are redrawn with \r; keep only the final state of each line.
const ansi = process.env.DEMO_LOG
  ? (await readFile(process.env.DEMO_LOG, 'utf8')).split('\n').map((l) => l.split('\r').filter((x) => x.trim()).pop() ?? '').join('\n')
  : null;
if (ansi) {
  const colors = { 1: 'font-weight:700', 2: 'opacity:.6', 31: 'color:#ff6b6b', 32: 'color:#5fd17a', 33: 'color:#ffb547', 35: 'color:#b88cff', 36: 'color:#6ad1e8', 34: 'color:#6aa8ff' };
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  let html = '';
  let open = 0;
  for (const part of ansi.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (!m) { html += esc(part); continue; }
    const codes = m[1].split(';').filter(Boolean).map(Number);
    if (!codes.length || codes.includes(0) || codes.includes(22) || codes.includes(39)) { html += '</span>'.repeat(open); open = 0; continue; }
    html += `<span style="${codes.map((c) => colors[c] ?? '').join(';')}">`;
    open++;
  }
  html += '</span>'.repeat(open);
  const doc = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#0f1115"><pre style="margin:0;padding:20px 24px;color:#e6e6ea;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap">${html}</pre>`;
  const tmp = path.join(out, '.terminal.html');
  await writeFile(tmp, doc);
  const tp = await browser.newPage({ viewport: { width: 1100, height: 720 }, deviceScaleFactor: 2 });
  await tp.goto(pathToFileURL(tmp).href);
  await tp.screenshot({ path: path.join(out, 'terminal-demo.png') });
  const { rm } = await import('node:fs/promises');
  await rm(tmp);
  console.log('saved docs/images/terminal-demo.png');
}
await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('no page errors or CSP violations');
