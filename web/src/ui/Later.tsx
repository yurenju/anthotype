import { CircleAlert } from 'lucide-react';
import { type ReactNode, useLayoutEffect } from 'react';
import { describeError } from '../errors.ts';
import { useStore } from '../store.ts';
import { ICON } from './icon.ts';
import { loadAgain, type Part } from './later-part.ts';
import styles from './Later.module.css';

interface Props<P extends object> {
  part: Part<P>;
  props: P;
  /** While it loads. */
  fallback?: ReactNode;
  /** Instead of the usual message over the page. */
  problem?: (retry: () => void) => ReactNode;
  /** Without it, the message stays. */
  onClose?: () => void;
  /** Before the page opens again, to keep what it would forget. */
  onReopen?: () => void;
}

export function Later<P extends object>(all: Props<P>) {
  const { part, props, fallback, problem, onClose, onReopen } = all;
  const { View, hasFailed } = useStore(part.store, (state) => state);
  // It may have failed before anyone wanted to see it.
  useLayoutEffect(() => void part.load(), [part]);
  if (View) return <View {...props} />;
  if (!hasFailed) return fallback;
  const retry = () => void loadAgain(part, onReopen);
  if (problem) return problem(retry);
  return (
    <>
      {fallback}
      <div className={styles.problem} role="alert">
        <CircleAlert {...ICON} />
        <p>{describeError('PROGRAM_NOT_LOADED')}</p>
        <div>
          <button type="button" onClick={retry}>
            再試一次
          </button>
          {onClose && (
            <button type="button" onClick={onClose}>
              關閉
            </button>
          )}
        </div>
      </div>
    </>
  );
}
