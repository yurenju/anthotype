import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { decodeClientDataJSON, isoBase64URL } from '@simplewebauthn/server/helpers';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { AppContext } from '../app.ts';

const CHALLENGE_LIFETIME = 5 * 60_000;

type Purpose = 'login' | 'setup' | 'join' | 'link';

export const failure = (code: ErrorCode, message: string) =>
  failed(new AppError({ code, stage: 'login', message }));

/** The address of this request. A passkey belongs to its host name. */
const addressOf = (c: AppContext) => {
  const { origin, hostname } = new URL(c.req.url);
  return { expectedOrigin: origin, expectedRPID: hostname };
};

async function store(c: AppContext, challenge: string, purpose: Purpose, subject: string) {
  const { DB } = c.env;
  const now = Date.now();
  await DB.batch([
    DB.prepare('DELETE FROM challenges WHERE expires_at <= ?').bind(now),
    DB.prepare(
      'INSERT INTO challenges (challenge, purpose, subject, expires_at) VALUES (?, ?, ?, ?)',
    ).bind(challenge, purpose, subject, now + CHALLENGE_LIFETIME),
  ]);
}

/** Finds what we asked and deletes it, so each answer counts once, right or wrong. */
async function tryTakeChallenge(
  c: AppContext,
  purpose: Purpose,
  answer: { response: { clientDataJSON: string } },
): Promise<Result<{ challenge: string; subject: string }>> {
  let challenge: string;
  try {
    challenge = decodeClientDataJSON(answer.response.clientDataJSON).challenge;
    if (typeof challenge !== 'string') throw new TypeError('no challenge');
  } catch {
    return failure('REQUEST_INVALID', 'This is not the answer of a passkey.');
  }
  const row = await c.env.DB.prepare(
    `DELETE FROM challenges WHERE challenge = ? AND purpose = ? AND expires_at > ?
     RETURNING challenge, subject`,
  )
    .bind(challenge, purpose, Date.now())
    .first<{ challenge: string; subject: string }>();
  return row ? ok(row) : failure('LOGIN_TIMED_OUT', 'This took too long. Try again.');
}

/** What the browser needs to make a passkey. */
export async function askForNewPasskey(
  c: AppContext,
  purpose: 'setup' | 'join',
  subject: string,
  /** Of the other devices. Without one, this passkey is for a new user. */
  existing?: { userHandle: string; passkeys: { id: string; transports: string }[] },
) {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const options = await generateRegistrationOptions({
    rpName: 'anthotype',
    challenge,
    rpID: addressOf(c).expectedRPID,
    userName: 'anthotype',
    userDisplayName: 'anthotype',
    // Any random value names a new user. This one comes back with the answer.
    userID: existing ? isoBase64URL.toBuffer(existing.userHandle) : challenge,
    // One device does not need two.
    excludeCredentials: (existing?.passkeys ?? []).map(({ id, transports }) => ({
      id,
      transports: JSON.parse(transports) as AuthenticatorTransport[],
    })),
    // The login asks for no name, so the passkey has to know it. And whoever
    // holds an unlocked phone still has to show that it is theirs.
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  await store(c, options.challenge, purpose, subject);
  return options;
}

export interface NewPasskey {
  id: string;
  publicKey: string;
  counter: number;
  transports: string;
  origin: string;
  challenge: string;
  /** What the challenge was made for. */
  subject: string;
}

export async function tryReadNewPasskey(
  c: AppContext,
  purpose: 'setup' | 'join',
  answer: RegistrationResponseJSON,
): Promise<Result<NewPasskey>> {
  const asked = await tryTakeChallenge(c, purpose, answer);
  if (!asked.ok) return asked;
  try {
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: answer,
      expectedChallenge: asked.value.challenge,
      ...addressOf(c),
      requireUserVerification: true,
    });
    if (!verified) return failure('PASSKEY_REJECTED', 'The passkey is not valid.');
    const { credential, origin } = registrationInfo;
    return ok({
      id: credential.id,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: JSON.stringify(credential.transports ?? []),
      origin,
      ...asked.value,
    });
  } catch (error) {
    console.warn(error);
    return failure('PASSKEY_REJECTED', 'The passkey is not valid.');
  }
}

/** What the browser needs to use a passkey. */
export async function askForPasskey(c: AppContext, purpose: 'login' | 'link', subject = '') {
  const options = await generateAuthenticationOptions({
    rpID: addressOf(c).expectedRPID,
    userVerification: 'required',
  });
  await store(c, options.challenge, purpose, subject);
  return options;
}

interface PasskeyRow {
  public_key: string;
  counter: number;
  origin: string;
}

/** Returns the ID of the passkey and the statement that stores its new counter. */
export async function tryCheckPasskey(
  c: AppContext,
  purpose: 'login' | 'link',
  answer: AuthenticationResponseJSON,
  subject = '',
): Promise<Result<{ id: string; statement: D1PreparedStatement }>> {
  const { DB } = c.env;
  const asked = await tryTakeChallenge(c, purpose, answer);
  if (!asked.ok) return asked;
  if (asked.value.subject !== subject) {
    return failure('LOGIN_TIMED_OUT', 'This was meant for another session.');
  }
  const passkey = await DB.prepare(
    `SELECT public_key, counter, origin FROM passkeys
     JOIN setups ON setups.id = passkeys.setup_id WHERE passkeys.id = ?`,
  )
    .bind(String(answer.id))
    .first<PasskeyRow>();
  if (!passkey) return failure('PASSKEY_UNKNOWN', 'This passkey is not registered.');
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: answer,
      expectedChallenge: asked.value.challenge,
      expectedOrigin: passkey.origin,
      expectedRPID: new URL(passkey.origin).hostname,
      credential: {
        id: answer.id,
        publicKey: isoBase64URL.toBuffer(passkey.public_key),
        counter: passkey.counter,
      },
      requireUserVerification: true,
    });
    if (!verified) return failure('PASSKEY_REJECTED', 'The passkey is not valid.');
    return ok({
      id: answer.id,
      statement: DB.prepare(
        // Two logins at the same time must not set it back.
        'UPDATE passkeys SET counter = max(counter, ?) WHERE id = ?',
      ).bind(authenticationInfo.newCounter, answer.id),
    });
  } catch (error) {
    console.warn(error);
    return failure('PASSKEY_REJECTED', 'The passkey is not valid.');
  }
}
