import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeErased, describeErasing, whyNotErase } from './erase-question.ts';
import { PhotoList } from './photo-list.ts';

const idOf = (number: number) => `00000000-0000-4000-8000-${`${number}`.padStart(12, '0')}`;
const WAITING = 1;
const trash = PhotoList.empty.with(
  [0, 0, WAITING].map((flags, index) => [idOf(index + 1), 1000 - index, 1500, null, null, flags]),
);

test('someone who deletes for good knows how many, and how much space it gives', () => {
  const trashBytes = new Map([
    [idOf(1), 20_000_000],
    [idOf(2), 6_000_000],
  ]);
  assert.deepEqual(describeErasing([idOf(1), idOf(2)], { trash, trashBytes }), {
    title: '永久刪除 2 張照片？',
    text: '原檔和修圖步驟都會從雲端刪掉，之後救不回來。可以空出約 26 MB。',
  });
});

test('it says when the size of some is unknown, and when some are not backed up', () => {
  const trashBytes = new Map([[idOf(1), 20_000_000]]);
  assert.equal(
    describeErasing([idOf(1), idOf(3)], { trash, trashBytes }).text,
    '原檔和修圖步驟都會從雲端刪掉，之後救不回來。可以空出至少 20 MB。有 1 張還沒備份完，也不會再上傳。',
  );
  assert.equal(
    describeErasing([idOf(2)], { trash, trashBytes }).text,
    '原檔和修圖步驟都會從雲端刪掉，之後救不回來。',
  );
});

test('afterwards it says what has happened, also when some are still there', () => {
  assert.equal(describeErased(3, 0), '已永久刪除 3 張');
  assert.equal(describeErased(3, 2), '已永久刪除 3 張，有 2 張不在雲端的垃圾桶，沒有刪除');
  assert.equal(describeErased(0, 1), '有 1 張不在雲端的垃圾桶，沒有刪除');
});

test('without a network nothing can be deleted for good, and it says why', () => {
  assert.equal(whyNotErase(true, undefined), null);
  assert.equal(whyNotErase(true, 'DATABASE_FAILED'), null);
  assert.equal(whyNotErase(false, undefined), '沒有網路，不能永久刪除');
  // The network may look fine and still lead nowhere.
  assert.equal(whyNotErase(true, 'OFFLINE'), '沒有網路，不能永久刪除');
});
