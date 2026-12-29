import { useSyncExternalStore } from 'react';
import { whyNotErase } from './erase-question.ts';
import { useLibrary } from './library.ts';

function subscribe(listener: () => void): () => void {
  addEventListener('online', listener);
  addEventListener('offline', listener);
  return () => {
    removeEventListener('online', listener);
    removeEventListener('offline', listener);
  };
}

/** Why nothing can be deleted for good now, or null. */
export function useEraseObstacle(): string | null {
  const isOnline = useSyncExternalStore(subscribe, () => navigator.onLine);
  const problem = useLibrary(({ error }) => error?.code);
  return whyNotErase(isOnline, problem);
}
