// `pnpm setup:dev`: installs what a fresh Linux container is missing. Safe to
// run again; finished steps are skipped. CI needs only some of it on each machine:
// `--only=rust,vulkan,node,wasm-bindgen,chromium`.
import { existsSync, readdirSync } from 'node:fs';
import { findMismatch } from './chromium.ts';
import { findChromium, lockedVersion, root, run, runOrExit, wasmBindgen } from './tools.ts';

const parts = ['rust', 'vulkan', 'node', 'wasm-bindgen', 'chromium'] as const;
const only = process.argv.find((argument) => argument.startsWith('--only='))?.slice(7);
const chosen = only?.split(',') ?? parts;
const unknown = chosen.filter((name) => !parts.some((part) => part === name));
if (unknown.length > 0) {
  console.error(`Unknown: ${unknown.join(', ')}. There is ${parts.join(', ')}.`);
  process.exit(1);
}
const needs = (part: (typeof parts)[number]): boolean => chosen.includes(part);

async function step(
  name: string,
  done: () => boolean | Promise<boolean>,
  work: () => Promise<unknown>,
) {
  if (await done()) {
    console.log(`✓ ${name}`);
    return;
  }
  console.log(`… ${name}`);
  await work();
  if (!(await done())) {
    console.error(`${name}: the install finished but the tool is still missing`);
    process.exit(1);
  }
  console.log(`✓ ${name}`);
}

if (needs('rust')) {
  if ((await run('cargo', ['--version']).catch(() => ({ code: 1 }))).code !== 0) {
    console.error('Rust is missing. Install rustup from https://rustup.rs, then run this again.');
    process.exit(1);
  }
  // Installs the toolchain and targets from rust-toolchain.toml.
  await runOrExit('rustup', ['toolchain', 'install']);
  console.log('✓ Rust toolchain');
}

if (needs('vulkan')) {
  const vulkanDrivers = '/usr/share/vulkan/icd.d';
  await step(
    'Vulkan driver for the command line and Rust tests',
    () =>
      process.platform !== 'linux' ||
      (existsSync(vulkanDrivers) && readdirSync(vulkanDrivers).length > 0),
    async () => {
      const sudo = process.getuid?.() === 0 ? [] : ['sudo'];
      const apt = [...sudo, 'apt-get', '-q', '-y'];
      await runOrExit(apt[0] as string, [...apt.slice(1), 'update']);
      const install = ['install', '--no-install-recommends', 'mesa-vulkan-drivers', 'libvulkan1'];
      await runOrExit(apt[0] as string, [...apt.slice(1), ...install]);
    },
  );
}

if (needs('node')) {
  await runOrExit('pnpm', ['install', '--frozen-lockfile']);
  console.log('✓ Node packages');
}

if (needs('wasm-bindgen')) {
  const version = lockedVersion('wasm-bindgen');
  await step(
    `wasm-bindgen ${version}`,
    async () =>
      existsSync(wasmBindgen) && (await run(wasmBindgen, ['--version'])).output.includes(version),
    () =>
      runOrExit('cargo', [
        ...['install', 'wasm-bindgen-cli', '--version', version, '--locked', '--force'],
        ...['--root', `${root}/.tools`],
      ]),
  );
}

if (needs('chromium')) {
  await step(
    'Chromium',
    () => findChromium() !== undefined,
    () => runOrExit('pnpm', ['exec', 'playwright', 'install', '--with-deps', 'chromium']),
  );
  const mismatch = await findMismatch();
  if (mismatch) console.warn(mismatch);
}

if (!only) console.log('Ready. Run `pnpm check` next.');
