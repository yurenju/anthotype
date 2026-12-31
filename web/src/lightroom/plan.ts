// Which photos of a catalog come over. Decisions only, without doing anything.
import type { Flag, Stars } from '../../../shared/library.ts';
import type { CheckedPhoto, LightroomAlbum, LightroomPhoto } from '../../../shared/lightroom.ts';
import { findPhoto, nameOf, type PhotoOfShot, shotOf } from '../../../shared/photos.ts';
import { sortFile } from '../import/format.ts';
import type { Catalog, CatalogPhoto, Upright } from './read-catalog.ts';
import type { Turns } from './turn.ts';

/** Why a photo stays in Lightroom. */
export type LeftOutReason =
  /** Lightroom has only a small picture of it. */
  | 'preview'
  /** A DNG that was put together from several photos. Our decoder cannot open it. */
  | 'merged'
  /** Another RAW file that our decoder cannot open. */
  | 'raw'
  /** A video, or a format that this app cannot draw. */
  | 'format'
  /** Not in the folder that someone has chosen. */
  | 'missing'
  /** Only noticed while it was its turn: damaged, or it could not be read. */
  | 'unreadable'
  /** The cloud did not take it. */
  | 'refused';
export type LeftOut = Readonly<Partial<Record<LeftOutReason, number>>>;

/** A photo that comes over, as it is written down on this device. */
export interface MoveItem {
  /** What Lightroom calls it. */
  id: string;
  root: number;
  path: string;
  /** What the library or the catalog says. The file itself is right. */
  hash: string | null;
  size: number;
  flag: Flag;
  stars: Stars;
  /** Files with the same one are probably one photo, see `groupPhotos`. */
  group: string;
  /**
   * The other files of its photo, also those that are here already. When someone
   * deletes the photo in the meantime, this file must not bring it back.
   */
  partners: LightroomPhoto[];
  /**
   * Of the announcement. One for each folder: without a capture time in the file,
   * only the same import says that two files are one photo, see `findPhoto`.
   */
  importId: string;
  /** Its marks have come before. */
  isMarked: boolean;
  // The rest is missing when there is nothing to do, and in a list that a version
  // without albums and directions has written. That says nothing about them, so
  // the next import does.
  /** What Lightroom calls the albums that it is still to be put into. */
  albums?: string[];
  /** How Lightroom shows it, when nobody has compared that with the file yet. */
  orientation?: Upright;
  /** What came out of that. 0: only the cloud has to hear of it. */
  turns?: Turns;
  /** The id of its photo in the library, when it was there from the beginning. */
  photo?: string;
}

/** Everything that was found out, for whoever decides whether to begin. */
export interface Plan {
  /** The newest comes first, and the files of a photo one after the other. */
  uploads: MoveItem[];
  /** The library has them, but not everything that Lightroom says about them. */
  marks: MoveItem[];
  /**
   * The library has everything, but does not know that they stand the way they do in
   * Lightroom. Nobody has to hear of that. It only saves looking again.
   */
  settled: MoveItem[];
  /** Those that a photo of this plan is in. */
  albums: LightroomAlbum[];
  /** Photos of the library whose file was not there, so nobody knows whether to turn them. */
  notCompared: number;
  /** Photos of the catalog that are in the library already. */
  here: number;
  /** Photos that someone has deleted here. */
  removed: number;
  leftOut: LeftOut;
  deleted: number;
  unsynced: number;
}

export const bytesOf = (items: readonly { size: number }[]): number =>
  items.reduce((sum, { size }) => sum + size, 0);
export const isSaying = ({ flag, stars }: Pick<MoveItem, 'flag' | 'stars'>): boolean =>
  flag !== 0 || stars !== 0;

const folderOf = ({ root, path }: Pick<CatalogPhoto, 'root' | 'path'>): string =>
  `${root} ${path.slice(0, path.length - nameOf(path).length)}`;

/** Which files are one photo, by the rules of the library and as far as the catalog knows. */
export function groupPhotos(photos: readonly CatalogPhoto[]): Map<CatalogPhoto, string> {
  interface Draft extends PhotoOfShot {
    group: string;
    names: string[];
    folders: Set<string>;
  }
  const byShot = new Map<string, Draft[]>();
  const groups = new Map<CatalogPhoto, string>();
  // Like the Worker: those with a capture time first, so that the order does not matter.
  const sorted = photos.toSorted((a, b) => Number(a.takenAt === null) - Number(b.takenAt === null));
  for (const photo of sorted) {
    const name = nameOf(photo.path);
    const folder = folderOf(photo);
    const drafts = byShot.get(shotOf(name)) ?? [];
    byShot.set(shotOf(name), drafts);
    const known = findPhoto(
      { name, capturedAt: photo.takenAt },
      // The import of a file is its folder.
      drafts.map((draft) => ({ ...draft, draft, sameImport: draft.folders.has(folder) })),
    )?.draft;
    if (known) {
      known.names.push(name);
      known.folders.add(folder);
      groups.set(photo, known.group);
      continue;
    }
    const draft = { group: photo.id, names: [name], folders: new Set([folder]), sameImport: true };
    drafts.push({ ...draft, capturedAt: photo.takenAt });
    groups.set(photo, photo.id);
  }
  return groups;
}

function sortNewestFirst(candidates: readonly Candidate[]): Candidate[] {
  const groups = [...Map.groupBy(candidates, ({ group }) => group).values()];
  const time = (group: Candidate[]) => Math.max(...group.map(({ photo }) => photo.takenAt ?? 0));
  // The JPEG first: then the RAW needs no picture of its own.
  const isRaw = ({ photo }: Candidate) => {
    const sorted = sortFile(nameOf(photo.path));
    return Number(sorted.is === 'photo' && sorted.kind === 'raw');
  };
  return groups
    .toSorted((a, b) => time(b) - time(a))
    .flatMap((group) => group.toSorted((a, b) => isRaw(a) - isRaw(b)));
}

/** Null when nothing about the photo itself speaks against it. */
export function reasonAgainst({ path, isPreview }: CatalogPhoto): LeftOutReason | null {
  if (isPreview) return 'preview';
  const sorted = sortFile(nameOf(path));
  return sorted.is === 'photo' && sorted.displayable ? null : 'format';
}

export const isDng = ({ path }: { path: string }): boolean => /\.dng$/i.test(path);

export type Checked = CheckedPhoto;

/**
 * What the library says, but a file whose other half was deleted here is deleted
 * as well: they were one photo, and it would come back with this file.
 */
export function withPartners<P extends { group: string }>(
  photos: readonly (P & { checked: Checked })[],
): (P & { checked: Checked })[] {
  const states = Map.groupBy(photos, ({ group }) => group);
  return photos.map((photo) => {
    const others = (states.get(photo.group) ?? []).map(({ checked }) => checked.state);
    const isGone =
      photo.checked.state === 'new' &&
      others.some((state) => state === 'removed' || state === 'waiting-in-trash') &&
      !others.some((state) => state === 'stored' || state === 'waiting');
    return isGone ? { ...photo, checked: { ...photo.checked, state: 'removed' } } : photo;
  });
}

/** A photo of the catalog, with everything that is known about it. */
export interface Candidate {
  photo: CatalogPhoto;
  group: string;
  checked: Checked;
  /** The path as it really is. Null: it is not there, or nobody has looked. */
  found: string | null;
  /** Why the decoder is going to refuse it, when its start says so. */
  refusal: 'merged' | 'raw' | null;
  /** What Lightroom calls the albums that it is still to be put into. */
  albums: string[];
  /** To the way that Lightroom shows it. Null: nobody has compared it. */
  turns: Turns | null;
}

/** In the order in which they come over. */
export function toCandidates(
  photos: readonly CatalogPhoto[],
  checked: readonly Checked[],
  albums: Pick<Catalog, 'albums'>['albums'] = [],
  /** Someone has deleted these here. */
  deletedAlbums: ReadonlySet<string> = new Set(),
): Candidate[] {
  const albumsOf = new Map<string, string[]>();
  for (const { id, photos } of albums) {
    if (deletedAlbums.has(id)) continue;
    for (const photo of photos) {
      const own = albumsOf.get(photo) ?? [];
      own.push(id);
      albumsOf.set(photo, own);
    }
  }
  const unknown: Checked = { state: 'new', isMarked: false };
  const groups = groupPhotos(photos);
  const candidates = photos.map((photo, i) => ({
    photo,
    group: groups.get(photo) ?? photo.id,
    checked: checked[i] ?? unknown,
    found: null,
    refusal: null,
    // Without an answer about it, the cloud is from before there were albums here.
    albums: checked[i]?.hasAlbums === false ? (albumsOf.get(photo.id) ?? []) : [],
    turns: null,
  }));
  return sortNewestFirst(withPartners(candidates));
}

const isToSend = ({ checked }: Candidate): boolean =>
  checked.state === 'new' || checked.state === 'waiting';
/** Its file is needed, and may be in one of the folders. */
export const needsFile = (candidate: Candidate): boolean =>
  isToSend(candidate) && reasonAgainst(candidate.photo) === null;

/** The library has it, and its file can say whether it has to be turned. */
export const isToCompare = ({ checked, photo }: Candidate): boolean =>
  checked.state === 'stored' && checked.isTurned === false && photo.orientation !== null;

export function makePlan(
  candidates: readonly Candidate[],
  { deleted, unsynced, albums }: Pick<Catalog, 'deleted' | 'unsynced' | 'albums'>,
): Plan {
  const leftOut: Partial<Record<LeftOutReason, number>> = {};
  const plan: Plan = {
    ...{ uploads: [], marks: [], settled: [], albums: [], notCompared: 0 },
    ...{ here: 0, removed: 0, leftOut, deleted, unsynced },
  };
  const groups = Map.groupBy(candidates, ({ group }) => group);
  const imports = new Map<string, string>();
  /** The first file decides, so that all files of a photo have the same one. */
  const importOf = (candidate: Candidate): string => {
    const [first = candidate] = groups.get(candidate.group) ?? [];
    const folder = folderOf(first.photo);
    const id = imports.get(folder) ?? crypto.randomUUID();
    imports.set(folder, id);
    return id;
  };
  for (const candidate of candidates) {
    const { photo, group, checked, found, refusal } = candidate;
    const { state, isMarked } = checked;
    const { id, root, path, hash, size, flag, stars } = photo;
    const item: MoveItem = {
      ...{ id, root, path: found ?? path, hash, size: size ?? 0, flag, stars, group, isMarked },
      partners: (groups.get(group) ?? [])
        .filter((other) => other !== candidate)
        .map((other) => ({ id: other.photo.id, hash: other.photo.hash })),
      importId: importOf(candidate),
    };
    if (state === 'removed' || state === 'waiting-in-trash') {
      plan.removed++;
      continue;
    }
    if (state === 'stored') plan.here++;
    else {
      const reason = reasonAgainst(photo) ?? (found === null ? 'missing' : refusal);
      if (reason === null) {
        const { orientation } = photo;
        plan.uploads.push({
          ...withAlbums(item, candidate),
          ...(checked.isTurned === false && orientation !== null && { orientation }),
        });
        continue;
      }
      leftOut[reason] = (leftOut[reason] ?? 0) + 1;
    }
    if (state === 'new') continue;
    // What the library has is right, whatever the catalog says.
    if (checked.file) {
      const { hash, size, photo } = checked.file;
      Object.assign(item, { hash, size, photo });
    }
    const { turns } = candidate;
    // Another device may still be sending the original. Until it is safe, the photo
    // may go away again, so everything but its marks waits for another import.
    const here = state === 'stored' ? withAlbums(item, candidate) : item;
    if (state === 'stored' && turns !== null) here.turns = turns;
    if (turns === null && isToCompare(candidate)) plan.notCompared++;
    if ((!isMarked && isSaying(item)) || here.albums || here.turns) plan.marks.push(here);
    else if (here.turns === 0) plan.settled.push(here);
  }
  const used = new Set([...plan.uploads, ...plan.marks].flatMap(({ albums = [] }) => albums));
  plan.albums = albums
    .filter(({ id }) => used.has(id))
    .map(({ id, name, cover }) => ({ id, name, cover, album: crypto.randomUUID() }));
  return plan;
}
const withAlbums = (item: MoveItem, { albums }: Candidate): MoveItem =>
  albums.length > 0 ? { ...item, albums } : item;
/** Lightroom may have several with one name. Here they become one. */
export const countAlbums = (albums: readonly { name: string }[]): number =>
  new Set(albums.map(({ name }) => name)).size;

/** Nothing more to do than to say so. */
export const isNothingNew = ({ uploads, marks }: Plan): boolean =>
  uploads.length + marks.length === 0;
