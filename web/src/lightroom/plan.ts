// Which photos of a catalog come over. Decisions only, without doing anything.
import type { Flag, Stars } from '../../../shared/library.ts';
import type { CheckedLightroom } from '../../../shared/lightroom.ts';
import { nameOf, shotOf, startOfSecond } from '../../../shared/photos.ts';
import { sortFile } from '../import/format.ts';
import type { Catalog, CatalogPhoto } from './read-catalog.ts';

/** Why a photo stays in Lightroom. */
export type LeftOutReason =
  /** Lightroom has only a small picture of it. */
  | 'preview'
  /** A DNG that Lightroom has put together. Our decoder cannot open it. */
  | 'merged'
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
  /** What the catalog says. The file itself is right. */
  hash: string | null;
  size: number;
  flag: Flag;
  stars: Stars;
  /** Files with the same one are probably one photo. */
  group: string;
  /** Its marks have come before. */
  isMarked: boolean;
}

/** Everything that was found out, for whoever decides whether to begin. */
export interface Plan {
  /** The newest comes first, and the files of a photo one after the other. */
  uploads: MoveItem[];
  /** The library has them, but not what Lightroom says about them. */
  marks: MoveItem[];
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

/** Like `findPhoto`, as far as the catalog knows. */
export const groupOf = ({ path, takenAt, id }: CatalogPhoto): string =>
  takenAt === null ? id : `${shotOf(path)} ${startOfSecond(takenAt)}`;

export function sortNewestFirst(photos: readonly CatalogPhoto[]): CatalogPhoto[] {
  const groups = [...Map.groupBy(photos, groupOf).values()];
  const time = ([first]: CatalogPhoto[]) => first?.takenAt ?? 0;
  // The JPEG first: then the RAW needs no picture of its own.
  const isRaw = ({ path }: CatalogPhoto) => {
    const sorted = sortFile(nameOf(path));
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

export type Checked = CheckedLightroom['photos'][0];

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
      others.includes('removed') &&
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
  isMerged: boolean;
}

export function toCandidates(
  photos: readonly CatalogPhoto[],
  checked: readonly Checked[],
): Candidate[] {
  const unknown: Checked = { state: 'new', isMarked: false };
  return withPartners(
    photos.map((photo, i) => ({
      photo,
      group: groupOf(photo),
      checked: checked[i] ?? unknown,
      found: null,
      isMerged: false,
    })),
  );
}

const isToSend = ({ checked }: Candidate): boolean =>
  checked.state === 'new' || checked.state === 'waiting';
/** Its file is needed, and may be in one of the folders. */
export const needsFile = (candidate: Candidate): boolean =>
  isToSend(candidate) && reasonAgainst(candidate.photo) === null;

export function makePlan(
  candidates: readonly Candidate[],
  { deleted, unsynced }: Pick<Catalog, 'deleted' | 'unsynced'>,
): Plan {
  const leftOut: Partial<Record<LeftOutReason, number>> = {};
  const plan: Plan = {
    ...{ uploads: [], marks: [], here: 0, removed: 0, leftOut, deleted, unsynced },
  };
  for (const candidate of candidates) {
    const { photo, group, checked, found, isMerged } = candidate;
    const { state, isMarked } = checked;
    const { id, root, path, hash, size, flag, stars } = photo;
    const item: MoveItem = {
      ...{ id, root, path: found ?? path, hash, size: size ?? 0, flag, stars, group, isMarked },
    };
    if (state === 'removed') {
      plan.removed++;
      continue;
    }
    if (state === 'stored') plan.here++;
    else {
      const reason =
        reasonAgainst(photo) ?? (found === null ? 'missing' : isMerged ? 'merged' : null);
      if (reason === null) {
        plan.uploads.push(item);
        continue;
      }
      leftOut[reason] = (leftOut[reason] ?? 0) + 1;
    }
    // Another device may still be sending the original.
    if (state !== 'new' && !isMarked && isSaying(item)) plan.marks.push(item);
  }
  return plan;
}

/** Nothing more to do than to say so. */
export const isNothingNew = ({ uploads, marks }: Plan): boolean =>
  uploads.length + marks.length === 0;
