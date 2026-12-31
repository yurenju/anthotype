// How the steps of a photo get to the cloud and to other devices. All routes
// need the login. Every file of a photo has steps of its own, and the routes
// name it by its hash: the numbers in the steps of a RAW mean something else
// for an image, and two RAWs do not look alike either.
//
// 1. A device writes every step for itself first.
// 2. `PUT /api/files/:hash/edits` sends what is new. It says which write the
//    device has seen last. If there was another one since then, nothing
//    changes, and the answer is EDITS_CONFLICT.
// 3. Then the device asks `GET /api/files/:hash/edits`, puts both together with
//    `mergeEdits`, and sends the result. The Worker never merges.
//
// A step never changes, so its content is only sent once. Everything else about
// the steps is their order. When they are too large for one request, they go
// ahead with `POST /api/files/:hash/edits/steps`, where nobody sees them yet.
//
// Then the device sends how the photo looks now, so that the library can show it:
//
// 1. `PUT /api/files/:hash/edits/preview?hash=…`: nobody sees it yet.
// 2. `PUT /api/files/:hash/edits/thumbnail?hash=…&ratio=…&color=…&step=…&preview=…`
//    shows both at once. `step` is the id of the step that they show, and
//    `preview` the name that the first answer said.
// 3. For a step that looks like the original, only
//    `DELETE /api/files/:hash/edits/pictures?step=…`.
//
// When `step` is not the current one anymore, the answer is EDITS_CONFLICT, so
// a picture that comes late never replaces a newer one. Until a new one comes,
// the library shows the last one.
//
// When several files of a photo look edited, the library shows the one that was
// edited last, by `editedAt`. What an import has done by itself only counts while
// nobody has done anything with any file of the photo: someone who undoes their
// edits of one file must not get another one instead. See `isByImport`.
//
// The Worker does not know what is in a step. A newer version of the page may
// put more into it, and gets that back as it was.

/** The step that opens the photo. The same on all devices, so that their steps fit together. */
export const FIRST_STEP = 'open';
/** Of a step, as the Worker accepts it. */
export const isStepId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,64}$/.test(value);

/** Bytes of steps in one request. Another half is left for the list of ids. */
export const MAX_STEPS_SIZE = 512 * 1024;
export const MAX_STEPS = 10_000;

/**
 * The steps that an import adds by itself say that they were made then. So
 * whatever someone does, on any device, is later and stays.
 */
export const IMPORT_EDITED_AT = Date.UTC(2000, 0, 1);
/** `editedAt` of what someone has done is never before this. */
export const FIRST_EDITED_AT = Date.UTC(2001, 0, 1);
export const isByImport = ({ editedAt }: { editedAt: number }): boolean =>
  editedAt < FIRST_EDITED_AT;

export const editsPath = (hash: string): string => `/api/files/${hash}/edits`;

/**
 * What `GET /api/photos/:id` says about the steps of one file: the one that the
 * library shows, or else the one that was edited last.
 */
export interface PhotoEdits {
  /** Its hash. */
  file: string;
  /** Goes up with every write. */
  revision: number;
  /** The position of the step that is shown. 0 is the opened photo. */
  current: number;
  /** Whether the thumbnail and the preview are the edited ones. */
  isShown: boolean;
}
/** The same for each file. */
export interface FileEdits {
  revision: number;
  current: number;
  /** Milliseconds since 1970. */
  editedAt: number;
  /** Null when it looks like the original, or its pictures have not arrived. */
  look: StoredLook | null;
}
/** How a file looks after its edits, for `thumbnailPath` and `previewPath`. */
export interface StoredLook {
  thumbnail: string;
  preview: string;
  /** Width / height. */
  ratio: number;
  /** 0xRRGGBB. */
  color: number;
}

/** `POST /api/files/:hash/edits/steps` */
export interface SendSteps {
  steps: { id: string }[];
}

/** `PUT /api/files/:hash/edits` */
export interface SendEdits extends SendSteps {
  /** A random UUID. When it is sent again, nothing happens twice. */
  write: string;
  /** The `write` that this device has seen last. Null when there was none. */
  after: string | null;
  /** How many steps at the start stay as they are. */
  keep: number;
  /** All steps after them, in their order. Of those that the cloud has, only the id is needed. */
  ids: string[];
  current: number;
  /** Milliseconds since 1970. */
  editedAt: number;
}
export interface StoredEdits {
  revision: number;
  /** Another one when someone has put back an older copy of the database. */
  library: string;
  /** As in `EditsBatch`. Another device may have sent a picture in the meantime. */
  pictured: string | null;
}

/**
 * `GET /api/files/:hash/edits?from=<position>&known=<write>,<write>`. There are no
 * steps in the answer when its `write` is one of those that the device knows.
 */
export interface EditsBatch {
  library: string;
  /** 0 when nobody has edited it yet. */
  revision: number;
  write: string | null;
  current: number;
  editedAt: number;
  /** The id of the step that the library shows. Null before there was a picture. */
  pictured: string | null;
  steps: unknown[];
  /** Ask again from the next position. If `write` is another one then, start over. */
  more: boolean;
}

/** What one device has made of a photo. */
export interface Version<S extends { id: string }> {
  steps: readonly S[];
  current: number;
  editedAt: number;
}

/** Any order will do, as long as all devices agree on it. */
function isLater<S extends { id: string }>(one: Version<S>, other: Version<S>): boolean {
  if (one.editedAt !== other.editedAt) return one.editedAt > other.editedAt;
  const describe = ({ steps, current }: Version<S>) => `${steps.at(-1)?.id} ${current}`;
  return describe(one) > describe(other);
}

/** How many steps at the start are the same. */
export function countShared(one: readonly string[], other: readonly string[]): number {
  const end = one.findIndex((id, i) => id !== other[i]);
  return end < 0 ? one.length : end;
}

/**
 * Two devices have edited the same photo. First what they share, then the steps
 * of the one that was edited earlier, then those of the later one, whose
 * picture stays. Every step holds all parameters, so each one still looks like
 * it did. To merge the result again changes nothing.
 */
export function mergeEdits<S extends { id: string }>(
  one: Version<S>,
  other: Version<S>,
): Version<S> {
  const [earlier, later] = isLater(one, other) ? [other, one] : [one, other];
  const idsOf = ({ steps }: Version<S>) => steps.map(({ id }) => id);
  const shared = countShared(idsOf(earlier), idsOf(later));
  const known = new Set(idsOf(later));
  const added = earlier.steps.slice(shared).filter(({ id }) => !known.has(id));
  const steps = [...later.steps.slice(0, shared), ...added, ...later.steps.slice(shared)];
  const { current, editedAt } = later;
  return { steps, current: current < shared ? current : current + added.length, editedAt };
}
