// How the page talks to the Worker.
import type { Failure, Login } from '../../../shared/api.ts';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { Store, useStore } from '../store.ts';

interface Cloud {
  /** Null until the Worker has answered for the first time. */
  state: Login['state'] | null;
  /** The login ended while the page was in use. `LoginAgain` then asks for it. */
  expired: boolean;
}
export const cloud = new Store<Cloud>({ state: null, expired: false });
export const useCloud = <S>(select: (value: Cloud) => S): S => useStore(cloud, select);

const isFailure = (body: unknown): body is Failure =>
  typeof (body as Failure | null)?.error?.code === 'string';

/** One request, whatever the login. Paths start with `/api/`. */
export async function trySend<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(path, init);
    body = await response.json().catch(() => null);
  } catch (thrown) {
    return failed(new AppError({ code: 'OFFLINE', stage: 'api', message: String(thrown) }));
  }
  if (response.ok && body !== null) return ok(body as T);
  if (isFailure(body)) return failed(new AppError(body.error));
  // Not from our Worker, for example on a host that only has the page.
  const code = response.status === 404 ? 'NOT_FOUND' : 'INTERNAL';
  return failed(new AppError({ code, stage: 'api', message: `status ${response.status}` }));
}

/** Resolves when the login works again, or at once when it does. */
export const waitForLogin = (): Promise<void> =>
  new Promise((resolve) => {
    if (!cloud.get().expired) return resolve();
    const stop = cloud.subscribe(() => {
      if (cloud.get().expired) return;
      stop();
      resolve();
    });
  });

/**
 * Use this for everything behind the login. When the login has expired, it
 * asks for the passkey over the current page, waits, and sends the request
 * again. So callers never see LOGIN_REQUIRED and keep all they have in memory.
 */
export async function tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  for (;;) {
    const result = await trySend<T>(path, init);
    if (result.ok || result.error.code !== 'LOGIN_REQUIRED') return result;
    cloud.set({ expired: true });
    await waitForLogin();
  }
}

export const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
