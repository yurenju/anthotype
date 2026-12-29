// What the page and the Worker say to each other about photos. All routes need
// the login. How an import works:
//
// 1. `POST /api/files/check` with names, sizes and capture times: what to show
//    before anything has been read completely. Later once more with the hashes,
//    so that what the library has already leaves the device soon.
// 2. When a file is safe on the device and its hash is known:
//    `POST /api/files`. From now on, all devices see the photo as "not backed
//    up yet". The answer says which photo each file belongs to.
// 3. The original. Up to PART_SIZE in one piece: `PUT /api/files/:hash`.
//    Larger: `PUT /api/uploads/:id`, the missing parts with
//    `PUT /api/uploads/:id/parts/:number`, `POST /api/uploads/:id/complete`.
// 4. The thumbnail and the preview: any time after step 2, or never.
//
// Every request may be sent again when its answer got lost. Only the answer
// `stored` means that the original is safe and may leave the device.
//
// "Local time" is what the clock on the wall showed, in milliseconds since
// 1970 as if that place were in UTC: `Date.UTC(2026, 11, 24, 18, 30)` is half
// past six in the evening, wherever it was. Read it with `getUTC…`. Photos are
// sorted and grouped by it, because cameras often do not say their time zone.

import type { FileEdits, PhotoEdits } from './edits.ts';

/** Larger originals are uploaded in parts of this size; the last one may be smaller. */
export const PART_SIZE = 8 * 1024 * 1024;
/** More than any TIFF or RAW file can have. */
export const MAX_FILE_SIZE = 4 * 1024 ** 3;
export const MAX_FILES_PER_CHECK = 1000;
export const MAX_FILES_PER_REQUEST = 100;
/**
 * D1 takes 2 MB for one parameter and the free plan of Cloudflare gives a
 * request 10 ms, so this leaves room for more fields.
 */
export const MAX_PHOTOS_PER_UPDATE = 1000;
export const MAX_THUMBNAIL_SIZE = 512 * 1024;
export const MAX_PREVIEW_SIZE = 16 * 1024 * 1024;

// Files say strange things. A device sends null instead of what the Worker
// would refuse, because such a photo must be backed up all the same.
/** Milliseconds since 1970. Four digits for the year, which is what `monthOf` can sort. */
export const isTime = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= Date.UTC(1000, 0) &&
  (value as number) <= Date.UTC(9999, 0);
/** Width / height. */
export const isRatio = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0.001 && value <= 1000;

/** How many bytes a part must have, or 0 when there is no such part. Counts from 1. */
export const partSize = (fileSize: number, number: number): number =>
  Math.max(0, Math.min(PART_SIZE, fileSize - (number - 1) * PART_SIZE));
export const partCount = (fileSize: number): number => Math.ceil(fileSize / PART_SIZE);

export type FileKind = 'jpeg' | 'tiff' | 'raw' | 'other';

/** For the information panel. Everything is optional. */
export interface FileDetails {
  make?: string;
  model?: string;
  lens?: string;
  /** Seconds. */
  exposureTime?: number;
  /** The f-number. */
  aperture?: number;
  iso?: number;
  /** Millimetres. */
  focalLength?: number;
  /** Millimetres, compared with 35 mm film. */
  focalLength35?: number;
  /** Pixels, the way the photo is shown. */
  width?: number;
  height?: number;
}

// -- Before the import --

/**
 * A quick look needs all three to be equal, so a file without a capture time
 * is always `new`. The hash is sure.
 */
export type FileToCheck =
  | { name: string; size: number; capturedAt: number | null }
  /** With a name and a time, the answer also says which photo it would join. */
  | { hash: string; name?: string; capturedAt?: number | null };

/**
 * `waiting`: some device has announced it, but the original has not arrived.
 * That device may be gone, so treat it like `new` and import it.
 */
export type FileState = 'new' | 'waiting' | 'stored';

/** `POST /api/files/check` */
export interface CheckFiles {
  files: FileToCheck[];
}
/** In the same order. */
export interface CheckedFiles {
  files: FileState[];
  /**
   * For files with a hash: the photo that has this content, or that a file with
   * this name and time belongs to. Null when there is none, or when only the
   * import can tell.
   */
  photos: (string | null)[];
  /**
   * The photo in the trash that this file belongs to, in the same way. Such a
   * photo comes back only when the file says `giveBack`. A file that it does
   * not have yet is `new` and has null in `photos`.
   */
  trashed: (string | null)[];
  /**
   * The hashes among them that belonged to a photo that someone has deleted for
   * good, and to none since then. The library may also lack a file for another
   * reason, such as an older copy of the database. Then it is not in here.
   */
  erased: string[];
}

// -- Adding files --

export interface NewFile {
  /** SHA-256 of the content, 64 small hex digits. */
  hash: string;
  /**
   * The id if this becomes a new photo: a random UUID, a fresh one for every
   * file. Keep it with the file, and send the same one again.
   */
  photoId: string;
  /** Folders are cut off. */
  name: string;
  size: number;
  /** Milliseconds since 1970, `File.lastModified`. */
  modifiedAt: number;
  /** Minutes east of UTC on this device at that time. Without a capture time, it dates the photo. */
  modifiedOffset: number;
  kind: FileKind;
  /**
   * Whether this app can draw it. Before someone has tried, that is a guess by
   * the name. Announce the file again with `false` when it was wrong.
   */
  displayable: boolean;
  /** Local time, or null when the file does not say it. */
  capturedAt: number | null;
  /** Minutes east of UTC, or null when the file does not say it. */
  utcOffset: number | null;
  /** Width / height, the way the photo is shown, if already known. */
  ratio: number | null;
  details: FileDetails;
  /** Someone has chosen it, knowing that its photo is in the trash: take it out. */
  giveBack?: boolean;
  /**
   * The photo that this file belongs to, as far as the device knows. In the
   * trash, the file joins it there. If someone has deleted it for good, the
   * answer is `erased`. Otherwise it changes nothing.
   */
  belongsTo?: string;
  /**
   * The cloud has never accepted the file into `belongsTo`, nor another one that
   * was chosen together with it. If that photo was deleted for good, the file
   * becomes a new one, because this may be the only copy.
   */
  orNew?: boolean;
}

/** `POST /api/files` */
export interface AddFiles {
  /**
   * A random UUID. Without capture times, only files of one import are put
   * together. For that, announce files that are already in the library as well,
   * and announce them before others with the same name, or in the same request.
   */
  importId: string;
  files: NewFile[];
}

export interface AddedFile {
  hash: string;
  /**
   * Where the file belongs. Not the id that was sent, when the photo or this
   * very content was already there. Use this one from now on.
   */
  photoId: string;
  /** Whether the original is already safe. If not, upload it. */
  stored: boolean;
  /** What the photo already has. A thumbnail from a RAW may be replaced by one from a JPEG. */
  thumbnail: boolean;
  preview: boolean;
  /** The photo is in the trash and stays there. Its original is still wanted. */
  trashed?: true;
  /**
   * The photo that this device had announced the file for has been erased:
   * `belongsTo`, or the one that had got the id of the file. `photoId` says
   * which. Nothing was added: forget the file.
   */
  erased?: true;
}
/** In the same order. */
export interface AddedFiles {
  files: AddedFile[];
}

// -- Uploading originals --

/** `PUT /api/uploads/:id`, with a random UUID that the device keeps. */
export interface StartUpload {
  hash: string;
  /** Its photo, so that the answer can be PHOTO_ERASED. `PUT /api/files/:hash?photo=…` has it as well. */
  photo?: string;
}

/**
 * Also the answer of `complete` and of `PUT /api/files/:hash`. When `complete`
 * fails with UPLOAD_INCOMPLETE, some parts have to come again, perhaps all of
 * them: ask `PUT /api/uploads/:id` with the same id which ones are there.
 */
export type Upload =
  | { state: 'stored' }
  /** The numbers of the parts that have arrived, sorted. Send the others. */
  | { state: 'open'; parts: number[] };

// -- The list --

/** Only what the layout needs. `PhotoList` of the page reads it. */
export type PhotoRow = [
  id: string,
  takenAt: number,
  /** In thousandths. */
  ratio: number | null,
  color: number | null,
  thumbnail: string | null,
  /**
   * The sum of 1: some originals are not backed up yet, 2: this app cannot draw
   * it, 4: edited, 8: kept, 16: rejected, and 32 for each star. A page that is
   * older than a number here has to ignore it.
   */
  flags: number,
  /** Only without a thumbnail. */
  name?: string,
];
/** In a list of changes: this photo is gone. */
export type DeletedRow = [id: string];

export interface ListedPhoto {
  id: string;
  /** Local time. The newest photo comes first; `id` decides between equal times. */
  takenAt: number;
  /** Width / height. Null until it is known. */
  ratio: number | null;
  /** 0xRRGGBB. */
  color: number | null;
  /** For `thumbnailPath`. Null when there is none yet. */
  thumbnail: string | null;
  /** True only when all its originals are safe. */
  backedUp: boolean;
  displayable: boolean;
  /** Whether the thumbnail shows the edits. */
  edited: boolean;
  flag: Flag;
  stars: Stars;
  name: string | null;
}

export const isDeleted = (row: PhotoRow | DeletedRow): row is DeletedRow => row.length === 1;

/** `GET /api/photos?before=<next>`: the next batch, newest first. */
export interface PhotoBatch {
  /** The random id of the library. Keep the one of the first batch. */
  library: string;
  photos: PhotoRow[];
  /** Null after the last batch. */
  next: string | null;
}

/**
 * `GET /api/photos`: the start of the list. Get the other batches, one after
 * another, and then the changes since `change`, with `library`. Nothing is lost that way,
 * whatever happens in between.
 */
export interface FirstBatch extends PhotoBatch {
  change: number;
  /** The newest first, such as `[202612, 143]`. */
  months: [month: number, photos: number][];
}

/**
 * `GET /api/photos/changes?after=<change>&library=<library>`: what a photo looks
 * like now, for every photo that was added, changed or deleted since. Fails with
 * LIST_OUTDATED when someone has put back an older copy of the database: throw
 * the list away and start over.
 */
export interface Changes {
  library: string;
  photos: (PhotoRow | DeletedRow)[];
  /** Ask with this number next time. Save it together with the photos. */
  change: number;
  /** Ask again right away. */
  more: boolean;
  /**
   * What the clock of the cloud says, in milliseconds since 1970. That of the
   * device may be wrong. An older Worker does not send it.
   */
  now?: number;
}

// -- What someone says about photos --

/** 1: keep it, -1: rejected, which does not delete it, 0: nobody has said anything. */
export type Flag = 1 | 0 | -1;
/** How good it is. 0: nobody has said anything. */
export type Stars = 0 | 1 | 2 | 3 | 4 | 5;

export const isFlag = (value: unknown): value is Flag => value === 1 || value === 0 || value === -1;
export const isStars = (value: unknown): value is Stars =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 5;

/** What someone thinks of a photo. */
export interface PhotoMarks {
  flag: Flag;
  stars: Stars;
}
/** What a device may change. Each field on its own: the last one that arrives counts. */
export interface PhotoFields extends PhotoMarks {
  /** True: in the trash. The cloud notes when it heard so for the first time, see trash.ts. */
  trashed: boolean;
}
/** Only the fields that change, with what they are going to be. */
export type PhotoUpdate = { id: string } & Partial<PhotoFields>;

/**
 * `PATCH /api/photos`: up to MAX_PHOTOS_PER_UPDATE photos, each of them once.
 * All or none. Sending it again does no harm.
 */
export interface UpdatePhotos {
  photos: PhotoUpdate[];
}
export interface UpdatedPhotos {
  library: string;
  /** Whoever has the changes up to here has seen all of these. */
  change: number;
  /** The library does not have these, or not anymore. */
  unknown: string[];
}

// -- The trash --

/**
 * For the lists above, a photo in the trash is gone: they only have its id. It
 * is still there for everything else, such as an upload or its original.
 */
export interface TrashBatch {
  library: string;
  /**
   * With the bytes of all its originals, and when it is going to be deleted for
   * good, for the clock of the cloud. An older Worker does not send that.
   */
  photos: [row: PhotoRow, bytes: number, ends?: number][];
  /** Null after the last batch. */
  next: string | null;
}
/**
 * `GET /api/trash`, and `GET /api/trash?before=<next>` for more, the last
 * deleted first. Then the changes since `change`, as for the list.
 */
export interface FirstTrashBatch extends TrashBatch {
  change: number;
}
/**
 * `GET /api/trash/changes?after=<change>&library=<library>`: like `Changes`,
 * but here a photo that is not in the trash is only an id.
 */
export interface TrashChanges {
  library: string;
  photos: [row: PhotoRow | DeletedRow, bytes: number, ends?: number][];
  change: number;
  more: boolean;
  now?: number;
}

/**
 * `POST /api/trash/erase`: up to MAX_PHOTOS_PER_UPDATE photos that are going to
 * be deleted for good. From this answer on, none of them can come back. Nothing
 * else has happened yet: ask `POST /api/trash/erase/continue` until none is left.
 */
export interface ErasePhotos {
  photos: string[];
}
export interface ErasingPhotos {
  /** These are not in the trash, so nothing happens to them. */
  refused: string[];
}
/** Every request does a few. Each one may be the first, the last, or sent again. */
export interface ErasedPhotos {
  erased: number;
  /** How many photos still wait for it. */
  left: number;
}

// -- One photo --

export interface PhotoFile {
  hash: string;
  name: string;
  size: number;
  /** Milliseconds since 1970. */
  modifiedAt: number;
  kind: FileKind;
  displayable: boolean;
  /** Local time. */
  capturedAt: number | null;
  utcOffset: number | null;
  details: FileDetails;
  stored: boolean;
  /**
   * Its steps, or null when nobody has edited it. Missing in what an older
   * version has kept on a device, where `Photo.edits` is all that is known.
   */
  edits?: FileEdits | null;
  /**
   * How it looks without any edits, for `previewPath`. Null when nobody has made
   * that yet, or when it is `Photo.originalPreview` and an older version has not
   * said so. Missing like `edits`.
   */
  preview?: string | null;
}

/** `GET /api/photos/:id`. With edits, the ratio and the images are the edited ones. */
export interface Photo {
  id: string;
  /** Local time. */
  takenAt: number;
  /** False: it is when the file was modified. */
  takenByCamera: boolean;
  /** Minutes east of UTC. */
  utcOffset: number | null;
  ratio: number | null;
  thumbnail: string | null;
  /** Without any edits. Missing like `PhotoFile.edits`. */
  originalThumbnail?: string | null;
  /** For `previewPath`. */
  preview: string | null;
  /** Without any edits, from the import. Missing like `PhotoFile.edits`. */
  originalPreview?: string | null;
  flag: Flag;
  stars: Stars;
  files: PhotoFile[];
  /** Of the file that the library shows. Null when nobody has edited any. */
  edits: PhotoEdits | null;
}

// -- Images --

/** Safe to cache forever: another image has another address. */
export const thumbnailPath = (photoId: string, thumbnail: string): string =>
  `/api/photos/${photoId}/thumbnail/${thumbnail}`;
export const previewPath = (photoId: string, preview: string): string =>
  `/api/photos/${photoId}/preview/${preview}`;
/** For the image with this SHA-256, how a file looks without any edits. */
export const filePreviewPath = (file: string, image: string): string =>
  `/api/files/${file}/preview?hash=${image}`;
/** The original, as a download. Understands `Range`. */
export const originalPath = (hash: string): string => `/api/files/${hash}`;

/**
 * `PUT /api/photos/:id/thumbnail?hash=…&ratio=…&color=…`: WebP, long edge 400.
 * `ratio` is width / height, `color` a number, 0xRRGGBB.
 * `PUT /api/photos/:id/preview?hash=…&file=…`: WebP or JPEG, long edge 2560.
 * `hash` is the SHA-256 of the image itself, in hex, and `file` the hash of the
 * original that it shows. An older page does not send that.
 * `PUT /api/files/:hash/preview?hash=…`: the same for a file whose photo shows
 * another one. The first one stays, so use the name in the answer. How the photo looks after
 * its edits is sent in another way, see edits.ts.
 */
export interface StoredImage {
  /** The name for `thumbnailPath` or `previewPath`. */
  image: string;
}
