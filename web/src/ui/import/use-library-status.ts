import type { LibraryStatus } from '../../import/label.ts';
import { useLibrary } from '../../library/library.ts';

export function useLibraryStatus(): LibraryStatus {
  const photos = useLibrary(({ list }) => list?.length ?? 0);
  const confirmed = useLibrary((state) => state.confirmed);
  const error = useLibrary((state) => state.error?.code ?? null);
  const waitingElsewhere = useLibrary((state) => state.waitingElsewhere);
  return { photos, confirmed, error, waitingElsewhere };
}
