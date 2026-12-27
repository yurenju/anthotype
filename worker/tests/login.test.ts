import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, test, vi } from 'vitest';
import app from '../src/index.ts';
import { PUBLIC_ROUTES } from '../src/login/guard.ts';
import {
  type Client,
  createClient,
  createLoggedIn,
  logIn,
  ORIGIN,
  SETUP_CODE,
  setUp,
  startSetup,
} from './client.ts';
import { createPasskey } from './passkey.ts';

const start = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NEW_CODE = 'b71e0c5a94d2f8367e1a0b9c4d5f6e72';

afterEach(() => {
  vi.useRealTimers();
});

const codeOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;
const stateOf = async (client: Client) =>
  ((await (await client.request('/api/login')).json()) as { state: string }).state;
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

describe('the first setup', () => {
  test('makes a passkey, logs in and closes the registration', async () => {
    const client = createClient();
    expect(await stateOf(client)).toBe('setup');
    expect((await setUp(client, await createPasskey(ORIGIN))).status).toBe(200);
    expect(await stateOf(client)).toBe('logged-in');

    const stranger = createClient();
    expect(await stateOf(stranger)).toBe('login');
    const again = await startSetup(stranger, SETUP_CODE);
    expect(again.status).toBe(403);
    expect(await codeOf(again)).toBe('SETUP_CODE_USED');
  });

  test.each([
    ['is not set', undefined],
    ['is too short', 'k3J9x2Lq8Zr5Tn7'],
    ['repeats itself', 'abababababababababababababababababab'],
    ['is an example', 'put-your-own-setup-code-here-example'],
    ['is the text from the documents', '請換成自己產生的隨機設定碼，不要直接用這一行文字'],
    ['is the one for local use', 'local-setup-code-not-for-deployment'],
  ])('is refused when the setup code %s', async (_, setupCode) => {
    const client = createClient({ setupCode: setupCode ?? '' });
    expect(await stateOf(client)).toBe('setup-unusable');
    const response = await startSetup(client, setupCode ?? '');
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('SETUP_CODE_UNUSABLE');
  });

  test('refuses a wrong code and one that is only in the address', async () => {
    const client = createClient();
    const wrong = await startSetup(client, NEW_CODE);
    expect(wrong.status).toBe(403);
    expect(await codeOf(wrong)).toBe('SETUP_CODE_WRONG');
    const inAddress = await client.request(`/api/setup/options?code=${SETUP_CODE}`, {
      method: 'POST',
      body: new URLSearchParams(),
    });
    expect(await codeOf(inAddress)).toBe('SETUP_CODE_WRONG');
  });

  test('works once when two browsers use the code at the same time', async () => {
    const clients = [createClient(), createClient()];
    const ready = await Promise.all(
      clients.map(async (client) => {
        const passkey = await createPasskey(ORIGIN);
        const options = await startSetup(client, SETUP_CODE);
        return { client, body: await passkey.register(await options.json()) };
      }),
    );
    const responses = await Promise.all(
      ready.map(({ client, body }) => client.post('/api/setup', body)),
    );
    expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 403]);
    // The second one left no trace.
    expect(await count('passkeys')).toBe(1);
    expect(await count('sessions')).toBe(1);
    expect(await count('setups')).toBe(1);
  });

  test('does not use up the code when the passkey cannot be stored', async () => {
    await env.DB.exec(
      "CREATE TRIGGER full BEFORE INSERT ON passkeys BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    const client = createClient();
    expect((await setUp(client, await createPasskey(ORIGIN))).status).toBe(503);
    expect(await count('setups')).toBe(0);
    await env.DB.exec('DROP TRIGGER full');
    expect((await setUp(client, await createPasskey(ORIGIN))).status).toBe(200);
  });

  test('a setup that was started with the old code cannot finish after a change', async () => {
    const passkey = await createPasskey(ORIGIN);
    const options = await startSetup(createClient(), SETUP_CODE);
    const changed = createClient({ setupCode: NEW_CODE });
    const response = await changed.post('/api/setup', await passkey.register(await options.json()));
    expect(await codeOf(response)).toBe('SETUP_CODE_WRONG');
    expect(await count('passkeys')).toBe(0);
  });

  test('stops someone who guesses', async () => {
    const guess = (address: string) =>
      createClient().request('/api/setup/options', {
        method: 'POST',
        body: new URLSearchParams({ code: 'guess' }),
        headers: { 'cf-connecting-ip': address },
      });
    vi.setSystemTime(start);
    for (let i = 0; i < 10; i++) expect((await guess('192.0.2.1')).status).toBe(403);
    const blocked = await guess('192.0.2.1');
    expect(blocked.status).toBe(429);
    expect(await codeOf(blocked)).toBe('TOO_MANY_TRIES');
    // Others can still log in.
    expect((await guess('192.0.2.2')).status).toBe(403);
    // An IPv6 connection has countless addresses that start the same.
    for (let i = 0; i < 10; i++) await guess(`2001:db8:1:2::${i}`);
    expect((await guess('2001:db8:1:2:3:4:5:6')).status).toBe(429);
    // Many providers give one connection 256 networks.
    expect((await guess('2001:db8:1:ff::1')).status).toBe(429);
    expect((await guess('2001:db8:1:100::1')).status).toBe(403);
    vi.setSystemTime(start + MINUTE);
    expect((await guess('192.0.2.1')).status).toBe(403);
  });
});

describe('a new setup code', () => {
  test('replaces all passkeys and sessions, and works only once too', async () => {
    const old = await createLoggedIn();
    const link = await makeLink(old);
    const owner = createClient({ setupCode: NEW_CODE });
    expect(await stateOf(owner)).toBe('setup-again');
    // Nothing changes until the new passkey exists.
    const oldBrowser = createClient({ setupCode: NEW_CODE });
    oldBrowser.useCookie(old.cookie());
    expect(await stateOf(oldBrowser)).toBe('logged-in');

    const passkey = await createPasskey(ORIGIN);
    expect((await setUp(owner, passkey, NEW_CODE)).status).toBe(200);
    expect(await stateOf(owner)).toBe('logged-in');
    expect(await stateOf(oldBrowser)).toBe('login');
    const oldLogin = await logIn(createClient(), old.passkey);
    expect(oldLogin.status).toBe(403);
    expect(await codeOf(oldLogin)).toBe('PASSKEY_UNKNOWN');
    const oldLink = await createClient().post('/api/join/options', { token: link.token });
    expect(await codeOf(oldLink)).toBe('LINK_INVALID');
    expect((await logIn(createClient(), passkey)).status).toBe(200);
    // Not even the very first code opens it again.
    expect(await codeOf(await startSetup(createClient(), SETUP_CODE))).toBe('SETUP_CODE_USED');
  });
});

describe('the login', () => {
  test('works with the passkey, and the logout ends it', async () => {
    const { passkey } = await createLoggedIn();
    const client = createClient();
    const response = await logIn(client, passkey);
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^__Host-session=[\w-]{43};/);
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) {
      expect(cookie).toContain(part);
    }
    // The database only has a hash of it.
    const { results } = await env.DB.prepare('SELECT * FROM sessions').all();
    expect(JSON.stringify(results)).not.toContain(client.cookie().split('=')[1]);

    const before = client.cookie();
    const logout = await client.post('/api/logout');
    expect(logout.status).toBe(200);
    // Thumbnails go, but not `storage`, where files wait for their upload.
    expect(logout.headers.get('clear-site-data')).toBe('"cache"');
    expect(await stateOf(client)).toBe('login');
    client.useCookie(before);
    expect(await stateOf(client)).toBe('login');
  });

  test('accepts each challenge once, and only for some minutes', async () => {
    vi.setSystemTime(start);
    const { passkey } = await createLoggedIn();
    const client = createClient();
    const options = await (await client.post('/api/login/options')).json<{ challenge: string }>();
    const body = await passkey.sign(options);
    expect((await client.post('/api/login', body)).status).toBe(200);
    expect(await codeOf(await client.post('/api/login', body))).toBe('LOGIN_TIMED_OUT');

    const late = await (await client.post('/api/login/options')).json<{ challenge: string }>();
    vi.setSystemTime(start + 5 * MINUTE);
    const response = await client.post('/api/login', await passkey.sign(late));
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('LOGIN_TIMED_OUT');
  });

  test.each([
    ['another page', { origin: 'https://evil.example' }],
    ['another domain', { rpId: 'evil.example' }],
    ['someone who was not verified', { userVerified: false }],
  ])('refuses a passkey of %s', async (_, ceremony) => {
    const { passkey } = await createLoggedIn();
    const client = createClient();
    const options = await (await client.post('/api/login/options')).json<{ challenge: string }>();
    const response = await client.post('/api/login', await passkey.sign(options, ceremony));
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe('PASSKEY_REJECTED');
    expect(await stateOf(client)).toBe('login');
  });

  test('refuses the passkey of a stranger and a changed signature', async () => {
    const { passkey } = await createLoggedIn();
    const client = createClient();
    const stranger = await logIn(client, await createPasskey(ORIGIN));
    expect(await codeOf(stranger)).toBe('PASSKEY_UNKNOWN');

    const other = await createPasskey(ORIGIN);
    const options = await (await client.post('/api/login/options')).json<{ challenge: string }>();
    const forged = { ...(await other.sign(options)), id: passkey.id, rawId: passkey.id };
    expect(await codeOf(await client.post('/api/login', forged))).toBe('PASSKEY_REJECTED');
  });

  test('says so when a new setup removes the passkey in the last moment', async () => {
    const { passkey } = await createLoggedIn();
    // Right after the check, as the first statement of the login runs.
    await env.DB.prepare(
      `CREATE TRIGGER removed AFTER UPDATE ON passkeys
       BEGIN DELETE FROM passkeys WHERE id = new.id; END`,
    ).run();
    const response = await logIn(createClient(), passkey);
    expect(await codeOf(response)).toBe('PASSKEY_UNKNOWN');
    expect(response.status).toBe(403);
  });

  test('refuses a copy of a passkey whose counter went back', async () => {
    const { passkey } = await createLoggedIn();
    const client = createClient();
    const next = async () =>
      (await client.post('/api/login/options')).json<{ challenge: string }>();
    expect((await client.post('/api/login', await passkey.sign(await next(), {}, 5))).status).toBe(
      200,
    );
    const copy = await client.post('/api/login', await passkey.sign(await next(), {}, 5));
    expect(await codeOf(copy)).toBe('PASSKEY_REJECTED');
    expect((await client.post('/api/login', await passkey.sign(await next(), {}, 6))).status).toBe(
      200,
    );
  });

  test('only works at the address of the setup', async () => {
    const { passkey } = await createLoggedIn();
    const elsewhere = createClient({ origin: 'https://other.example' });
    expect(await stateOf(elsewhere)).toBe('wrong-address');
    const response = await logIn(elsewhere, passkey);
    expect(response.status).toBe(403);
    const text = await response.text();
    expect(text).toContain('WRONG_ADDRESS');
    expect(text).not.toContain('photos.example');
  });

  test('answers a body that makes no sense', async () => {
    const client = createClient();
    for (const path of ['/api/login', '/api/setup', '/api/join', '/api/join/options']) {
      for (const body of ['', '[]', 'null', '{"response":{"clientDataJSON":7}}', '{"token":7}']) {
        const response = await client.request(path, { method: 'POST', body });
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.status).toBeLessThan(500);
      }
    }
    const huge = await client.request('/api/login', { method: 'POST', body: 'x'.repeat(100_000) });
    expect(huge.status).toBe(413);
  });
});

describe('what strangers leave behind', () => {
  // D1 counts every row it looks at, so a scan for each attempt would let one
  // connection use up the free plan of a day.
  test.each([
    ['challenges', 'expires_at', "SELECT 'c' || n, 'login', '', 1000 + n FROM numbers"],
    ['attempts', 'minute', "SELECT 'a' || n, 1000 + n, 1 FROM numbers"],
  ])('old %s are found without reading the others', async (table, column, rows) => {
    await env.DB.prepare(
      `WITH RECURSIVE numbers (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 500)
       INSERT INTO ${table} ${rows}`,
    ).run();
    const { meta } = await env.DB.prepare(`DELETE FROM ${table} WHERE ${column} < 1002`).run();
    expect(await count(table)).toBe(499);
    expect(meta.rows_read).toBeLessThan(10);
  });
});

describe('a session', () => {
  test('ends after 60 days without a visit, and lasts longer with one', async () => {
    vi.setSystemTime(start);
    const visitor = await createLoggedIn();
    const absent = createClient();
    await logIn(absent, visitor.passkey);

    // Not every request writes: a day has to pass.
    vi.setSystemTime(start + DAY - MINUTE);
    const soon = await visitor.request('/api/login');
    expect(soon.headers.get('set-cookie')).toBeNull();
    vi.setSystemTime(start + 30 * DAY);
    const later = await visitor.request('/api/login');
    expect(later.headers.get('set-cookie')).toContain('Max-Age=5184000');

    vi.setSystemTime(start + 60 * DAY);
    expect(await stateOf(absent)).toBe('login');
    expect(await stateOf(visitor)).toBe('logged-in');
  });
});

async function makeLink(client: Awaited<ReturnType<typeof createLoggedIn>>) {
  const options = await client.post('/api/device-links/options');
  const response = await client.post(
    '/api/device-links',
    await client.passkey.sign(await options.json()),
  );
  expect(response.status).toBe(200);
  return response.json<{ token: string; expiresInMs: number }>();
}

describe('a link for a new device', () => {
  const join = async (client: Client, token: string) => {
    const options = await client.post('/api/join/options', { token });
    if (!options.ok) return options;
    const passkey = await createPasskey(ORIGIN);
    return client.post('/api/join', await passkey.register(await options.json()));
  };

  test('adds a device once', async () => {
    const owner = await createLoggedIn();
    const { token } = await makeLink(owner);
    const { results } = await env.DB.prepare('SELECT * FROM device_links').all();
    expect(JSON.stringify(results)).not.toContain(token);

    const phone = createClient();
    expect((await join(phone, token)).status).toBe(200);
    expect(await stateOf(phone)).toBe('logged-in');
    expect(await stateOf(owner)).toBe('logged-in');
    const again = await join(createClient(), token);
    expect(again.status).toBe(403);
    expect(await codeOf(again)).toBe('LINK_INVALID');
  });

  test('adds one device when two use it at the same time', async () => {
    const { token } = await makeLink(await createLoggedIn());
    const ready = await Promise.all(
      [createClient(), createClient()].map(async (client) => {
        const options = await client.post('/api/join/options', { token });
        const passkey = await createPasskey(ORIGIN);
        return { client, body: await passkey.register(await options.json()) };
      }),
    );
    const statuses = await Promise.all(
      ready.map(async ({ client, body }) => (await client.post('/api/join', body)).status),
    );
    expect(statuses.sort((a, b) => a - b)).toEqual([200, 403]);
    expect(await count('passkeys')).toBe(2);
  });

  test('expires after ten minutes, also when the device had already started', async () => {
    vi.setSystemTime(start);
    const { token, expiresInMs } = await makeLink(await createLoggedIn());
    expect(expiresInMs).toBe(10 * MINUTE);
    vi.setSystemTime(start + 9 * MINUTE);
    const slow = createClient();
    const options = await slow.post('/api/join/options', { token });
    expect(options.status).toBe(200);
    vi.setSystemTime(start + 10 * MINUTE);
    const passkey = await createPasskey(ORIGIN);
    const response = await slow.post('/api/join', await passkey.register(await options.json()));
    expect(await codeOf(response)).toBe('LINK_INVALID');
    expect(await codeOf(await join(createClient(), token))).toBe('LINK_INVALID');
  });

  test('needs a new passkey check of the same session', async () => {
    const owner = await createLoggedIn();
    expect((await owner.post('/api/device-links', {})).status).toBe(400);
    // The check of a login does not count, not even one of the owner.
    const login = await owner.post('/api/login/options');
    const signed = await owner.passkey.sign(await login.json());
    expect(await codeOf(await owner.post('/api/device-links', signed))).toBe('LOGIN_TIMED_OUT');

    const other = createClient();
    await logIn(other, owner.passkey);
    const options = await other.post('/api/device-links/options');
    const foreign = await owner.passkey.sign(await options.json());
    expect(await codeOf(await owner.post('/api/device-links', foreign))).toBe('LOGIN_TIMED_OUT');
    expect(await count('device_links')).toBe(0);
  });
});

describe('without a login', () => {
  // Written out again, so that nothing becomes public by accident.
  const PUBLIC = [
    'GET /api/status',
    'GET /api/login',
    'POST /api/login/options',
    'POST /api/login',
    'POST /api/setup/options',
    'POST /api/setup',
    'POST /api/join/options',
    'POST /api/join',
  ];

  test('every other route refuses', async () => {
    expect([...PUBLIC_ROUTES].sort()).toEqual([...PUBLIC].sort());
    const routes = app.routes
      .filter(({ path }) => path !== '/*')
      .map(({ method, path }) => ({ method: method === 'ALL' ? 'GET' : method, path }));
    const guarded = routes.filter(({ method, path }) => !PUBLIC.includes(`${method} ${path}`));
    expect(guarded).toContainEqual({ method: 'POST', path: '/api/logout' });
    await env.DB.prepare('DELETE FROM sessions').run();
    for (const cookie of ['', '__Host-session=', `__Host-session=${'A'.repeat(43)}`]) {
      for (const { method, path } of guarded) {
        const address = path.replace(/:\w+(\{[^}]*\})?/g, 'x').replace('*', 'x');
        const response = await createClient().request(address, { method, headers: { cookie } });
        expect(response.status, `${method} ${path}`).toBe(401);
        expect(await codeOf(response)).toBe('LOGIN_REQUIRED');
      }
    }
  });
});

describe('requests of other websites', () => {
  test('change nothing, also when the browser sends the cookie', async () => {
    const owner = await createLoggedIn();
    for (const origin of ['https://evil.example', 'http://photos.example', 'null', '']) {
      const response = await owner.request('/api/logout', { method: 'POST', headers: { origin } });
      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe('CROSS_SITE');
    }
    expect(await stateOf(owner)).toBe('logged-in');
  });

  test('cannot show what the API answers', async () => {
    const response = await createClient().request('/api/login');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });
});

test('a database that fails is reported as such', async () => {
  await env.DB.exec('DROP TABLE sessions');
  const response = await createClient().request('/api/login', {
    headers: { cookie: `__Host-session=${'A'.repeat(43)}` },
  });
  expect(response.status).toBe(503);
  expect(await codeOf(response)).toBe('DATABASE_FAILED');
});
