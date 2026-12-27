// `pnpm debug:browser`: opens the page without a window and writes a
// screenshot, the console output and the page state to a folder.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, devices } from '@playwright/test';
import { createServer } from 'vite';
import type { Diagnostics } from '../web/src/diagnostics.ts';
import type { Params } from '../web/src/params.ts';
import { chromiumOptions, requireChromium } from './chromium.ts';
import { root, runOrExit } from './tools.ts';

const usage = `pnpm debug:browser [options]
  --backend <webgpu|webgl2>  default webgpu, or the one in the diagnostics
  --file <photo>             RAW to load. Without one, the test chart is shown
  --params <json>            parameters, as JSON or the path of a JSON file
  --diagnostics <json>       use the backend and parameters of copied
                             diagnostics, as JSON or the path of a file
  --out <folder>             default out/debug-browser`;

const { values } = parseArgs({
  options: {
    backend: { type: 'string' },
    file: { type: 'string' },
    params: { type: 'string' },
    diagnostics: { type: 'string' },
    out: { type: 'string', default: 'out/debug-browser' },
    help: { type: 'boolean' },
  },
});
if (values.help) {
  console.log(usage);
  process.exit(0);
}

const readJson = (argument: string) =>
  JSON.parse(argument.trimStart().startsWith('{') ? argument : readFileSync(argument, 'utf8'));
const diagnostics: Partial<Diagnostics> = values.diagnostics ? readJson(values.diagnostics) : {};
const backend = values.backend ?? diagnostics.gpu?.backend ?? 'webgpu';
const params: Params | undefined = values.params ? readJson(values.params) : diagnostics.params;
if (diagnostics.photo && !values.file) {
  console.warn(`These diagnostics are about a ${diagnostics.photo.model} photo. Add --file.`);
}

if (diagnostics.gpu === null && !values.backend) {
  console.warn('No backend worked where these diagnostics are from. Using webgpu.');
}

requireChromium();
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

await page.goto(`${server.resolvedUrls?.local[0]}edit?backend=${backend}`);
const isIdle = () => window.__anthotype?.getState().busy === false;
await page.waitForFunction(isIdle);
if (values.file) {
  // Fires the same events as choosing the file by hand.
  await page.setInputFiles('#file', values.file);
  await page.waitForFunction(isIdle, undefined, { timeout: 120_000 });
} else {
  await page.evaluate(() => window.__anthotype.loadChart());
}
if (params) await page.evaluate((params) => window.__anthotype.setParams(params), params);
// Reading back also finds problems with the last parameters. Without a photo it
// would only hide the error that explains why.
const readError = await page.evaluate(() =>
  window.__anthotype.getState().error
    ? null
    : window.__anthotype.readPixels().then(
        () => null,
        (error) => String(error),
      ),
);
if (readError) log.push(`[readPixels] ${readError}`);
// The page draws in the next frame after that, and only then knows the size of
// a crop. Its frame was asked for first, so it is done before this one.
await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
const state = await page.evaluate(() => window.__anthotype.getState());

mkdirSync(values.out, { recursive: true });
const file = (name: string) => path.join(values.out, name);
await page.screenshot({ path: file('screenshot.png') });
writeFileSync(file('console.txt'), log.join('\n'));
writeFileSync(file('state.json'), JSON.stringify(state, null, 2));
await browser.close();
await server.close();

const files = ['screenshot.png', 'console.txt', 'state.json'].map(file);
console.log(JSON.stringify({ gpu: state.gpu, error: state.error, files }, null, 2));
process.exit(state.error ? 1 : 0);
