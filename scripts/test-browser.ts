// `pnpm test:browser`: runs Playwright with these arguments, after an earlier
// run has ended. Two at once use the same ports and files, so one would fail.
import { spawn } from 'node:child_process';
import { takeTurn } from './one-at-a-time.ts';
import { root } from './tools.ts';

/** Next to the ones in playwright.config.ts. */
const PORT = 4816;

function runHere(command: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', detached: true });
    // Playwright only stops its servers after SIGINT, and only when it gets a
    // single one. In a group of its own, it gets no others.
    const stop = () => child.kill('SIGINT');
    process.on('SIGINT', stop).on('SIGTERM', stop);
    child.on('error', reject);
    child.on('close', (code) => {
      process.off('SIGINT', stop).off('SIGTERM', stop);
      resolve(code ?? 1);
    });
  });
}

await takeTurn(PORT, {
  onWait: () => console.log('Waiting for other browser tests on this computer to end.'),
});
// `pnpm verify` has built both the WebAssembly files and the page before.
let code = process.env.ANTHOTYPE_TEST_BUILD ? 0 : await runHere('node', ['scripts/build-wasm.ts']);
if (code === 0) {
  const args = ['test', '--trace', 'off', ...process.argv.slice(2)];
  code = await runHere('node_modules/.bin/playwright', args);
}
process.exit(code);
