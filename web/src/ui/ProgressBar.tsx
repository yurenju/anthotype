import styles from './ProgressBar.module.css';

export function ProgressBar({ name, done, all }: { name: string; done: number; all: number }) {
  const percent = all > 0 ? Math.min(100, (done / all) * 100) : 0;
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <div style={{ width: `${percent}%` }} />
    </div>
  );
}
