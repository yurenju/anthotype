// `pnpm check` and, with `--verify`, `pnpm verify`. Prints one line per step
// and the full output only of steps that failed. Without changes to Rust, its
// checks are skipped, and also when they have passed here with the same files;
// `--rust` runs them anyway.
import { hasRustChanged, hasRustPassed, passRust } from './rust-inputs.ts';
import { run, wrangler } from './tools.ts';

process.env.WRANGLER_SEND_METRICS = 'false';

const verify = process.argv.includes('--verify');
const withRust = process.argv.includes('--rust');
// For CI, which runs the parts on several machines and has built the
// WebAssembly files before. Without it, everything runs here.
const only = /^--only=(rust|page|code)$/.exec(process.argv.at(-1) ?? '')?.[1];
if (process.argv.length > 2 && !verify && !withRust && !only) {
  console.error(
    'Usage: node scripts/check.ts [--verify] [--rust] | [--only=rust | --only=page | --only=code]',
  );
  process.exit(1);
}

type Step = [name: string, command: string, ...args: string[]];

let failed = false;

/** Returns false when the step failed. */
async function check([name, command, ...args]: Step): Promise<boolean> {
  const start = Date.now();
  const { code, output } = await run(command, args);
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  if (code === 0) {
    const notes = output.match(/^(SKIPPED|WARNING): .*/gm) ?? [];
    console.log([`✓ ${name} (${seconds} s)`, ...notes].join('\n  '));
    return true;
  }
  failed = true;
  console.log(`✗ ${name} (${seconds} s): ${command} ${args.join(' ')}\n${output}`);
  return false;
}

/** Returns false when a step failed. */
async function inOrder(steps: Step[]): Promise<boolean> {
  let passed = true;
  for (const step of steps) passed = (await check(step)) && passed;
  return passed;
}

const workerConfig = 'worker/wrangler.jsonc';
const clippy = ['clippy', '--quiet'];
const wasmPackages = ['engine', 'decoder', 'heic', 'photo', 'hash'].flatMap((name) => [
  '-p',
  `anthotype-web-${name}`,
]);
const wasmTarget = ['--release', '--target', 'wasm32-unknown-unknown'];
const deny = ['--', '-D', 'warnings'];

// Cargo steps share a lock, so they run one after another.
const checkRust = () =>
  inOrder([
    ['rust format', 'cargo', 'fmt', '--all', '--check'],
    ['rust lint', 'cargo', ...clippy, '--workspace', '--all-targets', ...deny],
    ['rust lint (wasm)', 'cargo', ...clippy, ...wasmPackages, ...wasmTarget, ...deny],
    ['rust tests', 'cargo', 'test', '--quiet', '--workspace', '--', '--nocapture'],
    // It runs the command line tool.
    ['samples report', 'node', '--test', 'scripts/samples-report.test.ts'],
  ]);

async function checkRustIfNeeded() {
  if (!withRust && !(await hasRustChanged())) {
    console.log('– rust checks: skipped, nothing they depend on differs from main');
  } else if (!withRust && (await hasRustPassed())) {
    console.log('– rust checks: skipped, they have passed here with the same files');
  } else await passRust(checkRust);
}

/** What needs the generated bindings of the WebAssembly files. */
const checkWithWasm = () =>
  Promise.all([
    check(['types', 'node_modules/.bin/tsc']),
    check(['lint', 'node_modules/.bin/oxlint', '--deny-warnings']),
    // One of them builds the page.
    check(['script tests', 'node', '--test', 'scripts/!(samples-report).test.ts']),
  ]);

const checkCode = () =>
  Promise.all([
    check(['worker types', 'node_modules/.bin/tsc', '-p', 'worker']),
    check(['worker tests', 'worker/node_modules/.bin/vitest', 'run', '--root', 'worker']),
    check(['format', 'node_modules/.bin/oxfmt', '--check']),
    check(['number of browser tests', 'node', 'scripts/browser-tests.ts']),
    check(['unit tests', 'node', '--test', '{web/src,shared}/**/*.test.ts']),
  ]);

/** Returns false when a step failed. */
const buildPage = async () =>
  (await check(['build', 'node_modules/.bin/vite', 'build', 'web'])) &&
  // Everything a deployment does before it contacts Cloudflare.
  (await check(['worker build', wrangler, 'deploy', '--dry-run', '--config', workerConfig]));

if (only === 'rust') await checkRust();
else if (only === 'page') {
  // One after the other, because Vite refuses to build twice at the same time.
  if (await buildPage()) await checkWithWasm();
} else if (only === 'code') await checkCode();
else if (
  await check(['wasm', 'node', 'scripts/build-wasm.ts', ...(verify ? ['--optimize'] : [])])
) {
  await Promise.all([checkRustIfNeeded(), checkWithWasm(), checkCode()]);
  if (verify && !failed) {
    process.env.ANTHOTYPE_TEST_BUILD = '1';
    if ((await check(['licenses', 'node', 'scripts/licenses.ts'])) && (await buildPage())) {
      await check(['browser tests', 'node', 'scripts/test-browser.ts']);
    }
  }
}
// Not `exit`, which would cut off what a pipe has not taken yet.
process.exitCode = failed ? 1 : 0;
