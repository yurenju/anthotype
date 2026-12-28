import { memo } from 'react';
import type { Adjustment } from '../adjustments.ts';
import { useAdjustment } from './use-adjustment.ts';
import styles from './Ruler.module.css';

/** How far a finger moves for one step. Below 4, single steps are hard to hit. */
const PIXELS_PER_STEP = 4.2;
const STEPS_PER_TICK = 5;
const TICKS_PER_MAJOR = 4;

/**
 * One adjustment on a phone: a scale to push under a fixed needle. `isAlone` when
 * no row above says what it is for.
 */
export function Ruler({ adjustment, isAlone }: { adjustment: Adjustment; isAlone?: boolean }) {
  const { min, max, step } = adjustment;
  const name = isAlone ? adjustment.label : adjustment.of;
  const pixels = (value: number) => (value / step) * PIXELS_PER_STEP;
  const ruler = useAdjustment(adjustment, () => -step / PIXELS_PER_STEP);
  const shown = Math.min(Math.max(ruler.value, min), max);
  const initial = Math.min(Math.max(ruler.initial, min), max);
  return (
    <div className={styles.ruler} {...ruler.props}>
      <output className={styles.value}>
        {name && `${name} `}
        {ruler.text}
      </output>
      <svg className={styles.scale} aria-hidden="true">
        <g transform={`translate(${-pixels(shown)})`}>
          <Ticks adjustment={adjustment} />
          <circle className={styles.initial} cx={pixels(initial)} cy="37" r="2.5" />
        </g>
        <path className={styles.needle} d="M0 2V30" />
      </svg>
    </div>
  );
}

/** Does not change while dragging, only its parent moves. */
const Ticks = memo(function Ticks({ adjustment: { min, max, step } }: { adjustment: Adjustment }) {
  const distance = step * STEPS_PER_TICK;
  const first = Math.ceil(min / distance - 1e-6);
  const last = Math.floor(max / distance + 1e-6);
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return ticks.map((tick) => {
    const isMajor = tick % TICKS_PER_MAJOR === 0;
    const x = tick * STEPS_PER_TICK * PIXELS_PER_STEP;
    return (
      <path
        key={tick}
        className={isMajor ? styles.major : undefined}
        d={`M${x} ${isMajor ? 8 : 14}V30`}
      />
    );
  });
});
