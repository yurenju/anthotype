import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeFilter,
  isFiltering,
  matches,
  NO_FILTER,
  readFilter,
  toggleFlag,
} from './filter.ts';

test('without a choice, every photo matches', () => {
  assert.equal(isFiltering(NO_FILTER), false);
  assert.equal(matches(NO_FILTER, { flag: -1, stars: 0 }), true);
});

test('any of the flags is enough, and the stars have to be reached as well', () => {
  const filter = { flags: [1, 0], stars: 3 } as const;
  assert.equal(isFiltering(filter), true);
  assert.equal(matches(filter, { flag: 1, stars: 3 }), true);
  assert.equal(matches(filter, { flag: 0, stars: 5 }), true);
  assert.equal(matches(filter, { flag: -1, stars: 5 }), false);
  assert.equal(matches(filter, { flag: 1, stars: 2 }), false);
  assert.equal(matches({ flags: [], stars: 1 }, { flag: -1, stars: 1 }), true);
  assert.equal(matches({ flags: [], stars: 1 }, { flag: 1, stars: 0 }), false);
});

test('says what it shows, in the order of the buttons', () => {
  const both = toggleFlag(toggleFlag(NO_FILTER, -1), 1);
  assert.equal(describeFilter(both), '保留、淘汰');
  assert.equal(describeFilter(toggleFlag(both, -1)), '保留');
  assert.equal(describeFilter({ ...both, stars: 3 }), '保留、淘汰，3 顆星以上');
  assert.equal(describeFilter({ flags: [], stars: 5 }), '5 顆星');
});

test('reads what was kept, and nothing else', () => {
  const filter = { flags: [1, -1], stars: 4 } as const;
  assert.deepEqual(readFilter(JSON.stringify(filter)), filter);
  for (const text of [null, '', 'nonsense', 'null', '7', '{"flags":3}', '{"flags":[],"stars":9}'])
    assert.deepEqual(readFilter(text), NO_FILTER);
  assert.deepEqual(readFilter('{"flags":[0,7],"stars":2}'), NO_FILTER);
});
