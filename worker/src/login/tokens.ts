import { isoBase64URL } from '@simplewebauthn/server/helpers';

/** 256 random bits, which nobody can guess. */
export const createToken = (): string =>
  isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));

/**
 * What the database keeps of a secret. A fast hash is enough, because all of
 * them are long and random.
 */
export async function hash(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return isoBase64URL.fromBuffer(new Uint8Array(digest));
}
