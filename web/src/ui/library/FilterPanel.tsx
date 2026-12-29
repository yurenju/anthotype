import { Star } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import type { Stars } from '../../../../shared/library.ts';
import { describeLeastStars, FILTER_FLAGS, isFiltering, toggleFlag } from '../../library/filter.ts';
import { useLibrary } from '../../library/library.ts';
import { FLAG_NAMES } from '../../library/marking.ts';
import { shown, useShown } from '../../library/showing.ts';
import { Popup } from '../Popup.tsx';
import barStyles from '../TopBar.module.css';
import styles from './filter.module.css';

const STARS: readonly Stars[] = [0, 1, 2, 3, 4, 5];

interface Props {
  trigger: ReactNode;
  isActive: boolean;
}

/** Starts open, because it only loads when someone presses the button. */
export function FilterPanel({ trigger, isActive }: Props) {
  const [open, setOpen] = useState(true);
  return (
    <Popup
      trigger={trigger}
      className={barStyles.button}
      title="過濾"
      align="end"
      isActive={isActive}
      open={open}
      onOpenChange={setOpen}
    >
      <Choices />
    </Popup>
  );
}

function Choices() {
  const filter = useShown((state) => state.filter);
  const isComplete = useShown((state) => state.isComplete);
  const all = useLibrary((state) => state.list);
  const amounts = useMemo(() => all?.countFlags(), [all]);
  return (
    <>
      <div role="group" aria-labelledby="filter-flags">
        <h3 id="filter-flags" className={styles.name}>
          旗標（可以選好幾個）
        </h3>
        <div className={styles.choices}>
          {FILTER_FLAGS.map((flag) => (
            <button
              key={flag}
              type="button"
              aria-pressed={filter.flags.includes(flag)}
              onClick={() => shown.setFilter(toggleFlag(filter, flag))}
            >
              {FLAG_NAMES[flag]}
              <small>{(amounts?.[flag] ?? 0).toLocaleString('en-US')} 張</small>
            </button>
          ))}
        </div>
      </div>
      {!isComplete && <p className={styles.note}>清單還沒下載完，這是目前的張數。</p>}
      <div role="group" aria-labelledby="filter-stars">
        <h3 id="filter-stars" className={styles.name}>
          星等
        </h3>
        <div className={styles.choices}>
          {STARS.map((stars) => (
            <button
              key={stars}
              type="button"
              aria-label={describeLeastStars(stars)}
              aria-pressed={filter.stars === stars}
              onClick={() => shown.setFilter({ ...filter, stars })}
            >
              {stars === 0 ? (
                '不限'
              ) : (
                <span>
                  {stars}
                  <Star size={14} strokeWidth={1.8} fill="currentColor" aria-hidden="true" />
                  {stars < 5 && '+'}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        className={styles.clear}
        // Keeps the focus.
        aria-disabled={!isFiltering(filter)}
        onClick={shown.clearFilter}
      >
        清除過濾
      </button>
    </>
  );
}
