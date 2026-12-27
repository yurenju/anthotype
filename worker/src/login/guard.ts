import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { AppError } from '../../../shared/errors.ts';
import { type AppBindings, answerFailure } from '../app.ts';
import { findSession } from './session.ts';

/** Everything that works without a login. All other routes are closed. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/status',
  'GET /api/login',
  'POST /api/login/options',
  'POST /api/login',
  'POST /api/setup/options',
  'POST /api/setup',
  'POST /api/join/options',
  'POST /api/join',
]);

/** Has to come before all routes. */
export const guard: MiddlewareHandler<AppBindings> = async (c, next) => {
  const { method, path, url } = c.req;
  // Browsers send the origin with everything that may change something. The
  // cookie is SameSite=Strict, but that still allows other subdomains.
  const changes = method !== 'GET' && method !== 'HEAD';
  if (changes && c.req.header('origin') !== new URL(url).origin) {
    return answerFailure(
      c,
      new AppError({ code: 'CROSS_SITE', stage: 'login', message: 'Wrong origin.' }),
    );
  }
  // Hono answers HEAD like GET.
  if (!PUBLIC_ROUTES.has(`${method === 'HEAD' ? 'GET' : method} ${path}`)) {
    const session = await findSession(c);
    if (!session) {
      const exists = matchedRoutes(c).some((route) => route.path !== '/*');
      if (!exists) return c.notFound();
      return answerFailure(
        c,
        new AppError({ code: 'LOGIN_REQUIRED', stage: 'login', message: 'Log in first.' }),
      );
    }
    c.set('session', session);
  }
  return next();
};
