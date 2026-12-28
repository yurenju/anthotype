import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeHint, describeLatest, hasNewVersion } from './describe-update.ts';
import type { UpdateState } from './updater.ts';

const RUNNING = '3f2a91c';
const NEW = 'b84e07d';
const state = (change: Partial<UpdateState> = {}): UpdateState => ({
  ...{ latest: 'known', commit: RUNNING, files: 'none', step: 'idle' },
  ...{ reason: null, obstacle: null, isHidden: false, updatedTo: null },
  ...change,
});

test('what is known about the latest version', () => {
  const say = (change: Partial<UpdateState>) => describeLatest(state(change), RUNNING);
  assert.equal(say({ latest: 'checking' }), '檢查中…');
  assert.equal(say({}), '已是最新');
  assert.equal(say({ commit: NEW, files: 'loading' }), '最新版 b84e07d，下載中…');
  assert.equal(say({ commit: NEW, files: 'ready' }), '最新版 b84e07d，已下載');
  assert.equal(say({ commit: NEW, files: 'failed' }), '最新版 b84e07d，沒有下載完');
  assert.equal(say({ latest: 'unreachable', commit: null }), '沒有網路，查不到最新版本');
});

test('the menu points at a new version, also when only the browser knows it', () => {
  assert.equal(hasNewVersion(state(), RUNNING), false);
  assert.equal(hasNewVersion(state({ commit: null }), RUNNING), false);
  assert.equal(hasNewVersion(state({ commit: NEW }), RUNNING), true);
  assert.equal(hasNewVersion(state({ commit: null, files: 'ready' }), RUNNING), true);
  // The page came past the stored files, which are still those of the version before.
  assert.equal(hasNewVersion(state({ files: 'ready' }), RUNNING), false);
});

test('the hint comes when the new version only has to start', () => {
  const say = (change: Partial<UpdateState>) => describeHint(state(change), RUNNING);
  assert.equal(say({ commit: NEW, files: 'loading' }), null);
  const ready = { commit: NEW, files: 'ready' } as const;
  assert.deepEqual(say(ready), { text: '有新版本 b84e07d', buttons: ['update', 'hide'] });
  assert.equal(say({ ...ready, isHidden: true }), null);
  assert.equal(say({ files: 'ready', commit: null })?.text, '有新版本');
  assert.equal(say({ files: 'ready' }), null);
  // What someone has asked for is shown in any case.
  const waiting = { ...ready, isHidden: true, step: 'waiting', reason: '正在匯出照片' } as const;
  assert.deepEqual(say(waiting), { text: '正在匯出照片', buttons: ['cancel'] });
  assert.deepEqual(say({ ...ready, step: 'switching' })?.buttons, []);
  assert.deepEqual(say({ ...ready, obstacle: '不行' }), { text: '不行', buttons: ['dismiss'] });
  assert.equal(say({ updatedTo: NEW })?.text, '已更新成 b84e07d');
});
