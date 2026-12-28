// What a device knows about the steps in the cloud. It is stored with the photo.
import type { Author } from '../author.ts';

interface Write {
  /** The random id of this write. Null when nobody has written yet. */
  write: string | null;
  /** The ids of all steps. */
  ids: string[];
  current: number;
  /** The `editedAt` of the photo on this device that it stands for. */
  editedAt: number;
}

export interface SyncState extends Write {
  /** 0 when nobody has written yet. */
  revision: number;
  /** The id of the library that has said so. Null when none has. */
  library: string | null;
  /** On its way. Its answer may have got lost, so it may be in the cloud already. */
  sending: Write | null;
  /** The id of the step that the library shows, as far as this device knows. */
  pictured?: string | null;
  /** Another device has edited it at the same time. Until someone has been told. */
  apart: Author | null;
}

/** With every field, for `hasOnly`. */
export const EXAMPLE_SYNC: SyncState = {
  ...{ write: '', ids: [], current: 0, editedAt: 0, revision: 0, library: '' },
  pictured: '',
  sending: { write: '', ids: [], current: 0, editedAt: 0 },
  apart: { device: '', kind: 'phone' },
};
export const NOTHING_KNOWN: SyncState = {
  ...{ write: null, ids: [], current: 0, editedAt: 0, revision: 0, library: null },
  ...{ sending: null, apart: null },
};

/** Whether the cloud has said that it has all steps, or there are none. */
export const isSynced = (photo: { editedAt: number; sync?: SyncState }): boolean =>
  photo.sync?.editedAt === photo.editedAt;
