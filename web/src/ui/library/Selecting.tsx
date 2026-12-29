import { Flag, FlagOff, Images, Star, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { describeAmount } from '../../library/dates.ts';
import { moveSelected, pressMark, selection, useSelection } from '../../library/selecting.ts';
import { useShown } from '../../library/showing.ts';
import { ICON } from '../icon.ts';
import { laterPart } from '../later-part.ts';
import { Later } from '../Later.tsx';
import barStyles from '../TopBar.module.css';
import styles from './selecting.module.css';

/** `Library` loads it early, because without a network it would be too late. */
export const StarPanel = laterPart(async () => (await import('./StarPanel.tsx')).StarPanel);

export const AlbumPanel = laterPart(async () => (await import('./AlbumPanel.tsx')).AlbumPanel);

const describe = (amount: number) => (amount > 0 ? `選了 ${describeAmount(amount)}` : '選擇照片');

/** Null when all photos are there, and "all" really means all of them. */
function useMissingNote(): string | null {
  const isComplete = useShown((state) => state.isComplete);
  const photos = useShown(({ list }) => list?.length ?? 0);
  return isComplete ? null : `清單還沒下載完，目前 ${describeAmount(photos)}`;
}

/** Instead of the usual bar, while someone selects photos. */
export function SelectionBar() {
  const amount = useSelection((state) => state.amount);
  const isAll = useShown(({ list }) => list?.length === amount);
  const note = useMissingNote();
  return (
    <header className={barStyles.bar}>
      <button
        type="button"
        className={barStyles.icon}
        aria-label="取消選取"
        title="取消選取"
        onClick={selection.stop}
      >
        <X {...ICON} />
      </button>
      <h1 className={styles.title}>
        {describe(amount)}
        {note && <small>{note}</small>}
      </h1>
      <button type="button" className={styles.all} onClick={selection.pickAll}>
        {isAll ? '全部不選' : '全選'}
      </button>
    </header>
  );
}

/** For screen readers. Always there, or they would not say what appears in it. */
export function SelectionStatus() {
  const text = useSelection(({ mask, amount }) => mask && describe(amount));
  const note = useMissingNote();
  return (
    <div role="status" className={styles.unseen}>
      {text && [text, note].filter(Boolean).join('，')}
    </div>
  );
}

const STARS = (
  <>
    <Star {...ICON} />
    星等
  </>
);

const ALBUMS = (
  <>
    <Images {...ICON} />
    相簿
  </>
);

/** What can be said about all of them. After that, nothing is selected anymore. */
export function SelectionFoot() {
  const mask = useSelection((state) => state.mask);
  const isNothing = useSelection((state) => state.amount === 0);
  const list = useShown((state) => state.list);
  // They may change without the selection.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const { flag, stars } = useMemo(() => selection.commonMarks, [mask, list]);
  const [wantsStars, setWantsStars] = useState(false);
  // Or it would open again with the next photo.
  if (wantsStars && isNothing) setWantsStars(false);
  const [wantsAlbums, setWantsAlbums] = useState(false);
  if (wantsAlbums && isNothing) setWantsAlbums(false);
  const albumButton = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      disabled={isNothing}
      onClick={() => setWantsAlbums(true)}
    >
      {ALBUMS}
    </button>
  );
  const starButton = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      disabled={isNothing}
      onClick={() => setWantsStars(true)}
    >
      {STARS}
    </button>
  );
  return (
    <footer className={styles.foot} role="group" aria-label="選到的照片">
      <button
        type="button"
        className={barStyles.button}
        aria-pressed={flag === -1}
        disabled={isNothing}
        onClick={() => pressMark({ flag: -1 })}
      >
        <FlagOff {...ICON} />
        淘汰
      </button>
      <button
        type="button"
        className={barStyles.button}
        aria-pressed={flag === 1}
        disabled={isNothing}
        onClick={() => pressMark({ flag: 1 })}
      >
        <Flag {...ICON} fill={flag === 1 ? 'currentColor' : 'none'} />
        保留
      </button>
      {wantsStars ? (
        <Later
          part={StarPanel}
          props={{ trigger: STARS, stars }}
          fallback={starButton}
          onClose={() => setWantsStars(false)}
        />
      ) : (
        starButton
      )}
      {wantsAlbums ? (
        <Later
          part={AlbumPanel}
          props={{ trigger: ALBUMS }}
          fallback={albumButton}
          onClose={() => setWantsAlbums(false)}
        />
      ) : (
        albumButton
      )}
      <button
        type="button"
        className={barStyles.button}
        disabled={isNothing}
        onClick={() => moveSelected(true)}
      >
        <Trash2 {...ICON} />
        刪除
      </button>
    </footer>
  );
}
