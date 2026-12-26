// `pnpm debug:browser`: opens the page without a window and writes a
// screenshot, the console output and the page state to a folder.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, devices } from '@playwright/test';
import { createServer } from 'vite';
import { chromiumOptions } from './chromium.ts';
import { root, runOrExit } from './tools.ts';

const usage = `pnpm debug:browser [options]
  --backend <webgpu|webgl2>  default webgpu
  --out <folder>             default out/debug-browser`;

const { values } = parseArgs({
  options: {
    backend: { type: 'string', default: 'webgpu' },
    out: { type: 'string', default: 'out/debug-browser' },
    help: { type: 'boolean' },
  },
});
if (values.help) {
  console.log(usage);
  process.exit(0);
}

await runOrExit('node', ['scripts/build-wasm.ts']);
const server = await createServer({
  root: path.join(root, 'web'),
  logLevel: 'error',
  server: { port: 0 },
});
await server.listen();
const browser = await chromium.launch(chromiumOptions());
const page = await browser.newPage({ ...devices['Pixel 7'] });
const log: string[] = [];
page.on('console', (message) => log.push(`[${message.type()}] ${message.text()}`));
page.on('pageerror', (error) => log.push(`[pageerror] ${error.stack ?? error.message}`));

await page.goto(`${server.resolvedUrls?.local[0]}?backend=${values.backend}`);
await page.waitForFunction(() => window.__anthotype?.getState().status !== 'loading');
const state = await page.evaluate(() => window.__anthotype.getState());

mkdirSync(values.out, { recursive: true });
const file = (name: string) => path.join(values.out, name);
await page.screenshot({ path: file('screenshot.png') });
writeFileSync(file('console.txt'), log.join('\n'));
writeFileSync(file('state.json'), JSON.stringify(state, null, 2));
await browser.close();
await server.close();

const files = ['screenshot.png', 'console.txt', 'state.json'].map(file);
console.log(JSON.stringify({ status: state.status, error: state.error, files }, null, 2));
process.exit(state.status === 'error' ? 1 : 0);
