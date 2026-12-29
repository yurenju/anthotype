import { env } from 'cloudflare:workers';
import app from '../src/index.ts';
import { createPasskey, type Passkey } from './passkey.ts';

export const ORIGIN = 'https://photos.example';
/** The setup code that worker/vitest.config.ts gives the Worker. */
export const SETUP_CODE = env.SETUP_CODE as string;

/** What one browser remembers: its cookie. Use it like `fetch`. */
export function createClient({
  origin = ORIGIN,
  setupCode = SETUP_CODE,
  DB = env.DB,
  FILES = env.FILES,
} = {}) {
  let cookie = '';
  const request = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers({ origin, ...(cookie && { cookie }) });
    for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
    const response = await app.request(
      origin + path,
      { ...init, headers },
      { ...env, DB, FILES, SETUP_CODE: setupCode },
    );
    const set = response.headers.get('set-cookie')?.split(';')[0];
    if (set) cookie = set.endsWith('=') ? '' : set;
    return response;
  };
  const post = (path: string, body: unknown = {}) =>
    request(path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });
  return {
    request,
    post,
    cookie: () => cookie,
    useCookie: (other: string) => {
      cookie = other;
    },
  };
}
export type Client = ReturnType<typeof createClient>;

export const startSetup = (client: Client, code: string) =>
  client.request('/api/setup/options', { method: 'POST', body: new URLSearchParams({ code }) });

/** The code and the passkey of the first setup. */
export async function setUp(client: Client, passkey: Passkey, code = SETUP_CODE) {
  const options = await startSetup(client, code);
  if (!options.ok) return options;
  return client.post('/api/setup', await passkey.register(await options.json()));
}

export async function logIn(client: Client, passkey: Passkey) {
  const options = await client.post('/api/login/options');
  if (!options.ok) return options;
  return client.post('/api/login', await passkey.sign(await options.json()));
}

/** For tests of everything behind the login: a browser that is logged in. */
export async function createLoggedIn(options?: Parameters<typeof createClient>[0]) {
  const client = createClient(options);
  const passkey = await createPasskey(ORIGIN);
  const response = await setUp(client, passkey);
  if (!response.ok) throw new Error(`setup failed: ${await response.text()}`);
  return { ...client, passkey };
}
