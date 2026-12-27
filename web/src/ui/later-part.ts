// Parts of the page that load when they are needed, without the drawing.
import type { ComponentType } from 'react';
import { reopenPage } from '../program.ts';
import { Store } from '../store.ts';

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

/** Someone has asked for it. When that does not help, the page opens again. */
export async function loadAgain<P extends object>(
  part: Part<P>,
  /** Before that, to keep what the page would forget. */
  onReopen: () => void = () => {},
  reopen = reopenPage,
): Promise<void> {
  await part.load();
  if (!part.store.get().hasFailed) return;
  onReopen();
  await reopen();
}
