// What the page says about the import and the backup, as text. Someone may
// erase a card because of it, so it never claims more than what is known.
import type { ErrorCode } from '../../../shared/errors.ts';
import { describeError, ERROR_TEXTS } from '../errors.ts';
import { describeBytes } from '../library/details.ts';
import { describeMarks } from '../lightroom/describe.ts';
import type { LibraryStatus } from './label.ts';
import type { Copying, ImportStatus, Moving, Problem, Uploading } from './status.ts';

export type Action =
  | 'restart'
  | 'retry-copying'
  | 'dismiss-missed'
  | 'retry-uploads'
  | 'pause'
  | 'resume'
  | 'pause-lightroom'
  | 'resume-lightroom'
  | 'wake-lightroom';
export const ACTION_NAMES: Record<Action, string> = {
  restart: '再試一次',
  'retry-copying': '再試一次',
  'dismiss-missed': '知道了',
  'retry-uploads': '再試一次',
  pause: '暫停',
  resume: '繼續',
  'pause-lightroom': '暫停',
  'resume-lightroom': '繼續',
  'wake-lightroom': '再試一次',
};

/** A part of the panel. */
export interface Section {
  /** The same as long as it is about the same thing. */
  id: string;
  /** Without an icon, it is only a note. */
  icon: 'import' | 'upload' | 'done' | 'missed' | 'cloud-problem' | 'no-image' | null;
  title: string;
  bar?: { done: number; all: number };
  lines: string[];
  /** Changes while someone reads it. */
  status?: string;
  /** Something is wrong, and someone may have to do something. */
  isAlert?: boolean;
  actions: Action[];
}

const note = (id: string, title: string): Section => ({
  id,
  icon: null,
  title,
  lines: [],
  actions: [],
});

export function describePanel(
  status: ImportStatus,
  library: LibraryStatus,
  isPhone: boolean,
): Section[] {
  const { copying, missed, problem, uploading, lightroom } = status;
  const isMoving = lightroom !== null && lightroom.state !== 'done';
  const isWaiting = uploading !== null && uploading.photosDone < uploading.photos;
  const isCopying = copying?.running ?? false;
  const sections: Section[] = [];
  if (problem) {
    sections.push({
      ...describeProblem('unknown', '不知道這台裝置上還有沒有照片等著上傳', [
        { name: '', code: problem },
      ]),
      actions: ['restart'],
    });
  }
  if (!isCopying && missed.length > 0) sections.push(describeMissed(status, isPhone));
  if (copying && (isCopying || (isWaiting && missed.length === 0))) {
    sections.push(describeCopying(copying, isPhone));
  }
  if (uploading?.busy) sections.push(describeUpload(uploading, isCopying, status.paused));
  if (isMoving) sections.push(describeMove(lightroom));
  if (uploading?.failed.length) {
    const { failed } = uploading;
    sections.push({
      ...describeProblem(
        'failed',
        `${failed.length} 個檔案沒有傳上去`,
        failed,
        describePlace(failed),
      ),
      actions: ['retry-uploads'],
    });
  }
  const isQuiet = !isCopying && !missed.length && !isMoving;
  if (isQuiet && uploading && !isWaiting && !uploading.failed.length) {
    sections.push(describeDone(library));
  }
  if (uploading?.withoutImages.length) {
    const { withoutImages } = uploading;
    sections.push({
      ...describeProblem(
        'no-images',
        `${withoutImages.length} 張照片缺縮圖或預覽圖`,
        withoutImages,
        '它們的原檔已經在雲端，不受影響。',
      ),
      icon: 'no-image',
      actions: ['retry-uploads'],
    });
  }
  if (uploading) sections.push(...describeNotes(uploading));
  if (isCopying) sections.push(note('leaving', '匯入完之前，請不要關掉這一頁。'));
  else if (isMoving) {
    if (lightroom.state === 'running') {
      const text = '不要關掉這個分頁，也不要讓電腦睡眠。可以照常看照片和修圖。';
      sections.push(note('leaving', text));
    }
  } else if (uploading?.busy) {
    sections.push(
      note(
        'leaving',
        isPhone
          ? '上傳時請讓這一頁開著。關掉的話，下次打開會接著傳。'
          : '關掉這一頁也沒關係，下次打開會接著傳。',
      ),
    );
  }
  return sections;
}

const NAMES_SHOWN = 3;
function nameSome(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).join('、');
  return names.length > NAMES_SHOWN ? `${shown}，還有 ${names.length - NAMES_SHOWN} 個` : shown;
}

function describeProblem(
  id: string,
  title: string,
  files: readonly Problem[],
  text?: string | null,
): Section {
  const names = files.map(({ name }) => name).filter(Boolean);
  const reasons = [...new Set(files.map(({ code }) => code))].map(describeError);
  return {
    ...{ id, icon: 'cloud-problem', title, isAlert: true, actions: [] },
    lines: [...(names.length ? [nameSome(names)] : []), ...reasons, ...(text ? [text] : [])],
  };
}

/** Only the card has them, so nothing here may sound as if it could be erased. */
function describeMissed({ missed, canRetry }: ImportStatus, isPhone: boolean): Section {
  const place = isPhone
    ? '它們只在原本的地方，先不要刪。'
    : '它們只在原本的地方，先不要清空記憶卡。';
  const text = canRetry ? place : `${place}要匯入的話，請再選一次這些檔案。`;
  return {
    ...describeProblem('missed', `${missed.length} 個檔案沒有匯入`, missed, text),
    icon: 'missed',
    actions: canRetry ? ['retry-copying', 'dismiss-missed'] : ['dismiss-missed'],
  };
}

/** Never claims a copy that the browser has lost. */
function describePlace(failed: readonly Problem[]): string | null {
  const lost = failed.filter(({ code }) => code === 'DEVICE_FILE_MISSING').length;
  if (lost === failed.length) return null;
  return lost > 0 ? '其他的還在這台裝置上。' : '它們還在這台裝置上。';
}

/** From where the files were to this device. */
function describeCopying(copying: Copying, isPhone: boolean): Section {
  const { running, photos, photosDone, bytes, bytesDone } = copying;
  const title = isPhone ? '存到這支手機' : '複製到這台電腦';
  if (running) {
    const line = `${photosDone} / ${photos}${isPhone ? '' : '，先不要拔記憶卡'}`;
    const bar = { done: bytesDone, all: bytes };
    return { id: 'copying', icon: 'import', title, bar, lines: [line], actions: [] };
  }
  // The browser could still lose this copy, so a card is not empty yet.
  const line = isPhone ? '完成' : '完成，可以拔掉記憶卡了。全部備份好之前，先不要清空它。';
  return { id: 'copying', icon: 'done', title, lines: [line], actions: [] };
}

function describeUpload(uploading: Uploading, isCopying: boolean, paused: boolean): Section {
  const { photos, photosDone, bytes, bytesDone, minutesLeft, trouble } = uploading;
  const isKnown = !paused && !isCopying && !trouble && minutesLeft !== null;
  const time = isKnown ? `，大約還要 ${minutesLeft} 分鐘` : '';
  return {
    id: 'upload',
    icon: 'upload',
    title: '上傳到雲端',
    bar: { done: bytesDone, all: bytes },
    lines: [`${photosDone} / ${photos}${paused ? '，已經暫停' : time}`],
    ...(trouble && !paused && { status: describeTrouble(trouble) }),
    actions: [paused ? 'resume' : 'pause'],
  };
}

/** In the same unit, so that they can be compared. */
const describeBoth = (done: number, all: number): string =>
  all < 1e9
    ? `${done > 0 ? describeBytes(done) : 0} / ${describeBytes(all)}`
    : `${(done / 1e9).toFixed(1)} / ${(all / 1e9).toFixed(1)} GB`;

/** From the folder of Lightroom to the cloud. Nothing is kept on this device. */
function describeMove(moving: Moving): Section {
  const { state, photos, photosDone, bytes, bytesDone, minutesLeft, trouble, isWaiting } = moving;
  const { marks } = moving;
  // The list also has photos that only the cloud has to hear of.
  const marksLeft = Math.min(marks, moving.marksLeft);
  const amount = `${photosDone.toLocaleString('en-US')} / ${photos.toLocaleString('en-US')} 張，${describeBoth(bytesDone, bytes)}`;
  const section: Section = {
    ...{ id: 'lightroom', icon: 'import', title: '從 Lightroom 匯入' },
    ...(photos > 0 && { bar: { done: bytesDone, all: bytes } }),
    ...(photos === 0 && marks > 0 && { bar: { done: marks - marksLeft, all: marks } }),
    lines: [
      ...(photos > 0 ? [amount] : []),
      ...(marksLeft > 0 ? [`還要補 ${marksLeft.toLocaleString('en-US')} 張原本就在圖庫的`] : []),
    ],
    actions: ['pause-lightroom'],
  };
  if (state === 'paused') {
    const status = '暫停時可以關掉這個分頁。';
    return { ...section, title: '已暫停', status, actions: ['resume-lightroom'] };
  }
  if (state === 'permission') {
    const status = '瀏覽器要再問一次能不能讀照片的資料夾。';
    return { ...section, title: '已暫停', status, actions: ['resume-lightroom'] };
  }
  if (state === 'folder') {
    const status = '接上硬碟，或把資料夾放回原本的位置，再按「繼續」。';
    const title = '讀不到照片的資料夾';
    return { ...section, icon: 'missed', title, status, actions: ['resume-lightroom'] };
  }
  if (trouble === 'OFFLINE') {
    const title = '沒有網路，先停在這裡';
    return { ...section, icon: 'cloud-problem', title, status: '連上網路就會自己繼續。' };
  }
  if (trouble === 'STORAGE_FAILED') {
    return {
      ...{ ...section, icon: 'cloud-problem', title: '雲端放不下了' },
      status: '已經匯入的照片都在。到 Cloudflare 確認 R2 的狀況後再繼續。',
      actions: ['wake-lightroom'],
    };
  }
  if (trouble === 'DATABASE_FAILED') {
    // Some thousands of photos are more than what is free on one day.
    const status = '可能是今天的免費用量用完了。讓這個分頁開著，可以用的時候會自己繼續。';
    const { title } = ERROR_TEXTS[trouble];
    return { ...section, icon: 'cloud-problem', title, status, actions: ['wake-lightroom'] };
  }
  if (trouble) {
    const status = `${ERROR_TEXTS[trouble].title}，之後會自動再試。`;
    return { ...section, icon: 'cloud-problem', status, actions: ['wake-lightroom'] };
  }
  if (isWaiting) return { ...section, status: '剩下的照片也在上面的上傳裡，等那邊傳完。' };
  if (photosDone >= photos) return { ...section, status: `正在補上${describeMarks(moving)}` };
  const isKnown = minutesLeft !== null;
  const status = isKnown ? `大約還要 ${describeMinutes(minutesLeft)}，從最新的照片開始` : '';
  return { ...section, status: status || '從最新的照片開始' };
}
const describeMinutes = (minutes: number): string =>
  minutes < 90 ? `${minutes} 分鐘` : `${Math.round(minutes / 60)} 小時`;

const describeTrouble = (code: ErrorCode): string =>
  code === 'OFFLINE'
    ? '連不到伺服器，連上後會接著傳。等著上傳的檔案還在這台裝置上。'
    : `${ERROR_TEXTS[code].title}，之後會自動再試。等著上傳的檔案還在這台裝置上。`;

/** Nothing waits here. */
function describeDone({ photos, confirmed, error, waitingElsewhere }: LibraryStatus): Section {
  if (!confirmed) {
    return note(
      'done',
      error
        ? `${ERROR_TEXTS[error].title}，現在不能確認是不是每一張都已經備份。`
        : '正在確認圖庫裡的照片…',
    );
  }
  if (waitingElsewhere) {
    return {
      id: 'done',
      icon: 'upload',
      title: `${waitingElsewhere} 張照片還沒備份`,
      // Nobody can say which of the two it is.
      lines: [
        '原檔可能在另一台裝置上，在那台裝置打開圖庫就會接著傳。',
        '從 Lightroom 匯入到一半的，再匯入一次就會補上。',
      ],
      actions: [],
    };
  }
  return {
    id: 'done',
    icon: 'done',
    title: '所有照片都備份好了',
    lines: [`${photos.toLocaleString('en-US')} 張照片的原檔都在雲端`],
    actions: [],
  };
}

/** What someone may wonder about, but nothing is wrong. */
function describeNotes(uploading: Uploading): Section[] {
  const { duplicates, waitingDuplicates, imagesLater, inTrash } = uploading;
  const notes: Section[] = [];
  if (inTrash > 0) {
    const text = `${inTrash} 張照片在垃圾桶，沒有放回圖庫。要的話，可以從垃圾桶救回來。`;
    notes.push(note('in-trash', text));
  }
  if (duplicates.length > 0) {
    notes.push(
      note(
        'duplicates',
        `${duplicates.length} 個檔案的內容已經在圖庫，沒有再傳一次：${nameSome(duplicates)}`,
      ),
    );
  }
  if (waitingDuplicates.length > 0) {
    notes.push(
      note(
        'waiting-duplicates',
        `${waitingDuplicates.length} 個檔案的內容已經在這台裝置上，還沒上傳，沒有再存一次：${nameSome(waitingDuplicates)}`,
      ),
    );
  }
  if (imagesLater > 0) {
    notes.push(
      note(
        'images-later',
        `${imagesLater} 個檔案的縮圖和預覽圖還沒做，因為程式沒有載入。原檔照樣會備份，圖之後會自動再做，也可以重新整理頁面。`,
      ),
    );
  }
  return notes;
}

/** Not that all photos are, because others may wait on another device. */
export const UPLOADED = '等著上傳的照片都備份好了';

/** For a moment, when all files have been copied. */
export function describeCopied(
  { uploading, paused }: ImportStatus,
  isLoggedIn: boolean,
  isPhone: boolean,
): string {
  if (!isPhone) return '可以拔掉記憶卡了';
  if (!uploading?.busy) return UPLOADED;
  if (paused) return '已經存好，上傳暫停中';
  if (uploading.trouble === 'OFFLINE') return '已經存好，連上網路後會上傳';
  if (!isLoggedIn) return '已經存好，登入後會上傳';
  return uploading.trouble ? '已經存好，之後會自動上傳' : '已經存好，開始上傳';
}
