// Everything that decides whether the Rust checks pass. While none of it
// changed, `pnpm check` and CI skip them, because they take minutes.
//
// Run directly, it prints a key for the cache of CI.
import { createHash } from 'node:crypto';
import { root, run } from './tools.ts';

const INPUTS = [
  'crates',
  'samples',
  'Cargo.toml',
  'Cargo.lock',
  '.cargo',
  'rust-toolchain.toml',
  '.node-version',
  // Runs the checks, and what they are.
  '.github/workflows/verify.yml',
  'scripts/check.ts',
  'scripts/rust-inputs.ts',
  'scripts/samples-report.ts',
  'scripts/samples-report.test.ts',
  'scripts/setup.ts',
  'scripts/tools.ts',
];

const git = (folder: string, ...args: string[]) => run('git', ['-C', folder, ...args]);

/** Whether something differs from what `main` has, or that cannot be found out. */
export async function hasRustChanged(folder = root): Promise<boolean> {
  const base = await git(folder, 'merge-base', 'HEAD', 'origin/main');
  if (base.code !== 0) return true;
  const [changed, added] = await Promise.all([
    git(folder, 'diff', '--name-only', base.output.trim(), '--', ...INPUTS),
    git(folder, 'ls-files', '--others', '--exclude-standard', '--', ...INPUTS),
  ]);
  return [changed, added].some(({ code, output }) => code !== 0 || output.trim() !== '');
}

if (import.meta.main) {
  const { code, output } = await git(root, 'ls-files', '--stage', '--', ...INPUTS);
  if (code !== 0) {
    console.error(output);
    process.exit(1);
  }
  console.log(`rust-passed-v1-${createHash('sha256').update(output).digest('hex')}`);
}
