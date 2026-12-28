// The steps of one photo, to and from the cloud. See shared/edits.ts.
import {
  type EditsBatch,
  editsPath,
  MAX_STEPS_SIZE,
  type SendEdits,
  type StoredEdits,
} from '../../../shared/edits.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import type { StoredImage } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import { json, type trySend } from '../cloud/api.ts';
import { readHistory, type Step } from '../history.ts';
import type { PictureFile } from './look.ts';
import type { EditedPicture } from './pictures.ts';
import type { CloudEdits } from './reconcile.ts';

export const problem = (code: ErrorCode, message: string) =>
  failed(new AppError({ code, stage: 'sync', message }));
/** This version does not understand them, so they stay as they are. */
export const tooNew = (where: string) =>
  problem('EDITS_TOO_NEW', `${where} has steps of a newer version`);

/** Another device may write while they are read. */
const MAX_TRIES = 5;

/** `known`: what this device knows, see `versionOf`. The steps of these writes are not sent. */
export async function tryFetchEdits(
  send: typeof trySend,
  hash: string,
  me: Author,
  known = '',
): Promise<Result<CloudEdits>> {
  for (let i = 0; i < MAX_TRIES; i++) {
    const steps: unknown[] = [];
    let first: EditsBatch | null = null;
    for (;;) {
      const batch = await send<EditsBatch>(
        `${editsPath(hash)}?from=${steps.length}&known=${known}`,
      );
      if (!batch.ok) return batch;
      first ??= batch.value;
      if (batch.value.write !== first.write) break;
      steps.push(...batch.value.steps);
      if (batch.value.more) continue;
      const { library, revision, write, current, editedAt, pictured = null } = first;
      if (!write || steps.length === 0) {
        return ok({ library, revision, write, history: null, editedAt, pictured });
      }
      const history = readHistory({ steps, current }, { by: me, at: editedAt });
      if (!history) return tooNew('the cloud');
      return ok({ library, revision, write, history, editedAt, pictured });
    }
  }
  return problem('DATABASE_BUSY', 'other devices keep changing the steps');
}

const sizeOf = (step: Step) => new TextEncoder().encode(JSON.stringify(step)).length + 1;

/** As few parts as possible. The last one goes with the write itself. */
export function splitSteps(steps: readonly Step[], limit = MAX_STEPS_SIZE): Step[][] {
  const parts: Step[][] = [[]];
  let size = 0;
  for (const step of steps) {
    const more = sizeOf(step);
    if (size > 0 && size + more > limit) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1)?.push(step);
    size += more;
  }
  return parts;
}

/** With the contents of the steps that the cloud does not have. */
export type NewEdits = Omit<SendEdits, 'steps'> & { steps: readonly Step[] };

export async function trySendEdits(
  send: typeof trySend,
  hash: string,
  edits: NewEdits,
): Promise<Result<StoredEdits>> {
  const parts = splitSteps(edits.steps);
  for (const steps of parts.slice(0, -1)) {
    const sent = await send(`${editsPath(hash)}/steps`, json({ steps }));
    if (!sent.ok) return sent;
  }
  return send(editsPath(hash), { ...json({ ...edits, steps: parts.at(-1) }), method: 'PUT' });
}

/** The library shows the edits from then on. Fails with EDITS_CONFLICT when there is a newer step. */
export async function trySendPicture(
  send: typeof trySend,
  hash: string,
  { step, isOriginal, thumbnail, preview, ratio, color }: EditedPicture,
): Promise<Result<object>> {
  const path = editsPath(hash);
  if (isOriginal) return send(`${path}/pictures?step=${step}`, { method: 'DELETE' });
  const tryPut = <T>(kind: string, { blob, hash }: PictureFile, more = {}) =>
    send<T>(`${path}/${kind}?${new URLSearchParams({ hash, ...more })}`, {
      method: 'PUT',
      headers: { 'content-type': blob.type },
      body: blob,
    });
  const stored = await tryPut<StoredImage>('preview', preview);
  if (!stored.ok) return stored;
  const shape = { ratio: String(ratio), color: String(color) };
  return tryPut('thumbnail', thumbnail, { ...shape, step, preview: stored.value.image });
}
