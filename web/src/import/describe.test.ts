// Someone may erase a card because of these texts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeCopied, describePanel } from './describe.ts';
import { describeButton, type LibraryStatus } from './label.ts';
import type { ImportStatus, Moving, Uploading } from './status.ts';

const NOTHING: ImportStatus = {
  ...{ uploading: null, problem: null, copying: null, missed: [], canRetry: false },
  ...{ paused: false, confirming: false, message: null },
  ...{ lightroom: null, choosingLightroom: false, showsPanel: false },
};
const DONE: Uploading = {
  ...{ busy: false, photos: 0, photosDone: 0, bytes: 0, bytesDone: 0 },
  ...{ failed: [], withoutImages: [], imagesLater: 0, duplicates: [], waitingDuplicates: [] },
  inTrash: 0,
  ...{ minutesLeft: null, trouble: null },
};
const BUSY: Uploading = { ...DONE, busy: true, photos: 2, bytes: 10 };
const LIBRARY: LibraryStatus = { photos: 1200, confirmed: true, error: null, waitingElsewhere: 0 };
const COPYING = { running: true, photos: 2, photosDone: 1, bytes: 10, bytesDone: 5 };

/** All that the panel says, and the names of its buttons in brackets. */
const read = (status: Partial<ImportStatus>, library = {}, isPhone = false) =>
  describePanel({ ...NOTHING, ...status }, { ...LIBRARY, ...library }, isPhone)
    .map(({ title, lines, status, actions }) =>
      [title, ...lines, status, ...actions.map((action) => `[${action}]`)]
        .filter(Boolean)
        .join(' '),
    )
    .join('\n');
const label = (status: Partial<ImportStatus>, library = {}) =>
  describeButton({ ...NOTHING, ...status }, { ...LIBRARY, ...library }).text;

test('all is only backed up when the library says so', () => {
  assert.equal(label({ uploading: DONE }), '已備份');
  assert.match(read({ uploading: DONE }), /所有照片都備份好了 1,200 張/);
  for (const library of [
    { confirmed: false },
    { confirmed: false, error: 'OFFLINE' },
    { waitingElsewhere: 3 },
  ]) {
    assert.notEqual(label({ uploading: DONE }, library), '已備份');
    assert.doesNotMatch(read({ uploading: DONE }, library), /所有照片都備份好了/);
  }
  assert.equal(label({ uploading: DONE }, { waitingElsewhere: 3 }), '3 張未備份');
});

test('it says when it cannot know what still waits here', () => {
  const status = { problem: 'DEVICE_STORAGE_FAILED' } as const;
  assert.equal(label(status), '備份有問題');
  assert.match(read(status), /^不知道這台裝置上還有沒有照片等著上傳 .*\[restart\]$/);
  // The program for imports did not load.
  assert.match(read({ problem: 'PROGRAM_NOT_LOADED' }), /程式沒有載入.*\[restart\]/);
});

test('while files are copied, nobody is told to close the page', () => {
  const text = read({ copying: COPYING, uploading: BUSY });
  assert.match(text, /匯入完之前，請不要關掉這一頁/);
  assert.doesNotMatch(text, /下次打開會接著傳/);
  assert.match(text, /1 \/ 2，先不要拔記憶卡/);
  assert.match(read({ uploading: BUSY }), /關掉這一頁也沒關係，下次打開會接著傳/);
  assert.match(read({ uploading: BUSY }, {}, true), /上傳時請讓這一頁開著/);
});

test('what only waits on this device is not said to be in the library', () => {
  const waiting = read({ uploading: { ...BUSY, waitingDuplicates: ['copy.JPG'] } });
  assert.match(waiting, /1 個檔案的內容已經在這台裝置上，還沒上傳，沒有再存一次：copy\.JPG/);
  assert.doesNotMatch(waiting, /已經在圖庫/);
  const known = read({ uploading: { ...DONE, duplicates: ['a', 'b', 'c', 'd', 'e'] } });
  assert.match(known, /5 個檔案的內容已經在圖庫，沒有再傳一次：a、b、c，還有 2 個/);
});

test('files that are only on the card come first, and the card has to stay', () => {
  const missed = [{ name: 'P1.dng', code: 'FILE_UNREADABLE' }] as const;
  const status = { uploading: DONE, missed: [...missed], copying: { ...COPYING, running: false } };
  assert.equal(label(status), '1 個沒匯入');
  const text = read({ ...status, canRetry: true });
  assert.match(text, /1 個檔案沒有匯入 P1\.dng .*先不要清空記憶卡。 \[retry-copying\]/);
  assert.doesNotMatch(text, /可以拔掉記憶卡|所有照片都備份好了/);
  // After a reload.
  assert.match(read(status), /請再選一次這些檔案。 \[dismiss-missed\]$/m);
});

test('a file that has failed is named, and its copy is not promised when it is lost', () => {
  const bad = { name: 'P1.JPG', code: 'UPLOAD_CORRUPT' } as const;
  const lost = { name: 'P2.JPG', code: 'DEVICE_FILE_MISSING' } as const;
  const failed = (...failed: (typeof bad | typeof lost)[]) => ({ uploading: { ...DONE, failed } });
  assert.equal(label(failed(bad)), '1 個失敗');
  assert.match(read(failed(bad)), /1 個檔案沒有傳上去 P1\.JPG .*它們還在這台裝置上。 \[retry-up/);
  assert.match(read(failed(bad, lost)), /其他的還在這台裝置上/);
  assert.doesNotMatch(read(failed(lost)), /還在這台裝置上/);
  assert.doesNotMatch(read(failed(bad)), /所有照片都備份好了/);
});

test('missing pictures are a smaller problem than missing files', () => {
  const uploading = { ...DONE, withoutImages: [{ name: 'P1.JPG', code: 'STORAGE_FAILED' }] };
  const status = { uploading } as Partial<ImportStatus>;
  assert.equal(label(status), '1 張缺預覽');
  assert.match(read(status), /所有照片都備份好了/);
  assert.match(read(status), /原檔已經在雲端，不受影響/);
  assert.match(read({ uploading: { ...BUSY, imagesLater: 2 } }), /2 個檔案的縮圖和預覽圖還沒做/);
});

test('an upload that waits says why', () => {
  assert.equal(label({ uploading: BUSY }), '0 / 2');
  assert.match(
    read({ uploading: { ...BUSY, minutesLeft: 3 } }),
    /0 \/ 2，大約還要 3 分鐘 \[pause\]/,
  );
  const paused = { uploading: { ...BUSY, trouble: 'OFFLINE' }, paused: true } as const;
  assert.equal(label(paused), '暫停');
  assert.match(read(paused), /0 \/ 2，已經暫停 \[resume\]/);
  assert.doesNotMatch(read(paused), /連不到/);
  assert.match(read({ ...paused, paused: false }), /連不到伺服器，連上後會接著傳/);
  const trouble = 'CLOUD_UNAVAILABLE';
  assert.match(read({ uploading: { ...BUSY, trouble } }), /雲端暫時不能用，之後會自動再試/);
});

test('it does not say that uploading starts when it does not', () => {
  const say = (status: Partial<ImportStatus>, isLoggedIn = true, isPhone = true) =>
    describeCopied({ ...NOTHING, uploading: BUSY, ...status }, isLoggedIn, isPhone);
  assert.equal(say({}), '已經存好，開始上傳');
  assert.equal(say({ paused: true }), '已經存好，上傳暫停中');
  assert.equal(say({ uploading: { ...BUSY, trouble: 'OFFLINE' } }), '已經存好，連上網路後會上傳');
  assert.equal(
    say({ uploading: { ...BUSY, trouble: 'DATABASE_BUSY' } }),
    '已經存好，之後會自動上傳',
  );
  assert.equal(say({}, false), '已經存好，登入後會上傳');
  assert.equal(say({ uploading: DONE }), '等著上傳的照片都備份好了');
  // On a computer, the card is what someone waits for.
  assert.equal(say({ paused: true }, true, false), '可以拔掉記憶卡了');
});

test('what is in the trash is not part of the library, and stays there', () => {
  const text = read({ uploading: { ...DONE, inTrash: 2 } });
  assert.match(text, /2 張照片在垃圾桶，沒有放回圖庫/);
});

const MOVING: Moving = {
  ...{ id: 'a', state: 'running', photos: 3000, photosDone: 1000, bytes: 30e9, bytesDone: 10e9 },
  ...{ leftOut: {}, minutesLeft: 300, trouble: null, isInterrupted: false },
  ...{ marks: 0, isWaiting: false, news: 0 },
  ...{ marksLeft: 0, albums: 0, notTurned: 0, withoutAlbums: false },
};

test('an import from Lightroom says how far it is, and that the tab has to stay', () => {
  const status = { uploading: DONE, lightroom: MOVING };
  assert.equal(label(status), '2,000');
  const text = read(status);
  assert.match(text, /1,000 \/ 3,000 張，10\.0 \/ 30\.0 GB 大約還要 5 小時.*\[pause-lightroom\]/);
  assert.match(text, /不要關掉這個分頁，也不要讓電腦睡眠/);
  // Not all photos are in the cloud yet.
  assert.doesNotMatch(text, /所有照片都備份好了/);
  // Nobody has measured it yet.
  const unknown = read({ uploading: DONE, lightroom: { ...MOVING, minutesLeft: null } });
  assert.doesNotMatch(unknown, /大約/);
  const done = { uploading: DONE, lightroom: { ...MOVING, state: 'done' } } as const;
  assert.equal(label(done), '已備份');
});

test('when an import from Lightroom stands still, it says why and what helps', () => {
  const text = (change: Partial<Moving>) =>
    read({ uploading: DONE, lightroom: { ...MOVING, ...change } });
  assert.match(text({ state: 'paused' }), /已暫停.*可以關掉這個分頁.*\[resume-lightroom\]$/);
  assert.match(text({ state: 'permission' }), /再問一次.*\[resume-lightroom\]$/);
  assert.match(text({ state: 'folder' }), /讀不到照片的資料夾.*\[resume-lightroom\]$/);
  assert.match(text({ trouble: 'OFFLINE' }), /沒有網路，先停在這裡.*連上網路就會自己繼續/);
  assert.match(text({ trouble: 'STORAGE_FAILED' }), /雲端放不下了.*都在.*\[wake-lightroom\]/);
  assert.match(text({ trouble: 'DATABASE_FAILED' }), /免費用量用完.*\[wake-lightroom\]/);
  // Only the folder of Lightroom has the originals, and nobody may think otherwise.
  for (const state of ['paused', 'permission', 'folder', 'running'] as const) {
    assert.doesNotMatch(text({ state }), /記憶卡|這台裝置/);
  }
});

test('when only marks are left to send, the button does not show a zero', () => {
  const lightroom = { ...MOVING, photos: 0, photosDone: 0, marks: 40 };
  assert.equal(label({ uploading: DONE, lightroom }), '匯入中');
});

test('photos that were there before say how many of them are left', () => {
  const lightroom = { ...MOVING, photos: 0, photosDone: 0, marks: 4000, marksLeft: 1500 };
  const text = (change: Partial<Moving> = {}) =>
    read({ uploading: DONE, lightroom: { ...lightroom, ...change } });
  assert.match(text(), /還要補 1,500 張原本就在圖庫的 正在補上旗標、星等、相簿和方向/);
  // A version without them has begun it.
  assert.match(text({ withoutAlbums: true }), /正在補上旗標和星等(?!、)/);
  assert.doesNotMatch(text({ withoutAlbums: true }), /相簿|方向/);
  // All originals are safe, and nobody has to wait for another one.
  assert.doesNotMatch(text({ photos: 3000, photosDone: 3000 }), /從最新的照片開始|大約/);
});

test('photos that wait in the usual import are not said to be on their way', () => {
  const lightroom = { ...MOVING, isWaiting: true };
  const waiting = read({ uploading: BUSY, paused: true, lightroom });
  assert.match(waiting, /剩下的照片也在上面的上傳裡，等那邊傳完/);
  assert.doesNotMatch(waiting, /從最新的照片開始/);
});

test('an original that is not in the cloud may also still be in Lightroom', () => {
  const text = read({ uploading: DONE }, { waitingElsewhere: 3 });
  assert.match(text, /可能在另一台裝置上/);
  assert.match(text, /從 Lightroom 匯入到一半的，再匯入一次就會補上/);
});

test('the usual import comes first on the button', () => {
  const uploading = { ...BUSY, photos: 5, photosDone: 2 };
  assert.equal(label({ uploading, lightroom: MOVING }), '2 / 5');
});
