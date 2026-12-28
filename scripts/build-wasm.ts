// Builds the Rust crates for the page into web/src/wasm. `--optimize` shrinks
// them for publishing.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { root, run, runOrExit, wasmBindgen } from './tools.ts';

const crates = ['web-engine', 'web-decoder', 'web-heic', 'web-hash'];
const optimize = process.argv.includes('--optimize');
const target = 'wasm32-unknown-unknown';
const out = path.join(root, 'web/src/wasm');

// CI builds them on one machine, and uses them on others that have no Rust.
if (process.env.ANTHOTYPE_PREBUILT) {
  const missing = crates.filter((name) => !existsSync(path.join(out, `${name}_bg.wasm`)));
  if (missing.length === 0) process.exit(0);
  console.error(`ANTHOTYPE_PREBUILT is set, but ${missing.join(', ')} is missing in ${out}`);
  process.exit(1);
}

const packages = crates.flatMap((name) => ['-p', `anthotype-${name}`]);
await runOrExit('cargo', ['build', '--release', '--target', target, ...packages]);

if (!existsSync(wasmBindgen)) {
  console.error('wasm-bindgen is missing. Run `pnpm setup:dev` first.');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
async function bind(name: string) {
  const file = `anthotype_${name.replaceAll('-', '_')}.wasm`;
  const input = path.join(root, 'target', target, 'release', file);
  // Skips the slow steps when cargo did not produce a new file.
  const stamp = `${statSync(input).mtimeMs} ${optimize}`;
  const stampFile = path.join(out, `${name}.stamp`);
  if (existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp) return;

  await runOrExit(wasmBindgen, ['--target', 'web', '--out-dir', out, '--out-name', name, input]);
  if (optimize) {
    const wasm = path.join(out, `${name}_bg.wasm`);
    const features = ['--enable-bulk-memory', '--enable-nontrapping-float-to-int'];
    const more = ['--enable-sign-ext', '--enable-mutable-globals', '--enable-reference-types'];
    const { code, output } = await run('node_modules/.bin/wasm-opt', [
      ...['-O3', ...features, ...more, '--enable-multivalue', '-o', wasm, wasm],
    ]);
    if (code !== 0) {
      console.error(`wasm-opt failed\n${output}`);
      process.exit(1);
    }
  }
  writeFileSync(stampFile, stamp);
}
await Promise.all(crates.map(bind));
