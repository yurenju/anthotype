import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hideAddresses, parseConfig, withDeployment } from './deploy-config.ts';
import { root } from './tools.ts';

const checkedIn = readFileSync(path.join(root, 'worker/wrangler.jsonc'), 'utf8');

test('the checked in configuration names no account, id or address', () => {
  assert.doesNotMatch(checkedIn, /account_id|database_id|routes|zone|[0-9a-f]{32}/);
});

test('names and the id come from outside', () => {
  const base = parseConfig(checkedIn);
  const config = withDeployment(base, { name: 'photos', databaseId: 'some-id' });
  assert.equal(config.name, 'photos');
  assert.deepEqual(config.d1_databases, [
    {
      binding: 'DB',
      database_name: 'photos',
      database_id: 'some-id',
      migrations_dir: 'migrations',
    },
  ]);
  assert.deepEqual(config.r2_buckets, [{ binding: 'FILES', bucket_name: 'photos' }]);
  assert.deepEqual(config.assets, base.assets);
  assert.equal(config.workers_dev, true);
  assert.equal(config.routes, undefined);
});

test('the log has every request, and the version of the Worker', () => {
  const base = parseConfig(checkedIn);
  assert.deepEqual(base.observability, {
    enabled: true,
    head_sampling_rate: 1,
    logs: { enabled: true, invocation_logs: true },
  });
  const deployment = { name: 'photos', databaseId: 'some-id' };
  const config = withDeployment(base, { ...deployment, commit: 'abc1234' });
  assert.deepEqual(config.vars, { COMMIT: 'abc1234' });
  assert.equal(withDeployment(base, deployment).vars, undefined);
});

test('the time of the schedule is deployed as well', () => {
  const base = parseConfig(checkedIn);
  // An account without a plan has five of them for all of its Workers.
  assert.deepEqual(base.triggers, { crons: ['*/2 18 * * *'] });
  const config = withDeployment(base, { name: 'photos', databaseId: 'some-id' });
  assert.deepEqual(config.triggers, base.triggers);
});

test('an own domain is the only address, because a passkey belongs to one', () => {
  const config = withDeployment(parseConfig(checkedIn), {
    name: 'photos',
    databaseId: 'some-id',
    domain: 'photos.example.com',
  });
  assert.deepEqual(config.routes, [{ pattern: 'photos.example.com', custom_domain: true }]);
  assert.equal(config.workers_dev, false);
});

test('comments and trailing commas are allowed, and // inside of texts stays', () => {
  assert.deepEqual(parseConfig('{\n  // why\n  "a": ["https://b.example", 1,],\n}'), {
    a: ['https://b.example', 1],
  });
});

test('addresses do not get into the public log', () => {
  const log =
    'Deployed\n  https://photos.somebody.workers.dev\n  photos.example.com (custom domain)';
  assert.equal(
    hideAddresses(log, 'photos.example.com'),
    'Deployed\n  https://***\n  *** (custom domain)',
  );
});
