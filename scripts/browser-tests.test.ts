import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeExcess } from './browser-tests.ts';
import { describeMismatch } from './chromium.ts';

const list = (total: string) => `Listing tests:\n  [phone] › a.spec.ts:1:1 › one\n${total}\n`;

test('as many browser tests as the limit are fine, and one more is not', () => {
  assert.equal(describeExcess(list('Total: 1 test in 1 file'), 1), undefined);
  assert.equal(describeExcess(list('Total: 100 tests in 9 files'), 100), undefined);
  assert.match(
    describeExcess(list('Total: 101 tests in 9 files'), 100) ?? '',
    /101 browser tests, and at most 100 .* CLAUDE\.md/,
  );
});

test('a list that nobody can count is a problem', () => {
  assert.match(describeExcess('Error: no tests found') ?? '', /missing/);
});

test('only another major version of Chromium is worth a warning', () => {
  const installed = 'Google Chrome for Testing 159.0.8154.112 \n';
  assert.equal(describeMismatch(installed, '159.0.8154.6'), undefined);
  assert.match(describeMismatch(installed, '153.0.8010.12') ?? '', /WARNING: .*159, .*153/);
});
