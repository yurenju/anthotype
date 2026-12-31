// Opens a SQLite file that someone has chosen, only to read it. A catalog may
// have several GB, so SQLite gets the pages that it asks for from a file system
// of our own, and nothing can ever be written.
//
// The last changes may still be in the `-wal` file next to it. SQLite puts them
// together itself. It normally shares an index of that file with other programs,
// which this cannot, but it needs none with an exclusive lock.
import type { Database, Sqlite3Static } from '@sqlite.org/sqlite-wasm';

/** What this needs below the usual API. The package describes some of it wrongly. */
interface LowLevel {
  capi: Record<
    | 'SQLITE_READONLY'
    | 'SQLITE_CANTOPEN'
    | 'SQLITE_NOTFOUND'
    | 'SQLITE_IOERR_READ'
    | 'SQLITE_IOERR_SHORT_READ',
    number
  > & {
    sqlite3_io_methods: new () => Struct;
    sqlite3_vfs: new () => Struct;
    sqlite3_file: (new (at: number) => Struct) & { structInfo: { sizeof: number } };
  };
  wasm: {
    heap8u(): Uint8Array;
    poke(at: number, value: number | bigint, type: 'i32' | 'i64' | 'double'): void;
    cstrToJs(at: number): string | null;
    cstrncpy(to: number, from: number, length: number): number;
  };
  vfs: { installVfs(parts: Record<'io' | 'vfs', object>): void };
}
interface Struct {
  [field: `$${string}`]: number;
  readonly pointer: number;
  dispose(): void;
}

/** Reads synchronously, because SQLite does. */
export interface Source {
  readonly size: number;
  /** Up to `length` bytes. Fewer only at the end. */
  read: (at: number, length: number) => Uint8Array;
}
export interface CatalogFiles {
  catalog: Source;
  /** Null when there is none. */
  wal: Source | null;
}

/** One request to the disk takes longer than reading this much. */
const BLOCK = 256 * 1024;
const MAX_BLOCKS = 128;

/** Keeps what was read last, up to 32 MB. */
export function withBlocks({ size, read }: Source): Source {
  const blocks = new Map<number, Uint8Array>();
  const blockAt = (index: number): Uint8Array => {
    const block = blocks.get(index) ?? read(index * BLOCK, BLOCK);
    // The last one that was used is the last one to go.
    blocks.delete(index);
    blocks.set(index, block);
    const [oldest] = blocks.keys();
    if (blocks.size > MAX_BLOCKS && oldest !== undefined) blocks.delete(oldest);
    return block;
  };
  return {
    size,
    read(at, length) {
      const found = new Uint8Array(Math.max(0, Math.min(length, size - at)));
      for (let filled = 0; filled < found.length;) {
        const from = at + filled;
        const block = blockAt(Math.floor(from / BLOCK));
        const piece = block.subarray(from % BLOCK, (from % BLOCK) + found.length - filled);
        // The file is shorter than it was.
        if (piece.length === 0) return found.subarray(0, filled);
        found.set(piece, filled);
        filled += piece.length;
      }
      return found;
    },
  };
}

const NAME = '/catalog';
const VFS = 'chosen-files';
const EMPTY: Source = { size: 0, read: () => new Uint8Array() };
const DAY = 86_400_000;
/** 1970 as a Julian day. */
const EPOCH = 2_440_587.5;

export function openCatalog(sqlite3: Sqlite3Static, { catalog, wal }: CatalogFiles): Database {
  const { capi, wasm, vfs: systems } = sqlite3 as unknown as LowLevel;
  const files: Record<string, Source> = {
    [NAME]: withBlocks(catalog),
    // SQLite asks for it as soon as the catalog says that it uses one.
    [`${NAME}-wal`]: wal ? withBlocks(wal) : EMPTY,
  };
  const open = new Map<number, Source>();
  // A new function for each place. SQLite calls them by a signature, and one that is
  // used twice keeps that of its first place.
  const fine = () => () => 0;
  const refuse = () => () => capi.SQLITE_READONLY;
  const guard = (work: () => number): number => {
    try {
      return work();
    } catch (thrown) {
      console.warn(thrown);
      return capi.SQLITE_IOERR_READ;
    }
  };

  const io = new capi.sqlite3_io_methods();
  io.$iVersion = 1;
  const vfs = new capi.sqlite3_vfs();
  vfs.$iVersion = 2;
  vfs.$szOsFile = capi.sqlite3_file.structInfo.sizeof;
  vfs.$mxPathname = 64;
  systems.installVfs({
    io: {
      struct: io,
      methods: {
        xClose(file: number) {
          open.delete(file);
          return 0;
        },
        xRead: (file: number, to: number, length: number, at: bigint) =>
          guard(() => {
            const found = open.get(file)?.read(Number(at), length) ?? new Uint8Array();
            const heap = wasm.heap8u();
            heap.set(found, to);
            if (found.length === length) return 0;
            heap.fill(0, to + found.length, to + length);
            return capi.SQLITE_IOERR_SHORT_READ;
          }),
        xWrite: refuse(),
        xTruncate: refuse(),
        xSync: fine(),
        xFileSize(file: number, to: number) {
          wasm.poke(to, BigInt(open.get(file)?.size ?? 0), 'i64');
          return 0;
        },
        xLock: fine(),
        xUnlock: fine(),
        xCheckReservedLock(_: number, to: number) {
          wasm.poke(to, 0, 'i32');
          return 0;
        },
        xFileControl: () => capi.SQLITE_NOTFOUND,
        xSectorSize: () => 4096,
        xDeviceCharacteristics: fine(),
      },
    },
    vfs: {
      struct: vfs,
      name: VFS,
      methods: {
        xOpen(_: number, name: number, file: number, flags: number, to: number) {
          const source = files[wasm.cstrToJs(name) ?? ''];
          if (!source) return capi.SQLITE_CANTOPEN;
          open.set(file, source);
          const struct = new capi.sqlite3_file(file);
          struct.$pMethods = io.pointer;
          struct.dispose();
          if (to) wasm.poke(to, flags, 'i32');
          return 0;
        },
        xDelete: refuse(),
        xAccess(_: number, name: number, _flags: number, to: number) {
          wasm.poke(to, Object.hasOwn(files, wasm.cstrToJs(name) ?? '') ? 1 : 0, 'i32');
          return 0;
        },
        xFullPathname(_: number, name: number, length: number, to: number) {
          wasm.cstrncpy(to, name, length);
          return 0;
        },
        xGetLastError: fine(),
        xCurrentTime(_: number, to: number) {
          wasm.poke(to, EPOCH + Date.now() / DAY, 'double');
          return 0;
        },
        xCurrentTimeInt64(_: number, to: number) {
          wasm.poke(to, BigInt(Date.now() + EPOCH * DAY), 'i64');
          return 0;
        },
      },
    },
  });
  const database = new sqlite3.oo1.DB({ filename: NAME, flags: 'r', vfs: VFS });
  // Before the first read. Sorting must not look for a place on a disk.
  database.exec('PRAGMA locking_mode = exclusive; PRAGMA temp_store = memory');
  return database;
}
