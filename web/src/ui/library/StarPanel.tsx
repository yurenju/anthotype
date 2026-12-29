import { Star } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { Stars } from '../../../../shared/library.ts';
import { describeStars } from '../../library/marking.ts';
import { pressMark } from '../../library/selecting.ts';
import { Popup } from '../Popup.tsx';
import barStyles from '../TopBar.module.css';
import styles from './filter.module.css';

const STARS: readonly Stars[] = [1, 2, 3, 4, 5];

interface Props {
  trigger: ReactNode;
  /** Undefined when the selected photos have different ones. */
  stars: Stars | undefined;
}

/** Starts open, because it only loads when someone presses the button. */
export function StarPanel({ trigger, stars }: Props) {
  const [open, setOpen] = useState(true);
  return (
    <Popup
      trigger={trigger}
      className={barStyles.button}
      title="星等"
      side="top"
      align="center"
      open={open}
      onOpenChange={setOpen}
    >
      <div className={styles.choices}>
        {STARS.map((number) => (
          <button
            key={number}
            type="button"
            aria-label={describeStars(number)}
            aria-pressed={stars === number}
            onClick={() => pressMark({ stars: number })}
          >
            <span>
              {number}
              <Star size={14} strokeWidth={1.8} fill="currentColor" aria-hidden="true" />
            </span>
          </button>
        ))}
      </div>
      <button
        type="button"
        className={styles.clear}
        disabled={stars === 0}
        onClick={() => pressMark({ stars: 0 })}
      >
        取消星等
      </button>
    </Popup>
  );
}
