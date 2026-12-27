import { useRef } from 'react';
import type { Adjustment } from '../adjustments.ts';
import { useAdjustment } from './use-adjustment.ts';
import styles from './Slider.module.css';

/** One adjustment in the desktop panel. */
export function Slider({ adjustment }: { adjustment: Adjustment }) {
  const track = useRef<HTMLSpanElement>(null);
  const { label, min, max, gradient } = adjustment;
  const slider = useAdjustment(adjustment, () => (max - min) / (track.current?.clientWidth ?? 200));
  const position = (value: number) => Math.min(Math.max((value - min) / (max - min), 0), 1) * 100;
  const [value, initial] = [position(slider.value), position(slider.initial)];
  return (
    <div className={`${styles.slider} ${slider.isChanged ? styles.changed : ''}`} {...slider.props}>
      <span>{label}</span>
      <span ref={track} className={`${styles.track} ${gradient ? styles[gradient] : ''}`}>
        {!gradient && (
          <span
            className={styles.fill}
            style={{
              left: `${Math.min(value, initial)}%`,
              width: `${Math.abs(value - initial)}%`,
            }}
          />
        )}
        <span className={styles.thumb} style={{ left: `${value}%` }} />
      </span>
      <output className={styles.value}>{slider.text}</output>
    </div>
  );
}
