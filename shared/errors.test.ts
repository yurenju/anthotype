import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError, toAppError } from './errors.ts';

test('reads the JSON that Rust throws', () => {
  const info = { code: 'GPU_DEVICE_LOST', stage: 'gpu', message: 'reset' };
  assert.deepEqual(toAppError(JSON.stringify(info), 'render').toJSON(), info);
});

test('marks unknown errors as internal and keeps the message', () => {
  const error = toAppError(new TypeError('x is undefined'), 'render');
  assert.deepEqual(error.toJSON(), {
    code: 'INTERNAL',
    stage: 'render',
    message: 'x is undefined',
  });
  assert.equal(toAppError(error, 'other'), error);
  assert.ok(error instanceof AppError);
});
