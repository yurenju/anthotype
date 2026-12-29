// What the schedule does with photos that were in the trash for their time.
import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LogLine, ScheduleLine } from '../../shared/diagnostics.ts';
import type { FirstTrashBatch, PhotoUpdate, TrashChanges } from '../../shared/library.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import app from '../src/index.ts';
import { LEASE } from '../src/library/erase.ts';
import { type Around, createAround, wrap } from './around.ts';
import { createLoggedIn } from './client.ts';
import { fillLibrary } from './fill.ts';
import { createMeter } from './meter.ts';
import { createDevice, createFile, type Device, read } from './photos.ts';

const DAY = 24 * 3_600_000;
const MINUTE = 60_000;
/** When the photos are deleted. */
const START = Date.UTC(2027, 1, 1, 12);

let around: Around;
const { DB, FILES } = createAround(() => around);
let device: Device;
/** Of the runs. */
let lines: ScheduleLine[];

const goTo = (time: number) => vi.useFakeTimers({ now: time, toFake: ['Date'] });
/** The week after an update. Null: it has not begun. */
const keepUntil = (time: number | null) =>
  env.DB.prepare('UPDATE library SET trash_kept_until = ?').bind(time).run();

beforeEach(async () => {
  around = {};
  await keepUntil(0);
  goTo(START);
  device = createDevice(await createLoggedIn({ DB, FILES }));
  // These tests go on for years.
  await env.DB.prepare('UPDATE sessions SET expires_at = ?')
    .bind(START + 9999 * DAY)
    .run();
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((line: LogLine) => {
    if (line.anthotype === 'schedule') lines.push(line);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = (own: { DB: D1Database } = { DB }) => app.scheduled(null, { ...env, FILES, ...own });
const update = async (...photos: PhotoUpdate[]) =>
  read(await device.request('/api/photos', { method: 'PATCH', body: JSON.stringify({ photos }) }));
const add = async (name = 'A.JPG') => {
  const { file, content } = await createFile({ name });
  await device.add([file]);
  await device.upload(file.hash, content);
  return { id: file.photoId, hash: file.hash };
};
const addMany = async (amount: number) => {
  const files = await Promise.all(
    Array.from({ length: amount }, (_, at) => createFile({ name: `IMG_${at}.JPG` })),
  );
  await device.add(files.map(({ file }) => file));
  await Promise.all(files.map(({ file, content }) => device.upload(file.hash, content)));
  return files.map(({ file }) => ({ id: file.photoId, hash: file.hash }));
};
const throwAway = (...photos: { id: string }[]) =>
  update(...photos.map(({ id }) => ({ id, trashed: true })));
const trash = async () => (await read<FirstTrashBatch>(await device.request('/api/trash'))).photos;
const trashed = async () => (await trash()).map(([[id]]) => id);
const hasOriginal = async ({ hash }: { hash: string }) =>
  (await env.FILES.head(`originals/${hash}`)) !== null;
const originals = async () => (await env.FILES.list({ prefix: 'originals/' })).objects.length;
const waiting = () =>
  env.DB.prepare('SELECT count(*) AS photos FROM photos WHERE erase_at IS NOT NULL').first(
    'photos',
  );

describe('a photo in the trash', () => {
  test('is there for 30 days, and not a millisecond less', async () => {
    const photo = await add();
    await throwAway(photo);
    expect(await trash()).toEqual([[expect.arrayContaining([photo.id]), 1000, START + 30 * DAY]]);
    goTo(START + 30 * DAY - 1);
    await run();
    expect(await trashed()).toEqual([photo.id]);
    expect(await hasOriginal(photo)).toBe(true);
    goTo(START + 30 * DAY);
    await run();
    expect(await trashed()).toEqual([]);
    expect(await hasOriginal(photo)).toBe(false);
    expect((await device.request(`/api/photos/${photo.id}`)).status).toBe(404);
  });

  test('that was there before all this stays a week longer', async () => {
    const [old, later] = [await add('A.JPG'), await add('B.JPG')];
    await throwAway(old);
    await keepUntil(null);
    // The database was ready long before, but the new Worker was not.
    const deployed = START + 60 * DAY;
    goTo(deployed);
    await throwAway(later);
    expect((await trash()).map(([[id], , ends]) => [id, ends])).toEqual([
      [later.id, deployed + 30 * DAY],
      [old.id, deployed + 7 * DAY],
    ]);
    goTo(deployed + 7 * DAY - 1);
    await run();
    expect(await trashed()).toEqual([later.id, old.id]);
    goTo(deployed + 7 * DAY);
    await run();
    expect(await trashed()).toEqual([later.id]);
    expect(await hasOriginal(later)).toBe(true);
  });

  for (const first of ['the schedule', 'the list', 'its changes']) {
    test(`never goes before the week has begun, which ${first} does once`, async () => {
      const photo = await add();
      const { change, library } = await device.first();
      await throwAway(photo);
      await keepUntil(null);
      const begun = START + 90 * DAY;
      goTo(begun);
      const changes = async () =>
        read<TrashChanges>(
          await device.request(`/api/trash/changes?after=${change}&library=${library}`),
        );
      if (first === 'the schedule') await run();
      if (first === 'the list') expect((await trash())[0]?.[2]).toBe(begun + 7 * DAY);
      if (first === 'its changes') {
        expect((await changes()).photos[0]?.[2]).toBe(begun + 7 * DAY);
      }
      goTo(begun + 7 * DAY - 1);
      await run();
      expect((await trash()).map(([[id], , ends]) => [id, ends])).toEqual([
        [photo.id, begun + 7 * DAY],
      ]);
      expect((await changes()).photos[0]?.[2]).toBe(begun + 7 * DAY);
      goTo(begun + 7 * DAY);
      await run();
      expect(await trashed()).toEqual([]);
    });
  }

  test('that came back and was deleted again starts over, one that is only sent again does not', async () => {
    const [returned, again] = [await add('A.JPG'), await add('B.JPG')];
    await throwAway(returned, again);
    goTo(START + 29 * DAY);
    await update({ id: returned.id, trashed: false });
    await throwAway(returned, again);
    goTo(START + 30 * DAY);
    await run();
    expect(await trashed()).toEqual([returned.id]);
    goTo(START + 59 * DAY - 1);
    await run();
    expect(await trashed()).toEqual([returned.id]);
    goTo(START + 59 * DAY);
    await run();
    expect(await trashed()).toEqual([]);
  });

  test('comes back until someone has begun to erase it, also at the same moment', async () => {
    for (let round = 0; round < 6; round++) {
      goTo(START + round * 100 * DAY);
      const photo = await add(`IMG_${round}.JPG`);
      await throwAway(photo);
      goTo(START + (round * 100 + 31) * DAY);
      const work = [() => run(), () => update({ id: photo.id, trashed: false })];
      if (round % 2) work.reverse();
      await Promise.all(work.map((start) => start()));
      const isBack = (await device.list()).some(([id]) => id === photo.id);
      expect(await hasOriginal(photo)).toBe(isBack);
      expect(await trashed()).toEqual([]);
    }
  });

  test('never goes when the return comes right before the mark', async () => {
    const photo = await add();
    await throwAway(photo);
    goTo(START + 31 * DAY);
    around.batch = async (batch, sql) => {
      if (!/SET erase_at/.test(sql)) return batch();
      around = {};
      await update({ id: photo.id, trashed: false });
      return batch();
    };
    await run();
    expect((await device.list()).map(([id]) => id)).toEqual([photo.id]);
    expect(await hasOriginal(photo)).toBe(true);
  });

  test('nothing outside of the trash is touched', async () => {
    const photo = await add();
    goTo(START + 400 * DAY);
    await run();
    expect(await hasOriginal(photo)).toBe(true);
    expect(await device.list()).toHaveLength(1);
  });
});

describe('a run', () => {
  test('does a few, the oldest first, and the next ones do the rest', async () => {
    const photos = await addMany(45);
    const [first, ...others] = photos as [{ id: string; hash: string }];
    await throwAway(...others);
    goTo(START + 1);
    await throwAway(first);
    goTo(START + 40 * DAY);
    const left: number[] = [];
    for (let i = 0; i < 3; i++) {
      await run();
      left.push(await originals());
      // The others can still come back.
      expect(await trashed()).toHaveLength(left.at(-1) ?? 0);
      expect(await hasOriginal(first)).toBe(i < 2);
    }
    expect(left).toEqual([25, 5, 0]);
    expect(lines.map(({ marked }) => marked)).toEqual([20, 20, 5]);
    expect((await device.changes(0)).photos.filter(([id]) => id)).toHaveLength(45);
  });

  test('goes on with what someone has erased by hand', async () => {
    const photo = await add();
    await throwAway(photo);
    await read(await device.post('/api/trash/erase', { photos: [photo.id] }));
    await run();
    expect(await hasOriginal(photo)).toBe(false);
    expect(await waiting()).toBe(0);
  });

  test('marks no more while nothing can be erased, so the others can come back', async () => {
    const photos = await addMany(45);
    await throwAway(...photos);
    around.remove = () => Promise.reject(new Error('the bucket is gone'));
    for (let i = 0; i < 4; i++) {
      goTo(START + 30 * DAY + i * 2 * MINUTE);
      await expect(run()).rejects.toThrow();
    }
    expect(lines.map(({ marked }) => marked)).toEqual([20, 0, 0, 0]);
    expect(await trashed()).toHaveLength(25);
    const back = await trashed();
    expect(await update(...back.map((id) => ({ id, trashed: false })))).toMatchObject({
      unknown: [],
    });
  });

  for (const [byHand, marked] of [
    [5, 15],
    [30, 0],
  ] as const) {
    test(`marks ${marked} when ${byHand} wait that someone has erased by hand`, async () => {
      const photos = await addMany(byHand + 20);
      await throwAway(...photos);
      goTo(START + 30 * DAY);
      const ids = photos.slice(0, byHand).map(({ id }) => id);
      await read(await device.post('/api/trash/erase', { photos: ids }));
      await run();
      expect(lines).toMatchObject([{ marked }]);
      expect(await trashed()).toHaveLength(20 - marked);
    });
  }

  const stop = () => Promise.reject(new Error('stopped'));
  const points: Record<string, () => void> = {
    'before the mark': () => {
      around.batch = (batch, sql) => (/SET erase_at/.test(sql) ? stop() : batch());
    },
    'after the mark': () => {
      around.batch = async (batch, sql) => {
        await batch();
        return /SET erase_at/.test(sql) ? stop() : null;
      };
    },
    'while it lists the images': () => {
      around.list = () => {
        throw new Error('stopped');
      };
    },
    'after R2 has deleted all': () => {
      around.remove = async (remove) => {
        await remove();
        await stop();
      };
    },
    'before the rows are gone': () => {
      around.batch = (batch, sql) => (/DELETE FROM files/.test(sql) ? stop() : batch());
    },
    'after the rows are gone': () => {
      around.batch = async (batch, sql) => {
        const result = await batch();
        return /DELETE FROM files/.test(sql) ? stop() : result;
      };
    },
  };
  for (const [name, prepare] of Object.entries(points)) {
    test(`that stops ${name} fails, and a later one finishes`, async () => {
      const [photo, kept] = [await add('A.JPG'), await add('B.JPG')];
      await throwAway(photo);
      goTo(START + 30 * DAY);
      prepare();
      await expect(run()).rejects.toThrow();
      expect(lines).toMatchObject([
        { result: 'failed', step: /the mark/.test(name) ? 'mark' : 'erase' },
      ]);
      around = {};
      goTo(START + 30 * DAY + LEASE);
      await run();
      expect(await hasOriginal(photo)).toBe(false);
      expect(await trashed()).toEqual([]);
      expect(await waiting()).toBe(0);
      expect(await hasOriginal(kept)).toBe(true);
    });
  }

  for (const isCaught of [true, false]) {
    const name = isCaught ? 'fails' : 'ends the whole run';
    test(`one photo that always ${name} does not keep the others here`, async () => {
      const photos = await addMany(45);
      await throwAway(...photos);
      const broken = photos[7] as (typeof photos)[0];
      let isOver = false;
      around.remove = async (remove, keys) => {
        isOver = keys.includes(`originals/${broken.hash}`);
        return isOver ? stop() : remove();
      };
      // For example without any time left. Then nobody can clean up either.
      const own = wrap(DB, {
        prepare: (sql: string) => {
          if (isOver && !isCaught) throw new Error('stopped');
          return DB.prepare(sql);
        },
      });
      let time = START + 30 * DAY;
      let runs = 0;
      for (; (await originals()) > 1 && runs < 30; runs++) {
        goTo((time += 2 * MINUTE));
        isOver = false;
        await run({ DB: own }).catch(() => {});
        expect(await waiting()).toBeLessThanOrEqual(20);
      }
      expect(await hasOriginal(broken)).toBe(true);
      expect(await originals()).toBe(1);
      // On the first day, which has 30 runs.
      expect(runs).toBeLessThan(30);
      around = {};
      goTo(time + LEASE + MINUTE);
      await run();
      expect(await originals()).toBe(0);
    });
  }
});

describe('the log', () => {
  test('says how many, and nothing about which ones', async () => {
    const photos = await addMany(21);
    await throwAway(...photos);
    await run();
    expect(lines).toEqual([]);
    goTo(START + 30 * DAY);
    await run();
    expect(lines).toEqual([
      {
        ...{ anthotype: 'schedule', work: 'expire', at: START + 30 * DAY, ms: 0 },
        ...{ result: 'done', step: 'erase', marked: 20, photos: 20, left: 0, commit: 'unknown' },
      },
    ]);
  });

  test('says why it has failed', async () => {
    await throwAway(await add());
    goTo(START + 30 * DAY);
    around.remove = () => Promise.reject(new Error('the bucket is gone'));
    await expect(run()).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    around.batch = () => Promise.reject(new Error('D1_ERROR: the limit of today'));
    await expect(run()).rejects.toMatchObject({ code: 'DATABASE_FAILED' });
    expect(lines).toMatchObject([
      { result: 'failed', step: 'erase', code: 'STORAGE_FAILED', marked: 1, photos: 0 },
      { result: 'failed', step: 'mark', code: 'DATABASE_FAILED', marked: 0, photos: 0 },
    ]);
  });
});

test('a run stays within the limits of one invocation, however full the trash is', async () => {
  const meter = createMeter();
  await fillLibrary(createFakeLibrary({ photos: 22_000 }));
  await env.DB.prepare('UPDATE photos SET trashed_at = ?1 + change WHERE change <= 5000')
    .bind(START)
    .run();
  await env.DB.prepare(`INSERT INTO imports SELECT 'import', shot, id FROM photos`).run();
  const [, idle] = await meter.measure(() => run(meter));
  expect(idle.read).toBeLessThan(100);
  expect(idle.written).toBe(0);
  goTo(START + 31 * DAY);
  const [, busy] = await meter.measure(() => run(meter));
  vi.restoreAllMocks();
  console.log(
    `a run of the schedule: ${busy.queries} queries, ${busy.read} rows read, ${busy.written} written; without work ${idle.queries} queries, ${idle.read} rows read`,
  );
  expect(await waiting()).toBe(0);
  expect(busy.queries).toBeLessThan(50);
  // It looks through all imports once.
  expect(busy.read).toBeLessThan(30_000);
  expect(busy.written).toBeLessThan(20 * 20);
}, 60_000);

test('both lists say what time it is in the cloud, and when a photo goes', async () => {
  const photo = await add();
  const { change, library } = await device.first();
  goTo(START + 5 * DAY);
  await throwAway(photo);
  goTo(START + 6 * DAY);
  const answers = ['photos', 'trash'].map((list) =>
    device.request(`/api/${list}/changes?after=${change}&library=${library}`),
  );
  for (const answer of await Promise.all(answers)) {
    const { now, photos } = await read<TrashChanges>(answer);
    expect(now).toBe(START + 6 * DAY);
    if (photos[0]?.length === 3) expect(photos[0][2]).toBe(START + 35 * DAY);
  }
});

test('a library that has a trash already keeps it until the new Worker is there', async () => {
  await reset();
  const before = env.MIGRATIONS.findIndex(({ name }) => name.includes('trash_time'));
  await applyD1Migrations(env.DB, env.MIGRATIONS.slice(0, before));
  await fillLibrary(createFakeLibrary({ photos: 3 }));
  await env.DB.prepare('UPDATE photos SET trashed_at = 1000').run();
  const saved = await env.DB.prepare('SELECT * FROM photos').all();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  expect((await env.DB.prepare('SELECT * FROM photos').all()).results).toEqual(saved.results);
  goTo(START + 20 * DAY);
  await run();
  device = createDevice(await createLoggedIn());
  expect((await trash()).map(([, , ends]) => ends)).toEqual(Array(3).fill(START + 27 * DAY));
});

test('an older copy of the database gives everything in the trash another week', async () => {
  const photo = await add();
  await throwAway(photo);
  await env.DB.prepare('UPDATE photos SET trashed_at = 1000').run();
  const guide = env.DEPLOY_GUIDE.match(/UPDATE library SET [^"]+/)?.[0] as string;
  await env.DB.exec(guide);
  goTo(START + 2 * DAY);
  await run();
  expect((await trash()).map(([[id], , ends]) => [id, ends])).toEqual([
    [photo.id, START + 9 * DAY],
  ]);
});
