// Puts EXIF data into files, for tests of the import. Written from the
// specification, not with the code that reads it.

export interface Exif {
  /** `2026:12:24 18:30:05` */
  capturedAt?: string;
  /** `.123` seconds are `123`. */
  fraction?: string;
  /** `+08:00` */
  offset?: string;
  orientation?: number;
  make?: string;
  model?: string;
  aperture?: number;
  iso?: number;
  /** A small JPEG. */
  thumbnail?: Uint8Array;
}

type Field = [tag: number, type: number, count: number, data: Uint8Array];

const ascii = (tag: number, text: string): Field => {
  const data = new TextEncoder().encode(`${text}\0`);
  return [tag, 2, data.length, data];
};
const numbers = (bits: 16 | 32) => (values: number[]) => {
  const data = new DataView(new ArrayBuffer((values.length * bits) / 8));
  for (const [index, value] of values.entries()) {
    if (bits === 16) data.setUint16(index * 2, value, true);
    else data.setUint32(index * 4, value, true);
  }
  return new Uint8Array(data.buffer);
};
const short = numbers(16);
const long = numbers(32);

/** A directory that will be at `at`, followed by its values. */
function directory(fields: Field[], at: number, next = 0): Uint8Array<ArrayBuffer> {
  const sorted = fields.toSorted(([a], [b]) => a - b);
  const start = 2 + sorted.length * 12 + 4;
  const extra: number[] = [];
  const entries = sorted.flatMap(([tag, type, count, data]) => {
    const value = new Uint8Array(4);
    if (data.length <= 4) value.set(data);
    else {
      value.set(long([at + start + extra.length]));
      extra.push(...data, ...(data.length % 2 ? [0] : []));
    }
    return [...short([tag, type]), ...long([count]), ...value];
  });
  return new Uint8Array([...short([sorted.length]), ...entries, ...long([next]), ...extra]);
}

const join = (...pieces: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const joined = new Uint8Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const piece of pieces) {
    joined.set(piece, at);
    at += piece.length;
  }
  return joined;
};

const shotFields = ({ capturedAt, fraction, offset, aperture, iso }: Exif): Field[] => [
  ...(capturedAt ? [ascii(0x9003, capturedAt)] : []),
  ...(fraction ? [ascii(0x9291, fraction)] : []),
  ...(offset ? [ascii(0x9011, offset)] : []),
  ...(aperture ? [[0x829d, 5, 1, long([aperture * 10, 10])] satisfies Field] : []),
  ...(iso ? [[0x8827, 3, 1, short([iso])] satisfies Field] : []),
];
const cameraFields = ({ orientation, make, model }: Exif): Field[] => [
  ...(orientation ? [[0x112, 3, 1, short([orientation])] satisfies Field] : []),
  ...(make ? [ascii(0x10f, make)] : []),
  ...(model ? [ascii(0x110, model)] : []),
];

/** What is inside the EXIF segment of a JPEG, or a RAW file with nothing to draw. */
export function exifBlock(exif: Exif): Uint8Array<ArrayBuffer> {
  const start = new Uint8Array([0x49, 0x49, 42, 0, ...long([8])]);
  const main = (shot: number, thumbnail: number) =>
    directory([...cameraFields(exif), [0x8769, 4, 1, long([shot])]], 8, thumbnail);
  const shotAt = 8 + main(0, 0).length;
  const shot = directory(shotFields(exif), shotAt);
  if (!exif.thumbnail) return join(start, main(shotAt, 0), shot);
  const smallAt = shotAt + shot.length;
  const small = (jpeg: number) =>
    directory(
      [
        [0x103, 3, 1, short([6])],
        [0x201, 4, 1, long([jpeg])],
        [0x202, 4, 1, long([exif.thumbnail?.length ?? 0])],
      ],
      smallAt,
    );
  const jpegAt = smallAt + small(0).length;
  return join(start, main(shotAt, smallAt), shot, small(jpegAt), exif.thumbnail);
}

/** The same JPEG with this EXIF data. It must not have any yet. */
export function jpegWithExif(jpeg: Uint8Array, exif: Exif): Uint8Array<ArrayBuffer> {
  const block = join(new TextEncoder().encode('Exif\0\0'), exifBlock(exif));
  const length = block.length + 2;
  const head = new Uint8Array([0xff, 0xe1, length >> 8, length & 255]);
  return join(jpeg.subarray(0, 2), head, block, jpeg.subarray(2));
}

/**
 * The same little-endian TIFF or RAW with this EXIF data. Its first directory
 * is written again at the end, so everything else stays where it is.
 */
export function tiffWithExif(tiff: Uint8Array, exif: Exif): Uint8Array<ArrayBuffer> {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  const first = view.getUint32(4, true);
  const amount = view.getUint16(first, true);
  const camera = cameraFields(exif);
  const replaced = new Set([0x8769, ...camera.map(([tag]) => tag)]);
  const old: Uint8Array[] = [];
  for (let index = 0; index < amount; index++) {
    const at = first + 2 + index * 12;
    if (!replaced.has(view.getUint16(at, true))) old.push(tiff.subarray(at, at + 12));
  }
  const next = view.getUint32(first + 2 + amount * 12, true);
  const even = join(tiff, new Uint8Array(tiff.length % 2));
  const shot = directory(shotFields(exif), even.length);
  // Values that do not fit go before the directory.
  const values: Uint8Array[] = [];
  let at = even.length + shot.length;
  const added = [...camera, [0x8769, 4, 1, long([even.length])] satisfies Field].map(
    ([tag, type, count, data]) => {
      const value = new Uint8Array(4);
      if (data.length <= 4) value.set(data);
      else {
        const padded = join(data, new Uint8Array(data.length % 2));
        value.set(long([at]));
        values.push(padded);
        at += padded.length;
      }
      return join(short([tag, type]), long([count]), value);
    },
  );
  const tagOf = (entry: Uint8Array) => (entry[0] ?? 0) + (entry[1] ?? 0) * 256;
  const entries = [...old, ...added].toSorted((a, b) => tagOf(a) - tagOf(b));
  const file = join(even, shot, ...values, short([entries.length]), ...entries, long([next]));
  file.set(long([at]), 4);
  return file;
}

/** A TIFF with 16 bits: the left half red, the right half green, as stored. */
export function makeTiff(width: number, height: number, exif: Exif = {}): Uint8Array<ArrayBuffer> {
  const pixels = new Uint8Array(width * height * 6);
  for (let index = 0; index < width * height; index++) {
    pixels.fill(
      255,
      index * 6 + (index % width < width / 2 ? 0 : 2),
      index * 6 + (index % width < width / 2 ? 2 : 4),
    );
  }
  const fields: Field[] = [
    [0x100, 4, 1, long([width])],
    [0x101, 4, 1, long([height])],
    [0x102, 3, 3, short([16, 16, 16])],
    [0x103, 3, 1, short([1])],
    [0x106, 3, 1, short([2])],
    [0x111, 4, 1, long([8])],
    [0x115, 3, 1, short([3])],
    [0x117, 4, 1, long([pixels.length])],
  ];
  const at = 8 + pixels.length;
  const start = new Uint8Array([0x49, 0x49, 42, 0, ...long([at])]);
  return tiffWithExif(join(start, pixels, directory(fields, at)), exif);
}

const box = (type: string, ...content: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const inside = join(...content);
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, inside.length + 8);
  return join(new Uint8Array(size.buffer), new TextEncoder().encode(type), inside);
};

/** How a HEIC says how it stands: quarter turns to the left, and mirrored along an axis. */
export type HeicTurn = { irot: 0 | 1 | 2 | 3 } | { imir: 0 | 1 };

/**
 * The boxes of a HEIC around its EXIF data. There is no picture inside, but it
 * can say that there are `tiles`, which come before the EXIF data, and how the
 * picture stands.
 */
export function makeHeic(
  exif: Exif,
  tiles = 0,
  turns: readonly HeicTurn[] = [],
): Uint8Array<ArrayBuffer> {
  const big = (bits: 16 | 32, ...values: number[]) => {
    const swapped = (bits === 16 ? short : long)(values);
    for (let at = 0; at < swapped.length; at += bits / 8)
      swapped.subarray(at, at + bits / 8).reverse();
    return swapped;
  };
  const bytes = (...values: number[]) => new Uint8Array(values);
  const content = join(bytes(0, 0, 0, 6), new TextEncoder().encode('Exif\0\0'), exifBlock(exif));
  const start = box('ftyp', new TextEncoder().encode('heic'), bytes(0, 0, 0, 0));
  // Everything but number 7, the EXIF data, is a tile.
  const numbered = Array.from({ length: tiles }, (_, index) => index + 8);
  const item = (id: number, type: string) =>
    box('infe', bytes(2, 0, 0, 0), big(16, id, 0), new TextEncoder().encode(`${type}\0`));
  // One item in one piece.
  const place = (id: number, at: number, length: number) =>
    join(big(16, id, 0, 1), big(32, at, length));
  const meta = (at: number) =>
    box(
      'meta',
      bytes(0, 0, 0, 0),
      box(
        'iinf',
        bytes(0, 0, 0, 0),
        big(16, tiles + 1),
        ...numbered.map((id) => item(id, 'hvc1')),
        item(7, 'Exif'),
      ),
      box(
        'iloc',
        // Offsets and lengths with 4 bytes.
        bytes(0, 0, 0, 0, 0x44, 0),
        big(16, tiles + 1),
        ...numbered.map((id) => place(id, 0, 1)),
        place(7, at, content.length),
      ),
      // The picture is number 5. Number 6 is another one, with other properties.
      box('pitm', bytes(0, 0, 0, 0), big(16, 5)),
      box(
        'iprp',
        box(
          'ipco',
          box('irot', bytes(2)),
          box('ispe', bytes(0, 0, 0, 0), big(32, 40, 30)),
          ...turns.map((turn) =>
            'irot' in turn ? box('irot', bytes(turn.irot)) : box('imir', bytes(turn.imir)),
          ),
        ),
        box(
          'ipma',
          bytes(0, 0, 0, 0),
          big(32, 2),
          ...[big(16, 6), bytes(1, 0x81), big(16, 5), bytes(turns.length + 1, 2)],
          bytes(...turns.map((_, index) => 0x80 + index + 3)),
        ),
      ),
    );
  const at = start.length + meta(0).length + 8;
  return join(start, meta(at), box('mdat', content));
}
