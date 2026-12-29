// Everything that decides whether the Rust checks pass. While none of it
// changed, `pnpm check` and CI skip them, because they take minutes. `pnpm
// check` also skips them when they have passed here with the same files.
//
// Run directly, it prints a key for the cache of CI.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

/**
 * A file that is there when the Rust checks have passed on this computer with
 * what the files hold now, committed or not. Null when that cannot be told.
 */
async function passedFile(folder: string): Promise<string | null> {
  // The checks read every photo in there, which may have changed since.
  if (process.env.ANTHOTYPE_PRIVATE_SAMPLES) return null;
  const listed = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
  const { code, stdout } = await git(folder, ...listed, '--', ...INPUTS);
  if (code !== 0) return null;
  const hash = createHash('sha256');
  try {
    // A conflict lists a file more than once.
    for (const name of new Set(stdout.split('\0'))) {
      const file = path.join(folder, name);
      // Git still lists a deleted one until that is staged.
      if (name === '' || !existsSync(file)) continue;
      const content = createHash('sha256').update(readFileSync(file)).digest('hex');
      hash.update(`${name}\0${content}\0`);
    }
  } catch {
    return null;
  }
  return path.join(folder, 'target/rust-passed', hash.digest('hex'));
}

/** Whether the Rust checks have passed on this computer with the same files. */
export async function hasRustPassed(folder = root): Promise<boolean> {
  const file = await passedFile(folder);
  return file !== null && existsSync(file);
}

/** Runs the Rust checks, and remembers when all of them passed. */
export async function passRust(check: () => Promise<boolean>, folder = root): Promise<boolean> {
  const before = await passedFile(folder);
  const passed = await check();
  // Files that changed meanwhile may have been checked only in part.
  if (passed && before !== null && before === (await passedFile(folder))) {
    try {
      mkdirSync(path.dirname(before), { recursive: true });
      writeFileSync(before, '');
    } catch {
      // They only run again the next time.
    }
  }
  return passed;
}

if (import.meta.main) {
  const { code, output } = await git(root, 'ls-files', '--stage', '--', ...INPUTS);
  if (code !== 0) {
    console.error(output);
    process.exit(1);
  }
  console.log(`rust-passed-v1-${createHash('sha256').update(output).digest('hex')}`);
}
