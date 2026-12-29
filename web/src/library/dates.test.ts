import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeDaysLeft, describeEnd, UNKNOWN_DAYS } from './dates.ts';

test('says how long a photo stays in the trash, and never that 0 days are left', () => {
  assert.deepEqual([30, 2, 1, 0, UNKNOWN_DAYS].map(describeDaysLeft), [
    '還有 30 天',
    '還有 2 天',
    '剩不到 1 天',
    '時間到了，隨時會刪除',
    '連上網路後才知道剩幾天',
  ]);
  assert.deepEqual([30, 2, 1, 0, UNKNOWN_DAYS].map(describeEnd), [
    '還有 30 天會永久刪除',
    '還有 2 天會永久刪除',
    '不到 1 天就會永久刪除',
    '時間到了，隨時會永久刪除',
    '連上網路後才知道剩幾天',
  ]);
});
