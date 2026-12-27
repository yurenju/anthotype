import { useEffect } from 'react';
import { editor, useEditor } from '../app.ts';
import { histogramPath } from '../histogram.ts';
import styles from './HistogramChart.module.css';

const COLORS = ['red', 'green', 'blue'] as const;

/** How bright the finished picture is, per color. */
export function HistogramChart() {
  const histogram = useEditor((state) => state.histogram);
  useEffect(() => editor.watchHistogram(), []);
  return (
    <svg
      className={styles.chart}
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      role="img"
      aria-label="色階分布圖"
    >
      {histogram &&
        COLORS.map((color, i) => (
          <path
            key={color}
            className={styles[color]}
            d={histogramPath(histogram.display[i as 0 | 1 | 2])}
          />
        ))}
    </svg>
  );
}
