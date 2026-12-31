// What a photo says about itself, from the start of its file. Choosing 300 photos
// must not mean reading 5 GB. Whatever is strange in a file only makes this
// know less.
import { type FileDetails, isTime } from '../../../shared/library.ts';

export interface Metadata {
  /** Local time, see shared/library.ts. Null when the file does not say it. */
  capturedAt: number | null;
  /** Minutes east of UTC. */
  utcOffset: number | null;
  /** EXIF, 1 to 8. */
  orientation: number;
  details: FileDetails;
  /** A small JPEG inside the file, not turned. */
  thumbnail: Blob | null;
}

/** Of a file that cannot be read. */
export const UNKNOWN: Metadata = {
  capturedAt: null,
  utcOffset: null,
  orientation: 1,
  details: {},
  thumbnail: null,
};

/**
 * Up to here, a file is read from its start, without a gap. Android takes up
 * to a second each time that a chosen file is opened, and every slice opens it
 * again, while going on for a few megabytes takes almost no time. A DNG of a
 * Pixel has its small picture between 5 and 7.5 MB.
 */
export const START = 8 * 1024 * 1024;
const NEXT_READ = 16 * 1024;
/** Damaged files may point anywhere, and in circles. */
const MAX_READS = 40;
const MAX_ENTRIES = 1000;
const MAX_DIRECTORIES = 24;
const MAX_VALUE = 64 * 1024;
/** A HEIC with 48 megapixels has a few hundred tiles, and each is an item. */
const MAX_BOXES = 10_000;
const MAX_ITEM_PLACES = 1024 * 1024;
const MAX_THUMBNAIL = 3 * 1024 * 1024;

class Reader {
  readonly #file: Blob;
  #stream: ReadableStreamDefaultReader<Uint8Array> | null = null;
  /** The start of the file, as far as it has been read, with room for more. */
  #start = new Uint8Array(256 * 1024);
  #filled = 0;
  #reads = 0;
  readonly #known: { start: number; bytes: Uint8Array }[] = [];
  /** Up to here, it reads without a gap. */
  readonly #startEnd: number;

  constructor(file: Blob, startEnd = START) {
    this.#file = file;
    this.#startEnd = startEnd;
  }

  get size(): number {
    return this.#file.size;
  }

  /** Null outside of the file. */
  async read(start: number, length: number): Promise<DataView | null> {
    const end = start + length;
    if (!(start >= 0) || end > this.#file.size) return null;
    if (end <= this.#startEnd) {
      await this.#fill(end);
      return end <= this.#filled ? new DataView(this.#start.buffer, start, length) : null;
    }
    let found = this.#known.find(
      (known) => known.start <= start && end <= known.start + known.bytes.length,
    );
    if (!found) {
      if (++this.#reads > MAX_READS) return null;
      const piece = this.#file.slice(start, start + Math.max(length, NEXT_READ));
      found = { start, bytes: new Uint8Array(await piece.arrayBuffer()) };
      this.#known.push(found);
      if (found.bytes.length < length) return null;
    }
    const { bytes } = found;
    return new DataView(bytes.buffer, bytes.byteOffset + start - found.start, length);
  }

  /** Goes on until this much of the start is there, or the file ends. */
  async #fill(end: number): Promise<void> {
    if (end <= this.#filled) return;
    this.#stream ??= this.#file.stream().getReader();
    while (this.#filled < end) {
      const { done, value } = await this.#stream.read();
      if (done) return;
      const filled = this.#filled + value.length;
      if (filled > this.#start.length) {
        const larger = new Uint8Array(Math.max(filled, this.#start.length * 2));
        larger.set(this.#start.subarray(0, this.#filled));
        this.#start = larger;
      }
      this.#start.set(value, this.#filled);
      this.#filled = filled;
    }
  }

  /** A JPEG inside the file. Far from its start, it is only read when it is shown. */
  async jpeg(start: number, end: number): Promise<Blob | null> {
    const type = 'image/jpeg';
    if (end > this.#startEnd) return this.#file.slice(start, end, type);
    const view = await this.read(start, end - start);
    return view && new Blob([view as DataView<ArrayBuffer>], { type });
  }

  close(): void {
    // Nobody needs the rest. If it fails, there is nothing left to stop.
    this.#stream?.cancel().catch(() => {});
  }
}

const text = (view: DataView, start = 0, length = view.byteLength - start): string =>
  new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + start, length));

// -- TIFF, which is also inside JPEG, HEIC and most RAW files --

const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const ASCII = 2;

interface Entry {
  type: number;
  count: number;
  /** Where the value is, counted from the start of the file. */
  at: number;
}
type Directory = Map<number, Entry>;

/** A TIFF somewhere in a file. Its own offsets start at `base`. */
class Tiff {
  readonly reader: Reader;
  readonly base: number;
  readonly little: boolean;
  #directories = 0;

  constructor(reader: Reader, base: number, little: boolean) {
    this.reader = reader;
    this.base = base;
    this.little = little;
  }

  /** `at` is an offset of the TIFF. */
  async directory(at: number): Promise<{ entries: Directory; next: number } | null> {
    if (++this.#directories > MAX_DIRECTORIES) return null;
    const { reader, base, little } = this;
    const count = (await reader.read(base + at, 2))?.getUint16(0, little) ?? 0;
    if (count === 0 || count > MAX_ENTRIES) return null;
    const view = await reader.read(base + at + 2, count * 12);
    if (!view) return null;
    const entries: Directory = new Map();
    for (let start = 0; start < count * 12; start += 12) {
      const type = view.getUint16(start + 2, little);
      const amount = view.getUint32(start + 4, little);
      const isInside = (SIZES[type] ?? 0) * amount <= 4;
      const value = base + at + 2 + start + 8;
      entries.set(view.getUint16(start, little), {
        type,
        count: amount,
        at: isInside ? value : base + view.getUint32(start + 8, little),
      });
    }
    const next = await reader.read(base + at + 2 + count * 12, 4);
    return { entries, next: next?.getUint32(0, little) ?? 0 };
  }

  async numbers(entry: Entry | undefined): Promise<number[]> {
    const size = SIZES[entry?.type ?? 0] ?? 0;
    if (!entry || !size || entry.type === ASCII || size * entry.count > MAX_VALUE) return [];
    const view = await this.reader.read(entry.at, size * entry.count);
    if (!view) return [];
    const { little } = this;
    const readers: Record<number, (at: number) => number> = {
      3: (at) => view.getUint16(at, little),
      4: (at) => view.getUint32(at, little),
      5: (at) => view.getUint32(at, little) / view.getUint32(at + 4, little),
      8: (at) => view.getInt16(at, little),
      9: (at) => view.getInt32(at, little),
      10: (at) => view.getInt32(at, little) / view.getInt32(at + 4, little),
      11: (at) => view.getFloat32(at, little),
      12: (at) => view.getFloat64(at, little),
      13: (at) => view.getUint32(at, little),
    };
    const read = readers[entry.type] ?? ((at) => view.getUint8(at));
    return Array.from({ length: entry.count }, (_, index) => read(index * size));
  }

  /** The first number, if it is one at all. */
  async number(entry: Entry | undefined): Promise<number | undefined> {
    const [value] = await this.numbers(entry && { ...entry, count: Math.min(entry.count, 1) });
    return Number.isFinite(value) ? value : undefined;
  }

  async text(entry: Entry | undefined): Promise<string | undefined> {
    if (!entry || SIZES[entry.type] !== 1 || entry.count > 1000) return undefined;
    const view = await this.reader.read(entry.at, entry.count);
    return view ? text(view).split('\0')[0]?.trim() || undefined : undefined;
  }
}

/** Cameras without a clock write zeros or spaces. */
export function readTime(time: string | undefined, fraction: string | undefined): number | null {
  const parts = time?.match(/^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/);
  if (!parts) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = parts
    .slice(1)
    .map((part) => Number(part ?? 0));
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 60) return null;
  // `Date.UTC` reads the years 0 to 99 differently, but those are out already.
  const ms = Math.floor(Number(`0.${fraction?.match(/^\d+/)?.[0] ?? 0}`) * 1000);
  const local = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  return isTime(local) ? local : null;
}

export function readOffset(offset: string | undefined): number | null {
  const [, sign, hours, minutes] = offset?.match(/^([+-])(\d\d):?(\d\d)$/) ?? [];
  if (!sign) return null;
  const total = Number(hours) * 60 + Number(minutes);
  return total > 1440 ? null : sign === '-' ? -total : total;
}

const TAG = {
  subfile: 0xfe,
  width: 0x100,
  height: 0x101,
  compression: 0x103,
  photometric: 0x106,
  make: 0x10f,
  model: 0x110,
  strip: 0x111,
  orientation: 0x112,
  stripLength: 0x117,
  children: 0x14a,
  jpeg: 0x201,
  jpegLength: 0x202,
  sampleFormat: 0x153,
  mosaicSize: 0x828d,
  /** In RW2 files, a JPEG with everything that is missing outside of it. */
  panasonicJpeg: 0x2e,
  exposureTime: 0x829a,
  aperture: 0x829d,
  exif: 0x8769,
  iso: 0x8827,
  original: 0x9003,
  digitized: 0x9004,
  offsetOriginal: 0x9011,
  offsetDigitized: 0x9012,
  focalLength: 0x920a,
  makerNote: 0x927c,
  fractionOriginal: 0x9291,
  fractionDigitized: 0x9292,
  focalLength35: 0xa405,
  lens: 0xa434,
  cropSize: 0xc620,
} as const;

/** What the directories of a file say together. The first one that says it wins. */
class Findings {
  readonly details: FileDetails = {};
  capturedAt: number | null = null;
  utcOffset: number | null = null;
  orientation: number | null = null;
  /** The largest picture in the file, not turned. */
  size: [width: number, height: number] = [0, 0];
  thumbnail: { start: number; end: number } | null = null;

  addThumbnail(start: number, length: number | undefined, fileSize: number): void {
    if (!length || length < 500 || length > MAX_THUMBNAIL || start + length > fileSize) return;
    const known = this.thumbnail;
    // The smaller one is enough, and faster.
    if (known && known.end - known.start <= length) return;
    this.thumbnail = { start, end: start + length };
  }

  addSize(width = 0, height = 0): void {
    if (width * height > this.size[0] * this.size[1]) this.size = [width, height];
  }

  get metadata(): Omit<Metadata, 'thumbnail'> {
    const orientation = this.orientation ?? 1;
    const [width, height] = orientation > 4 ? this.size.toReversed() : this.size;
    if (width && height) Object.assign(this.details, { width, height });
    const { capturedAt, utcOffset, details } = this;
    return { capturedAt, utcOffset, orientation, details };
  }
}

/** Shot information, which is in the EXIF directory or, in some RAW files, in the first one. */
async function readShot(tiff: Tiff, entries: Directory, found: Findings): Promise<void> {
  const { details } = found;
  if (found.capturedAt === null) {
    for (const [time, fraction, offset] of [
      [TAG.original, TAG.fractionOriginal, TAG.offsetOriginal],
      [TAG.digitized, TAG.fractionDigitized, TAG.offsetDigitized],
    ] as const) {
      found.capturedAt = readTime(
        await tiff.text(entries.get(time)),
        await tiff.text(entries.get(fraction)),
      );
      if (found.capturedAt === null) continue;
      found.utcOffset = readOffset(await tiff.text(entries.get(offset)));
      break;
    }
  }
  const make = (await tiff.text(entries.get(TAG.make))) ?? '';
  const model = (await tiff.text(entries.get(TAG.model))) ?? '';
  const lens = (await tiff.text(entries.get(TAG.lens))) ?? '';
  if (make) details.make ??= make;
  if (model) details.model ??= model;
  if (lens) details.lens ??= lens;
  for (const [key, tag] of [
    ['exposureTime', TAG.exposureTime],
    ['aperture', TAG.aperture],
    ['iso', TAG.iso],
    ['focalLength', TAG.focalLength],
    ['focalLength35', TAG.focalLength35],
  ] as const) {
    const value = await tiff.number(entries.get(tag));
    // A manual lens has the aperture 0.
    if (value && value > 0) details[key] ??= value;
  }
}

/** Olympus keeps the only small picture of an ORF in its own notes. */
async function readOlympus(tiff: Tiff, note: Entry, found: Findings): Promise<void> {
  const { reader, little } = tiff;
  const start = await reader.read(note.at, 12);
  const name = start ? text(start) : '';
  const isOlympus = name.startsWith('OLYMPUS\0');
  if (!isOlympus && !name.startsWith('OM SYSTEM\0')) return;
  const notes = new Tiff(reader, note.at, little);
  const main = await notes.directory(isOlympus ? 12 : 16);
  const thumbnail = main?.entries.get(0x100);
  if (thumbnail) found.addThumbnail(thumbnail.at, thumbnail.count, reader.size);
}

async function readDirectories(tiff: Tiff, first: number, found: Findings): Promise<void> {
  const waiting = [first];
  const seen = new Set<number>();
  for (let at = waiting.shift(); at !== undefined; at = waiting.shift()) {
    if (at === 0 || seen.has(at)) continue;
    const isFirst = seen.size === 0;
    seen.add(at);
    const directory = await tiff.directory(at);
    if (!directory) continue;
    const { entries, next } = directory;
    const number = (tag: number) => tiff.number(entries.get(tag));
    waiting.push(...(await tiff.numbers(entries.get(TAG.children))), next);
    if (isFirst) {
      const orientation = await number(TAG.orientation);
      if (orientation && orientation <= 8) found.orientation ??= orientation;
      await readShot(tiff, entries, found);
      const exif = await number(TAG.exif);
      const shot = exif ? await tiff.directory(exif) : null;
      if (shot) {
        await readShot(tiff, shot.entries, found);
        const note = shot.entries.get(TAG.makerNote);
        if (note) await readOlympus(tiff, note, found);
      }
      const inside = entries.get(TAG.panasonicJpeg);
      if (inside) await readJpeg(tiff.reader, inside.at, found);
    }
    found.addSize(await number(TAG.width), await number(TAG.height));
    found.addSize(...(await tiff.numbers(entries.get(TAG.cropSize))).slice(0, 2));
    const jpeg = await number(TAG.jpeg);
    if (jpeg) found.addThumbnail(tiff.base + jpeg, await number(TAG.jpegLength), tiff.reader.size);
    // A DNG has previews like this, in one piece.
    const strip = entries.get(TAG.strip);
    const isPreview = ((await number(TAG.subfile)) ?? 0) & 1;
    if (isPreview && strip?.count === 1 && (await number(TAG.compression)) === 7) {
      const start = tiff.base + ((await tiff.number(strip)) ?? 0);
      found.addThumbnail(start, await number(TAG.stripLength), tiff.reader.size);
    }
  }
}

/** ORF and RW2 have a number of their own where TIFF has 42. */
const TIFF_START = /^(II[*\0UR][\0OS]|MM\0\*|MMO[RS])/;

async function readTiff(reader: Reader, base: number, found: Findings): Promise<boolean> {
  const start = await reader.read(base, 8);
  if (!start || !TIFF_START.test(text(start, 0, 4))) return false;
  const little = start.getUint8(0) === 0x49;
  const tiff = new Tiff(reader, base, little);
  await readDirectories(tiff, start.getUint32(4, little), found);
  return true;
}

// -- JPEG --

async function readJpeg(reader: Reader, base: number, found: Findings): Promise<boolean> {
  const start = await reader.read(base, 2);
  if (start?.getUint16(0) !== 0xffd8) return false;
  let at = base + 2;
  for (;;) {
    const head = await reader.read(at, 4);
    if (!head || head.getUint8(0) !== 0xff) break;
    const marker = head.getUint8(1);
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // The picture itself starts.
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xe1) {
      const name = await reader.read(at + 4, 6);
      if (name && text(name) === 'Exif\0\0') await readTiff(reader, at + 10, found);
    }
    // All frame headers, but not the tables between them.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const frame = await reader.read(at + 5, 4);
      // What EXIF says may be from before someone has cut it.
      if (frame) found.size = [frame.getUint16(2), frame.getUint16(0)];
      break;
    }
    at += 2 + head.getUint16(2);
  }
  return true;
}

// -- HEIC, AVIF and CR3: boxes in boxes --

interface Box {
  type: string;
  start: number;
  end: number;
}

async function readBoxes(reader: Reader, start: number, end: number): Promise<Box[]> {
  const boxes: Box[] = [];
  for (let at = start; at + 8 <= end && boxes.length < MAX_BOXES;) {
    const head = await reader.read(at, 8);
    if (!head) break;
    let size = head.getUint32(0);
    let from = at + 8;
    if (size === 1) {
      const large = await reader.read(from, 8);
      size = Number(large?.getBigUint64(0) ?? 0n);
      from += 8;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < 8 || at + size > end) break;
    boxes.push({ type: text(head, 4, 4), start: from, end: at + size });
    at += size;
  }
  return boxes;
}

/** Where the EXIF of a HEIC is: `iinf` has its number and `iloc` the place. */
async function findExif(reader: Reader, meta: Box): Promise<number | null> {
  const boxes = await readBoxes(reader, meta.start + 4, meta.end);
  const [iinf, iloc] = ['iinf', 'iloc'].map((name) => boxes.find(({ type }) => type === name));
  if (!iinf || !iloc) return null;
  const isShort = (await reader.read(iinf.start, 1))?.getUint8(0) === 0;
  const items = await readBoxes(reader, iinf.start + (isShort ? 6 : 8), iinf.end);
  let id: number | null = null;
  for (const item of items) {
    const view = await reader.read(item.start, Math.min(14, item.end - item.start));
    if (!view || view.byteLength < 12) continue;
    const version = view.getUint8(0);
    const isLong = version > 2;
    if (view.byteLength < (isLong ? 14 : 12) || text(view, isLong ? 10 : 8, 4) !== 'Exif') continue;
    id = isLong ? view.getUint32(4) : view.getUint16(4);
    break;
  }
  if (id === null || iloc.end - iloc.start > MAX_ITEM_PLACES) return null;
  const view = await reader.read(iloc.start, iloc.end - iloc.start);
  if (!view) return null;
  const version = view.getUint8(0);
  const sizes = view.getUint16(4);
  const [offsetSize, lengthSize, baseSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15];
  const indexSize = version > 0 ? sizes & 15 : 0;
  let at = 6;
  const take = (size: number): number => {
    const value =
      size === 0
        ? 0
        : size === 2
          ? view.getUint16(at)
          : size === 4
            ? view.getUint32(at)
            : Number(view.getBigUint64(at));
    at += size;
    return value;
  };
  const count = take(version < 2 ? 2 : 4);
  for (let index = 0; index < count; index++) {
    const item = take(version < 2 ? 2 : 4);
    const method = version > 0 ? take(2) & 15 : 0;
    take(2);
    const base = take(baseSize);
    const extents = take(2);
    for (let extent = 0; extent < extents; extent++) {
      take(indexSize);
      const offset = take(offsetSize);
      take(lengthSize);
      if (item === id && method === 0) return base + offset;
    }
  }
  return null;
}

/** The size of the whole picture is the largest `ispe`; the others are tiles. */
async function readHeicSize(reader: Reader, meta: Box, found: Findings): Promise<void> {
  const inside = async (box: Box | undefined, type: string, skip: number) =>
    box &&
    (await readBoxes(reader, box.start + skip, box.end)).filter((item) => item.type === type);
  const [properties] = (await inside(meta, 'iprp', 4)) ?? [];
  const [container] = (await inside(properties, 'ipco', 0)) ?? [];
  for (const box of (await inside(container, 'ispe', 0)) ?? []) {
    const view = await reader.read(box.start, 12);
    if (view) found.addSize(view.getUint32(4), view.getUint32(8));
  }
}

/** Canon's name for the box with everything about the shot. */
const CANON = '85c0b687820f11e08111f4ce462b6a48';

async function readBoxFile(reader: Reader, found: Findings): Promise<boolean> {
  const start = await reader.read(4, 4);
  if (!start || text(start) !== 'ftyp') return false;
  for (const box of await readBoxes(reader, 0, reader.size)) {
    if (box.type === 'meta') {
      await readHeicSize(reader, box, found);
      const exif = await findExif(reader, box);
      const skip = exif === null ? null : await reader.read(exif, 4);
      if (exif !== null && skip) await readTiff(reader, exif + 4 + skip.getUint32(0), found);
    }
    if (box.type !== 'moov') continue;
    for (const child of await readBoxes(reader, box.start, box.end)) {
      const name = child.type === 'uuid' ? await reader.read(child.start, 16) : null;
      if (!name) continue;
      const id = Array.from({ length: 16 }, (_, index) =>
        name.getUint8(index).toString(16).padStart(2, '0'),
      ).join('');
      if (id !== CANON) continue;
      for (const part of await readBoxes(reader, child.start + 16, child.end)) {
        // The camera and the shot, each as a TIFF of its own.
        if (part.type === 'CMT1' || part.type === 'CMT2') {
          await readTiff(reader, part.start, found);
        }
        if (part.type === 'THMB') {
          const sizes = await reader.read(part.start + 8, 4);
          if (sizes) found.addThumbnail(part.start + 16, sizes.getUint32(0), reader.size);
        }
      }
    }
  }
  return true;
}

// -- Fujifilm: a JPEG with everything, and then the RAW data --

async function readFujifilm(reader: Reader, found: Findings): Promise<boolean> {
  const start = await reader.read(0, 92);
  if (!start || text(start, 0, 15) !== 'FUJIFILMCCD-RAW') return false;
  await readJpeg(reader, start.getUint32(84), found);
  return true;
}

/** The numbers of EXIF, by the quarter turns to the right that they ask for. */
const UPRIGHT = [1, 6, 3, 8];
/** The same after the left and the right side have changed places. */
const MIRRORED = [2, 7, 4, 5];

/**
 * How the picture of a HEIC or an AVIF stands. The rules are those of
 * crates/heic/src/orientation.rs. Null when it is also cut, or not there.
 */
async function readTransforms(reader: Reader): Promise<number | null> {
  const childOf = async (box: Box | undefined, type: string, skip: number) =>
    box && (await readBoxes(reader, box.start + skip, box.end)).find((each) => each.type === type);
  const meta = (await readBoxes(reader, 0, reader.size)).find(({ type }) => type === 'meta');
  const pitm = await childOf(meta, 'pitm', 4);
  const iprp = await childOf(meta, 'iprp', 4);
  const [ipco, ipma] = [await childOf(iprp, 'ipco', 0), await childOf(iprp, 'ipma', 0)];
  const primary = pitm && (await reader.read(pitm.start, pitm.end - pitm.start));
  if (!primary || !ipco || !ipma || ipma.end - ipma.start > MAX_ITEM_PLACES) return null;
  const picture = primary.getUint8(0) === 0 ? primary.getUint16(4) : primary.getUint32(4);
  const properties = await readBoxes(reader, ipco.start, ipco.end);
  const view = await reader.read(ipma.start, ipma.end - ipma.start);
  if (!view) return null;
  const isLong = view.getUint8(0) > 0;
  const isWide = view.getUint8(3) & 1;
  let at = 8;
  let isMirrored = false;
  let turns = 0;
  for (let left = view.getUint32(4); left > 0; left--) {
    const item = isLong ? view.getUint32(at) : view.getUint16(at);
    at += isLong ? 4 : 2;
    for (let more = view.getUint8(at++); more > 0; more--) {
      const number = isWide ? view.getUint16(at) & 0x7fff : view.getUint8(at) & 0x7f;
      at += isWide ? 2 : 1;
      const property = properties[number - 1];
      if (item !== picture || !property) continue;
      if (property.type === 'clap') return null;
      if (property.type !== 'irot' && property.type !== 'imir') continue;
      const value = (await reader.read(property.start, 1))?.getUint8(0) ?? 0;
      // To the left.
      if (property.type === 'irot') turns += 4 - (value & 3);
      else {
        isMirrored = !isMirrored;
        turns = 4 - (turns % 4) + (value & 1 ? 0 : 2);
      }
    }
  }
  return (isMirrored ? MIRRORED : UPRIGHT)[turns % 4] ?? null;
}

/** What comes before the picture. */
async function readPng(reader: Reader, found: Findings): Promise<void> {
  let at = 8;
  for (let i = 0; i < MAX_ENTRIES; i++) {
    const head = await reader.read(at, 8);
    const type = head ? text(head, 4, 4) : 'IDAT';
    if (type === 'IDAT') return;
    if (type === 'eXIf') await readTiff(reader, at + 8, found);
    at += 12 + (head?.getUint32(0) ?? 0);
  }
}

/**
 * How a file stands, 1 to 8 like in EXIF: what the browser and our decoder follow
 * when they draw it. It reads little of a file on the disk of a computer. Null
 * when nobody can say it.
 *
 * In a few PNGs the two do not agree: when the EXIF data comes after the picture,
 * or begins with the name that it has in a JPEG, only our decoder follows it. This
 * says what the browser does, because that makes the pictures of the library.
 */
export async function readOrientation(file: Blob): Promise<number | null> {
  const reader = new Reader(file, 0);
  try {
    const start = await reader.read(0, 12);
    if (!start) return null;
    // The browser does not follow the EXIF data of a WebP, but our decoder does.
    if (text(start, 0, 4) === 'RIFF') return null;
    const found = new Findings();
    if (text(start, 1, 3) === 'PNG') await readPng(reader, found);
    else if (text(start, 4, 4) === 'ftyp' && text(start, 8, 3) !== 'crx') {
      return await readTransforms(reader);
    } else if (!(await findIn(reader, found))) return null;
    return found.orientation ?? 1;
  } catch (thrown) {
    if (thrown instanceof RangeError) return null;
    throw thrown;
  } finally {
    reader.close();
  }
}

/** Throws only when the file cannot be read at all, for example without its card. */
export async function readMetadata(file: Blob): Promise<Metadata> {
  const reader = new Reader(file);
  try {
    const found = await find(reader);
    const place = found.thumbnail;
    const thumbnail = place && (await reader.jpeg(place.start, place.end));
    return { ...found.metadata, thumbnail };
  } finally {
    reader.close();
  }
}

async function find(reader: Reader): Promise<Findings> {
  const found = new Findings();
  await findIn(reader, found);
  return found;
}
/** Whether it is a kind of file that this knows. */
async function findIn(reader: Reader, found: Findings): Promise<boolean> {
  for (const read of [
    () => readJpeg(reader, 0, found),
    () => readTiff(reader, 0, found),
    () => readBoxFile(reader, found),
    () => readFujifilm(reader, found),
  ]) {
    try {
      if (await read()) return true;
    } catch (thrown) {
      // A number in a damaged file has led outside of what was read.
      if (!(thrown instanceof RangeError)) throw thrown;
      return true;
    }
  }
  return false;
}

const LINEAR_RAW = 34892;
const FLOATING_POINT = 3;

/**
 * Why our decoder is going to refuse this DNG with RAW_SENSOR_UNSUPPORTED, by the
 * same rules as crates/raw. Null when its start does not say so: then only
 * decoding it can tell.
 *
 * Every DNG with all colors at every place is refused. Many programs and phones
 * write such files, and only floating point numbers say that several photos were
 * put together: no camera needs them, but the result of HDR does. A panorama
 * looks like any other of these files, so it is not called one.
 */
export async function refusalOfDng(file: Blob): Promise<'merged' | 'raw' | null> {
  // Of a file on the disk of a computer, a few small pieces are faster.
  const reader = new Reader(file, 0);
  try {
    const start = await reader.read(0, 8);
    if (!start || !TIFF_START.test(text(start, 0, 4))) return null;
    const little = start.getUint8(0) === 0x49;
    const tiff = new Tiff(reader, 0, little);
    const waiting = [start.getUint32(4, little)];
    const seen = new Set<number>();
    for (let at = waiting.shift(); at !== undefined; at = waiting.shift()) {
      if (at === 0 || seen.has(at)) continue;
      seen.add(at);
      const directory = await tiff.directory(at);
      if (!directory) continue;
      const { entries, next } = directory;
      waiting.push(...(await tiff.numbers(entries.get(TAG.children))), next);
      // All others are smaller pictures, or belong to this one.
      if (((await tiff.number(entries.get(TAG.subfile))) ?? 0) !== 0) continue;
      const isLinear = (await tiff.number(entries.get(TAG.photometric))) === LINEAR_RAW;
      const [format] = await tiff.numbers(entries.get(TAG.sampleFormat));
      const isFloating = format === FLOATING_POINT;
      if (isLinear || isFloating) return isLinear && isFloating ? 'merged' : 'raw';
      const mosaic = await tiff.numbers(entries.get(TAG.mosaicSize));
      if (mosaic.some((side) => side !== 2)) return 'raw';
    }
    return null;
  } catch (thrown) {
    if (thrown instanceof RangeError) return null;
    throw thrown;
  } finally {
    reader.close();
  }
}
