// How files of the open photos look without any edits, when this device has made
// it because nobody else had. The cloud gets it, so that no other device has to
// download the original for that. Until then it is only in memory: the original
// stays on this device, so making it again takes no download.
import type { ErrorCode } from '../../../shared/errors.ts';
import { filePreviewPath } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import { Store } from '../store.ts';

/** Each is about as large as a preview, so a phone can keep some of them. */
const MOST = 10;
/** Trying again would change nothing. */
const REFUSED: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'REQUEST_INVALID',
  'REQUEST_TOO_LARGE',
]);

export interface PlainSurroundings {
  trySend: (path: string, init: RequestInit) => Promise<Result<unknown>>;
  digest: (bytes: ArrayBuffer) => Promise<string>;
  /** The network or the login is back. */
  onReady(work: () => void): void;
}

export class PlainPreviews {
  /** By the hash of the file. */
  readonly store = new Store<{ made: ReadonlyMap<string, Blob> }>({ made: new Map() });
  readonly #around: PlainSurroundings;
  readonly #unsent = new Set<string>();
  #sending: Promise<void> | null = null;

  constructor(around: PlainSurroundings) {
    this.#around = around;
    around.onReady(() => void this.send());
  }

  add(hash: string, preview: Blob): void {
    const made = new Map(this.store.get().made).set(hash, preview);
    for (const oldest of [...made.keys()].slice(0, -MOST)) {
      made.delete(oldest);
      this.#unsent.delete(oldest);
    }
    this.#unsent.add(hash);
    this.store.set({ made });
    void this.send();
  }

  /** What the cloud does not have yet. The uploads of the import may still be on their way. */
  send = (): Promise<void> => {
    this.#sending ??= this.#sendAll().finally(() => (this.#sending = null));
    return this.#sending;
  };

  async #sendAll(): Promise<void> {
    const tried = new Set<string>();
    for (;;) {
      const hash = [...this.#unsent].find((other) => !tried.has(other));
      const preview = hash && this.store.get().made.get(hash);
      if (!hash || !preview) return;
      tried.add(hash);
      const body = await preview.arrayBuffer();
      const path = filePreviewPath(hash, await this.#around.digest(body));
      // Someone has logged out.
      if (!this.#unsent.has(hash)) continue;
      const headers = { 'content-type': preview.type };
      const sent = await this.#around.trySend(path, { method: 'PUT', headers, body });
      if (sent.ok || REFUSED.has(sent.error.code)) this.#unsent.delete(hash);
      if (!sent.ok) console.warn(sent.error);
    }
  }

  /** After a logout, nothing stays. */
  clear(): void {
    this.#unsent.clear();
    this.store.set({ made: new Map() });
  }
}
