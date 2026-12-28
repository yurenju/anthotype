// Whether this device has the list of the library since the last login. A
// logout removes both. index.html and all tabs look at it.
export const LIST_KEPT = 'library';

export const isListKept = (): boolean => {
  try {
    return Boolean(localStorage.getItem(LIST_KEPT));
  } catch {
    // Storage may be forbidden, and then there is no list either.
    return false;
  }
};
export const setListKept = (isKept: boolean): void =>
  isKept ? localStorage.setItem(LIST_KEPT, '1') : localStorage.removeItem(LIST_KEPT);
