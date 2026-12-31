// A folder of a computer, in memory. A test can take it away, or the permission
// to read it. It can only be read, like the real one: anything else would throw.
import type { FileHandle, FolderHandle } from '../folders.ts';

type Content = string | Uint8Array<ArrayBuffer>;
export type MadeFiles = Record<string, Content>;

const notFound = () => new DOMException('not found', 'NotFoundError');

export class FakeFolder implements FolderHandle {
  readonly kind = 'directory';
  readonly name: string;
  readonly #inside = new Map<string, FakeFolder | FileHandle>();
  readonly #above: FakeFolder | null;
  permission: PermissionState = 'granted';
  /** What someone answers when the browser asks. */
  answer: PermissionState = 'granted';
  /** The disk is not connected. */
  isGone = false;
  /** How often a folder was listed or a file opened. */
  reads = 0;
  asked = 0;

  /** The names may have folders. */
  constructor(name: string, files: MadeFiles = {}, above: FakeFolder | null = null) {
    this.name = name;
    this.#above = above;
    for (const [path, content] of Object.entries(files)) this.put(path, content);
  }

  get #top(): FakeFolder {
    return this.#above ? this.#above.#top : this;
  }

  put(path: string, content: Content, modifiedAt = Date.UTC(2026, 11, 24)): void {
    const [first = '', ...rest] = path.split('/');
    if (rest.length === 0) {
      const file = new File([content], first, { lastModified: modifiedAt });
      const getFile = async () => {
        this.#check();
        return file;
      };
      this.#inside.set(first, { kind: 'file', name: first, getFile });
      return;
    }
    const inside = this.#inside.get(first);
    const folder = inside instanceof FakeFolder ? inside : new FakeFolder(first, {}, this);
    this.#inside.set(first, folder);
    folder.put(rest.join('/'), content, modifiedAt);
  }
  remove(path: string): void {
    const [first = '', ...rest] = path.split('/');
    const inside = this.#inside.get(first);
    if (rest.length > 0 && inside instanceof FakeFolder) inside.remove(rest.join('/'));
    else this.#inside.delete(first);
  }

  #check(): void {
    const top = this.#top;
    top.reads++;
    if (top.permission !== 'granted') throw new DOMException('not allowed', 'NotAllowedError');
    if (top.isGone) throw notFound();
  }

  async *entries(): AsyncGenerator<[string, FakeFolder | FileHandle]> {
    this.#check();
    yield* this.#inside;
  }
  async getDirectoryHandle(name: string): Promise<FakeFolder> {
    this.#check();
    const inside = this.#inside.get(name);
    if (!(inside instanceof FakeFolder)) throw notFound();
    return inside;
  }
  async getFileHandle(name: string): Promise<FileHandle> {
    this.#check();
    const inside = this.#inside.get(name);
    if (!inside || inside instanceof FakeFolder) throw notFound();
    return inside;
  }
  queryPermission = async (): Promise<PermissionState> => this.#top.permission;
  requestPermission = async (): Promise<PermissionState> => {
    const top = this.#top;
    top.asked++;
    if (top.permission === 'prompt') top.permission = top.answer;
    return top.permission;
  };
}
