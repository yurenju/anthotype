import { Flag, FlagOff, Star } from 'lucide-react';
import type { PhotoFields, Stars } from '../../../../shared/library.ts';
import { describeStars, type Marks, toggled } from '../../library/marking.ts';
import { ICON } from '../icon.ts';
import styles from './one-photo.module.css';

const STARS: readonly Stars[] = [1, 2, 3, 4, 5];

interface Props {
  /** Null while nobody knows them. */
  marks: PhotoFields | null;
  onMark: (marks: Marks) => void;
}

/** What someone says about the open photo. Pressing the same again takes it away. */
export function MarkBar({ marks, onMark }: Props) {
  const { flag = 0, stars = 0 } = marks ?? {};
  const press = (pressed: Marks) => {
    if (marks) onMark(toggled(marks, pressed));
  };
  return (
    <div className={styles.marks} role="group" aria-label="標記">
      <button
        type="button"
        aria-pressed={flag === -1}
        aria-disabled={!marks}
        onClick={() => press({ flag: -1 })}
      >
        <FlagOff {...ICON} />
        淘汰
        <kbd aria-hidden="true">X</kbd>
      </button>
      <button
        type="button"
        aria-pressed={flag === 1}
        aria-disabled={!marks}
        onClick={() => press({ flag: 1 })}
      >
        <Flag {...ICON} fill={flag === 1 ? 'currentColor' : 'none'} />
        保留
        <kbd aria-hidden="true">P</kbd>
      </button>
      <span className={styles.stars}>
        {STARS.map((number) => (
          <button
            key={number}
            type="button"
            aria-label={describeStars(number)}
            aria-pressed={stars === number}
            aria-disabled={!marks}
            data-filled={number <= stars || undefined}
            onClick={() => press({ stars: number })}
          >
            <Star {...ICON} fill={number <= stars ? 'currentColor' : 'none'} />
          </button>
        ))}
        <kbd aria-hidden="true">1 到 5</kbd>
      </span>
    </div>
  );
}
