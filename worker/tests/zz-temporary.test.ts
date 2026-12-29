import { expect, test } from 'vitest';

let tries = 0;
test('temporary: fails its first try', () => {
  tries++;
  expect(tries).toBe(2);
});
