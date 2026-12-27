import type { DatabaseSync } from 'node:sqlite';
import type { CDPSession, Locator, Page } from '@playwright/test';
import { cloudUrl } from '../../playwright.config.ts';
import {
  fillLocalCloud,
  TEST_STATE,
  withDatabase as withLocalDatabase,
} from '../../scripts/local-cloud.ts';
import { createFakeLibrary } from '../../shared/testing/fake-library.ts';
import { createToken, hash } from '../../worker/src/login/tokens.ts';
import { createPasskey, type Passkey } from '../../worker/tests/passkey.ts';
import { test as base } from './fixtures.ts';

const origin = new URL(cloudUrl).origin;
const DAY = 24 * 60 * 60_000;

/** Changes the database of the running Worker directly. */
export const withDatabase = <T>(work: (database: DatabaseSync) => T): T =>
  withLocalDatabase(TEST_STATE, work);

/** A library with made-up photos and thumbnails. Without a number, 22,000 of them. */
export async function fillCloud(options?: { photos?: number; seed?: number }) {
  const library = createFakeLibrary(options);
  await fillLocalCloud(TEST_STATE, library);
  return library;
}

/**
 * Empties all tables, as if the Worker had just been deployed. Files in R2
 * stay, but nothing points to them anymore.
 */
export function resetCloud(): void {
  withDatabase((database) => {
    const tables = database
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .all()
      .map(({ name }) => name as string)
      .filter((name) => !/^(sqlite_|_cf_|d1_)/.test(name));
    // The order does not matter without foreign keys.
    database.exec('PRAGMA foreign_keys = OFF');
    for (const name of tables) database.exec(`DELETE FROM "${name}"`);
    // The one row that a migration has put there.
    database.exec('INSERT INTO library (id, last_change) VALUES (1, 0)');
  });
}

/** Ends all sessions, like time does. The passkeys stay. */
export const expireSessions = (): void =>
  withDatabase((database) => database.exec('DELETE FROM sessions'));

/** A fingerprint reader in the page. `credential` is a passkey it already has. */
export async function addAuthenticator(page: Page, credential?: Passkey) {
  const session: CDPSession = await page.context().newCDPSession(page);
  await session.send('WebAuthn.enable');
  const { authenticatorId } = await session.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  if (credential) {
    const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
    await session.send('WebAuthn.addCredential', {
      authenticatorId,
      credential: {
        credentialId: Buffer.from(credential.id, 'base64url').toString('base64'),
        isResidentCredential: true,
        rpId: 'localhost',
        privateKey: base64(await credential.privateKey()),
        userHandle: base64(Buffer.from('tester')),
        signCount: 0,
      },
    });
  }
  return {
    /** Someone who does not pass the check, or cancels. */
    setVerified: (isUserVerified: boolean) =>
      session.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
  };
}

/**
 * Logs the page in with its own passkey, without going through the setup.
 * Call it before the page opens.
 */
export async function logIn(page: Page) {
  const passkey = await createPasskey(origin);
  const token = createToken();
  const tokenHash = await hash(token);
  const now = Date.now();
  withDatabase((database) => {
    const { lastInsertRowid } = database
      .prepare(
        'INSERT INTO setups (code_hash, origin, user_handle, created_at) VALUES (?, ?, ?, ?)',
      )
      // Not the code of the Worker, or two tests could not both log in.
      .run(createToken(), origin, Buffer.from('tester').toString('base64url'), now);
    database
      .prepare('INSERT INTO passkeys VALUES (?, ?, ?, 0, ?, ?)')
      .run(passkey.id, lastInsertRowid, passkey.publicKey, '["internal"]', now);
    database
      .prepare('INSERT INTO sessions VALUES (?, ?, ?)')
      .run(tokenHash, passkey.id, now + 60 * DAY);
  });
  await page.context().addCookies([
    {
      name: '__Host-session',
      value: token,
      domain: 'localhost',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
  return addAuthenticator(page, passkey);
}

/**
 * For tests that need the Worker with its database and file storage. Every
 * test starts with an empty database, and nobody has registered. Tests of what
 * is behind the login call `logIn(page)` first.
 */
/** Like without a network: neither this part of the program nor the page arrives. */
export async function losePart(page: Page, part: string): Promise<() => Promise<void>> {
  await page.route(`**/${part}*`, (route) => route.abort());
  await page.route('/', (route) =>
    route.request().method() === 'HEAD' ? route.abort() : route.continue(),
  );
  return async () => {
    await page.unroute(`**/${part}*`);
    await page.unroute('/');
  };
}

/** Tries again while the part is lost, until the page has also noticed that it cannot open again. */
export async function retryInVain(page: Page, retry: Locator): Promise<void> {
  const noticed = page.waitForEvent('requestfailed', (request) => request.method() === 'HEAD');
  await retry.click();
  await noticed;
}

export const test = base.extend<{ emptyCloud: void }>({
  baseURL: cloudUrl,
  emptyCloud: [
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => {
      resetCloud();
      await use();
    },
    { auto: true },
  ],
});
