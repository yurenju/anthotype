// Deleting for good: what goes away, what never may, and every point at which
// it can stop.
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  AddedFile,
  AddedFiles,
  CheckedFiles,
  ErasedPhotos,
  ErasingPhotos,
  FirstTrashBatch,
  NewFile,
  PhotoUpdate,
  UpdatedPhotos,
} from '../../shared/library.ts';
import { PART_SIZE } from '../../shared/library.ts';
import { LEASE, tryRemoveStray } from '../src/library/erase.ts';
import { createLoggedIn } from './client.ts';
import {
  codeOf,
  createContent,
  createDevice,
  createFile,
  type Device,
  EVENING,
  read,
  sha256,
} from './photos.ts';

/** What the next requests do instead, to stop them or to do something in between. */
let around: {
  put?: (put: () => Promise<unknown>, key: string) => Promise<unknown>;
  remove?: (remove: () => Promise<unknown>, keys: string[]) => Promise<unknown>;
  list?: () => void;
  batch?: (batch: () => Promise<unknown>, sql: string) => Promise<unknown>;
};
const wrap = <T extends object>(target: T, own: Partial<Record<keyof T, unknown>>): T =>
  new Proxy(target, {
    get: (_, key) => {
      if (Object.hasOwn(own, key)) return own[key as keyof T];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
const FILES = wrap(env.FILES, {
  put: (key: string, ...rest: [never]) => {
    const put = () => env.FILES.put(key, ...rest);
    return around.put ? around.put(put, key) : put();
  },
  delete: (keys: string | string[]) => {
    const remove = () => env.FILES.delete(keys);
    return around.remove ? around.remove(remove, [keys].flat()) : remove();
  },
  list: (options: R2ListOptions) => {
    around.list?.();
    return env.FILES.list(options);
  },
});
const texts = new WeakMap<object, string>();
const DB = wrap(env.DB, {
  prepare: (sql: string) => {
    const statement = env.DB.prepare(sql);
    texts.set(statement, sql);
    return wrap(statement, {
      bind: (...values: unknown[]) => {
        const bound = statement.bind(...values);
        texts.set(bound, sql);
        return bound;
      },
    });
  },
  batch: (statements: D1PreparedStatement[]) => {
    const sql = statements.map((one) => texts.get(one) ?? '').join(';');
    const run = () => env.DB.batch(statements);
    return around.batch ? around.batch(run, sql) : run();
  },
});

let device: Device;
beforeEach(async () => {
  around = {};
  device = createDevice(await createLoggedIn({ DB, FILES }));
});
afterEach(() => vi.useRealTimers());

const update = async (...photos: PhotoUpdate[]) =>
  read<UpdatedPhotos>(
    await device.request('/api/photos', { method: 'PATCH', body: JSON.stringify({ photos }) }),
  );
const begin = async (...photos: string[]) =>
  read<ErasingPhotos>(await device.post('/api/trash/erase', { photos }));
const goOn = () => device.post('/api/trash/erase/continue');
const erase = async (...photos: string[]) => {
  await begin(...photos);
  return read<ErasedPhotos>(await goOn());
};
const trashed = async () =>
  (await read<FirstTrashBatch>(await device.request('/api/trash'))).photos.map(([[id]]) => id);
const listed = async () => (await device.list()).map(([id]) => id);
const objects = async () => (await env.FILES.list()).objects.map(({ key }) => key);
const count = (table: string) =>
  env.DB.prepare(`SELECT count(*) AS amount FROM ${table}`).first<number>('amount');
const announce = (...files: NewFile[]) =>
  device.post('/api/files', { importId: crypto.randomUUID(), files });
const download = async (hash: string) => {
  const response = await device.request(`/api/files/${hash}`);
  return response.ok ? sha256(new Uint8Array(await response.arrayBuffer())) : response.status;
};
const again = (file: NewFile): NewFile => ({ ...file, photoId: crypto.randomUUID() });

const sendImage = async (id: string, kind: 'thumbnail' | 'preview', seed: number) => {
  const image = createContent(300, seed);
  const query = kind === 'thumbnail' ? '&ratio=1.5&color=1' : '';
  return device.send(
    'PUT',
    `/api/photos/${id}/${kind}?hash=${await sha256(image)}${query}`,
    image,
    'image/webp',
  );
};
/** A JPEG with its RAW, images old and new, and steps with pictures of their own. */
async function createPhoto(name = 'IMG_1', capturedAt = EVENING) {
  const jpg = await createFile({ name: `${name}.JPG`, capturedAt });
  const raw = await createFile({ name: `${name}.DNG`, kind: 'raw', capturedAt });
  const id = jpg.file.photoId;
  await device.add([jpg.file, raw.file]);
  for (const { file, content } of [jpg, raw]) await device.upload(file.hash, content);
  for (const seed of [1, 2]) {
    await read(await sendImage(id, 'thumbnail', seed));
    await read(await sendImage(id, 'preview', seed));
  }
  const edits = `/api/files/${raw.file.hash}/edits`;
  const write = {
    ...{ write: crypto.randomUUID(), after: null, keep: 0, ids: ['s1'], steps: [{ id: 's1' }] },
    ...{ current: 0, editedAt: EVENING },
  };
  await read(await device.request(edits, { method: 'PUT', body: JSON.stringify(write) }));
  for (const seed of [3, 4]) {
    const image = createContent(300, seed);
    const hash = await sha256(image);
    await device.send('PUT', `${edits}/preview?hash=${hash}`, image, 'image/webp');
    const query = `step=s1&preview=${hash.slice(0, 8)}&hash=${hash}&ratio=1&color=1`;
    await read(await device.send('PUT', `${edits}/thumbnail?${query}`, image, 'image/webp'));
  }
  return { id, jpg, raw };
}
const nothingLeft = async () => {
  expect(await objects()).toEqual([]);
  for (const table of ['files', 'edits', 'edit_steps', 'imports', 'uploads', 'strays']) {
    expect(await count(table), table).toBe(0);
  }
};

describe('all of it goes', () => {
  test('and nothing of any other photo', async () => {
    const kept = await createPhoto('IMG_2');
    const others = await objects();
    const { id, jpg, raw } = await createPhoto();
    // Two originals, and thumbnails and previews also of earlier times.
    expect((await objects()).length - others.length).toBeGreaterThanOrEqual(2 + 4 + 3);
    await update({ id, trashed: true });
    const { change } = await device.first();
    expect(await begin(id)).toEqual({ refused: [] });
    expect(await read(await goOn())).toEqual({ erased: 1, left: 0 });

    expect(await objects()).toEqual(others);
    expect(await count('files')).toBe(2);
    expect(await count('edits')).toBe(1);
    expect(await count('edit_steps')).toBe(1);
    expect(await count('imports')).toBe(1);
    expect(await download(kept.raw.file.hash)).toBe(kept.raw.file.hash);
    expect(await trashed()).toEqual([]);
    expect(await listed()).toEqual([kept.id]);
    expect((await device.changes(change)).photos).toEqual([[id]]);
    expect((await device.request(`/api/photos/${id}`)).status).toBe(404);
    // Only the row is left, so that others learn about it.
    const row = await env.DB.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first();
    expect(row).toMatchObject({ deleted: 1, name: '', trashed_at: null, erase_at: null });
    // For someone who imports them again, they are new.
    const checked = await read<CheckedFiles>(
      await device.post('/api/files/check', {
        files: [{ hash: jpg.file.hash }, { name: 'IMG_1.DNG', size: 1000, capturedAt: EVENING }],
      }),
    );
    expect(checked).toEqual({
      ...{ files: ['new', 'new'], photos: [null, null], trashed: [null, null] },
      erased: [jpg.file.hash],
    });
    const [added] = await read<AddedFiles>(await announce(again(raw.file))).then(
      ({ files }) => files,
    );
    expect(added).toMatchObject({ stored: false, thumbnail: false });
    expect(added?.photoId).not.toBe(id);
    await device.upload(raw.file.hash, raw.content);
    expect(await download(raw.file.hash)).toBe(raw.file.hash);
    expect((await device.photo(added?.photoId ?? '')).edits).toBeNull();
  });

  test('only what is in the trash, and asking again changes nothing', async () => {
    const [first, second] = [await createPhoto('IMG_1'), await createPhoto('IMG_2')];
    const unknown = crypto.randomUUID();
    await update({ id: first.id, trashed: true });
    expect(await begin(first.id, second.id, unknown)).toEqual({ refused: [second.id, unknown] });
    const { change } = await device.first();
    expect(await begin(first.id)).toEqual({ refused: [] });
    expect((await device.first()).change).toBe(change);
    expect(await read(await goOn())).toEqual({ erased: 1, left: 0 });
    expect(await read(await goOn())).toEqual({ erased: 0, left: 0 });
    expect(await begin(first.id)).toEqual({ refused: [] });
    expect(await listed()).toEqual([second.id]);
    expect(await download(second.jpg.file.hash)).toBe(second.jpg.file.hash);
    for (const wrong of [{}, { photos: ['x'] }, { photos: Array(1001).fill(unknown) }]) {
      expect(await codeOf(await device.post('/api/trash/erase', wrong))).toBe('REQUEST_INVALID');
    }
  });

  test('many need several requests', async () => {
    const files = await Promise.all(
      Array.from({ length: 45 }, (_, at) => createFile({ name: `IMG_${at}.JPG` })),
    );
    await device.add(files.map(({ file }) => file));
    for (const { file, content } of files) await device.upload(file.hash, content);
    const ids = files.map(({ file }) => file.photoId);
    await update(...ids.map((id) => ({ id, trashed: true })));
    await begin(...ids);
    const left: number[] = [];
    for (let answer: ErasedPhotos | null = null; answer?.left !== 0;) {
      answer = await read<ErasedPhotos>(await goOn());
      left.push(answer.left);
    }
    expect(left).toEqual([25, 5, 0]);
    await nothingLeft();
  });

  test('also the parts of an upload', async () => {
    const large = createContent(PART_SIZE + 5);
    const { file } = await createFile({ name: 'A.DNG', kind: 'raw' }, large);
    await device.add([file]);
    const id = crypto.randomUUID();
    await device.start(id, file.hash);
    await read(await device.sendPart(id, 1, large));
    await update({ id: file.photoId, trashed: true });
    await erase(file.photoId);
    expect(await count('uploads')).toBe(0);
    expect(await codeOf(await device.sendPart(id, 2, large))).toBe('UPLOAD_GONE');
    const body = JSON.stringify({ hash: file.hash, photo: file.photoId });
    const start = () =>
      device.request(`/api/uploads/${crypto.randomUUID()}`, { method: 'PUT', body });
    expect(await codeOf(await start())).toBe('PHOTO_ERASED');
    expect(await objects()).toEqual([]);
  });
});

describe('nobody can give it back', () => {
  test('once it has begun, and the others hear that it is gone', async () => {
    const { id, raw } = await createPhoto();
    await update({ id, trashed: true });
    const { change } = await device.first();
    await begin(id);
    expect(await trashed()).toEqual([]);
    expect((await device.changes(change)).photos).toEqual([[id]]);
    expect((await update({ id, trashed: false })).unknown).toEqual([id]);
    expect(await listed()).toEqual([]);
    expect((await device.first()).months).toEqual([]);
    expect(await download(raw.file.hash)).toBe(404);
    expect(await codeOf(await device.request(`/api/files/${raw.file.hash}/edits`))).toBe(
      'FILE_UNKNOWN',
    );
  });

  test('a return at the same moment wins or loses as a whole', async () => {
    for (let round = 0; round < 6; round++) {
      const { id, jpg } = await createPhoto(`IMG_${round}`, EVENING + round * 60_000);
      await update({ id, trashed: true });
      const requests = [
        () => update({ id, trashed: false }).then(({ unknown }) => unknown.length === 0),
        () => begin(id).then(({ refused }) => refused.length === 0),
      ];
      if (round % 2) requests.reverse();
      const answers = await Promise.all(requests.map((send) => send()));
      const [isBack, isErased] = round % 2 ? answers.toReversed() : answers;
      expect(isBack).toBe(!isErased);
      await read(await goOn());
      expect((await listed()).includes(id)).toBe(isBack);
      expect(await download(jpg.file.hash)).toBe(isBack ? jpg.file.hash : 404);
    }
  });
});

describe('it can stop at any point', () => {
  const stop = () => Promise.reject(new Error('stopped'));
  const points: Record<string, () => void> = {
    'after the mark': () => {},
    'while it lists the images': () => {
      let lists = 0;
      around.list = () => {
        if (++lists > 1) throw new Error('stopped');
      };
    },
    'before R2 deletes': () => {
      around.remove = stop;
    },
    'after R2 has deleted some': () => {
      around.remove = async (_, keys) => {
        await env.FILES.delete(keys.slice(0, 3));
        await stop();
      };
    },
    'after R2 has deleted all': () => {
      around.batch = (batch, sql) => (/DELETE FROM files/.test(sql) ? stop() : batch());
    },
    'after the rows are gone, but before the answer': () => {
      around.batch = async (batch, sql) => {
        const result = await batch();
        return /DELETE FROM files/.test(sql) ? stop() : result;
      };
    },
  };
  for (const [name, prepare] of Object.entries(points)) {
    test(name, async () => {
      vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
      const { id, raw } = await createPhoto();
      await update({ id, trashed: true });
      await begin(id);
      prepare();
      if (name !== 'after the mark') expect((await goOn()).ok).toBe(false);
      around = {};
      expect(await trashed()).toEqual([]);
      expect(await listed()).toEqual([]);
      expect((await update({ id, trashed: false })).unknown).toEqual([id]);
      expect(await download(raw.file.hash)).toBe(404);
      // If the whole request was gone, it could not say that it has stopped.
      vi.setSystemTime(EVENING + LEASE);
      expect(await read(await goOn())).toMatchObject({ left: 0 });
      await nothingLeft();
      expect((await device.changes(0)).photos).toEqual([[id]]);
    });
  }

  test('one that was too slow does not delete anymore', async () => {
    vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
    const { id, raw } = await createPhoto();
    await update({ id, trashed: true });
    await begin(id);
    const removed: string[][] = [];
    around.list = () => vi.setSystemTime(EVENING + LEASE);
    around.remove = (remove, keys) => {
      removed.push(keys);
      return remove();
    };
    expect(await read(await goOn())).toEqual({ erased: 0, left: 1 });
    expect(removed).toEqual([]);
    expect(await env.FILES.head(`originals/${raw.file.hash}`)).not.toBeNull();
  });

  test('another request keeps away until the first one had its time', async () => {
    vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
    const { id, jpg } = await createPhoto();
    await update({ id, trashed: true });
    await begin(id);
    around.remove = async (remove) => {
      around = {};
      expect(await read(await goOn())).toEqual({ erased: 0, left: 1 });
      // As long as this one may still delete it, nobody gets it back.
      expect(await codeOf(await announce(again(jpg.file)))).toBe('DATABASE_BUSY');
      return remove();
    };
    expect(await read(await goOn())).toEqual({ erased: 1, left: 0 });
    await nothingLeft();
  });

  test('one that wakes up after another took over changes no rows', async () => {
    vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
    const { id, jpg } = await createPhoto();
    await update({ id, trashed: true });
    await begin(id);
    around.batch = async (batch, sql) => {
      if (!/DELETE FROM files/.test(sql)) return batch();
      around = {};
      vi.setSystemTime(EVENING + LEASE);
      expect(await read(await goOn())).toEqual({ erased: 1, left: 0 });
      await read(await announce(again(jpg.file)));
      await device.upload(jpg.file.hash, jpg.content);
      return batch();
    };
    expect(await read(await goOn())).toEqual({ erased: 0, left: 0 });
    expect(await download(jpg.file.hash)).toBe(jpg.file.hash);
  });
});

describe('the same file is imported at the same time', () => {
  /** Like a device: it waits and sends it again. */
  const importAgain = async (file: NewFile, content: Uint8Array): Promise<AddedFile> => {
    for (let tries = 0; tries < 5; tries++) {
      const response = await announce(file);
      if (response.ok) {
        const [added] = (await read<AddedFiles>(response)).files;
        expect(added).toMatchObject({ stored: false, photoId: file.photoId });
        await device.upload(file.hash, content);
        return added as AddedFile;
      }
      expect(response.status).toBe(503);
      expect(await codeOf(response)).toBe('DATABASE_BUSY');
    }
    throw new Error('It never works.');
  };
  const survives = async (file: NewFile) => {
    await goOn();
    expect(await download(file.hash)).toBe(file.hash);
    expect(await listed()).toEqual([file.photoId]);
    expect((await device.first()).months).toEqual([[202612, 1]]);
  };

  test('after the mark: the new one waits, helps, and stays', async () => {
    const { id, jpg } = await createPhoto();
    await update({ id, trashed: true });
    await begin(id);
    const file = again(jpg.file);
    // Nobody else goes on with it, for example because that page was closed.
    await importAgain(file, jpg.content);
    await survives(file);
  });

  test('right before and right after R2 deletes', async () => {
    for (const isBefore of [true, false]) {
      const { id, jpg } = await createPhoto(isBefore ? 'A' : 'B');
      await update({ id, trashed: true });
      await begin(id);
      const file = again(jpg.file);
      around.remove = async (remove) => {
        around = {};
        if (!isBefore) await remove();
        expect(await codeOf(await announce(file))).toBe('DATABASE_BUSY');
        if (isBefore) await remove();
      };
      await read(await goOn());
      await importAgain(file, jpg.content);
      await survives(file);
      await update({ id: file.photoId, trashed: true });
      await erase(file.photoId);
    }
  });

  test('both at once, many times', async () => {
    for (let round = 0; round < 8; round++) {
      const { id, jpg } = await createPhoto(`IMG_${round}`);
      await update({ id, trashed: true });
      await begin(id);
      const file = again(jpg.file);
      await Promise.all([goOn(), importAgain(file, jpg.content), goOn()]);
      await survives(file);
      await update({ id: file.photoId, trashed: true });
      await erase(file.photoId);
    }
    await nothingLeft();
  });

  test('read before the mark, written after it: it is not put into that photo', async () => {
    const { id } = await createPhoto();
    const { file: other } = await createFile({ name: 'IMG_1.TIF', kind: 'tiff' });
    around.batch = async (batch, sql) => {
      if (!/FROM imports/.test(sql)) return batch();
      const state = await batch();
      around = {};
      await update({ id, trashed: true });
      await begin(id);
      return state;
    };
    const { files } = await read<AddedFiles>(await announce(other));
    expect(files).toMatchObject([{ photoId: other.photoId }]);
    await goOn();
    expect(await listed()).toEqual([other.photoId]);
  });

  test('chosen to come back, while it is erased: it is new', async () => {
    const { id, jpg } = await createPhoto();
    await update({ id, trashed: true });
    await begin(id);
    const file = { ...again(jpg.file), giveBack: true };
    await importAgain(file, jpg.content);
    await survives(file);
  });
});

describe('what was deleted for good', () => {
  const erasedOf = async (...files: NewFile[]) => {
    const asked = files.map(({ hash }) => ({ hash }));
    return (await read<CheckedFiles>(await device.post('/api/files/check', { files: asked })))
      .erased;
  };

  test('is something else than what the library never had, or has again', async () => {
    const { id, jpg, raw } = await createPhoto();
    const { file: never } = await createFile({ name: 'B.JPG' });
    expect(await erasedOf(jpg.file, never)).toEqual([]);
    await update({ id, trashed: true });
    expect(await erasedOf(jpg.file)).toEqual([]);
    // Nothing can stop it from here on.
    await begin(id);
    expect(await erasedOf(jpg.file, never)).toEqual([jpg.file.hash]);
    await read(await goOn());
    expect((await erasedOf(jpg.file, never, raw.file)).toSorted()).toEqual(
      [jpg.file.hash, raw.file.hash].toSorted(),
    );
    const next = again(jpg.file);
    await device.add([next]);
    expect(await erasedOf(jpg.file, raw.file)).toEqual([raw.file.hash]);
    await update({ id: next.photoId, trashed: true });
    await erase(next.photoId);
    expect(await erasedOf(jpg.file)).toEqual([jpg.file.hash]);
  });
});

describe('a file whose photo the device knows already', () => {
  test('goes away with it, unless someone has chosen it again', async () => {
    const { id, jpg } = await createPhoto();
    await update({ id, trashed: true });
    const { file: other } = await createFile({ name: 'IMG_1.ORF', kind: 'raw' });
    const announceOther = async (more: Partial<NewFile>) =>
      (await read<AddedFiles>(await announce({ ...other, belongsTo: id, ...more }))).files[0];
    await begin(id);
    for (const _ of ['while it is erased', 'after that']) {
      expect(await announceOther({})).toMatchObject({ erased: true, photoId: id, stored: false });
      expect(await listed()).toEqual([]);
      await read(await goOn());
    }
    expect(await announceOther({ orNew: true })).toMatchObject({ photoId: other.photoId });
    // The same content as well.
    const same = { ...again(jpg.file), belongsTo: id };
    expect((await read<AddedFiles>(await announce(same))).files[0]).toMatchObject({ erased: true });
    const chosen = (await read<AddedFiles>(await announce({ ...same, orNew: true }))).files[0];
    expect(chosen).toMatchObject({ stored: false, photoId: other.photoId });
    expect(chosen?.erased).toBeUndefined();
  });
});

describe('a device that still uploads it', () => {
  const isErased = async (response: Response) => {
    expect(response.status).toBe(410);
    expect(await codeOf(response)).toBe('PHOTO_ERASED');
  };

  test('hears it for everything that it sends, and announcing it again adds nothing', async () => {
    const { file, content } = await createFile();
    await device.add([file]);
    await update({ id: file.photoId, trashed: true });
    const send = () => device.send('PUT', `/api/files/${file.hash}?photo=${file.photoId}`, content);
    const answers = async () => {
      await isErased(await send());
      await isErased(await sendImage(file.photoId, 'thumbnail', 1));
      await isErased(await sendImage(file.photoId, 'preview', 1));
      expect((await read<AddedFiles>(await announce(file))).files).toMatchObject([
        { erased: true, stored: false },
      ]);
      expect(await objects()).toEqual([]);
    };
    await begin(file.photoId);
    await answers();
    await read(await goOn());
    await answers();
    expect(await count('files')).toBe(0);
    expect(await listed()).toEqual([]);
    // Without the photo, nobody can tell. That is what older pages send.
    expect(await codeOf(await device.sendFile(file.hash, content))).toBe('FILE_UNKNOWN');
    // Others of the same request are added.
    const { file: other } = await createFile({ name: 'B.JPG' });
    const { files } = await read<AddedFiles>(await announce(file, other));
    expect(files.map(({ erased = false }) => erased)).toEqual([true, false]);
  });

  test('never hears that a stored original is safe once it is going away', async () => {
    const large = createContent(PART_SIZE + 5);
    const small = await createFile({ name: 'A.JPG' });
    const { file: raw } = await createFile({ name: 'A.DNG', kind: 'raw' }, large);
    const id = small.file.photoId;
    await device.add([small.file, raw]);
    await device.upload(small.file.hash, small.content);
    await device.upload(raw.hash, large);
    await update({ id, trashed: true });
    await begin(id);
    // Another device had announced the same files.
    await isErased(await device.sendFile(small.file.hash, small.content));
    await isErased(await device.start(crypto.randomUUID(), raw.hash));
    const { files } = await read<CheckedFiles>(
      await device.post('/api/files/check', { files: [{ hash: raw.hash }] }),
    );
    expect(files).toEqual(['new']);
  });

  test('an original that arrives in the middle does not stay', async () => {
    for (const isDone of [false, true]) {
      const { file, content } = await createFile();
      await device.add([file]);
      await update({ id: file.photoId, trashed: true });
      around.put = async (put) => {
        around = {};
        await begin(file.photoId);
        if (isDone) await read(await goOn());
        return put();
      };
      await isErased(await device.sendFile(file.hash, content));
      await read(await goOn());
      expect(await objects()).toEqual([]);
    }
  });

  /** The photo is gone and someone imports the same file again, while an old upload of it still runs. */
  const replaceDuring = (file: NewFile, isBefore: boolean) => {
    const next = again(file);
    around.put = async (put) => {
      around = {};
      if (isBefore) await put();
      await erase(file.photoId);
      await read(await announce(next));
      // The request may also stop after this, without its answer.
      if (!isBefore) await put();
    };
    return next;
  };

  test('an old upload says nothing about a new photo with the same file', async () => {
    const large = createContent(PART_SIZE + 5);
    const files = [
      await createFile({ name: 'A.JPG' }),
      await createFile({ name: 'A.DNG', kind: 'raw', capturedAt: EVENING + 60_000 }, large),
    ];
    for (const { file, content } of files) {
      for (const isBefore of [true, false]) {
        const old = again(file);
        await device.add([old]);
        const id = crypto.randomUUID();
        if (content === large) {
          await device.start(id, file.hash);
          for (const number of [1, 2]) await read(await device.sendPart(id, number, large));
        }
        await update({ id: old.photoId, trashed: true });
        const next = replaceDuring(old, isBefore);
        const path = `/api/files/${file.hash}?photo=${old.photoId}`;
        const response =
          content === large ? await device.complete(id) : await device.send('PUT', path, content);
        // It has to ask again what becomes of its file.
        expect(await codeOf(response)).toBe('FILE_UNKNOWN');
        expect((await device.photo(next.photoId)).files).toMatchObject([{ stored: false }]);
        // What may belong to the new photo by now stays.
        expect(await objects()).toEqual(isBefore ? [] : [`originals/${file.hash}`]);
        await device.upload(file.hash, content);
        expect(await download(file.hash)).toBe(file.hash);
        expect((await device.photo(next.photoId)).files).toMatchObject([{ stored: true }]);
        await update({ id: next.photoId, trashed: true });
        await erase(next.photoId);
      }
    }
  });

  test('one that stops before it has cleaned up is found a day later', async () => {
    vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
    const { file, content } = await createFile();
    await device.add([file]);
    await update({ id: file.photoId, trashed: true });
    const arrived = Promise.withResolvers<undefined>();
    const removed = Promise.withResolvers<undefined>();
    around.put = async (put) => {
      arrived.resolve(undefined);
      await removed.promise;
      return put();
    };
    around.batch = async (batch, sql) => {
      const result = await batch();
      if (/SET stored_at/.test(sql)) throw new Error('stopped');
      return result;
    };
    const sent = device.sendFile(file.hash, content);
    await arrived.promise;
    await begin(file.photoId);
    around.remove = async (remove) => {
      await remove();
      removed.resolve(undefined);
      await sent;
    };
    expect(await read(await goOn())).toEqual({ erased: 1, left: 0 });
    around = {};
    expect(await objects()).toHaveLength(1);
    vi.setSystemTime(EVENING + 24 * 3_600_000);
    await read(await goOn());
    await nothingLeft();
  });

  test('a large one that is put together in the middle does not stay either', async () => {
    const large = createContent(PART_SIZE + 5);
    const { file } = await createFile({ name: 'A.DNG', kind: 'raw' }, large);
    await device.add([file]);
    const id = crypto.randomUUID();
    await device.start(id, file.hash);
    for (const number of [1, 2]) await read(await device.sendPart(id, number, large));
    await update({ id: file.photoId, trashed: true });
    around.put = async (put) => {
      around = {};
      await erase(file.photoId);
      return put();
    };
    await isErased(await device.complete(id));
    expect(await objects()).toEqual([]);
    expect(await count('uploads')).toBe(0);
  });

  test('an image that arrives in the middle does not stay', async () => {
    const { file } = await createFile();
    await device.add([file]);
    await update({ id: file.photoId, trashed: true });
    around.put = async (put) => {
      around = {};
      await erase(file.photoId);
      return put();
    };
    await isErased(await sendImage(file.photoId, 'thumbnail', 1));
    expect(await objects()).toEqual([]);
  });

  test('an original that nobody could clean up is found a day later', async () => {
    vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
    const { file, content } = await createFile();
    await device.add([file]);
    await update({ id: file.photoId, trashed: true });
    await erase(file.photoId);
    // R2 has it, but the request did not live long enough to notice.
    await env.FILES.put(`originals/${file.hash}`, content);
    await goOn();
    expect(await objects()).toHaveLength(1);
    vi.setSystemTime(EVENING + 24 * 3_600_000);
    await read(await goOn());
    await nothingLeft();
  });
});

describe('an original without a photo', () => {
  test('that someone has imported again in the meantime stays', async () => {
    vi.useFakeTimers({ now: EVENING, toFake: ['Date'] });
    const { file, content } = await createFile();
    await device.add([file]);
    await update({ id: file.photoId, trashed: true });
    await erase(file.photoId);
    const next = again(file);
    await device.add([next]);
    await device.upload(file.hash, content);
    vi.setSystemTime(EVENING + 25 * 3_600_000);
    await read(await goOn());
    expect(await download(file.hash)).toBe(file.hash);
    expect(await count('strays')).toBe(0);
    // Even if someone asks for it by mistake.
    expect((await tryRemoveStray(env, file.hash)).ok).toBe(true);
    expect(await download(file.hash)).toBe(file.hash);
  });

  test('is not deleted anymore when someone has just read that it is free', async () => {
    const { file, content } = await createFile();
    await env.FILES.put(`originals/${file.hash}`, content);
    const deleting = Promise.withResolvers<undefined>();
    let cleaning: Promise<unknown> = Promise.resolve();
    around.batch = async (batch, sql) => {
      if (!/FROM imports/.test(sql)) return batch();
      const state = await batch();
      const isClaimed = Promise.withResolvers<undefined>();
      around = {
        remove: async (remove) => {
          around = {};
          isClaimed.resolve(undefined);
          await deleting.promise;
          return remove();
        },
      };
      cleaning = tryRemoveStray({ ...env, FILES, DB }, file.hash);
      await isClaimed.promise;
      return state;
    };
    const response = await announce(file);
    if (response.ok) await device.upload(file.hash, content);
    deleting.resolve(undefined);
    await cleaning;
    expect(await codeOf(response)).toBe('DATABASE_BUSY');
    await read(await announce(file));
    await device.upload(file.hash, content);
    expect(await download(file.hash)).toBe(file.hash);
  });

  test('can only be imported once R2 has deleted it', async () => {
    const { file, content } = await createFile();
    await env.FILES.put(`originals/${file.hash}`, content);
    let isBusy = false;
    around.remove = async (remove) => {
      around = {};
      isBusy = (await codeOf(await announce(file))) === 'DATABASE_BUSY';
      return remove();
    };
    expect((await tryRemoveStray({ ...env, FILES, DB }, file.hash)).ok).toBe(true);
    expect(isBusy).toBe(true);
    await read(await announce(file));
    await device.upload(file.hash, content);
    await goOn();
    expect(await download(file.hash)).toBe(file.hash);
  });
});
