import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ListedPhoto } from '../../../../shared/library.ts';
import { describePeriod } from '../../albums/names.ts';
import { named, summarize, type Summary } from '../../albums/summary.ts';
import { useAlbums } from '../../albums/this-page.ts';
import { openAlbum, openAll } from '../../library/address.ts';
import { describeAmount } from '../../library/dates.ts';
import { library, useLibrary } from '../../library/library.ts';
import { Cover } from './Cover.tsx';
import { FindAlbum } from './FindAlbum.tsx';
import { forgetPlace } from './PhotoGrid.tsx';
import styles from './albums.module.css';
import libraryStyles from './library.module.css';
import selectingStyles from './selecting.module.css';

export function describeSummary({ amount, isKnown, first, last }: Summary): string {
  if (!isKnown) return amount > 0 ? `目前 ${describeAmount(amount)}` : '清單還沒下載完';
  return amount > 0
    ? `${describeAmount(amount)}，${describePeriod(first, last)}`
    : describeAmount(amount);
}

const ALL = 'all';
/** For when someone comes back: how far down it was, what was looked for, and which one was opened. */
const last = { top: 0, text: '', opened: null as string | null };
/**
 * For a new album, which is one of the first and may not match what was looked
 * for, and for the next person after a logout.
 */
export const startAtTop = (): void => void Object.assign(last, { top: 0, text: '' });

interface Props {
  /** All that the library has, also those that have not arrived yet. */
  photos: number;
  /** By something that hides it completely, such as an import. */
  isCovered: boolean;
}

/** Where the page begins: all photos, and then every album. */
export function AlbumsPage({ photos, isCovered }: Props) {
  const list = useLibrary((state) => state.list);
  const isListComplete = useLibrary((state) => state.isComplete);
  const albums = useAlbums((state) => state.albums);
  const areAlbumsKnown = useAlbums((state) => state.isComplete);
  const isComplete = isListComplete && areAlbumsKnown;
  const summaries = useMemo(
    () => (list ? summarize(albums, list, isComplete) : []),
    [albums, list, isComplete],
  );
  const newest = useMemo(() => (list?.length ? list.at(0) : null), [list]);

  const [text, setText] = useState(last.text);
  // Without any album there is no field for it.
  const isSearching = summaries.length > 0 && text.trim() !== '';
  const found = named(summaries, text);
  const field = useRef<HTMLInputElement>(null);
  const search = (text: string) => {
    last.text = text;
    setText(text);
  };

  const scroller = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const main = scroller.current;
    if (!main) return;
    main.scrollTop = last.top;
    if (last.opened !== null) {
      main
        .querySelector<HTMLElement>(`[data-album="${last.opened}"]`)
        ?.focus({ preventScroll: true });
    }
    return () => {
      last.top = main.scrollTop;
    };
  }, []);

  // Everything else on the page waits for the covers that someone sees first.
  const look = useCallback(() => {
    const images = [...(scroller.current?.querySelectorAll('img') ?? [])];
    const isThere = images.every(
      (image) => image.complete || image.getBoundingClientRect().top > innerHeight,
    );
    if (isThere) library.firstScreenShown();
  }, []);
  useEffect(look, [look, summaries]);

  const open = (id: string) => {
    last.opened = id;
    // Each of them begins at the newest photo again.
    forgetPlace();
    if (id === ALL) openAll();
    else openAlbum(id);
  };
  const cardOf = (id: string, name: string, cover: ListedPhoto | null, text: ReactNode) => (
    <li key={id}>
      <button type="button" className={styles.card} data-album={id} onClick={() => open(id)}>
        <Cover photo={cover} onSettled={look} />
        <b>{name}</b>
        <small>{text}</small>
      </button>
    </li>
  );
  return (
    <main ref={scroller} className={styles.page} aria-label="相簿" inert={isCovered}>
      {summaries.length > 0 && <FindAlbum {...{ text, field }} onText={search} />}
      <p role="status" className={selectingStyles.unseen}>
        {isSearching && (found.length > 0 ? `找到 ${found.length} 本` : '沒有名稱符合的相簿')}
      </p>
      <ul className={styles.cards}>
        {!isSearching && cardOf(ALL, '全部照片', newest, describeAmount(photos))}
        {found.map((summary) =>
          cardOf(summary.id, summary.name, summary.cover, describeSummary(summary)),
        )}
      </ul>
      {isSearching && found.length === 0 && (
        <section className={`${libraryStyles.message} ${styles.nothing}`} aria-label="沒有相簿">
          <h2>沒有名稱符合的相簿</h2>
          <p>
            {areAlbumsKnown
              ? '換個字再找，或清除搜尋，看所有的相簿。'
              : '相簿還沒下載完，要找的可能之後才會出現。'}
          </p>
          <button
            type="button"
            className={libraryStyles.primary}
            onClick={() => {
              search('');
              field.current?.focus();
            }}
          >
            清除搜尋
          </button>
        </section>
      )}
      {photos === 0 && isListComplete && (
        <p className={styles.note}>圖庫裡沒有照片。按上面的「匯入」就能加入照片。</p>
      )}
      {areAlbumsKnown && summaries.length === 0 && (
        <p className={styles.note}>
          還沒有相簿。在「全部照片」選照片，按「相簿」就能放進新相簿，也可以先按上面的「新相簿」。
        </p>
      )}
    </main>
  );
}
