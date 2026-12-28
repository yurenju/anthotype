// `pnpm dev:cloud`: the page, the Worker, D1 and R2 on this machine, the way
// Cloudflare runs them. Changes to the sources show up after a reload.
// `--offline`: the page also stores itself for a visit without a network. Then
// changes only show up when it is updated, like after a deployment.
// `--test`: for Playwright. The data starts empty, and nothing is rebuilt.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { LOCAL_SETUP_CODE } from '../worker/src/login/setup-code.ts';
import { DEV_STATE, TEST_STATE } from './local-cloud.ts';
import { root, runOrExit, wrangler } from './tools.ts';

const { values } = parseArgs({
  options: {
    offline: { type: 'boolean' },
    test: { type: 'boolean' },
    port: { type: 'string', default: '8787' },
  },
});
// Nothing here needs the network.
process.env.WRANGLER_SEND_METRICS = 'false';
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
process.env.WRANGLER_HIDE_BANNER = 'true';
if (!values.test && !values.offline) process.env.ANTHOTYPE_NO_OFFLINE = '1';
const vite = 'node_modules/.bin/vite';
const config = ['--config', 'worker/wrangler.jsonc'];

const data = values.test ? TEST_STATE : DEV_STATE;
if (values.test) rmSync(data, { recursive: true, force: true });
const local = ['--local', '--persist-to', data];

// `pnpm verify` has already built the page that it tests.
if (!process.env.ANTHOTYPE_TEST_BUILD) await runOrExit(vite, ['build', 'web']);
// Without a terminal, wrangler does not ask before it applies them.
await runOrExit(wrangler, ['d1', 'migrations', 'apply', 'DB', ...local, ...config]);

const servers = [
  spawn(
    path.join(root, wrangler),
    [
      ...['dev', ...local, ...config, '--port', values.port, '--inspector-port', '0'],
      // Only here. A deployed Worker refuses this code.
      ...['--var', `SETUP_CODE:${LOCAL_SETUP_CODE}`],
    ],
    { cwd: root, stdio: 'inherit' },
  ),
];
if (!values.test) {
  console.log(`Setup code for http://localhost:${values.port}/: ${LOCAL_SETUP_CODE}`);
  servers.push(
    spawn(vite, ['build', 'web', '--watch', '--logLevel', 'error'], {
      cwd: root,
      stdio: 'inherit',
    }),
  );
}
// They only make sense together.
for (const server of servers) {
  server.on('exit', (code) => {
    for (const other of servers) other.kill();
    process.exitCode = code ?? 0;
  });
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    for (const server of servers) server.kill();
  });
}
