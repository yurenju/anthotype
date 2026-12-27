// What the tests of the library share: made-up files and a device that imports.
import type {
  AddedFile,
  AddedFiles,
  Changes,
  FirstBatch,
  NewFile,
  Photo,
  PhotoBatch,
  PhotoRow,
  Upload,
} from '../../shared/library.ts';
import { PART_SIZE, partCount } from '../../shared/library.ts';
import type { Client } from './client.ts';

/** Half past six in the evening, on the wall clock. */
export const EVENING = Date.UTC(2026, 11, 24, 18, 30, 5);

export async function sha256(content: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Bytes that look random, but are the same for the same seed. */
export function createContent(size: number, seed = 1): Uint8Array {
  const content = new Uint8Array(size);
  const numbers = new Uint32Array(content.buffer, 0, size >> 2);
  let state = seed;
  for (let i = 0; i < numbers.length; i++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) | 0;
    numbers[i] = state;
  }
  content.fill(seed, numbers.length * 4);
  return content;
}

let contents = 100;
/** A small file with content of its own. */
export async function createFile(more: Partial<NewFile> = {}, content?: Uint8Array) {
  const bytes = content ?? createContent(1000, ++contents);
  const file: NewFile = {
    hash: await sha256(bytes),
    photoId: crypto.randomUUID(),
    name: 'IMG_0001.JPG',
    size: bytes.length,
    modifiedAt: EVENING - 8 * 3_600_000,
    modifiedOffset: 480,
    kind: 'jpeg',
    displayable: true,
    capturedAt: EVENING,
    utcOffset: null,
    ratio: null,
    details: {},
    ...more,
  };
  return { file, content: bytes };
}

export const read = async <T>(response: Response): Promise<T> => {
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  return response.json();
};
export const codeOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

export const changesPath = (after: number, library: string) =>
  `/api/photos/changes?after=${after}&library=${library}`;

/** One browser, logged in. */
export function createDevice({ request, post }: Client) {
  const send = (method: string, path: string, content: Uint8Array, contentType?: string) =>
    request(path, {
      method,
      body: content,
      headers: {
        'content-length': String(content.length),
        ...(contentType && { 'content-type': contentType }),
      },
    });
  const start = (id: string, hash: string) =>
    request(`/api/uploads/${id}`, { method: 'PUT', body: JSON.stringify({ hash }) });
  const sendPart = (id: string, number: number, content: Uint8Array) =>
    send(
      'PUT',
      `/api/uploads/${id}/parts/${number}`,
      content.subarray((number - 1) * PART_SIZE, number * PART_SIZE),
    );
  const complete = (id: string) => post(`/api/uploads/${id}/complete`);
  const sendFile = (hash: string, content: Uint8Array) =>
    send('PUT', `/api/files/${hash}`, content);
  return {
    request,
    post,
    send,
    start,
    sendPart,
    complete,
    sendFile,
    add: async (files: NewFile[], importId: string = crypto.randomUUID()): Promise<AddedFile[]> =>
      (await read<AddedFiles>(await post('/api/files', { importId, files }))).files,
    /** The original, the way the page is going to do it. */
    async upload(hash: string, content: Uint8Array): Promise<Upload> {
      if (content.length <= PART_SIZE) return read(await sendFile(hash, content));
      const id = crypto.randomUUID();
      const upload = await read<Upload>(await start(id, hash));
      if (upload.state === 'stored') return upload;
      for (let number = 1; number <= partCount(content.length); number++) {
        await read(await sendPart(id, number, content));
      }
      return read(await complete(id));
    },
    first: async () => read<FirstBatch>(await request('/api/photos')),
    more: async (next: string) => read<PhotoBatch>(await request(`/api/photos?before=${next}`)),
    /** `library` comes from the list, unless a test wants another one. */
    changes: async (after: number, library?: string) => {
      const id = library ?? (await read<FirstBatch>(await request('/api/photos'))).library;
      return read<Changes>(await request(changesPath(after, id)));
    },
    photo: async (id: string) => read<Photo>(await request(`/api/photos/${id}`)),
    /** The first batch is enough for most tests. */
    list: async (): Promise<PhotoRow[]> =>
      (await read<FirstBatch>(await request('/api/photos'))).photos,
  };
}
export type Device = ReturnType<typeof createDevice>;
