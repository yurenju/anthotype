import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { hasRustChanged } from './rust-inputs.ts';
import { runOrExit } from './tools.ts';

/** A repository whose only commit is also on `origin/main`. */
async function createRepository(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'rust-inputs-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const git = (...args: string[]) =>
    runOrExit('git', [
      ...['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.com'],
      ...['-c', 'commit.gpgsign=false', ...args],
    ]);
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), text);
  };
  await git('init', '--quiet');
  write('crates/engine/src/lib.rs', 'one');
  write('web/page.ts', 'one');
  await git('add', '.');
  await git('commit', '--quiet', '-m', 'First');
  return { folder, git, write };
}

test('without knowing what main has, Rust counts as changed', async (t) => {
  const { folder } = await createRepository(t);
  assert.equal(await hasRustChanged(folder), true);
});

test('only changes that Rust depends on count, committed or not', async (t) => {
  const { folder, git, write } = await createRepository(t);
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(await hasRustChanged(folder), false);

  write('web/page.ts', 'two');
  write('web/new.ts', 'new');
  assert.equal(await hasRustChanged(folder), false);

  write('crates/engine/src/new.wgsl', 'new');
  assert.equal(await hasRustChanged(folder), true);
  rmSync(path.join(folder, 'crates/engine/src/new.wgsl'));
  assert.equal(await hasRustChanged(folder), false);

  write('crates/engine/src/lib.rs', 'two');
  assert.equal(await hasRustChanged(folder), true);
  await git('commit', '--quiet', '--all', '-m', 'Second');
  assert.equal(await hasRustChanged(folder), true);
});
