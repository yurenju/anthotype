import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../../../shared/errors.ts';
import { describePreview } from './preview-status.ts';

const PHOTO = { displayable: true, thumbnail: '/thumbnail' };
const DONE = { state: 'done', image: null, error: null } as const;
const FAILED = {
  state: 'failed',
  image: null,
  error: new AppError({ code: 'OFFLINE', stage: 'download', message: 'no network' }),
} as const;

const textOf = (...args: Parameters<typeof describePreview>) => describePreview(...args)?.text;

test('says why there is only the thumbnail', () => {
  assert.equal(textOf(PHOTO, FAILED, false), '現在看到的是縮圖。連不到伺服器');
  const error = new AppError({ code: 'STORAGE_FAILED', stage: 'preview', message: '' });
  const broken = { ...FAILED, error };
  assert.equal(textOf(PHOTO, broken, false), '現在看到的是縮圖。雲端檔案空間沒有回應');
  assert.equal(textOf(PHOTO, DONE, false), '現在看到的是縮圖。預覽圖還沒上傳');
  assert.equal(textOf(PHOTO, DONE, true), '現在看到的是縮圖。預覽圖還沒做好');
});

test('a photo without even a thumbnail does not claim to show one', () => {
  assert.equal(textOf({ ...PHOTO, thumbnail: null }, FAILED, false), '連不到伺服器');
  assert.equal(textOf(null, FAILED, false), '連不到伺服器');
});

test('says nothing when the preview is there, or when no file can be drawn', () => {
  const image = {} as HTMLImageElement;
  assert.equal(describePreview(PHOTO, { ...DONE, image }, false), null);
  assert.equal(describePreview({ displayable: false, thumbnail: null }, DONE, false), null);
});

test('only loading has no button to try again', () => {
  assert.equal(describePreview(PHOTO, undefined, false)?.isLoading, true);
  assert.equal(describePreview(PHOTO, { ...DONE, state: 'loading' }, false)?.isLoading, true);
  assert.equal(describePreview(PHOTO, FAILED, false)?.isLoading, false);
});
