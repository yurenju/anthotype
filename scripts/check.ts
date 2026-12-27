// `pnpm check` and, with `--verify`, `pnpm verify`. Prints one line per step
// and the full output only of steps that failed.
import { run, wrangler } from './tools.ts';

process.env.WRANGLER_SEND_METRICS = 'false';

const verify = process.argv.includes('--verify');

type Step = [name: string, command: string, ...args: string[]];

let failed = false;

/** Returns false when the step failed. */
async function check([name, command, ...args]: Step): Promise<boolean> {
  const start = Date.now();
  const { code, output } = await run(command, args);
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  if (code === 0) {
    const skipped = output.match(/^SKIPPED: .*/gm) ?? [];
    console.log([`✓ ${name} (${seconds} s)`, ...skipped].join('\n  '));
    return true;
  }
  failed = true;
  console.log(`✗ ${name} (${seconds} s): ${command} ${args.join(' ')}\n${output}`);
  return false;
}

async function inOrder(steps: Step[]) {
  for (const step of steps) await check(step);
}

const workerConfig = 'worker/wrangler.jsonc';
const clippy = ['clippy', '--quiet'];
const wasmPackages = ['engine', 'decoder', 'hash'].flatMap((name) => [
  '-p',
  `anthotype-web-${name}`,
]);
const wasmTarget = ['--release', '--target', 'wasm32-unknown-unknown'];
const deny = ['--', '-D', 'warnings'];
// The type check needs the generated bindings. Cargo steps share a lock, so
// they run one after another.
if (await check(['wasm', 'node', 'scripts/build-wasm.ts', ...(verify ? ['--optimize'] : [])])) {
  await Promise.all([
    inOrder([
      ['rust format', 'cargo', 'fmt', '--all', '--check'],
      ['rust lint', 'cargo', ...clippy, '--workspace', '--all-targets', ...deny],
      ['rust lint (wasm)', 'cargo', ...clippy, ...wasmPackages, ...wasmTarget, ...deny],
      ['rust tests', 'cargo', 'test', '--quiet', '--workspace', '--', '--nocapture'],
    ]),
    check(['types', 'node_modules/.bin/tsc']),
    check(['worker types', 'node_modules/.bin/tsc', '-p', 'worker']),
    check(['worker tests', 'worker/node_modules/.bin/vitest', 'run', '--root', 'worker']),
    check(['lint', 'node_modules/.bin/oxlint', '--deny-warnings']),
    check(['format', 'node_modules/.bin/oxfmt', '--check']),
    check(['unit tests', 'node', '--test', '{web/src,shared,scripts}/**/*.test.ts']),
  ]);
}

if (verify && !failed) {
  process.env.ANTHOTYPE_TEST_BUILD = '1';
  if (
    (await check(['licenses', 'node', 'scripts/licenses.ts'])) &&
    (await check(['build', 'node_modules/.bin/vite', 'build', 'web'])) &&
    // Everything a deployment does before it contacts Cloudflare.
    (await check(['worker build', wrangler, 'deploy', '--dry-run', '--config', workerConfig]))
  ) {
    await check(['browser tests', 'node_modules/.bin/playwright', 'test', '--trace', 'off']);
  }
}
process.exit(failed ? 1 : 0);
