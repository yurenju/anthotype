import {
  type AuthenticationResponseJSON,
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  sendSignal,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import type { DeviceLink, Login } from '../../../shared/api.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { cloud, json, tryApi, trySend } from './api.ts';

type Send = typeof trySend;

export const canUsePasskeys = browserSupportsWebAuthn;

/** Asks the Worker what to show. */
export async function tryCheckLogin(): Promise<Result<null>> {
  const login = await trySend<Login>('/api/login');
  if (!login.ok) return login;
  cloud.set({ state: login.value.state });
  return ok(null);
}

function passkeyError(thrown: unknown): AppError {
  const { name, message, code: detail } = thrown as Error & { code?: string };
  let code: ErrorCode = 'INTERNAL';
  if (name === 'NotAllowedError' || name === 'AbortError') code = 'PASSKEY_CANCELLED';
  else if (name === 'InvalidStateError') code = 'PASSKEY_EXISTS';
  else if (name === 'ConstraintError' || name === 'NotSupportedError') code = 'PASSKEY_UNSUPPORTED';
  else if (detail === 'ERROR_INVALID_RP_ID') code = 'WRONG_ADDRESS';
  return new AppError({ code, stage: 'passkey', message });
}

/** Uses a passkey for what `path` asks, and sends the answer. */
async function tryUsePasskey<T>(send: Send, path: string): Promise<Result<T>> {
  const options = await send<PublicKeyCredentialRequestOptionsJSON>(`${path}/options`, json({}));
  if (!options.ok) return options;
  let answer: AuthenticationResponseJSON;
  try {
    answer = await startAuthentication({ optionsJSON: options.value });
  } catch (thrown) {
    return failed(passkeyError(thrown));
  }
  const result = await send<T>(path, json(answer));
  if (!result.ok && result.error.code === 'PASSKEY_UNKNOWN') {
    // Lets the password manager stop offering it. Not every browser can.
    void sendSignal({
      signalName: 'unknownCredential',
      rpID: options.value.rpId ?? location.hostname,
      credentialID: answer.id,
    }).catch(() => {});
  }
  return result;
}

const loggedIn = (result: Result<object>): Result<null> => {
  if (!result.ok) return result;
  cloud.set({ state: 'logged-in', expired: false });
  return ok(null);
};

/** Makes a passkey for what `path` allows, which also logs in. */
async function tryCreatePasskey(path: string, first: RequestInit): Promise<Result<null>> {
  const options = await trySend<PublicKeyCredentialCreationOptionsJSON>(`${path}/options`, first);
  if (!options.ok) return options;
  let answer: RegistrationResponseJSON;
  try {
    answer = await startRegistration({ optionsJSON: options.value });
  } catch (thrown) {
    return failed(passkeyError(thrown));
  }
  return loggedIn(await trySend<object>(path, json(answer)));
}

export const tryLogIn = async (): Promise<Result<null>> =>
  loggedIn(await tryUsePasskey<object>(trySend, '/api/login'));

/** The code goes into the body of a form, never into an address. */
export const trySetUp = (code: string): Promise<Result<null>> =>
  tryCreatePasskey('/api/setup', { method: 'POST', body: new URLSearchParams({ code }) });

export const tryJoin = (token: string): Promise<Result<null>> =>
  tryCreatePasskey('/api/join', json({ token }));

export async function tryLogOut(): Promise<Result<null>> {
  const result = await trySend<object>('/api/logout', json({}));
  // An expired login is just as well.
  if (!result.ok && result.error.code !== 'LOGIN_REQUIRED') return result;
  cloud.set({ state: 'login', expired: false });
  return ok(null);
}

const LINK = '#device=';

/** Checks the passkey once more and returns an address for the new device. */
export async function tryMakeLink(): Promise<Result<{ url: string; expiresInMs: number }>> {
  const link = await tryUsePasskey<DeviceLink>(tryApi, '/api/device-links');
  if (!link.ok) return link;
  const { token, expiresInMs } = link.value;
  // Browsers never send the part after `#`, so no server or log sees the token.
  return ok({ url: location.origin + location.pathname + LINK + token, expiresInMs });
}

/** The token of the link that opened this page. Also removes it from the address. */
export function takeLinkToken(): string | null {
  if (!location.hash.startsWith(LINK)) return null;
  const token = location.hash.slice(LINK.length);
  history.replaceState(history.state, '', location.pathname + location.search);
  return token;
}
