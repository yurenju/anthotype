// What the page needs to know about the login before anyone uses a passkey.
import { ok, type Result } from '../../../shared/result.ts';
import { cloud, json, trySend } from './api.ts';

/** Also makes the browser throw away the images it has kept. */
export async function tryLogOut(): Promise<Result<null>> {
  const result = await trySend<object>('/api/logout', json({}));
  // An expired login is just as well.
  if (!result.ok && result.error.code !== 'LOGIN_REQUIRED') return result;
  cloud.set({ state: 'login', expired: false, isAsked: false });
  return ok(null);
}

export const LINK = '#device=';

/** The token of the link that opened this page. Also removes it from the address. */
export function takeLinkToken(): string | null {
  if (!location.hash.startsWith(LINK)) return null;
  const token = location.hash.slice(LINK.length);
  history.replaceState(history.state, '', location.pathname + location.search);
  return token;
}

/** For a page that opens again before it could use the token. */
export const putLinkTokenBack = (token: string): void =>
  history.replaceState(history.state, '', LINK + token);
