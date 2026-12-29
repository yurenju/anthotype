import { describeAmount } from '../../library/dates.ts';
import { describeFilter, isFiltering } from '../../library/filter.ts';
import { useShown } from '../../library/showing.ts';
import styles from './filter.module.css';

/** Below the top bar while there is a filter: what it shows, and how to see everything again. */
export function FilterBar({ onClear }: { onClear: () => void }) {
  const filter = useShown((state) => state.filter);
  const photos = useShown(({ list }) => list?.length ?? 0);
  const isComplete = useShown((state) => state.isComplete);
  const isActive = isFiltering(filter);
  return (
    <div className={styles.bar} data-active={isActive || undefined}>
      {/* Always there, or screen readers would not say what appears in it. */}
      <p role="status">
        {isActive && (
          <>
            <b>{describeFilter(filter)}</b>{' '}
            <span>
              {isComplete
                ? describeAmount(photos)
                : `目前 ${describeAmount(photos)}，清單還沒下載完`}
            </span>
          </>
        )}
      </p>
      {isActive && (
        <button type="button" aria-label="清除過濾" onClick={onClear}>
          清除
        </button>
      )}
    </div>
  );
}
