import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createLoader } from '../import/load.ts';
import { imports } from '../import/status.ts';
import { laterPart, loadAgain } from './later-part.ts';

beforeEach((t) => {
  if ('mock' in t) t.mock.method(console, 'warn', () => {});
});

const View = () => null;
/** A part that only loads when `isThere`. */
function lose() {
  const program = { isThere: false, tries: 0 };
  const load = async () => {
    program.tries++;
    if (!program.isThere) throw new TypeError('Failed to fetch dynamically imported module');
    return View;
  };
  return { program, load };
}

test('a part that did not load can be asked for again', async () => {
  const { program, load } = lose();
  const part = laterPart(load);
  await part.load();
  assert.deepEqual(part.store.get(), { View: null, hasFailed: true });
  await part.load();
  assert.equal(program.tries, 2);
  program.isThere = true;
  let opened = 0;
  await loadAgain(part, undefined, async () => {
    opened++;
  });
  assert.deepEqual(part.store.get(), { View, hasFailed: false });
  assert.equal(opened, 0);
  await part.load();
  assert.equal(program.tries, 3);
});

test('it is only loaded once at a time, and the failure disappears meanwhile', async () => {
  const { program, load } = lose();
  const part = laterPart(load);
  await part.load();
  program.isThere = true;
  const both = [part.load(), part.load()];
  assert.equal(part.store.get().hasFailed, false);
  await Promise.all(both);
  assert.equal(program.tries, 2);
});

test('when trying again does not help, the page opens again and keeps what it has', async () => {
  const part = laterPart(lose().load);
  const order: string[] = [];
  await loadAgain(
    part,
    () => void order.push('keep'),
    async () => void order.push('reopen'),
  );
  assert.deepEqual(order, ['keep', 'reopen']);
});

test('without the program for imports, the page says so until it is there', async () => {
  let started = 0;
  let opened = 0;
  const importer = {
    start: async () => {
      started++;
      imports.set({ problem: null });
    },
  };
  let isThere = false;
  const { withImporter, restartImporter } = createLoader(
    async () => {
      if (!isThere) throw new TypeError('Failed to fetch dynamically imported module');
      return importer;
    },
    async () => {
      opened++;
    },
  );
  await withImporter((importer) => importer.start());
  assert.equal(imports.get().problem, 'PROGRAM_NOT_LOADED');
  await restartImporter();
  assert.deepEqual([started, opened], [0, 1]);
  isThere = true;
  await restartImporter();
  assert.deepEqual([started, opened, imports.get().problem], [1, 1, null]);
});
