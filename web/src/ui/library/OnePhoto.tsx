import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { closePhoto } from '../../library/address.ts';
import { describeDay, describeTime } from '../../library/dates.ts';
import { library, useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import barStyles from '../TopBar.module.css';
import styles from './library.module.css';

/** One photo over the grid, which stays as it is. Only the thumbnail so far (#34). */
export function OnePhoto({ id }: { id: string }) {
  const list = useLibrary((state) => state.list);
  const isComplete = useLibrary((state) => state.missing.length === 0);
  const index = list?.indexOf(id) ?? -1;
  const photo = index >= 0 ? list?.at(index) : undefined;
  const isGone = !photo && isComplete && list !== null;
  const back = useRef<HTMLButtonElement>(null);

  useEffect(() => back.current?.focus(), []);
  // From an old address, or someone has deleted it elsewhere.
  useEffect(() => {
    if (isGone) closePhoto();
  }, [isGone]);
  useEffect(() => {
    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (key === 'Escape') closePhoto();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  const url = photo && library.thumbnailOf(photo);
  const title = photo && `${describeDay(photo.takenAt)} ${describeTime(photo.takenAt)}`;
  return (
    <section className={styles.one} aria-label="照片">
      <header className={barStyles.bar}>
        <button
          ref={back}
          type="button"
          className={barStyles.icon}
          aria-label="回到圖庫"
          title="回到圖庫"
          onClick={closePhoto}
        >
          <ArrowLeft {...ICON} />
        </button>
        <h1 className={styles.title}>{title}</h1>
      </header>
      <div className={styles.picture}>
        {url ? <img src={url} alt={title} /> : <p>{photo?.name}</p>}
      </div>
    </section>
  );
}
