import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Failure } from '../../shared/api.ts';
import { AppError, type ErrorCode } from '../../shared/errors.ts';
import type { Env } from './env.ts';

export type AppContext = Context<{ Bindings: Env }>;

const STATUS_CODES: Partial<Record<ErrorCode, ContentfulStatusCode>> = {
  NOT_FOUND: 404,
  DATABASE_FAILED: 503,
  STORAGE_FAILED: 503,
};

/** Its message goes to the browser, so it must not contain details. */
export const answerFailure = (c: AppContext, error: AppError): Response =>
  c.json<Failure>({ error: error.toJSON() }, STATUS_CODES[error.code] ?? 500);

/** An app without routes: what all answers have in common. */
export function createApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  });
  app.notFound((c) =>
    answerFailure(
      c,
      new AppError({ code: 'NOT_FOUND', stage: 'api', message: 'There is nothing here.' }),
    ),
  );
  app.onError((error, c) => {
    console.error(error);
    return answerFailure(
      c,
      new AppError({ code: 'INTERNAL', stage: 'api', message: 'Something went wrong.' }),
    );
  });
  return app;
}
