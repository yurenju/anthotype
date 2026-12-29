import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Failure } from '../../shared/api.ts';
import { AppError, type ErrorCode } from '../../shared/errors.ts';
import type { Env } from './env.ts';
import type { Session } from './login/session.ts';

export interface AppBindings {
  Bindings: Env;
  /** Set on every route that is not public, see login/guard.ts. */
  Variables: { session: Session; /** Why the answer is a failure. */ failure: ErrorCode };
}
export type AppContext = Context<AppBindings>;

const STATUS_CODES: Partial<Record<ErrorCode, ContentfulStatusCode>> = {
  NOT_FOUND: 404,
  REQUEST_INVALID: 400,
  REQUEST_TOO_LARGE: 413,
  CROSS_SITE: 403,
  TOO_MANY_TRIES: 429,
  LOGIN_REQUIRED: 401,
  LOGIN_TIMED_OUT: 403,
  PASSKEY_UNKNOWN: 403,
  PASSKEY_REJECTED: 403,
  PASSKEY_EXISTS: 409,
  WRONG_ADDRESS: 403,
  SETUP_CODE_UNUSABLE: 403,
  SETUP_CODE_WRONG: 403,
  SETUP_CODE_USED: 403,
  LINK_INVALID: 403,
  DATABASE_FAILED: 503,
  DATABASE_BUSY: 503,
  FILE_UNKNOWN: 404,
  PHOTO_ERASED: 410,
  UPLOAD_GONE: 410,
  UPLOAD_INCOMPLETE: 409,
  UPLOAD_CORRUPT: 422,
  LIST_OUTDATED: 409,
  EDITS_CONFLICT: 409,
  EDITS_INCOMPLETE: 409,
  EDITS_OF_OTHER_FILE: 409,
  STORAGE_FAILED: 503,
};

/** Its message goes to the browser, so it must not contain details. */
export function answerFailure(c: AppContext, error: AppError): Response {
  c.set('failure', error.code);
  return c.json<Failure>({ error: error.toJSON() }, STATUS_CODES[error.code] ?? 500);
}

/** For what nobody has expected. */
export function toAppError(error: unknown): AppError {
  // D1 marks its errors only in the message.
  return error instanceof Error && error.message.startsWith('D1_')
    ? new AppError({
        code: 'DATABASE_FAILED',
        stage: 'api',
        message: 'The database did not answer.',
      })
    : new AppError({ code: 'INTERNAL', stage: 'api', message: 'Something went wrong.' });
}

/** An app without routes: what all answers have in common. */
export function createApp() {
  const app = new Hono<AppBindings>();
  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
    // Other websites cannot show the photos, not even other subdomains.
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
  });
  app.notFound((c) =>
    answerFailure(
      c,
      new AppError({ code: 'NOT_FOUND', stage: 'api', message: 'There is nothing here.' }),
    ),
  );
  app.onError((error, c) => {
    console.error(error);
    return answerFailure(c, toAppError(error));
  });
  return app;
}
