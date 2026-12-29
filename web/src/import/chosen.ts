// The files that someone has chosen, as photos.
import { type FileKind, isRatio } from '../../../shared/library.ts';
import { findPhoto, nameOf, type PhotoOfShot, shotOf } from '../../../shared/photos.ts';
import type { Metadata } from './exif.ts';
import { sortFile } from './format.ts';

export interface ChosenFile {
  file: File;
  name: string;
  folder: string;
  kind: FileKind;
  displayable: boolean;
  /** `JPG`, `RAW`, … */
  label: string;
  /** Null until the file has been read. An import may start before that. */
  metadata: Metadata | null;
  /** The quick look has found it in the library, with its original. */
  known: boolean;
  /** Its photo is in the trash. It may be another file of that photo. */
  inTrash?: boolean;
}

export interface ChosenPhoto {
  /** Of its first file, in the order in which they were chosen. */
  key: number;
  /** The one to draw comes first. */
  files: ChosenFile[];
}

export interface Chosen {
  files: ChosenFile[];
  videos: number;
  /** Files that are not photos, by extension. */
  others: Map<string, number>;
}

export function sortFiles(files: readonly File[]): Chosen {
  const chosen: Chosen = { files: [], videos: 0, others: new Map() };
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const sorted = sortFile(path);
    if (sorted.is === 'video') chosen.videos++;
    if (sorted.is === 'unknown') {
      const { extension } = sorted;
      chosen.others.set(extension, (chosen.others.get(extension) ?? 0) + 1);
    }
    if (sorted.is !== 'photo') continue;
    const { kind, displayable, label } = sorted;
    const folder = path.slice(0, -nameOf(path).length);
    chosen.files.push({
      ...{ file, name: nameOf(path), folder, kind, displayable, label },
      metadata: null,
      known: false,
    });
  }
  return chosen;
}

/** In local time, like the server does it. */
export const takenAtOf = ({ file, metadata }: ChosenFile): number =>
  metadata?.capturedAt ??
  file.lastModified - new Date(file.lastModified).getTimezoneOffset() * 60_000;

const rank = ({ kind }: ChosenFile): number => ['jpeg', 'tiff', 'other', 'raw'].indexOf(kind);

/** The same photos that the server will make of them. The newest comes first. */
export function groupFiles(files: readonly ChosenFile[]): ChosenPhoto[] {
  interface Draft extends PhotoOfShot {
    names: string[];
    folder: string;
    photo: ChosenPhoto;
  }
  // Only photos with the same shot can match, and looking at all is too slow.
  const drafts = new Map<string, Draft[]>();
  const photos: ChosenPhoto[] = [];
  // Those with a capture time first, like in worker/src/library/add.ts.
  const isUnknown = ({ file }: { file: ChosenFile }) => Number(file.metadata?.capturedAt == null);
  const entries = files.map((file, key) => ({ file, key }));
  for (const { file, key } of entries.sort((a, b) => isUnknown(a) - isUnknown(b))) {
    const shot = shotOf(file.name);
    const alike = drafts.get(shot) ?? [];
    drafts.set(shot, alike);
    const capturedAt = file.metadata?.capturedAt ?? null;
    const same = findPhoto(
      { name: file.name, capturedAt },
      alike.map((draft) => ({ ...draft, draft, sameImport: draft.folder === file.folder })),
    )?.draft;
    if (same) {
      same.photo.files.push(file);
      same.photo.key = Math.min(same.photo.key, key);
      same.names.push(file.name);
      same.capturedAt ??= capturedAt;
      continue;
    }
    const photo = { key, files: [file] };
    photos.push(photo);
    const { name, folder } = file;
    alike.push({ names: [name], capturedAt, sameImport: true, folder, photo });
  }
  for (const photo of photos) photo.files.sort((a, b) => rank(a) - rank(b));
  const time = ({ files }: ChosenPhoto) => takenAtOf(files[0] as ChosenFile);
  return photos.sort((a, b) => time(b) - time(a));
}

const isNew = ({ known }: ChosenFile): boolean => !known;

/**
 * What an import has to send. Usually only what is not in the library yet: a
 * photo can have a RAW that is new and a JPEG that is not. But without a
 * capture time, the library only puts files of one import together, so then
 * the others have to come along, see `AddFiles`.
 */
export const filesToImport = ({ files }: ChosenPhoto): ChosenFile[] =>
  files.some((file) => isNew(file) && file.metadata?.capturedAt == null)
    ? files
    : files.filter(isNew);

/** In the trash, it has to be imported to come back. */
export const placeOf = (photo: ChosenPhoto): 'new' | 'library' | 'trash' => {
  if (photo.files.some(({ inTrash }) => inTrash)) return 'trash';
  return filesToImport(photo).length > 0 ? 'new' : 'library';
};

/**
 * The photos that someone has pressed, by what was known about them at that
 * time. By their files, because these may turn out to belong to other photos.
 */
export interface Pressed {
  /** New photos are chosen until someone leaves them out. */
  left: ReadonlySet<ChosenFile>;
  /** Those of the trash are not until someone wants them back. */
  wanted: ReadonlySet<ChosenFile>;
}
export const NOTHING_PRESSED: Pressed = { left: new Set(), wanted: new Set() };

export const isChosen = (photo: ChosenPhoto, { left, wanted }: Pressed): boolean => {
  const place = placeOf(photo);
  const isIn = (files: ReadonlySet<ChosenFile>) => photo.files.some((file) => files.has(file));
  return place === 'trash' ? isIn(wanted) : place === 'new' && !isIn(left);
};

export function press(pressed: Pressed, photo: ChosenPhoto): Pressed {
  const name = placeOf(photo) === 'trash' ? 'wanted' : 'left';
  const isPressed = photo.files.some((file) => pressed[name].has(file));
  const files = new Set(pressed[name]);
  for (const file of photo.files) {
    if (isPressed) files.delete(file);
    else files.add(file);
  }
  return { ...pressed, [name]: files };
}

/** The library refuses other values, and then the photo would not be backed up. */
export function ratioOf(width: number | undefined, height: number | undefined): number | null {
  const ratio = (width ?? 0) / (height ?? 0);
  return isRatio(ratio) ? ratio : null;
}
