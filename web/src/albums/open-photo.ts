// What someone does with the albums of the photo that is open. Each of these
// closes the panel, as with a selection.
import { address, closeNext } from '../library/address.ts';

interface Surroundings {
  put: (album: string, photos: readonly string[]) => void;
  takeOut: (album: string, photos: readonly string[]) => void;
  setCover: (album: string, photo: string) => void;
  /** Shows the photo after it, or closes it when it was the only one. */
  leaveOpenPhoto: () => void;
}

export function closeAlbumPanel(): void {
  if (address.get().panel === 'albums') closeNext();
}

export function ofOpenPhoto({ put, takeOut, setCover, leaveOpenPhoto }: Surroundings) {
  const withOpen = (work: (photo: string) => void, before = () => {}): void => {
    const { photo } = address.get();
    if (!photo) return;
    before();
    closeAlbumPanel();
    work(photo);
  };
  return {
    put: (album: string): void => withOpen((photo) => put(album, [photo])),
    /** It only leaves the screen when that is the album in which someone looks at it. */
    takeOut: (album: string): void =>
      withOpen(
        (photo) => takeOut(album, [photo]),
        // First, because then it is not in the list anymore.
        address.get().album === album ? leaveOpenPhoto : undefined,
      ),
    setCover: (album: string): void => withOpen((photo) => setCover(album, photo)),
  };
}
