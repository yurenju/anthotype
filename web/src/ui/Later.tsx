import { CircleAlert } from 'lucide-react';
import { type ComponentType, type ReactNode, useLayoutEffect } from 'react';
import { describeError } from '../errors.ts';
import { reopenPage } from '../program.ts';
import { Store, useStore } from '../store.ts';
import { ICON } from './icon.ts';
import styles from './Later.module.css';

/** A component whose code comes when it is needed, or a little earlier. */
export interface Part<P extends object> {
  store: Store<{ View: ComponentType<P> | null; hasFailed: boolean }>;
  /** Never rejects. After a failure, the next call tries again. */
  load: () => Promise<void>;
}

/**
 * Instead of `lazy` from React. That one keeps a failure forever and throws it
 * into the page, but after a deployment or without a network the rest of the
 * page still works.
 */
export function laterPart<P extends object>(load: () => Promise<ComponentType<P>>): Part<P> {
  const store: Part<P>['store'] = new Store<{ View: ComponentType<P> | null; hasFailed: boolean }>({
    View: null,
    hasFailed: false,
  });
  let loading: Promise<void> | null = null;
  const start = async () => {
    store.set({ hasFailed: false });
    try {
      store.set({ View: await load() });
    } catch (thrown) {
      console.warn(thrown);
      store.set({ hasFailed: true });
    }
    loading = null;
  };
  return { store, load: () => (store.get().View ? Promise.resolve() : (loading ??= start())) };
}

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
  const retry = async () => {
    await part.load();
    if (!part.store.get().hasFailed) return;
    onReopen?.();
    await reopenPage();
  };
  if (problem) return problem(() => void retry());
  return (
    <>
      {fallback}
      <div className={styles.problem} role="alert">
        <CircleAlert {...ICON} />
        <p>{describeError('PROGRAM_NOT_LOADED')}</p>
        <div>
          <button type="button" onClick={() => void retry()}>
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
