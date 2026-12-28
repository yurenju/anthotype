// How the page talks to the Worker.
import type { Failure, Login } from '../../../shared/api.ts';
import { OPERATION_HEADER, SENDER_HEADER, type ShortId } from '../../../shared/diagnostics.ts';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { Store, useStore } from '../store.ts';

interface Cloud {
  /** Null until the Worker has answered for the first time. */
  state: Login['state'] | null;
  /** Requests are waiting until someone has logged in, see `tryApi`. */
  expired: boolean;
  /** Someone wants to log in now, also while they edit a photo. */
  isAsked: boolean;
}
export const cloud = new Store<Cloud>({ state: null, expired: false, isAsked: false });

/** For a button. The question comes over the page. */
export const askForLogin = (): void => cloud.set({ expired: true, isAsked: true });
/**
 * Whether the question for the passkey covers the page. Requests that wait for
 * it do not matter to someone who edits a photo, so it waits until they are done.
 */
export const showsLogin = ({ expired, isAsked }: Cloud, isEditing: boolean): boolean =>
  expired && (isAsked || !isEditing);

export const useCloud = <S>(select: (value: Cloud) => S): S => useStore(cloud, select);

/**
 * After a logout, nobody may see the photos. But when the login has only
 * expired, the list is still on this device, see `LoginGate`.
 */
export const maySeePhotos = (state: Cloud['state'], hasList: boolean): boolean =>
  state === 'logged-in' || (hasList && (state === null || state === 'login'));

/** What index.html has asked for while this code was still loading. */
interface Early {
  path: string;
  response: Promise<Response>;
}
declare global {
  interface Window {
    __early?: Early | undefined;
  }
}

let getSender: () => string | null = () => null;
/** From now on, requests say which device sends them, for the log of the Worker. */
export const nameSender = (get: () => string | null): void => {
  getSender = get;
};
const signed = (init?: RequestInit): RequestInit => {
  const headers = new Headers(init?.headers);
  const sender = getSender();
  if (sender) headers.set(SENDER_HEADER, sender);
  return { ...init, headers };
};
/** The request is part of this operation, see diagnostics/operation.ts. */
export function withOperation(id: ShortId, init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set(OPERATION_HEADER, id);
  return { ...init, headers };
}

function send(path: string, init?: RequestInit): Promise<Response> {
  const early = window.__early;
  if (early?.path !== path) return fetch(path, signed(init));
  window.__early = undefined;
  return early.response;
}

const isFailure = (body: unknown): body is Failure =>
  typeof (body as Failure | null)?.error?.code === 'string';

function toFailure(status: number, body: unknown): AppError {
  if (isFailure(body)) return new AppError(body.error);
  // Not from our Worker, for example on a host that only has the page.
  const isCloud = status === 429 || status >= 500;
  const code = status === 404 ? 'NOT_FOUND' : isCloud ? 'CLOUD_UNAVAILABLE' : 'INTERNAL';
  return new AppError({ code, stage: 'api', message: `status ${status}` });
}

const toOffline = (thrown: unknown) =>
  new AppError({ code: 'OFFLINE', stage: 'api', message: String(thrown) });

/**
 * A whole file, piece by piece. Like `trySend`, this does not bring back the
 * login. `onBytes` gets how many bytes are here.
 */
export async function tryReceive(
  path: string,
  init: RequestInit,
  onBytes: (bytes: number) => void,
): Promise<Result<Blob>> {
  try {
    const response = await fetch(path, signed(init));
    if (!response.ok || !response.body) {
      return failed(toFailure(response.status, await response.json().catch(() => null)));
    }
    const pieces: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return ok(new Blob(pieces));
      pieces.push(value);
      bytes += value.length;
      onBytes(bytes);
    }
  } catch (thrown) {
    return failed(toOffline(thrown));
  }
}

/** One request, whatever the login. Paths start with `/api/`. */
export async function trySend<T>(path: string, init?: RequestInit): Promise<Result<T>> {
  let response: Response;
  let body: unknown;
  try {
    response = await send(path, init);
    body = await response.json().catch(() => null);
  } catch (thrown) {
    return failed(toOffline(thrown));
  }
  if (response.ok && body !== null) return ok(body as T);
  return failed(toFailure(response.status, body));
}

/** Asks the Worker what to show. */
export async function tryCheckLogin(): Promise<Result<null>> {
  const login = await trySend<Login>('/api/login');
  if (!login.ok) return login;
  const { state } = login.value;
  // Perhaps another tab has logged in while requests were waiting here.
  cloud.set(state === 'logged-in' ? { state, expired: false, isAsked: false } : { state });
  return ok(null);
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
    if (result.ok) {
      if (cloud.get().state !== 'logged-in') cloud.set({ state: 'logged-in' });
      return result;
    }
    if (result.error.code !== 'LOGIN_REQUIRED') return result;
    if (cloud.get().state === null) {
      // The page has just been opened. It may be the setup that is missing.
      const login = await tryCheckLogin();
      if (!login.ok) return login;
      // Another tab has logged in between the two requests.
      if (cloud.get().state === 'logged-in') continue;
    }
    cloud.set({ expired: true });
    await waitForLogin();
  }
}

export const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
