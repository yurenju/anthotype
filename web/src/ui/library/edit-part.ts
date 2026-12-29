// The way from the library to editing. The program for it is several MB with the
// engine and the decoder, so nothing of it loads before someone asks.
import { AppError } from '../../../../shared/errors.ts';
import { failed, type Result } from '../../../../shared/result.ts';
import type { DevicePhotos } from '../../device/photos.ts';
import { address, closeNext } from '../../library/address.ts';
import type { Developer } from '../../library/develop.ts';
import type { EditSession } from '../../library/edit-session.ts';
import { editing } from '../../library/edit-status.ts';
import { reopenPage } from '../../program.ts';
import { laterPart, loadAgain } from '../later-part.ts';

let session: EditSession | null = null;
let developer: Developer | null = null;
let device: DevicePhotos | null = null;

export const EditPart = laterPart(async () => {
  const loaded = await import('./EditPhoto.tsx');
  ({ session, developer, device } = loaded);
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

// -- To look at a file that nobody has looked at yet, which needs the same program --

/** Whether the last time ended because the program did not load. */
let isMissing = false;

export async function developFile(
  ...asked: Required<Parameters<Developer['tryDevelop']>>
): Promise<Result<Blob>> {
  const mayDownload = asked[4];
  if (!mayDownload && !developer) {
    // The program is large as well.
    const error = { code: 'DEVICE_FILE_MISSING', stage: 'view', message: 'no editor' } as const;
    return failed(new AppError(error));
  }
  if (isMissing) await loadAgain(EditPart);
  else await EditPart.load();
  isMissing = !developer;
  if (developer) return developer.tryDevelop(...asked);
  const error = { code: 'PROGRAM_NOT_LOADED', stage: 'view', message: 'no editor' } as const;
  return failed(new AppError(error));
}

/** Until the library has heard of all pictures that the editor has made so far. */
export const whenDrawn = async (): Promise<void> => device?.whenDrawn();
