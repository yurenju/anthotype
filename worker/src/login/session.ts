import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppContext } from '../app.ts';
import { createToken, hash } from './tokens.ts';

const DAY = 24 * 60 * 60_000;
const LIFETIME = 60 * DAY;
/** A visit makes the session last longer, but writes that at most once a day. */
const RENEW_AFTER = DAY;

// The prefix makes browsers insist on Secure, on this exact host and on `/`.
const COOKIE = '__Host-session';
const writeCookie = (c: AppContext, token: string) =>
  setCookie(c, COOKIE, token, {
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'Strict',
    maxAge: LIFETIME / 1000,
  });

export interface Session {
  tokenHash: string;
  passkeyId: string;
}

/** One indexed read, because every thumbnail passes here. */
export async function findSession(c: AppContext): Promise<Session | null> {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const tokenHash = await hash(token);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    'SELECT passkey_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?',
  )
    .bind(tokenHash, now)
    .first<{ passkey_id: string; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= now + LIFETIME - RENEW_AFTER) {
    // Of many requests at the same time, one writes.
    await c.env.DB.prepare(
      'UPDATE sessions SET expires_at = ?1 WHERE token_hash = ?2 AND expires_at = ?3',
    )
      .bind(now + LIFETIME, tokenHash, row.expires_at)
      .run();
    writeCookie(c, token);
  }
  return { tokenHash, passkeyId: row.passkey_id };
}

/**
 * The statements that start a session. They fail when the passkey is gone, so
 * put them into one batch with what makes or checks it.
 */
export async function newSession({ DB }: AppContext['env'], passkeyId: string) {
  const token = createToken();
  const now = Date.now();
  return {
    token,
    statements: [
      DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
      DB.prepare('INSERT INTO sessions (token_hash, passkey_id, expires_at) VALUES (?, ?, ?)').bind(
        await hash(token),
        passkeyId,
        now + LIFETIME,
      ),
    ],
  };
}

/** After the statements have run. */
export const rememberSession = writeCookie;

export async function endSession(c: AppContext, { tokenHash }: Session): Promise<void> {
  await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  deleteCookie(c, COOKIE, { path: '/', secure: true });
}
