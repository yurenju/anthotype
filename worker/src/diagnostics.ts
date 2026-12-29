// What the Worker writes into its log to find out later why something went
// wrong, see docs/agents/diagnostics.md. Requests only of someone who is logged in:
// others may use this website one day, and their data is not for its owner.
//
// The log is all there is. Nothing goes into D1, whose daily limit is needed
// for importing photos.
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { matchedRoutes } from 'hono/route';
import {
  DIAGNOSTICS_PATH,
  type DeviceLine,
  isCommit,
  isShortId,
  LOG_MARK,
  type LogLine,
  MAX_BATCH_SIZE,
  OPERATION_HEADER,
  readBatch,
  readSender,
  type RequestLine,
  SENDER_HEADER,
} from '../../shared/diagnostics.ts';
import { type AppBindings, answerFailure } from './app.ts';
import type { Env } from './env.ts';
import { failure } from './library/failure.ts';

/** As an object, so that Cloudflare can search its fields. */
export const write = (line: LogLine): void => console.log(line);

/**
 * Scrolling asks for hundreds of them, and an import sends two for each photo.
 * They would use up the daily limit of the log.
 */
const PICTURES = /\/(thumbnail|preview)(\/:name)?$/;

function isWorthIt(route: string, status: number): boolean {
  // Records about sending records would never end.
  if (route === DIAGNOSTICS_PATH) return false;
  return status >= 400 || !PICTURES.test(route);
}

/** Has to come before the guard. */
export const logRequests: MiddlewareHandler<AppBindings> = async (c, next) => {
  const at = Date.now();
  await next();
  // Only the guard sets it.
  if (!c.get('session')) return;
  const { method } = c.req;
  const { status } = c.res;
  const route = matchedRoutes(c).findLast(({ path }) => path !== '/*')?.path ?? 'none';
  if (!isWorthIt(route, status)) return;
  const code = c.get('failure');
  const operation = c.req.header(OPERATION_HEADER);
  const sender = readSender(c.req.header(SENDER_HEADER));
  write({
    [LOG_MARK]: 'request',
    ...{ at, method, route, status, ms: Date.now() - at },
    ...(code && { code }),
    ...(isShortId(operation) && { operation }),
    ...(sender && { device: sender.device, on: sender.on, page: sender.commit }),
    commit: commitOf(c.env),
  } satisfies RequestLine);
};

const UNKNOWN = 'unknown' as RequestLine['commit'];
export const commitOf = (env: Env) => (isCommit(env.COMMIT) ? env.COMMIT : UNKNOWN);

export const diagnostics = new Hono<AppBindings>();

const limited = bodyLimit({
  maxSize: MAX_BATCH_SIZE,
  onError: (c) => answerFailure(c, failure('REQUEST_TOO_LARGE', 'Too many records.').error),
});

diagnostics.post(DIAGNOSTICS_PATH, limited, async (c) => {
  const receivedAt = Date.now();
  const batch = readBatch(await c.req.json().catch(() => null));
  if (!batch) return answerFailure(c, failure('REQUEST_INVALID', 'These are no records.').error);
  const { device, on, sentAt, records } = batch;
  for (const record of records) {
    write({ [LOG_MARK]: 'device', device, on, sentAt, receivedAt, ...record } satisfies DeviceLine);
  }
  return c.json({});
});
