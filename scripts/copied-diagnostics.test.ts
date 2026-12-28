import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultParams } from '../web/src/params.ts';
import { readCopied } from './copied-diagnostics.ts';

const params = { ...defaultParams(), exposure: 1 };
/** As the edit page wrote them before there were records. */
const FIRST = JSON.stringify({
  ...{ diagnosticsVersion: 1, commit: 'abc1234', browser: 'Chrome', params, soak: null },
  gpu: { backend: 'webgl2', name: 'fake', driver: '' },
  photo: { make: 'Test', model: 'Synthetic', width: 100, height: 70 },
});

test('old and new diagnostics of the edit page give the same', () => {
  const expected = { backend: 'webgl2', params, model: 'Synthetic', problem: undefined };
  assert.deepEqual(readCopied(JSON.parse(FIRST)), expected);
  const second = { ...JSON.parse(FIRST), diagnosticsVersion: 2, records: [], sync: null };
  assert.deepEqual(readCopied(second), expected);
});

test('diagnostics without a backend say why', () => {
  assert.match(readCopied({ gpu: null }).problem ?? '', /No backend worked/);
  const library = readCopied({ diagnosticsVersion: 2, records: [], sync: null });
  assert.equal(library.params, undefined);
  assert.match(library.problem ?? '', /from the library/);
});
