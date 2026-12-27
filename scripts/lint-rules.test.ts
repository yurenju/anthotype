import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { root, run } from './tools.ts';

test('a dropped Result is a lint error, a used one is not', async () => {
  // Inside the project, because the linter looks for its settings from there,
  // and where the type check that runs at the same time does not see it.
  mkdirSync(path.join(root, 'out'), { recursive: true });
  const folder = mkdtempSync(path.join(root, 'out/lint-'));
  try {
    const file = path.join(folder, 'sample.ts');
    writeFileSync(
      file,
      `import { store, trySave } from './save.ts';
trySave();
await trySave();
void store.trySave();
const saved = await trySave();
if (saved.ok) store.done();
`,
    );
    const { code, output } = await run('node_modules/.bin/oxlint', ['--format=unix', file]);
    assert.equal(code, 1, output);
    const lines = [...output.matchAll(/:(\d+):\d+: The Result of trySave/g)].map(([, n]) => n);
    assert.deepEqual(lines, ['2', '3', '4'], output);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
