import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { hasRustChanged, hasRustPassed, passRust } from './rust-inputs.ts';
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

test('what has passed on this computer does not have to pass again', async (t) => {
  const { folder, git, write } = await createRepository(t);
  assert.equal(await hasRustPassed(folder), false);
  assert.equal(await passRust(async () => true, folder), true);
  assert.equal(await hasRustPassed(folder), true);

  // Nothing Rust depends on, and the same content in a commit.
  write('web/page.ts', 'two');
  await git('commit', '--quiet', '--all', '-m', 'Second');
  assert.equal(await hasRustPassed(folder), true);

  write('crates/engine/src/lib.rs', 'two');
  assert.equal(await hasRustPassed(folder), false);
  await passRust(async () => true, folder);
  write('crates/engine/src/lib.rs', 'one');
  assert.equal(await hasRustPassed(folder), true, 'back to what passed before');

  write('crates/engine/src/new.wgsl', 'new');
  assert.equal(await hasRustPassed(folder), false);
  rmSync(path.join(folder, 'crates/engine/src/new.wgsl'));
  rmSync(path.join(folder, 'crates/engine/src/lib.rs'));
  assert.equal(await hasRustPassed(folder), false);
});

test('checks that failed, or saw files change, do not count as passed', async (t) => {
  const { folder, write } = await createRepository(t);
  assert.equal(await passRust(async () => false, folder), false);
  assert.equal(await hasRustPassed(folder), false);

  const change = async () => {
    write('crates/engine/src/lib.rs', 'changed meanwhile');
    return true;
  };
  assert.equal(await passRust(change, folder), true);
  assert.equal(await hasRustPassed(folder), false);
});

test('without git, the checks run and nothing counts as passed', async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'rust-inputs-'));
  t.after(() => rmSync(folder, { recursive: true }));
  assert.equal(await passRust(async () => true, folder), true);
  assert.equal(await hasRustPassed(folder), false);
});
