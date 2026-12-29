// Into the trash and out of it, for the photo that is open. For many photos at
// once, see selecting.ts.
import { address, closePhoto, switchPhoto } from './address.ts';
import { marking } from './marks.ts';
import { shown } from './showing.ts';

/** Shows the photo that comes after it, or closes it when it was the only one. */
export function leaveOpenPhoto(): void {
  const { photo } = address.get();
  const next = photo && shown.state.list?.neighborOf(photo);
  if (next) switchPhoto(next);
  else closePhoto();
}

export function moveOpenPhoto(trashed: boolean): void {
  const { photo } = address.get();
  if (!photo) return;
  // First, because then it is not in the list anymore.
  leaveOpenPhoto();
  marking.mark([photo], { trashed });
}
