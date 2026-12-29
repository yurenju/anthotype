// A made-up library for tests of large amounts. The same options always give
// the same photos. It has no content: `thumbnail` names an image that whoever
// needs it can make from `ratio` and `color`.
import type { FileKind } from '../library.ts';
import { monthOf, shotOf } from '../photos.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TAIPEI = 480;

/** Mulberry32: short, and the same everywhere. */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** In thousandths: what cameras do, a screenshot of a phone and a panorama. */
export const RATIOS = [1333, 1500, 1778, 750, 667, 562, 450, 3200];

interface FakeFile {
  hash: string;
  photoId: string;
  name: string;
  size: number;
  modifiedAt: number;
  kind: FileKind;
  displayable: boolean;
  capturedAt: number | null;
  utcOffset: number | null;
  details: object;
  storedAt: number | null;
}
interface FakePhoto {
  id: string;
  change: number;
  name: string;
  shot: string;
  takenAt: number;
  takenByCamera: boolean;
  utcOffset: number | null;
  displayable: boolean;
  waiting: number;
  ratio: number | null;
  color: number | null;
  thumbnail: string | null;
  preview: string | null;
}
/** Its number and those of its photos come after all of `photos`. */
interface FakeAlbum {
  id: string;
  change: number;
  name: string;
}
export interface FakeLibrary {
  /** The oldest first, the order of a real import. Their ratios are the ones in `RATIOS`. */
  photos: FakePhoto[];
  files: FakeFile[];
  months: [month: number, photos: number][];
  albums: FakeAlbum[];
  albumPhotos: { album: string; photo: string; change: number }[];
}

/** Twenty years up to the end of 2026: most days are empty, some have hundreds of photos. */
export function createFakeLibrary({
  photos: amount = 22_000,
  seed = 1,
  albums: albumAmount = 0,
} = {}): FakeLibrary {
  const random = createRandom(seed);
  const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const hex = (digits: number) =>
    Array.from({ length: digits }, () => between(0, 15).toString(16)).join('');
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;

  const firstDay = Date.UTC(2007, 0, 1);
  const days = Math.round((Date.UTC(2027, 0, 1) - firstDay) / DAY);
  const times: number[] = [];
  while (times.length < amount) {
    // The square root puts more photos into the later years.
    const start = firstDay + Math.floor(Math.sqrt(random()) * days) * DAY;
    const kind = random();
    const ofDay = kind < 0.7 ? between(1, 5) : kind < 0.95 ? between(6, 40) : between(41, 300);
    let time = start + between(7 * 60, 16 * 60) * MINUTE;
    for (let photo = 0; photo < ofDay && times.length < amount; photo++) {
      // Shots in quick succession, with a pause now and then.
      time += random() < 0.8 ? between(500, 20_000) : between(1, 15) * MINUTE;
      times.push(Math.min(time, start + DAY - 1));
    }
  }
  times.sort((a, b) => a - b);

  const files: FakeFile[] = [];
  const months = new Map<number, number>();
  const photos = times.map((takenAt, index): FakePhoto => {
    const id = uuid();
    const kind = random();
    const isPhone = kind < 0.7;
    const isHeic = kind > 0.99;
    const takenByCamera = random() < 0.98;
    // About as common as in a library that someone is still importing into.
    const isWaiting = index > amount - 40;
    const stamp = new Date(takenAt).toISOString().replace(/\D/g, '');
    const shot = isPhone
      ? `PXL_${stamp.slice(0, 8)}_${stamp.slice(8, 17)}`
      : `IMG_${String(index % 10_000).padStart(4, '0')}`;
    const add = (extension: string, fileKind: FileKind, size: number) =>
      files.push({
        hash: hex(64),
        photoId: id,
        name: shot + extension,
        size,
        modifiedAt: takenAt - TAIPEI * MINUTE,
        kind: fileKind,
        displayable: !isHeic,
        capturedAt: takenByCamera ? takenAt : null,
        utcOffset: takenByCamera && isPhone ? TAIPEI : null,
        details: isPhone
          ? { make: 'Example', model: 'Phone 10', exposureTime: 0.008, aperture: 1.7, iso: 64 }
          : { make: 'Example', model: 'Camera X', lens: '23mm F2', exposureTime: 0.004, iso: 200 },
        storedAt: isWaiting ? null : takenAt,
      });
    const first = files.length;
    if (isPhone) {
      add('.RAW-01.COVER.jpg', 'jpeg', between(2e6, 6e6));
      add('.RAW-02.ORIGINAL.dng', 'raw', between(12e6, 26e6));
    } else if (isHeic) add('.HEIC', 'other', between(1e6, 3e6));
    else if (kind < 0.9) add('.JPG', 'jpeg', between(3e6, 12e6));
    else add('.RW2', 'raw', between(18e6, 30e6));
    const { name } = files[first] as FakeFile;

    const landscape = [1.333, 1.5, 1.778][between(0, 2)] as number;
    const form = random();
    let ratio = form < 0.7 ? landscape : 1 / landscape;
    if (form > 0.99) ratio = 3.2;
    else if (form > 0.98) ratio = 0.45;
    if (!isHeic) {
      const long = isPhone ? 4080 : 6000;
      const [width, height] = ratio > 1 ? [long, long / ratio] : [long * ratio, long];
      const size = { width: Math.round(width), height: Math.round(height) };
      const lens = isPhone ? { focalLength: 6.9, focalLength35: 25 } : { focalLength: 23 };
      for (const file of files.slice(first)) Object.assign(file.details, lens, size);
    }
    const month = monthOf(takenAt);
    months.set(month, (months.get(month) ?? 0) + 1);
    return {
      id,
      change: index + 1,
      name,
      shot: shotOf(name),
      takenAt,
      takenByCamera,
      utcOffset: takenByCamera && isPhone ? TAIPEI : null,
      displayable: !isHeic,
      waiting: isWaiting ? files.length - first : 0,
      ratio: isHeic ? null : Math.round(ratio * 1000),
      color: isHeic ? null : between(0, 0xffffff),
      thumbnail: isHeic ? null : hex(8),
      preview: isHeic ? null : hex(8),
    };
  });
  const albums: FakeAlbum[] = [];
  const albumPhotos: FakeLibrary['albumPhotos'] = [];
  for (let n = 0; n < albumAmount; n++) {
    const id = uuid();
    albums.push({ id, change: photos.length + n + 1, name: `旅行 ${n + 1}` });
    // A trip: photos taken one after the other, of which some were left out.
    const size = between(10, 200);
    const from = between(0, Math.max(0, photos.length - size));
    for (const photo of photos.slice(from, from + size)) {
      if (random() < 0.2) continue;
      const change = photos.length + albumAmount + albumPhotos.length + 1;
      albumPhotos.push({ album: id, photo: photo.id, change });
    }
  }
  return { photos, files, months: [...months], albums, albumPhotos };
}
