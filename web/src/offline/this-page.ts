// Whether this page opens without a network. Small, because the library needs it
// from the start.
import { useStore } from '../store.ts';
import { Offline, type OfflineState } from './offline.ts';

/** There is one for the page. */
export const offline = new Offline();
export const useOffline = <S>(select: (state: OfflineState) => S): S =>
  useStore(offline.store, select);
