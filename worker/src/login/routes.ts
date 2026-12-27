import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DeviceLink, Login } from '../../../shared/api.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { type AppBindings, type AppContext, answerFailure } from '../app.ts';
import { mayTry } from './limit.ts';
import {
  askForNewPasskey,
  askForPasskey,
  failure,
  type NewPasskey,
  tryCheckPasskey,
  tryReadNewPasskey,
} from './passkeys.ts';
import { sameSecret } from './same-secret.ts';
import { endSession, findSession, newSession, rememberSession } from './session.ts';
import { usableSetupCode } from './setup-code.ts';
import { createToken, hash } from './tokens.ts';

const LINK_LIFETIME = 10 * 60_000;
const MAX_BODY = 64 * 1024;

export const login = new Hono<AppBindings>();

const limited = bodyLimit({
  maxSize: MAX_BODY,
  onError: (c) => answerFailure(c, failure('REQUEST_TOO_LARGE', 'The request is too large.').error),
});

interface Answer<T> {
  value: T;
  /** Of a new session. */
  token?: string;
}

/** A route that takes JSON and may start a session. */
const route =
  <Body, T>(handle: (c: AppContext, body: Body) => Promise<Result<Answer<T>>>) =>
  async (c: AppContext) => {
    const text = await c.req.text();
    let body: Body;
    try {
      body = (text ? JSON.parse(text) : {}) as Body;
    } catch {
      return answerFailure(c, failure('REQUEST_INVALID', 'This is not JSON.').error);
    }
    const result = await handle(c, body);
    if (!result.ok) return answerFailure(c, result.error);
    if (result.value.token) rememberSession(c, result.value.token);
    return c.json(result.value.value);
  };

const tooMany = () => failure('TOO_MANY_TRIES', 'Too many attempts. Wait a minute.');

interface Setup {
  code_hash: string;
  origin: string;
}
/** The setup that made the passkeys that work now. */
const lastSetup = ({ env }: AppContext) =>
  env.DB.prepare('SELECT code_hash, origin FROM setups ORDER BY id DESC LIMIT 1').first<Setup>();

async function isUsed(c: AppContext, codeHash: string): Promise<boolean> {
  const row = await c.env.DB.prepare('SELECT id FROM setups WHERE code_hash = ?')
    .bind(codeHash)
    .first();
  return row !== null;
}

async function stateOf(c: AppContext): Promise<Login['state']> {
  if (await findSession(c)) return 'logged-in';
  const setup = await lastSetup(c);
  const code = usableSetupCode(c.env.SETUP_CODE, c.req.url);
  const isOpen = code !== null && !(await isUsed(c, await hash(code)));
  if (!setup) return isOpen ? 'setup' : 'setup-unusable';
  if (isOpen) return 'setup-again';
  return setup.origin === new URL(c.req.url).origin ? 'login' : 'wrong-address';
}

/** Runs all statements or none. `refused` says what an error of SQLite means. */
async function tryBatch(
  c: AppContext,
  statements: D1PreparedStatement[],
  refused: Record<string, Result<never>>,
): Promise<Result<null>> {
  try {
    await c.env.DB.batch(statements);
    return ok(null);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    for (const [constraint, result] of Object.entries(refused)) {
      if (message.includes(constraint)) return result;
    }
    throw error;
  }
}

/** `setupId` is a query for one value. Without a result, the insert fails. */
const insertPasskey = (
  c: AppContext,
  passkey: NewPasskey,
  setupId: string,
  values: (string | number)[],
) =>
  c.env.DB.prepare(
    `INSERT INTO passkeys (id, public_key, counter, transports, created_at, setup_id)
     VALUES (?, ?, ?, ?, ?, (${setupId}))`,
  ).bind(passkey.id, passkey.publicKey, passkey.counter, passkey.transports, Date.now(), ...values);

login.get('/api/login', async (c) => c.json<Login>({ state: await stateOf(c) }));

login.post(
  '/api/login/options',
  limited,
  route(async (c) => {
    if (!(await mayTry(c))) return tooMany();
    const setup = await lastSetup(c);
    if (setup && setup.origin !== new URL(c.req.url).origin) {
      return failure('WRONG_ADDRESS', 'The passkeys belong to another address.');
    }
    return ok({ value: await askForPasskey(c, 'login') });
  }),
);

login.post(
  '/api/login',
  limited,
  route<AuthenticationResponseJSON, object>(async (c, body) => {
    const passkey = await tryCheckPasskey(c, 'login', body);
    if (!passkey.ok) return passkey;
    const { token, statements } = await newSession(c.env, passkey.value.id);
    const stored = await tryBatch(c, [passkey.value.statement, ...statements], {
      // A new setup has removed it in the meantime.
      'FOREIGN KEY constraint failed': failure(
        'PASSKEY_UNKNOWN',
        'This passkey is not registered.',
      ),
    });
    return stored.ok ? ok({ value: {}, token }) : stored;
  }),
);

// The setup code only comes in the body of a form, never in an address.
login.post('/api/setup/options', limited, async (c) => {
  if (!(await mayTry(c))) return answerFailure(c, tooMany().error);
  const code = usableSetupCode(c.env.SETUP_CODE, c.req.url);
  if (!code) {
    const { error } = failure('SETUP_CODE_UNUSABLE', 'The setup code is missing or too simple.');
    return answerFailure(c, error);
  }
  const given = new URLSearchParams(await c.req.text()).get('code')?.trim() ?? '';
  if (!(await sameSecret(given, code))) {
    return answerFailure(c, failure('SETUP_CODE_WRONG', 'This is not the setup code.').error);
  }
  const codeHash = await hash(code);
  if (await isUsed(c, codeHash)) {
    return answerFailure(c, failure('SETUP_CODE_USED', 'The setup code was already used.').error);
  }
  return c.json(await askForNewPasskey(c, 'setup', codeHash));
});

login.post(
  '/api/setup',
  limited,
  route<RegistrationResponseJSON, object>(async (c, body) => {
    const passkey = await tryReadNewPasskey(c, 'setup', body);
    if (!passkey.ok) return passkey;
    const { id, origin, challenge, subject: codeHash } = passkey.value;
    // Someone may have changed it since the first step.
    const code = usableSetupCode(c.env.SETUP_CODE, c.req.url);
    if (!code || (await hash(code)) !== codeHash) {
      return failure('SETUP_CODE_WRONG', 'The setup code has changed.');
    }
    const { DB } = c.env;
    const { token, statements } = await newSession(c.env, id);
    const stored = await tryBatch(
      c,
      [
        // First, because it fails for everyone but the first who uses the code.
        DB.prepare(
          'INSERT INTO setups (code_hash, origin, user_handle, created_at) VALUES (?, ?, ?, ?)',
        ).bind(codeHash, origin, challenge, Date.now()),
        // Takes the sessions and the links for new devices along.
        DB.prepare('DELETE FROM passkeys'),
        insertPasskey(c, passkey.value, 'SELECT id FROM setups WHERE code_hash = ?', [codeHash]),
        ...statements,
      ],
      {
        'constraint failed: setups.code_hash': failure(
          'SETUP_CODE_USED',
          'The setup code was already used.',
        ),
      },
    );
    return stored.ok ? ok({ value: {}, token }) : stored;
  }),
);

login.post(
  '/api/logout',
  limited,
  route(async (c) => {
    await endSession(c, c.var.session);
    // The thumbnails that the browser has kept. Not `storage`: files that wait
    // for their upload are only there, and nowhere else.
    c.header('Clear-Site-Data', '"cache"');
    return ok({ value: {} });
  }),
);

login.post(
  '/api/device-links/options',
  limited,
  route(async (c) => ok({ value: await askForPasskey(c, 'link', c.var.session.tokenHash) })),
);

login.post(
  '/api/device-links',
  limited,
  route<AuthenticationResponseJSON, DeviceLink>(async (c, body) => {
    const passkey = await tryCheckPasskey(c, 'link', body, c.var.session.tokenHash);
    if (!passkey.ok) return passkey;
    const { DB } = c.env;
    const token = createToken();
    const stored = await tryBatch(
      c,
      [
        passkey.value.statement,
        // One at a time: the last one that was shown.
        DB.prepare('DELETE FROM device_links'),
        DB.prepare(
          'INSERT INTO device_links (token_hash, passkey_id, expires_at) VALUES (?, ?, ?)',
        ).bind(await hash(token), passkey.value.id, Date.now() + LINK_LIFETIME),
      ],
      {
        'FOREIGN KEY constraint failed': failure(
          'PASSKEY_UNKNOWN',
          'This passkey is not registered.',
        ),
      },
    );
    return stored.ok ? ok({ value: { token, expiresInMs: LINK_LIFETIME } }) : stored;
  }),
);

const linkInvalid = () => failure('LINK_INVALID', 'The link is too old or was already used.');

login.post(
  '/api/join/options',
  limited,
  route<{ token?: unknown } | null, object>(async (c, body) => {
    if (!(await mayTry(c))) return tooMany();
    if (typeof body?.token !== 'string') return failure('REQUEST_INVALID', 'There is no token.');
    const { DB } = c.env;
    const linkHash = await hash(body.token);
    const setup = await DB.prepare(
      `SELECT setups.origin, setups.user_handle FROM device_links
       JOIN passkeys ON passkeys.id = device_links.passkey_id
       JOIN setups ON setups.id = passkeys.setup_id
       WHERE device_links.token_hash = ? AND device_links.expires_at > ?`,
    )
      .bind(linkHash, Date.now())
      .first<{ origin: string; user_handle: string }>();
    if (!setup) return linkInvalid();
    if (setup.origin !== new URL(c.req.url).origin) {
      return failure('WRONG_ADDRESS', 'The passkeys belong to another address.');
    }
    const { results: passkeys } = await DB.prepare('SELECT id, transports FROM passkeys').all<{
      id: string;
      transports: string;
    }>();
    return ok({
      value: await askForNewPasskey(c, 'join', linkHash, {
        userHandle: setup.user_handle,
        passkeys,
      }),
    });
  }),
);

login.post(
  '/api/join',
  limited,
  route<RegistrationResponseJSON, object>(async (c, body) => {
    const passkey = await tryReadNewPasskey(c, 'join', body);
    if (!passkey.ok) return passkey;
    const { id, subject: linkHash } = passkey.value;
    const { token, statements } = await newSession(c.env, id);
    const stored = await tryBatch(
      c,
      [
        // Fails when the link is gone, too old or was used by another device.
        insertPasskey(
          c,
          passkey.value,
          `SELECT setup_id FROM passkeys JOIN device_links ON passkeys.id = passkey_id
           WHERE token_hash = ? AND expires_at > ?`,
          [linkHash, Date.now()],
        ),
        c.env.DB.prepare('DELETE FROM device_links WHERE token_hash = ?').bind(linkHash),
        ...statements,
      ],
      {
        'constraint failed: passkeys.setup_id': linkInvalid(),
        'constraint failed: passkeys.id': failure(
          'PASSKEY_EXISTS',
          'This passkey is already registered.',
        ),
      },
    );
    return stored.ok ? ok({ value: {}, token }) : stored;
  }),
);
