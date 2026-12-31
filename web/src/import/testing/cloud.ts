// The Worker in memory, for unit tests of the page. It follows
// shared/library.ts. What the real one does is tested in worker/tests.
import { createHash } from 'node:crypto';
import type { EditsBatch, FileEdits, SendEdits, SendSteps } from '../../../../shared/edits.ts';
import type { ErrorCode } from '../../../../shared/errors.ts';
import {
  type AddedFile,
  type AddFiles,
  type CheckedFiles,
  type CheckFiles,
  type FileKind,
  type FileState,
  type Flag,
  type NewFile,
  partCount,
  partSize,
  type Photo,
  type StartUpload,
  type Stars,
} from '../../../../shared/library.ts';
import type {
  BringAlbums,
  BringMarks,
  BroughtAlbums,
  BroughtMarks,
  CheckedLightroom,
  CheckLightroom,
  LightroomState,
  WithdrawFile,
  WithdrawnFile,
} from '../../../../shared/lightroom.ts';
import { findPhoto, nameOf, shotOf, startOfSecond } from '../../../../shared/photos.ts';

interface CloudFile {
  photoId: string;
  name: string;
  size: number;
  kind: FileKind;
  capturedAt: number | null;
  /** What was announced last. */
  displayable: boolean;
  importId: string;
  stored: boolean;
}
interface CloudPhoto {
  thumbnail: Blob | null;
  preview: Blob | null;
}

export const sha256 = (content: Uint8Array): string =>
  createHash('sha256').update(content).digest('hex');

export const refusal = (code: ErrorCode, status: number): Response =>
  Response.json({ error: { code, stage: 'test', message: '' } }, { status });

const bytesOf = async (body: BodyInit | null | undefined) =>
  new Uint8Array(await new Response(body ?? null).arrayBuffer());

const isSameSecond = (one: number | null, other: number | null) =>
  one !== null && other !== null && startOfSecond(one) === startOfSecond(other);

/** The steps of one file. */
interface CloudEdits extends Omit<EditsBatch, 'steps' | 'more' | 'library'> {
  ids: string[];
  /** Also those that arrived early. */
  contents: Map<string, { id: string }>;
  /** What the library shows of it, or null for the original. */
  look: { thumbnail: string; preview: string; ratio: number } | null;
}
interface FakeAlbum {
  name: string;
  deleted: boolean;
  cover: string | null;
  /** False: someone has taken it out. */
  photos: Map<string, boolean>;
}
/** In one answer. */
const BATCH = 3;

type Answer = (init: RequestInit) => Response | Promise<Response>;

export class FakeCloud {
  readonly files = new Map<string, CloudFile>();
  readonly photos = new Map<string, CloudPhoto>();
  /** The previews of single files, by their hash. */
  readonly filePreviews = new Map<string, Blob>();
  /** By the hash of the file, like the real one. */
  readonly edits = new Map<string, CloudEdits>();
  /** The ids of photos in the trash. */
  readonly trashed = new Set<string>();
  /** Someone has deleted these for good. */
  readonly #erased = new Set<string>();
  /** The hashes of their files. */
  readonly #erasedFiles = new Set<string>();
  /** What is said about each photo. */
  readonly marks = new Map<string, { flag: Flag; stars: Stars }>();
  /** The hash of the file of each photo that Lightroom has said something about. */
  readonly brought = new Map<string, string>();
  /** Of these, the albums or the direction had their turn. */
  readonly broughtAlbums = new Set<string>();
  readonly turned = new Set<string>();
  /** Only what came from there. */
  readonly lightroomAlbums = new Map<string, FakeAlbum>();
  /** Which album one of Lightroom has become. */
  readonly #becameAlbum = new Map<string, string>();
  /** It is from before there were albums and directions. */
  isOld = false;
  /** Which imports have announced a file of each photo. */
  readonly imports = new Map<string, Set<string>>();
  /** Another one after an older copy of the database was put back. */
  libraryId = 'library';
  change = 0;
  readonly #previews = new Map<string, string>();
  readonly #uploads = new Map<string, { hash: string; parts: Map<number, Uint8Array> }>();
  /** `PUT /api/files/…`, in the order in which they arrived. */
  readonly requests: string[] = [];
  isOnline = true;
  isLoggedIn = true;
  readonly #overrides: { pattern: RegExp; answer: Answer; times: number }[] = [];
  /** Goes up when something happens here. */
  activity = 0;

  /**
   * Answers these requests in another way, until the returned function is
   * called. The last one counts first.
   */
  override(pattern: RegExp, answer: Answer, times = Number.POSITIVE_INFINITY): () => void {
    const override = { pattern, answer, times };
    this.#overrides.unshift(override);
    return () => (override.times = 0);
  }

  readonly #held: { pattern: RegExp; until: Promise<void> }[] = [];
  /** The answers only arrive when the returned function is called. The work is done before that. */
  hold(pattern: RegExp): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#held.push({ pattern, until: promise });
    return () => {
      this.#held.splice(0);
      resolve();
    };
  }

  count = (pattern: RegExp): number =>
    this.requests.filter((request) => pattern.test(request)).length;

  /** The names of files whose original is safe. */
  get stored(): string[] {
    return [...this.files.values()].filter(({ stored }) => stored).map(({ name }) => name);
  }
  /** All of it is gone at once. */
  erase(photoId: string): void {
    this.#erased.add(photoId);
    this.trashed.delete(photoId);
    this.photos.delete(photoId);
    for (const [hash, file] of this.files) {
      if (file.photoId !== photoId) continue;
      this.files.delete(hash);
      this.edits.delete(hash);
      this.#erasedFiles.add(hash);
    }
  }
  photoOf(name: string): CloudPhoto | undefined {
    const file = [...this.files.values()].find((file) => file.name === name);
    return file && this.photos.get(file.photoId);
  }

  /** Takes the place of the one of the browser. */
  readonly fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const request = `${init.method ?? 'GET'} ${input as string}`;
    this.activity++;
    const { signal } = init;
    const aborted = new Promise<never>((_, reject) => {
      const stop = () => reject(new DOMException('aborted', 'AbortError'));
      if (signal?.aborted) stop();
      signal?.addEventListener('abort', stop);
    });
    aborted.catch(() => {});
    try {
      const held = this.#held.find(({ pattern }) => pattern.test(request));
      const answer = this.#answer(request, init).then(async (response) => {
        await held?.until;
        return response;
      });
      return await Promise.race([aborted, answer]);
    } finally {
      this.activity++;
    }
  };

  async #answer(request: string, init: RequestInit): Promise<Response> {
    if (!this.isOnline) throw new TypeError('Failed to fetch');
    this.requests.push(request);
    const override = this.#overrides.find(
      ({ pattern, times }) => times > 0 && pattern.test(request),
    );
    if (override) {
      override.times--;
      return override.answer(init);
    }
    if (request === 'GET /api/login') {
      return Response.json({ state: this.isLoggedIn ? 'logged-in' : 'login' });
    }
    if (!this.isLoggedIn) return refusal('LOGIN_REQUIRED', 401);
    const { pathname, searchParams } = new URL(request.split(' ')[1] ?? '', 'http://localhost');
    const [, , kind, id = '', action, number] = pathname.split('/');
    const body = await bytesOf(init.body);
    const json = <T>() => JSON.parse(Buffer.from(body).toString()) as T;
    if (kind === 'files' && id === 'check') return this.#check(json<CheckFiles>());
    if (kind === 'files' && !id) return this.#add(json<AddFiles>());
    if (kind === 'files' && action === 'edits') {
      if (!this.files.has(id)) return refusal('FILE_UNKNOWN', 404);
      if (number === 'steps') return this.#stageSteps(id, json<SendSteps>());
      if (number) return this.#setPicture(id, number, searchParams, body);
      if (request.startsWith('PUT')) return this.#storeEdits(id, json<SendEdits>());
      const known = searchParams.get('known')?.split(',') ?? [];
      return this.#readEdits(id, Number(searchParams.get('from')), known);
    }
    if (kind === 'files' && action === 'preview') {
      if (!this.files.has(id)) return refusal('FILE_UNKNOWN', 404);
      if (!this.filePreviews.has(id)) this.filePreviews.set(id, new Blob([body]));
      return Response.json({ image: sha256(body).slice(0, 8) });
    }
    if (kind === 'lightroom' && id === 'check') return this.#checkLightroom(json());
    if (kind === 'lightroom' && id === 'withdraw') return this.#withdraw(json());
    if (kind === 'lightroom' && id === 'albums') return this.#bringAlbums(json());
    if (kind === 'lightroom') return this.#bringMarks(json());
    if (kind === 'files') return this.#store(id, body, searchParams.get('photo'));
    if (kind === 'trash') {
      const change = Number(searchParams.get('after') ?? this.change);
      const nothing = {
        ...{ library: this.libraryId, change, photos: [] },
        next: null,
        more: false,
      };
      return Response.json(nothing);
    }
    if (kind === 'photos' && request.startsWith('GET')) return this.#readPhoto(id, number);
    if (kind === 'photos') return this.#setImage(id, action ?? '', searchParams, init, body);
    if (kind === 'uploads' && !action) return this.#start(id, json<StartUpload>());
    if (kind === 'uploads') return this.#continue(id, Number(number), body);
    return refusal('NOT_FOUND', 404);
  }

  #checkLightroom({ photos, albums = [] }: CheckLightroom): Response {
    const stateOf = (id: string, asked: string | null): LightroomState => {
      const before = this.brought.get(id);
      const hash = before ?? asked ?? '';
      const file = this.files.get(hash);
      if (!file) return before || this.#erasedFiles.has(hash) ? 'removed' : 'new';
      if (this.trashed.has(file.photoId)) return file.stored ? 'removed' : 'waiting-in-trash';
      return file.stored ? 'stored' : 'waiting';
    };
    const checked = photos.map(({ id, hash: asked }) => {
      const base = { state: stateOf(id, asked), isMarked: this.brought.has(id) };
      if (this.isOld) return base;
      const hash = this.brought.get(id) ?? asked ?? '';
      const file = this.files.get(hash);
      return {
        ...base,
        ...{ hasAlbums: this.broughtAlbums.has(id), isTurned: this.turned.has(id) },
        file: file ? { hash, size: file.size, photo: file.photoId } : null,
      };
    });
    if (this.isOld) return Response.json({ photos: checked } satisfies CheckedLightroom);
    const deletedAlbums = albums.filter(
      (id) => this.lightroomAlbums.get(this.#becameAlbum.get(id) ?? '')?.deleted,
    );
    return Response.json({ photos: checked, deletedAlbums } satisfies CheckedLightroom);
  }

  #bringAlbums({ albums, photos }: BringAlbums): Response {
    const unknown: string[] = [];
    for (const { id, albums: own } of photos) {
      const photo = this.files.get(this.brought.get(id) ?? '')?.photoId;
      if (this.broughtAlbums.has(id)) continue;
      if (photo === undefined) {
        unknown.push(id);
        continue;
      }
      this.broughtAlbums.add(id);
      for (const { id: mine, name, album } of albums.filter(({ id }) => own.includes(id))) {
        const same = [...this.lightroomAlbums].find(
          ([, other]) => other.name === name && !other.deleted,
        );
        const known = this.#becameAlbum.get(mine) ?? same?.[0] ?? album;
        this.#becameAlbum.set(mine, known);
        const made = this.lightroomAlbums.get(known) ?? {
          ...{ name, deleted: false, cover: null, photos: new Map() },
        };
        this.lightroomAlbums.set(known, made);
        if (!made.deleted && !made.photos.has(photo)) made.photos.set(photo, true);
      }
    }
    const filled = albums.flatMap(({ id, cover }) => {
      const known = this.#becameAlbum.get(id) ?? '';
      const album = this.lightroomAlbums.get(known);
      if (!album || album.deleted) return [];
      const photo = this.files.get(this.brought.get(cover ?? '') ?? '')?.photoId ?? '';
      if (album.photos.get(photo)) album.cover ??= photo;
      return [known];
    });
    return Response.json({ unknown, albums: [...new Set(filled)] } satisfies BroughtAlbums);
  }
  /** The names of the files in each album, without those that are deleted. */
  albumsByName(): Record<string, string[]> {
    const nameOf = (photo: string) =>
      [...this.files.values()].find(({ photoId }) => photoId === photo)?.name ?? '';
    return Object.fromEntries(
      [...this.lightroomAlbums.values()]
        .filter(({ deleted }) => !deleted)
        .map(({ name, photos }) => [
          name,
          [...photos].flatMap(([photo, isIn]) => (isIn ? [nameOf(photo)] : [])).toSorted(),
        ]),
    );
  }

  /** The photo, or its preview of this name. */
  #readPhoto(id: string, name: string | undefined): Response {
    const photo = this.photos.get(id);
    if (this.#erased.has(id)) return refusal('PHOTO_ERASED', 410);
    if (!photo) return refusal('NOT_FOUND', 404);
    if (name) return photo.preview ? new Response(photo.preview) : refusal('NOT_FOUND', 404);
    const files = [...this.files].filter(([, { photoId }]) => photoId === id);
    const own = photo.preview && [...this.filePreviews].find(([, blob]) => blob === photo.preview);
    const answer = {
      id,
      originalPreview: photo.preview ? 'original' : null,
      files: files.map(([hash, { name, kind, stored, displayable }]) => {
        const { revision = 0, current = 0, editedAt = 0, look } = this.edits.get(hash) ?? {};
        const edits: FileEdits | null = revision
          ? { revision, current, editedAt, look: look ? { ...look, color: 0 } : null }
          : null;
        const preview = own?.[0] === hash ? 'original' : null;
        return { hash, name, kind, stored, displayable, preview, edits };
      }),
    };
    return Response.json(answer as Partial<Photo>);
  }

  #withdraw({ hash, importId }: WithdrawFile): Response {
    const answer = (state: WithdrawnFile['state']) => Response.json({ state });
    const file = this.files.get(hash);
    if (!file) return answer('withdrawn');
    if (file.stored) return answer('stored');
    const isMine = [...(this.imports.get(file.photoId) ?? [])].join() === importId;
    if (!isMine || this.trashed.has(file.photoId)) return answer('kept');
    this.files.delete(hash);
    for (const [id, brought] of this.brought) {
      if (brought !== hash) continue;
      this.brought.delete(id);
      this.turned.delete(id);
    }
    const isLast = ![...this.files.values()].some(({ photoId }) => photoId === file.photoId);
    if (isLast) this.photos.delete(file.photoId);
    return answer('withdrawn');
  }

  /** Simpler than the real one: the second file of a photo only fills in what is missing. */
  #bringMarks({ photos }: BringMarks): Response {
    const unknown: string[] = [];
    for (const { id, hash, flag, stars, turned } of photos) {
      const photoId = this.files.get(hash)?.photoId;
      if (turned && (this.brought.has(id) || photoId !== undefined)) this.turned.add(id);
      if (this.brought.has(id)) continue;
      if (photoId === undefined) unknown.push(id);
      else {
        this.brought.set(id, hash);
        const now = this.marks.get(photoId) ?? { flag: 0, stars: 0 };
        this.marks.set(photoId, { flag: now.flag || flag, stars: now.stars || stars });
      }
    }
    return Response.json({ unknown } satisfies BroughtMarks);
  }
  lightroomMarks(name: string): [Flag, Stars] | null {
    const file = [...this.files.values()].find((file) => file.name === name);
    const marks = file && this.marks.get(file.photoId);
    return marks ? [marks.flag, marks.stars] : null;
  }

  #check({ files }: CheckFiles): Response {
    const known = files.map((file) =>
      'hash' in file
        ? this.files.get(file.hash)
        : [...this.files.values()].find(
            ({ name, size, capturedAt }) =>
              name === nameOf(file.name) &&
              size === file.size &&
              isSameSecond(capturedAt, file.capturedAt),
          ),
    );
    // For content that nobody has sent, the same shot in the same second. A
    // photo in the trash comes last.
    const partners = files.map(({ name = '', capturedAt = null }) => {
      const alike = [...this.files.values()].filter(
        (other) =>
          shotOf(other.name) === shotOf(name) && isSameSecond(other.capturedAt, capturedAt),
      );
      return (alike.find(({ photoId }) => !this.trashed.has(photoId)) ?? alike[0])?.photoId ?? null;
    });
    const photos = files.map((file, index) => {
      if (known[index] || !('hash' in file)) return known[index]?.photoId ?? null;
      const partner = partners[index] ?? null;
      return partner !== null && this.trashed.has(partner) ? null : partner;
    });
    const states = known.map((file): FileState =>
      file ? (file.stored ? 'stored' : 'waiting') : 'new',
    );
    // The same shot is enough to say that a photo is in the trash.
    const trashed = files.map((_, index) => {
      const photoId = known[index]?.photoId ?? partners[index] ?? '';
      return this.trashed.has(photoId) ? photoId : null;
    });
    const erased = files.flatMap((file) =>
      'hash' in file && this.#erasedFiles.has(file.hash) && !this.files.has(file.hash)
        ? [file.hash]
        : [],
    );
    return Response.json({ files: states, photos, trashed, erased } satisfies CheckedFiles);
  }

  /** The hash of the file of a photo that the library shows. Null for the original. */
  shownFile(photoId: string): string | null {
    const [last] = [...this.edits]
      .filter(([hash, { look, current }]) => {
        return look && current > 0 && this.files.get(hash)?.photoId === photoId;
      })
      .toSorted(([, a], [, b]) => b.editedAt - a.editedAt);
    return last?.[0] ?? null;
  }
  #editsOf(hash: string): CloudEdits {
    const none = {
      revision: 0,
      write: null,
      current: 0,
      editedAt: 0,
      ids: [],
      pictured: null,
      look: null,
    };
    const edits = this.edits.get(hash) ?? { ...none, contents: new Map() };
    this.edits.set(hash, edits);
    return edits;
  }
  #readEdits(hash: string, from: number, known: string[]): Response {
    const { ids, contents, look: _, ...edits } = this.#editsOf(hash);
    const steps = ids.slice(from, from + BATCH).map((id) => contents.get(id));
    const library = this.libraryId;
    const more = from + BATCH < ids.length;
    const batch: EditsBatch = { library, ...edits, steps, more };
    const isKnown = edits.write !== null && known.includes(edits.write);
    return Response.json(isKnown ? { ...batch, steps: [], more: false } : batch);
  }
  #stageSteps(hash: string, { steps }: SendSteps): Response {
    const { contents } = this.#editsOf(hash);
    for (const step of steps) if (!contents.has(step.id)) contents.set(step.id, step);
    return Response.json({});
  }
  #storeEdits(hash: string, { write, after, keep, ids, steps, ...to }: SendEdits): Response {
    const edits = this.#editsOf(hash);
    const { revision, contents, pictured } = edits;
    const library = this.libraryId;
    if (edits.write === write) return Response.json({ revision, library, pictured });
    if (edits.write !== after) return refusal('EDITS_CONFLICT', 409);
    const all = new Map([...steps.map((step) => [step.id, step] as const), ...contents]);
    const next = [...edits.ids.slice(0, keep), ...ids];
    if (next.some((id) => !all.has(id))) return refusal('EDITS_INCOMPLETE', 409);
    this.edits.set(hash, {
      ...edits,
      ...to,
      write,
      revision: revision + 1,
      ids: next,
      contents: all,
    });
    return Response.json({ revision: revision + 1, library, pictured });
  }

  #setPicture(hash: string, kind: string, query: URLSearchParams, content: Uint8Array): Response {
    const edits = this.#editsOf(hash);
    const text = Buffer.from(content).toString();
    if (kind !== 'pictures' && sha256(content) !== query.get('hash')) {
      return refusal('UPLOAD_CORRUPT', 422);
    }
    if (kind === 'preview') {
      this.#previews.set(sha256(content).slice(0, 8), text);
      return Response.json({ image: sha256(content).slice(0, 8) });
    }
    const step = query.get('step');
    if (step !== edits.ids[edits.current]) return refusal('EDITS_CONFLICT', 409);
    edits.pictured = step;
    const preview = this.#previews.get(query.get('preview') ?? '') ?? '';
    edits.look =
      kind === 'pictures' ? null : { thumbnail: text, preview, ratio: Number(query.get('ratio')) };
    return Response.json({});
  }

  #add({ importId, files }: AddFiles): Response {
    // Those with a capture time first, like the real one.
    const order = files.toSorted(
      (a, b) => Number(a.capturedAt === null) - Number(b.capturedAt === null),
    );
    return Response.json({ files: order.map((file) => this.announce(file, importId)) });
  }

  announce(file: NewFile, importId = 'import'): AddedFile {
    const { hash, name, size, kind, capturedAt, displayable, belongsTo = '' } = file;
    const gone = file.orNew ? [file.photoId] : [belongsTo, file.photoId];
    const erased = gone.find((id) => this.#erased.has(id));
    if (erased) {
      const nothing = { stored: false, thumbnail: false, preview: false };
      return { hash, photoId: erased, ...nothing, erased: true };
    }
    const before = this.files.get(hash);
    const photoId = before?.photoId ?? this.#partnerOf(file, importId) ?? file.photoId;
    const stored = before?.stored ?? false;
    this.imports.set(photoId, (this.imports.get(photoId) ?? new Set()).add(importId));
    // Like the real one, which only takes over whether it can be drawn.
    const first = before ?? { name, size, kind, capturedAt };
    this.files.set(hash, { ...first, photoId, displayable, stored, importId });
    const photo = this.photos.get(photoId) ?? { thumbnail: null, preview: null };
    if (file.giveBack) this.trashed.delete(photoId);
    this.photos.set(photoId, photo);
    return {
      ...{ hash, photoId, stored },
      ...{ thumbnail: photo.thumbnail !== null, preview: photo.preview !== null },
      ...(this.trashed.has(photoId) && { trashed: true }),
    };
  }

  #partnerOf(file: NewFile, importId: string): string | undefined {
    if (file.belongsTo && this.trashed.has(file.belongsTo)) return file.belongsTo;
    const photos = [...Map.groupBy(this.files.values(), ({ photoId }) => photoId)].map(
      ([photoId, files]) => ({
        photoId,
        names: files.map(({ name }) => name),
        capturedAt: files.find(({ capturedAt }) => capturedAt !== null)?.capturedAt ?? null,
        sameImport: files.some((other) => other.importId === importId),
      }),
    );
    const kept = photos.filter(({ photoId }) => !this.trashed.has(photoId));
    const partner = findPhoto(file, kept) ?? (file.giveBack ? findPhoto(file, photos) : null);
    return partner?.photoId;
  }

  #unknown = (photo: string | null | undefined): Response =>
    this.#erased.has(photo ?? '') ? refusal('PHOTO_ERASED', 410) : refusal('FILE_UNKNOWN', 404);

  #store(hash: string, content: Uint8Array, photo: string | null = null): Response {
    const file = this.files.get(hash);
    if (!file) return this.#unknown(photo);
    if (sha256(content) !== hash) return refusal('UPLOAD_CORRUPT', 422);
    file.stored = true;
    return Response.json({ state: 'stored' });
  }

  #start(id: string, { hash, photo: photoId }: StartUpload): Response {
    const file = this.files.get(hash);
    if (!file) return this.#unknown(photoId);
    if (file.stored) return Response.json({ state: 'stored' });
    const upload = this.#uploads.get(id) ?? { hash, parts: new Map<number, Uint8Array>() };
    this.#uploads.set(id, upload);
    return Response.json({
      state: 'open',
      parts: [...upload.parts.keys()].toSorted((a, b) => a - b),
    });
  }

  /** A part, or without a number the end. */
  #continue(id: string, number: number, body: Uint8Array): Response {
    const upload = this.#uploads.get(id);
    const size = this.files.get(upload?.hash ?? '')?.size ?? 0;
    if (!upload) return refusal('UPLOAD_GONE', 410);
    if (number) {
      if (body.length !== partSize(size, number)) return refusal('UPLOAD_CORRUPT', 422);
      upload.parts.set(number, body);
      return Response.json({ state: 'open', parts: [...upload.parts.keys()] });
    }
    if (upload.parts.size < partCount(size)) return refusal('UPLOAD_INCOMPLETE', 409);
    this.#uploads.delete(id);
    const parts = [...upload.parts].toSorted(([a], [b]) => a - b).map(([, part]) => part);
    return this.#store(upload.hash, Buffer.concat(parts));
  }

  #setImage(
    id: string,
    kind: string,
    query: URLSearchParams,
    { headers }: RequestInit,
    content: Uint8Array<ArrayBuffer>,
  ): Response {
    const photo = this.photos.get(id);
    if (this.#erased.has(id)) return refusal('PHOTO_ERASED', 410);
    if (!photo) return refusal('NOT_FOUND', 404);
    const type = new Headers(headers).get('content-type') ?? '';
    const isComplete = kind === 'preview' || Number(query.get('ratio')) > 0;
    if (query.get('hash') !== sha256(content) || !isComplete) {
      return refusal('REQUEST_INVALID', 400);
    }
    const image = new Blob([content], { type });
    photo[kind as 'thumbnail' | 'preview'] = image;
    const file = query.get('file');
    if (kind === 'preview' && file) this.filePreviews.set(file, image);
    return Response.json({});
  }
}
