// The folders that someone has chosen. Everything here only reads.
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';

/** The parts of the handles of the browser that this needs, so that a test can have its own. */
export interface FolderHandle {
  readonly kind: 'directory';
  readonly name: string;
  entries(): AsyncIterable<[string, FolderHandle | FileHandle]>;
  getDirectoryHandle(name: string): Promise<FolderHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  queryPermission(options: { mode: 'read' }): Promise<PermissionState>;
  /** Only right after someone has pressed something. */
  requestPermission(options: { mode: 'read' }): Promise<PermissionState>;
}
export interface FileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
}

const problem = (code: ErrorCode, thrown: unknown) =>
  failed(new AppError({ code, stage: 'folder', message: String(thrown) }));

/** What is directly in it. The folders next to a catalog have very many files, so nobody looks there. */
async function tryList(folder: FolderHandle): Promise<Result<Map<string, 'file' | 'directory'>>> {
  try {
    const names = new Map<string, 'file' | 'directory'>();
    for await (const [name, { kind }] of folder.entries()) names.set(name, kind);
    return ok(names);
  } catch (thrown) {
    return problem('FILE_UNREADABLE', thrown);
  }
}

// -- The catalog --

export interface CatalogFolder {
  folder: FolderHandle;
  /** The names of the catalogs in it. */
  catalogs: string[];
}

export async function tryFindCatalogs(folder: FolderHandle): Promise<Result<CatalogFolder>> {
  const names = await tryList(folder);
  if (!names.ok) return names;
  const catalogs = [...names.value]
    .filter(([name, kind]) => kind === 'file' && /^[^.].*\.lrcat$/i.test(name))
    .map(([name]) => name)
    .toSorted();
  if (catalogs.length === 0) return problem('CATALOG_MISSING', 'no .lrcat');
  return ok({ folder, catalogs });
}

/** Looks again, because someone may have closed Lightroom in the meantime, or opened it. */
export async function tryOpenCatalogFiles(
  folder: FolderHandle,
  name: string,
): Promise<Result<{ catalog: File; wal: File | null }>> {
  const names = await tryList(folder);
  if (!names.ok) return names;
  const open = async (end: string) =>
    names.value.get(name + end) === 'file'
      ? await (await folder.getFileHandle(name + end)).getFile()
      : null;
  try {
    // Lightroom removes the lock when it closes.
    if (names.value.has(`${name}.lock`)) return problem('CATALOG_OPEN', 'locked');
    // It is only there while something is being written, or after a crash.
    const journal = await open('-journal');
    if (journal && journal.size > 0) return problem('CATALOG_OPEN', 'not finished');
    const catalog = await open('');
    if (!catalog) return problem('CATALOG_MISSING', 'it is gone');
    return ok({ catalog, wal: await open('-wal') });
  } catch (thrown) {
    return problem('CATALOG_UNREADABLE', thrown);
  }
}

// -- The photos --

const partsOf = (path: string): string[] => path.split(/[/\\]/).filter(Boolean);
/** Windows and macOS do not care about capitals, and macOS writes accents in another way. */
const plain = (name: string): string => name.normalize('NFC').toLowerCase();

/** Opens folders by the names that the catalog knows, and remembers what is in them. */
export class PhotoFolder {
  readonly root: FolderHandle;
  /** By their path. Null: it is not there. */
  readonly #folders = new Map<string, Promise<FolderHandle | null>>();
  readonly #names = new Map<string, Promise<Map<string, string>>>();

  constructor(root: FolderHandle) {
    this.root = root;
  }

  #folder(parts: readonly string[]): Promise<FolderHandle | null> {
    if (parts.length === 0) return Promise.resolve(this.root);
    const key = plain(parts.join('/'));
    const known = this.#folders.get(key);
    if (known) return known;
    const find = async () => {
      const above = await this.#folder(parts.slice(0, -1));
      const name = parts.at(-1) as string;
      if (!above) return null;
      const real = (await this.#namesIn(parts.slice(0, -1))).get(plain(name));
      return real === undefined ? null : above.getDirectoryHandle(real).catch(() => null);
    };
    const found = find();
    this.#folders.set(key, found);
    return found;
  }

  /** The real names of everything in a folder, by the plain ones. */
  #namesIn(parts: readonly string[]): Promise<Map<string, string>> {
    const key = plain(parts.join('/'));
    const known = this.#names.get(key);
    if (known) return known;
    const list = async () => {
      const folder = await this.#folder(parts);
      const names = folder && (await tryList(folder));
      return new Map(names?.ok ? [...names.value.keys()].map((name) => [plain(name), name]) : []);
    };
    const names = list();
    this.#names.set(key, names);
    return names;
  }

  /** The path as it really is, or null when the file is not there. Does not open it. */
  async find(path: string): Promise<string | null> {
    const parts = partsOf(path);
    const name = (await this.#namesIn(parts.slice(0, -1))).get(plain(parts.at(-1) ?? ''));
    return name === undefined ? null : [...parts.slice(0, -1), name].join('/');
  }

  async tryOpen(path: string): Promise<Result<File>> {
    const parts = partsOf(path);
    try {
      const folder = await this.#folder(parts.slice(0, -1));
      const name = parts.at(-1);
      if (!folder || !name) return problem('DEVICE_FILE_MISSING', 'the folder is gone');
      return ok(await (await folder.getFileHandle(name)).getFile());
    } catch (thrown) {
      return problem('DEVICE_FILE_MISSING', thrown);
    }
  }

  /** The disk may be back. */
  forget(): void {
    this.#folders.clear();
    this.#names.clear();
  }
}

/**
 * Where the files of a root are. Someone may have chosen a folder above it, and
 * then the rest of the path that Lightroom knows leads there.
 */
export async function findRoot(chosen: FolderHandle, path: string): Promise<FolderHandle> {
  const parts = partsOf(path);
  const at = parts.findLastIndex((part) => plain(part) === plain(chosen.name));
  let folder = chosen;
  for (const part of at < 0 ? [] : parts.slice(at + 1)) {
    const next = await folder.getDirectoryHandle(part).catch(() => null);
    if (!next) return chosen;
    folder = next;
  }
  return folder;
}

export const mayRead = async (folder: FolderHandle): Promise<boolean> =>
  (await folder.queryPermission({ mode: 'read' }).catch(() => 'denied')) === 'granted';
/** Whether it is there at all: a disk may have been taken away. */
export async function isThere(folder: FolderHandle): Promise<boolean> {
  try {
    for await (const _ of folder.entries()) return true;
    return true;
  } catch {
    return false;
  }
}
