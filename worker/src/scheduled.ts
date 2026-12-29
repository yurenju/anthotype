// What happens without a request. When that is, is in wrangler.jsonc.
import { LOG_MARK, type ScheduleLine } from '../../shared/diagnostics.ts';
import type { AppError } from '../../shared/errors.ts';
import { toAppError } from './app.ts';
import { commitOf, write } from './diagnostics.ts';
import type { Env } from './env.ts';
import { tryEraseSome } from './library/erase.ts';
import { beginExpired } from './library/expire.ts';

/** Erases some photos whose time in the trash is over, and what others have left behind. */
export async function scheduled(_: unknown, env: Env): Promise<void> {
  const at = Date.now();
  const line: Pick<ScheduleLine, 'step' | 'marked' | 'photos' | 'left'> = {
    ...{ step: 'mark', marked: 0, photos: 0 },
  };
  let problem: AppError | null = null;
  try {
    line.marked = await beginExpired(env.DB);
    line.step = 'erase';
    const erased = await tryEraseSome(env);
    if (erased.ok) {
      line.photos = erased.value.erased;
      line.left = erased.value.left;
    } else {
      problem = erased.error;
    }
  } catch (error) {
    console.error(error);
    problem = toAppError(error);
  }
  // Most runs find nothing. Cloudflare writes down that they were there.
  const isWorthIt = problem || line.marked > 0 || line.photos > 0 || line.left;
  if (isWorthIt) {
    write({
      ...{ [LOG_MARK]: 'schedule', work: 'expire', at, ms: Date.now() - at },
      result: problem ? 'failed' : 'done',
      ...(problem && { code: problem.code }),
      ...line,
      commit: commitOf(env),
    });
  }
  // Cloudflare counts it as failed, too.
  if (problem) throw problem;
}
