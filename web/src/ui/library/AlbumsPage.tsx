import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { ListedPhoto } from '../../../../shared/library.ts';
import { describePeriod } from '../../albums/names.ts';
import { summarize, type Summary } from '../../albums/summary.ts';
import { useAlbums } from '../../albums/this-page.ts';
import { openAlbum, openAll } from '../../library/address.ts';
import { describeAmount } from '../../library/dates.ts';
import { library, useLibrary } from '../../library/library.ts';
import { Cover } from './Cover.tsx';
import { forgetPlace } from './PhotoGrid.tsx';
import styles from './albums.module.css';

export function describeSummary({ amount, isKnown, first, last }: Summary): string {
  if (!isKnown) return amount > 0 ? `目前 ${describeAmount(amount)}` : '清單還沒下載完';
  return amount > 0
    ? `${describeAmount(amount)}，${describePeriod(first, last)}`
    : describeAmount(amount);
}

const ALL = 'all';
/** For when someone comes back: how far down it was, and which one was opened. */
const last = { top: 0, opened: null as string | null };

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
    if (id !== ALL) return openAlbum(id);
    // They begin at the newest one again.
    forgetPlace();
    openAll();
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
      <ul className={styles.cards}>
        {cardOf(ALL, '全部照片', newest, describeAmount(photos))}
        {summaries.map((summary) =>
          cardOf(summary.id, summary.name, summary.cover, describeSummary(summary)),
        )}
      </ul>
      {photos === 0 && isListComplete && (
        <p className={styles.note}>圖庫裡沒有照片。按上面的「匯入」就能加入照片。</p>
      )}
      {areAlbumsKnown && summaries.length === 0 && (
        <p className={styles.note}>還沒有相簿。在「全部照片」選照片，按「相簿」就能放進新相簿。</p>
      )}
    </main>
  );
}
