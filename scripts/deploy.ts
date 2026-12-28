// `pnpm deploy:cloudflare`: puts the built page and the Worker on Cloudflare.
// Creates the database and the bucket the first time. docs/deploy.md lists the
// settings, which all come from the environment.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hideAddresses, parseConfig, withDeployment } from './deploy-config.ts';
import { root, run as runCommand, wrangler } from './tools.ts';

// GitHub passes what is not set as an empty text.
const setting = (key: string): string | undefined => process.env[key]?.trim() || undefined;

const name = setting('ANTHOTYPE_NAME') ?? 'anthotype';
const domain = setting('ANTHOTYPE_DOMAIN');
const location = setting('ANTHOTYPE_LOCATION');
process.env.WRANGLER_SEND_METRICS = 'false';
process.env.WRANGLER_HIDE_BANNER = 'true';

function fail(message: string): never {
  console.error(hideAddresses(message, domain));
  process.exit(1);
}

if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(name)) {
  fail('ANTHOTYPE_NAME may only have small letters, digits and dashes.');
}
if (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
  fail('ANTHOTYPE_DOMAIN has to look like photos.example.com, without https:// and slashes.');
}

interface Ended {
  worked: boolean;
  stdout: string;
  log: string;
}
const run = (...args: string[]): Promise<Ended> =>
  new Promise((resolve) => {
    execFile(path.join(root, wrangler), args, { cwd: root }, (error, stdout, stderr) =>
      resolve({ worked: !error, stdout, log: `${stdout}\n${stderr}`.trim() }),
    );
  });

async function runOrFail(...args: string[]): Promise<string> {
  const { worked, stdout, log } = await run(...args);
  if (!worked) fail(`wrangler ${args.join(' ')} failed\n${log}`);
  return stdout;
}

const where = location ? ['--location', location] : [];

async function databaseId(): Promise<string> {
  const find = async () => {
    const all: { name: string; uuid: string }[] = JSON.parse(
      await runOrFail('d1', 'list', '--json'),
    );
    return all.find((database) => database.name === name)?.uuid;
  };
  const existing = await find();
  if (existing) return existing;
  await runOrFail('d1', 'create', name, ...where);
  console.log('✓ created the database');
  return (await find()) ?? fail('The new database is not in the list. Run this again.');
}

async function ensureBucket() {
  if ((await run('r2', 'bucket', 'info', name, '--json')).worked) return;
  // Also explains it when R2 is not turned on yet.
  await runOrFail('r2', 'bucket', 'create', name, ...where);
  console.log('✓ created the bucket');
}

if (!existsSync(path.join(root, 'web/dist/index.html'))) {
  fail('The page is not built. Run `pnpm build` first.');
}
// The page is only for tests, and shows photos of the device without a login.
rmSync(path.join(root, 'web/dist/edit-page.html'), { force: true });
await ensureBucket();
const base = parseConfig(readFileSync(path.join(root, 'worker/wrangler.jsonc'), 'utf8'));
// The same as in the page, see web/vite.config.ts.
// Without git, only the records of the Worker do not know it.
const revision = await runCommand('git', ['rev-parse', '--short', 'HEAD']).catch(() => null);
const commit = revision?.code === 0 ? revision.output.trim() : undefined;
const config = withDeployment(base, { name, domain, commit, databaseId: await databaseId() });
// Beside the original, because the paths inside are relative to it.
const file = 'worker/wrangler.deploy.json';
writeFileSync(path.join(root, file), JSON.stringify(config, null, 2));

// First the database: a migration has to work with the Worker that still runs.
await runOrFail('d1', 'migrations', 'apply', 'DB', '--remote', '--config', file);
console.log('✓ applied the migrations');
console.log(hideAddresses(await runOrFail('deploy', '--config', file), domain));
