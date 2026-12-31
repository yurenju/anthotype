import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AddedFiles, CheckedFiles } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import { type AppBindings, type AppContext, answerFailure } from '../app.ts';
import { tryAddFiles } from './add.ts';
import { tryListAlbumChanges, tryUpdateAlbums } from './albums.ts';
import { listFirst, tryListChanges, tryListMore } from './changes.ts';
import { checkFiles } from './check.ts';
import { tryShowEdits, tryShowOriginal, tryStoreEditedPreview } from './edited-pictures.ts';
import { tryReadEdits, tryStageSteps, tryStoreEdits } from './edits.ts';
import { tryBeginErasing, tryEraseSome } from './erase.ts';
import { failure, invalid } from './failure.ts';
import { tryStoreFilePreview } from './file-previews.ts';
import { tryReadImage, tryStoreImage } from './images.ts';
import { tryBringAlbums } from './lightroom-albums.ts';
import { tryBringMarks, tryCheckLightroom } from './lightroom.ts';
import { tryReadOriginal } from './original.ts';
import { tryReadPhoto } from './photo.ts';
import type { ImageKind } from './storage.ts';
import { tryListTrash, tryListTrashChanges } from './trash.ts';
import { tryUpdatePhotos } from './update.ts';
import {
  tryCancelUpload,
  tryCompleteUpload,
  tryStartUpload,
  tryStoreFile,
  tryStorePart,
} from './uploads.ts';
import { isId, tryReadFilesToCheck, tryReadNewFiles } from './validate.ts';
import { tryWithdraw } from './withdraw.ts';

/** The types and the rules of these routes are in library.ts, albums.ts and lightroom.ts of shared. */
export const library = new Hono<AppBindings>();

const limited = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => answerFailure(c, failure('REQUEST_TOO_LARGE', 'The request is too large.').error),
});

/** Undefined, which no check accepts, when it is not JSON. */
const readJson = (c: AppContext): Promise<unknown> => c.req.json().catch(() => undefined);
const answer = <T extends object | null>(c: AppContext, result: Result<T>) =>
  result.ok ? c.json(result.value ?? {}) : answerFailure(c, result.error);
const answerJson = (c: AppContext, result: Result<string>) =>
  result.ok
    ? c.body(result.value, 200, { 'content-type': 'application/json' })
    : answerFailure(c, result.error);
const answerFile = (c: AppContext, result: Result<Response>) =>
  result.ok ? result.value : answerFailure(c, result.error);

library.post('/api/files/check', limited, async (c) => {
  const files = tryReadFilesToCheck(await readJson(c));
  if (!files.ok) return answerFailure(c, files.error);
  return c.json<CheckedFiles>(await checkFiles(c.env.DB, files.value));
});

library.post('/api/files', limited, async (c) => {
  const request = tryReadNewFiles(await readJson(c));
  if (!request.ok) return answerFailure(c, request.error);
  const added = await tryAddFiles(c.env, request.value);
  return added.ok ? c.json<AddedFiles>({ files: added.value }) : answerFailure(c, added.error);
});

library.put('/api/files/:hash', async (c) =>
  answer(c, await tryStoreFile(c.env, c.req.param('hash'), c.req.query('photo'), c.req.raw)),
);
library.get('/api/files/:hash', async (c) =>
  answerFile(c, await tryReadOriginal(c, c.req.param('hash'))),
);

library.get('/api/files/:hash/edits', async (c) =>
  answerJson(
    c,
    await tryReadEdits(c.env.DB, c.req.param('hash'), c.req.query('from'), c.req.query('known')),
  ),
);
library.put('/api/files/:hash/edits', limited, async (c) =>
  answer(c, await tryStoreEdits(c.env.DB, c.req.param('hash'), await readJson(c))),
);
library.post('/api/files/:hash/edits/steps', limited, async (c) =>
  answer(c, await tryStageSteps(c.env.DB, c.req.param('hash'), await readJson(c))),
);

library.put('/api/files/:hash/edits/preview', async (c) =>
  answer(c, await tryStoreEditedPreview(c, c.req.param('hash'))),
);
library.put('/api/files/:hash/edits/thumbnail', async (c) =>
  answer(c, await tryShowEdits(c, c.req.param('hash'))),
);
library.delete('/api/files/:hash/edits/pictures', async (c) =>
  answer(c, await tryShowOriginal(c, c.req.param('hash'))),
);

library.put('/api/files/:hash/preview', async (c) =>
  answer(c, await tryStoreFilePreview(c, c.req.param('hash'))),
);

library.put('/api/uploads/:id', limited, async (c) => {
  const id = c.req.param('id');
  return answer(
    c,
    isId(id) ? await tryStartUpload(c.env, id, await readJson(c)) : invalid('This is not a UUID.'),
  );
});
library.put('/api/uploads/:id/parts/:number', async (c) =>
  answer(c, await tryStorePart(c.env, c.req.param('id'), Number(c.req.param('number')), c.req.raw)),
);
library.post('/api/uploads/:id/complete', async (c) =>
  answer(c, await tryCompleteUpload(c.env, c.req.param('id'))),
);
library.delete('/api/uploads/:id', async (c) =>
  answer(c, await tryCancelUpload(c.env, c.req.param('id'))),
);

library.get('/api/photos', async (c) => {
  const before = c.req.query('before');
  return before === undefined
    ? c.body(await listFirst(c.env.DB), 200, { 'content-type': 'application/json' })
    : answerJson(c, await tryListMore(c.env.DB, before));
});
library.patch('/api/photos', limited, async (c) =>
  answer(c, await tryUpdatePhotos(c.env.DB, await readJson(c))),
);
// Before the route with an id.
library.get('/api/photos/changes', async (c) =>
  answerJson(c, await tryListChanges(c.env.DB, c.req.query())),
);
library.get('/api/photos/:id', async (c) =>
  answer(c, await tryReadPhoto(c.env.DB, c.req.param('id'))),
);

library.patch('/api/albums', limited, async (c) =>
  answer(c, await tryUpdateAlbums(c.env.DB, await readJson(c))),
);
library.get('/api/albums/changes', async (c) =>
  answerJson(c, await tryListAlbumChanges(c.env.DB, c.req.query())),
);

library.post('/api/lightroom/check', limited, async (c) =>
  answer(c, await tryCheckLightroom(c.env.DB, await readJson(c))),
);
library.post('/api/lightroom/marks', limited, async (c) =>
  answer(c, await tryBringMarks(c.env.DB, await readJson(c))),
);
library.post('/api/lightroom/albums', limited, async (c) =>
  answer(c, await tryBringAlbums(c.env.DB, await readJson(c))),
);
library.post('/api/lightroom/withdraw', limited, async (c) =>
  answer(c, await tryWithdraw(c.env, await readJson(c))),
);

library.get('/api/trash', async (c) =>
  answerJson(c, await tryListTrash(c.env.DB, c.req.query('before'))),
);
library.get('/api/trash/changes', async (c) =>
  answerJson(c, await tryListTrashChanges(c.env.DB, c.req.query())),
);
library.post('/api/trash/erase', limited, async (c) =>
  answer(c, await tryBeginErasing(c.env.DB, await readJson(c))),
);
library.post('/api/trash/erase/continue', async (c) => answer(c, await tryEraseSome(c.env)));

for (const kind of ['thumbnail', 'preview'] as const satisfies ImageKind[]) {
  library.put(`/api/photos/:id/${kind}`, async (c) =>
    answer(c, await tryStoreImage(c, kind, c.req.param('id'))),
  );
  library.get(`/api/photos/:id/${kind}/:name`, async (c) =>
    answerFile(c, await tryReadImage(c, kind, c.req.param('id'), c.req.param('name'))),
  );
}
