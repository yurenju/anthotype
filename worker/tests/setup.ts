import { applyD1Migrations, type D1Migration, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach } from 'vitest';
import type { Env as WorkerEnv } from '../src/env.ts';

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      MIGRATIONS: D1Migration[];
      /** The text of docs/deploy.md, to try the SQL in it. */
      DEPLOY_GUIDE: string;
    }
    // Gives `exports.default` its type.
    interface GlobalProps {
      mainModule: typeof import('../src/index.ts');
    }
  }
}

// Every test starts with an empty bucket and a freshly migrated database.
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.MIGRATIONS);
});
