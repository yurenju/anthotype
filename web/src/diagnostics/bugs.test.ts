import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import { AppError } from '../../../shared/errors.ts';
import { createBugRecorder, describeBug } from './bugs.ts';

const ORIGIN = 'https://photos.example';
const withStack = (error: Error, ...lines: string[]) =>
  Object.assign(error, { stack: lines.join('\n') });

test('a bug has its name and the first place in our program', () => {
  const chrome = withStack(
    new TypeError('IMG_1.JPG is not a function'),
    'TypeError: IMG_1.JPG is not a function',
    '    at Array.map (<anonymous>)',
    '    at run (chrome-extension://abc/other.js:1:1)',
    `    at open (${ORIGIN}/assets/library-B2x_9.js:3:1234)`,
    `    at ${ORIGIN}/assets/start-A1.js:1:2`,
  );
  const expected = { is: 'bug', name: 'TypeError', place: 'library-B2x_9.js:3:1234' };
  assert.deepEqual(describeBug(chrome, ORIGIN), expected);
  const safari = withStack(
    new TypeError('IMG_1.JPG'),
    'map@[native code]',
    `open@${ORIGIN}/assets/library-B2x_9.js:3:1234`,
  );
  assert.deepEqual(describeBug(safari, ORIGIN), expected);
  const development = withStack(new Error('x'), `at a (${ORIGIN}/src/ui/Menu.tsx?t=17:5:6)`);
  assert.equal(describeBug(development, ORIGIN).place, 'Menu.tsx:5:6');
});

test('nothing of the message gets through, whatever it looks like', () => {
  const message = `cannot read\n at ${ORIGIN}/photos/family.js:1:2`;
  const error = withStack(new Error(message), `Error: ${message}`, '    at <anonymous>');
  assert.deepEqual(describeBug(error, ORIGIN), { is: 'bug', name: 'Error' });
  assert.deepEqual(describeBug('IMG_1.JPG', ORIGIN), { is: 'bug', name: 'other' });
  const named = Object.assign(new Error('x'), { name: 'IMG_1.JPG', stack: undefined });
  assert.deepEqual(describeBug(named, ORIGIN), { is: 'bug', name: 'other' });
});

test('our own errors have their code', () => {
  const error = new AppError({ code: 'DEVICE_FULL', stage: 'test', message: 'IMG_1.JPG' });
  assert.equal(describeBug(error, 'https://other.example').code, 'DEVICE_FULL');
});

test('a bug that happens again and again is recorded five times', () => {
  const events: DiagnosticEvent[] = [];
  const recordBug = createBugRecorder((event) => events.push(event), ORIGIN);
  for (let i = 0; i < 100; i++) recordBug(new TypeError('x'));
  recordBug(new RangeError('x'));
  assert.equal(events.length, 6);
});
