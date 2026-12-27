import { useSyncExternalStore } from 'react';

const wide = matchMedia('(min-width: 900px)');
const onWide = (listener: () => void) => {
  wide.addEventListener('change', listener);
  return () => wide.removeEventListener('change', listener);
};

/** Which of the two layouts fits. */
export const useIsDesktop = (): boolean => useSyncExternalStore(onWide, () => wide.matches);
