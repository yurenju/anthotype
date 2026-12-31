// What the page says before and after an import from Lightroom, as text.
import type { Moving } from '../import/status.ts';
import { describeAmount } from '../library/dates.ts';
import { describeBytes } from '../library/details.ts';
import {
  bytesOf,
  countAlbums,
  isSaying,
  type LeftOut,
  type LeftOutReason,
  type Plan,
} from './plan.ts';

export interface Row {
  name: string;
  note?: string;
  value: string;
  /** What the value is made of. */
  parts?: { name: string; value: string }[];
}

const REASONS: Record<LeftOutReason, string> = {
  preview: '只有預覽，沒有原檔',
  merged: '合併成 HDR 的 DNG，還打不開',
  raw: '還不支援的 RAW',
  format: '影片或還不支援的格式',
  missing: '不在選的資料夾裡',
  unreadable: '檔案讀不到或損壞',
  refused: '雲端沒有收下',
};

/** Null when all photos came over, or will. */
export function describeLeftOut(name: string, leftOut: LeftOut): Row | null {
  const all = Object.keys(REASONS) as LeftOutReason[];
  const parts = all.flatMap((reason) => {
    const photos = leftOut[reason];
    return photos ? [{ name: REASONS[reason], photos }] : [];
  });
  if (parts.length === 0) return null;
  return {
    name,
    value: describeAmount(parts.reduce((sum, { photos }) => sum + photos, 0)),
    parts: parts.map(({ name, photos }) => ({ name, value: describeAmount(photos) })),
  };
}

/** Everything that Lightroom says about a photo, for a photo that is here already. */
const ALL = '旗標、星等、相簿和方向';
/** What this import brings of it. */
export const describeMarks = ({ withoutAlbums }: Pick<Moving, 'withoutAlbums'>): string =>
  withoutAlbums ? '旗標和星等' : ALL;

/** Only what is really missing. */
function describeMissing(marks: Plan['marks']): string {
  const has = (isMissing: (item: Plan['marks'][0]) => unknown, ...names: string[]) =>
    marks.some(isMissing) ? names : [];
  const names = [
    ...has((item) => !item.isMarked && isSaying(item), '旗標', '星等'),
    ...has(({ albums }) => albums, '相簿'),
    ...has(({ turns }) => turns, '方向'),
  ];
  return names.length > 1 ? `${names.slice(0, -1).join('、')}和${names.at(-1)}` : names.join('');
}

export function describePlan(plan: Plan): { title: string; rows: Row[]; foot: string } {
  const { uploads, marks, here, removed, leftOut, deleted, unsynced, notCompared } = plan;
  const albums = countAlbums(plan.albums);
  const rows: Row[] = [];
  const add = (photos: number, name: string, note: string) => {
    if (photos > 0) rows.push({ name, note, value: describeAmount(photos) });
  };
  if (uploads.length > 0) {
    rows.push({ name: '雲端會多用的空間', value: describeBytes(bytesOf(uploads)) });
    add(uploads.filter(isSaying).length, '有旗標或星等', '會一起過來');
  } else if (albums > 0)
    rows.push({ name: '相簿', note: '同名的會放在一起', value: `${albums} 本` });
  add(here, '已經在圖庫', `不會再傳一次，只補上還沒有的${ALL}`);
  const turned = marks.filter(({ turns }) => turns).length;
  add(turned, '在 Lightroom 轉過方向', '會轉成一樣的，修圖時可以復原');
  add(notCompared, '還不知道方向有沒有轉過', '找不到檔案，下次匯入再看');
  add(removed, '匯入後在這裡刪掉的', '不會再出現');
  const left = describeLeftOut('不能匯入', leftOut);
  if (left) rows.push(left);
  add(deleted, '在 Lightroom 已經刪除', '檔案還在電腦上，但不匯入');
  add(unsynced, '沒有同步到雲端版 Lightroom', '目前只能匯入同步過的照片');
  const title =
    uploads.length > 0
      ? `要匯入 ${describeAmount(uploads.length)}照片${albums > 0 ? `，${albums} 本相簿` : ''}`
      : marks.length > 0
        ? `補上 ${describeAmount(marks.length)}照片的${describeMissing(marks)}`
        : '沒有新的照片要匯入';
  const foot =
    uploads.length > 0
      ? '照片多的話會傳很久。中途可以暫停，關掉後也能接著傳。'
      : `你在這裡改過的${ALL}不會被蓋掉。`;
  return { title, rows, foot };
}

/** After the page was opened again, or when it has stopped by itself. */
export function describeInterrupted(moving: Moving): { text: string; note: string } {
  const { state, photos, photosDone } = moving;
  const left = photos - photosDone;
  const text =
    left > 0
      ? `Lightroom 還有 ${describeAmount(left)}沒匯入`
      : `Lightroom 的${describeMarks(moving)}還沒補完`;
  if (state === 'folder') return { text, note: '讀不到照片的資料夾，硬碟可能沒有接上' };
  if (state === 'paused') return { text, note: '之前按了暫停' };
  return { text, note: '瀏覽器可能會再問一次能不能讀資料夾' };
}

/** Only what is known: everything may have been left out, or deleted here in the meantime. */
export function describeEnd(moving: Moving): { title: string; text: string; rows: Row[] } {
  const { photos, marks, albums, leftOut, notTurned } = moving;
  const all = describeMarks(moving);
  const again = moving.withoutAlbums ? '再從 Lightroom 匯入一次，就會補上相簿和方向。' : '';
  const left = describeLeftOut('沒有匯入', leftOut);
  const rows = left ? [left] : [];
  if (notTurned > 0) {
    const note = '下次匯入會再試一次';
    rows.push({ name: '方向沒有轉過來', note, value: describeAmount(notTurned) });
  }
  if (photos > 0) {
    const what = `${describeAmount(photos)}照片${albums > 0 ? `和 ${albums} 本相簿` : ''}`;
    const others = marks > 0 ? `原本就在圖庫的照片，也補上了還沒有的${all}。` : '';
    return {
      title: 'Lightroom 的照片匯入好了',
      text: `${what}都在圖庫裡了。${others}${again}`,
      rows,
    };
  }
  if (marks > 0) {
    const text = `${describeAmount(marks)}原本就在圖庫的照片，補上了還沒有的${all}。沒有匯入新的照片。${again}`;
    return { title: 'Lightroom 的照片補好了', text, rows };
  }
  return { title: '沒有匯入照片', text: '這次沒有照片從 Lightroom 匯入圖庫。', rows };
}
