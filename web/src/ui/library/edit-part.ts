// The way from the library to editing. The program for it is several MB with the
// engine and the decoder, so nothing of it loads before someone asks.
import { address, closeNext } from '../../library/address.ts';
import type { EditSession } from '../../library/edit-session.ts';
import { editing } from '../../library/edit-status.ts';
import { reopenPage } from '../../program.ts';
import { laterPart, loadAgain } from '../later-part.ts';

let session: EditSession | null = null;

export const EditPart = laterPart(async () => {
  const loaded = await import('./EditPhoto.tsx');
  ({ session } = loaded);
  return loaded.EditPhoto;
});

const isWaiting = (photo: string): boolean => {
  const status = editing.get();
  return address.get().photo === photo && status.photo === photo && status.step === 'preparing';
};

/** The original comes from this device or from the cloud. */
export async function startEditing(photo: string): Promise<void> {
  if (!session) {
    if (isWaiting(photo)) return;
    editing.set({ photo, step: 'preparing', error: null });
    await EditPart.load();
    if (!isWaiting(photo)) {
      // Someone has gone on, and may have asked for another photo.
      if (editing.get().photo === photo) editing.set({ step: 'idle' });
      return;
    }
    if (!session) {
      editing.set({ step: 'idle', error: 'PROGRAM_NOT_LOADED' });
      if (address.get().panel === 'edit') closeNext();
      return;
    }
  }
  await session.start(photo);
}

export async function retryEditing(photo: string): Promise<void> {
  const wasMissing = editing.get().error === 'PROGRAM_NOT_LOADED';
  // Some browsers do not try that again without a new page.
  if (wasMissing && !session) await loadAgain(EditPart);
  await startEditing(photo);
  if (wasMissing && editing.get().error === 'PROGRAM_NOT_LOADED') await reopenPage();
}

/** Only while the photo is edited, so everything is loaded. */
export const switchFile = (hash: string): void => void session?.switchTo(hash);

export function cancelEditing(): void {
  if (session) return session.cancel();
  editing.set({ step: 'idle' });
  if (address.get().panel === 'edit') closeNext();
}
