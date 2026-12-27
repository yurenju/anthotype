// What stands below a photo while its preview is not there.
import { ERROR_TEXTS } from '../errors.ts';
import type { Opened } from './preview-loader.ts';

export interface PreviewStatus {
  isLoading: boolean;
  text: string;
}

/** Why there is only the thumbnail, or nothing at all. Null when nothing is missing. */
export function describePreview(
  photo: { displayable: boolean; thumbnail: string | null } | null,
  opened: Pick<Opened, 'state' | 'image' | 'error'> | undefined,
  isLocal: boolean,
): PreviewStatus | null {
  if (photo?.displayable === false || opened?.image) return null;
  if (!opened || opened.state === 'loading' || opened.state === 'gone') {
    return { isLoading: true, text: '載入中…' };
  }
  const reason = opened.error
    ? ERROR_TEXTS[opened.error.code].title
    : isLocal
      ? '預覽圖還沒做好'
      : '預覽圖還沒上傳';
  return { isLoading: false, text: `${photo?.thumbnail ? '現在看到的是縮圖。' : ''}${reason}` };
}
