// Runs scripts/setup-cloudflare.sh in a repository of its own, with stand-ins
// for GitHub, Cloudflare, the browser and the clipboard. Nothing leaves this
// machine. ANTHOTYPE_BASH=<path> tries another version of bash.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { usableSetupCode } from '../worker/src/login/setup-code.ts';
import { root } from './tools.ts';

const script = path.join(root, 'scripts/setup-cloudflare.sh');
const TOKEN = 'cfut_a-token-that-works-0123456789';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const REPO = 'someone/photos';
const ENTER = '';

const find = (tool: string) =>
  execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();

/** What a request of the script gets: a status and the fields of the answer. */
type Answer = [status: number, body: unknown];
const cloudflare = (result: unknown): Answer => [200, { success: true, errors: [], result }];
const refused = (status: number, code: number, message = ''): Answer => [
  status,
  { success: false, errors: [{ code, message }], result: null },
];

/** GitHub, Cloudflare and the website that the script sets up. */
class World {
  permissions = new Set(['workers', 'd1', 'r2', 'routes', 'zone', 'dns']);
  r2Refusals = 0;
  subdomain: string | null = 'someone';
  zones = new Map([['example.com', 'active']]);
  dns: { type: string }[] = [];
  secrets = new Map<string, { value: string; time: string }>();
  variables = new Map<string, { value: string; time: string }>();
  runs: { id: number; time: string; conclusion: string; deployed: string }[] = [];
  nextRun = { conclusion: 'success', deployed: 'success' };
  setupCode = '';
  hasPasskey = false;
  #seconds = 0;

  now = () => new Date(Date.UTC(2026, 0, 1) + this.#seconds++ * 1000).toISOString();

  cloudflare(method: string, url: URL, authorization: string, body: string): Answer {
    if (authorization !== `Bearer ${TOKEN}`) return refused(401, 1000, 'Invalid API Token');
    const allowed = (permission: string, answer: () => Answer) =>
      this.permissions.has(permission) ? answer() : refused(403, 10000, 'Authentication error');
    const where = url.pathname.replace('/cf/client/v4', '').replace(`/accounts/${ACCOUNT}`, '');
    const domain = this.secrets.get('ANTHOTYPE_DOMAIN')?.value;
    switch (`${method} ${where}`) {
      case 'GET /user/tokens/verify':
        return cloudflare({ id: 'x', status: 'active' });
      case 'GET /accounts':
        return cloudflare([{ id: ACCOUNT, name: 'Someone "\\ {home}', settings: { a: [] } }]);
      case 'GET /workers/subdomain':
        return allowed('workers', () =>
          this.subdomain ? cloudflare({ subdomain: this.subdomain }) : refused(404, 10007),
        );
      case 'PUT /workers/subdomain':
        this.subdomain = JSON.parse(body).subdomain;
        return cloudflare({ subdomain: this.subdomain });
      case 'GET /d1/database':
        return allowed('d1', () => cloudflare([]));
      case 'GET /r2/buckets':
        if (this.r2Refusals-- > 0) return refused(403, 10042, 'Please enable R2');
        return allowed('r2', () => cloudflare({ buckets: [] }));
      case 'GET /zones': {
        const name = url.searchParams.get('name') ?? '';
        const status = this.zones.get(name);
        // The account comes first, so its id must not be taken for the zone's.
        const zone = { account: { id: ACCOUNT }, id: 'zone1', name, status };
        return allowed('zone', () => cloudflare(status ? [zone] : []));
      }
      case 'GET /zones/zone1/workers/routes':
        return allowed('routes', () => cloudflare([]));
      case 'GET /zones/zone1/dns_records':
        return allowed('dns', () => cloudflare(this.dns));
      case 'GET /workers/domains': {
        const deployed = domain && this.runs.some((run) => run.deployed === 'success');
        return cloudflare(deployed ? [{ hostname: domain, service: 'anthotype' }] : []);
      }
      case 'PUT /workers/scripts/anthotype/secrets': {
        const secret = JSON.parse(body);
        assert.deepEqual([secret.name, secret.type], ['SETUP_CODE', 'secret_text']);
        this.setupCode = secret.text;
        this.hasPasskey = false;
        return cloudflare({ name: 'SETUP_CODE' });
      }
    }
    throw new Error(`Cloudflare: ${method} ${where}`);
  }

  website(url: URL): Answer {
    if (url.pathname.endsWith('/api/status')) return [200, { database: 'ok', storage: 'ok' }];
    if (this.hasPasskey) return [200, { state: 'login' }];
    return [200, { state: this.setupCode ? 'setup' : 'setup-unusable' }];
  }

  /** What `gh` prints, with the filters of the script already applied. */
  github(args: string[], input: string): string {
    const missing = () => new Error('gh: Not Found (HTTP 404)');
    if (args[0] === 'auth') return '';
    if (args[0] === 'secret' && args[1] === 'delete') {
      this.secrets.delete(args[2]!);
      return '';
    }
    if (args[0] === 'secret') {
      this.secrets.set(args[2]!, { value: input, time: this.now() });
      return '';
    }
    if (args[0] === 'variable') {
      const value = args[args.indexOf('--body') + 1]!;
      this.variables.set(args[2]!, { value, time: this.now() });
      return '';
    }
    assert.equal(args[0], 'api');
    const url = new URL(
      args.find((arg) => arg.startsWith('repos/'))!,
      'https://github.test',
    );
    const where = url.pathname.replace(`/repos/${REPO}`, '');
    const jq = args[args.indexOf('--jq') + 1]!;
    const [, kind, name] = /^\/actions\/(secrets|variables)\/(\w+)$/.exec(where) ?? [];
    if (kind && name) {
      const entry = (kind === 'secrets' ? this.secrets : this.variables).get(name);
      if (!entry) throw missing();
      return args.includes('--silent') ? '' : jq === '.value' ? entry.value : entry.time;
    }
    if (where === '') return 'true';
    if (where === '/actions/workflows/verify.yml') return 'active';
    if (where.endsWith('/dispatches')) {
      this.runs.unshift({ id: this.runs.length + 1, time: this.now(), ...this.nextRun });
      return '';
    }
    if (where.endsWith('/verify.yml/runs')) {
      const status = url.searchParams.get('status');
      return this.runs
        .filter((run) => !status || run.conclusion === status)
        .map((run) => `${run.id} ${run.time}`)
        .join('\n');
    }
    const run = this.runs.find(({ id }) => where.startsWith(`/actions/runs/${id}`));
    if (!run) throw missing();
    if (!where.endsWith('/jobs')) return `completed ${run.conclusion}`;
    if (jq.includes('"deploy"')) return run.deployed;
    if (jq.includes('length')) return '8/8';
    return '    deploy：Run pnpm deploy:cloudflare';
  }
}

const read = async (request: IncomingMessage) =>
  Buffer.concat(await request.toArray()).toString('utf8');

/** A repository with the script, and `run`, which answers its questions. */
async function setUp(t: TestContext, { clipboard = true } = {}) {
  const world = new World();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const body = await read(request);
    try {
      if (url.pathname === '/gh') {
        const args = JSON.parse(`"${url.searchParams.get('args')}"`).split('\n');
        response.end(world.github(args, body));
        return;
      }
      const [status, answer] = url.pathname.startsWith('/cf')
        ? world.cloudflare(request.method!, url, request.headers.authorization ?? '', body)
        : world.website(url);
      response.writeHead(status).end(JSON.stringify(answer, null, status === 200 ? 2 : 0));
    } catch (error) {
      response.writeHead(500).end((error as Error).message);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const folder = mkdtempSync(path.join(tmpdir(), 'anthotype-setup-'));
  t.after(() => {
    server.close();
    rmSync(folder, { recursive: true });
  });
  const bin = path.join(folder, 'bin');
  mkdirSync(bin);
  mkdirSync(path.join(folder, 'scripts'));
  copyFileSync(script, path.join(folder, 'scripts/setup-cloudflare.sh'));
  execFileSync('git', ['init', '--quiet', folder]);
  execFileSync('git', ['remote', 'add', 'origin', `git@github.com:${REPO}.git`], { cwd: folder });

  const calls = path.join(folder, 'calls');
  const copied = path.join(folder, 'copied');
  const curl = find('curl');
  const command = (name: string, text: string) =>
    writeFileSync(
      path.join(bin, name),
      `#!/bin/sh\nprintf '%s ' ${name} "$@" >> '${calls}'\necho >> '${calls}'\n${text}\n`,
      { mode: 0o755 },
    );
  command(
    'gh',
    `args=; for arg; do args="$args\${args:+\\\\n}$(printf %s "$arg" | tr '\\n' ' ' | sed 's/["\\\\]/\\\\&/g')"; done
if [ "$1 $2" = "secret set" ]; then input=@-; else input=; fi
out=$('${curl}' -s -w '%{http_code}' --url-query "args=$args" -X POST '${here}/gh' \${input:+-T -})
text=\${out%???}
case "$out" in *200) [ -z "$text" ] || printf '%s\\n' "$text" ;; *) printf '%s\\n' "$text" >&2; exit 1 ;; esac`,
  );
  command(
    'curl',
    `for arg; do
  shift
  case "$arg" in
    https://api.cloudflare.com/*) arg="${here}/cf/\${arg#https://api.cloudflare.com/}" ;;
    https://*) rest="\${arg#https://}"; arg="${here}/site/$rest" ;;
  esac
  set -- "$@" "$arg"
done
exec '${curl}' "$@"`,
  );
  command('sleep', '');
  command('wslview', '');
  if (clipboard) command('clip.exe', `cat > '${copied}'`);
  // Not the PATH of the developer, which may have a real browser and clipboard.
  for (const tool of ['pbcopy', 'open', 'xdg-open', 'powershell.exe']) {
    if (tool !== 'pbcopy' || process.platform === 'darwin') command(tool, 'exit 1');
  }

  let output = '';
  const run = async (answers: string[], stage?: string) => {
    const child = spawn(
      process.env.ANTHOTYPE_BASH ?? 'bash',
      [path.join(folder, 'scripts/setup-cloudflare.sh'), ...(stage ? [stage] : [])],
      {
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: folder,
          LANG: 'C.UTF-8',
          // Exported by someone: what the script puts in it must not be.
          CF_TOKEN: 'from outside',
        },
      },
    );
    let text = '';
    child.stdout.on('data', (data) => (text += data));
    child.stderr.on('data', (data) => (text += data));
    child.stdin.on('error', () => {});
    child.stdin.end(answers.map((answer) => `${answer}\n`).join(''));
    const code = await new Promise((resolve) => child.on('close', resolve));
    output += text;
    return { code, text };
  };
  const everythingVisible = () => output + readFileSync(calls, 'utf8');
  return {
    world,
    run,
    everythingVisible,
    calls: () => readFileSync(calls, 'utf8'),
    copied: () => (existsSync(copied) ? readFileSync(copied, 'utf8') : null),
  };
}
type Setup = Awaited<ReturnType<typeof setUp>>;

/** The passkey appears when the website is asked again after the code was set. */
function createPasskeyAfterSetup({ world }: Setup) {
  const website = world.website.bind(world);
  let asked = 0;
  let code = '';
  world.website = (url) => {
    if (world.setupCode !== code) asked = 0;
    code = world.setupCode;
    if (code && url.pathname.endsWith('/api/login') && ++asked > 1) world.hasPasskey = true;
    return website(url);
  };
}

const defaults = [ENTER, ENTER, ENTER];

/** The number of stages that it left out, without the list at the end. */
const done = (text: string) => text.split('設定完成')[0]!.match(/（已完成）/g)?.length;

test('sets up everything, and has nothing left to do the next time', async (t) => {
  const setup = await setUp(t);
  createPasskeyAfterSetup(setup);
  const { world } = setup;
  const wrong = 'cfut_another-token-that-is-wrong';
  // Repository, stage 1, token page, tokens, deploy, passkey is there.
  const answers = [ENTER, ...defaults, ENTER, 'too short', wrong, ` ${TOKEN}\r`, 'y', ENTER];
  const { code, text } = await setup.run(answers);
  assert.equal(code, 0, text);

  const values = (entries: World['secrets']) =>
    Object.fromEntries([...entries].map(([name, { value }]) => [name, value]));
  assert.deepEqual(values(world.secrets), {
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    CLOUDFLARE_API_TOKEN: TOKEN,
  });
  assert.deepEqual(values(world.variables), {
    ANTHOTYPE_NAME: 'anthotype',
    ANTHOTYPE_LOCATION: 'apac',
  });
  assert.equal(world.runs.length, 1);
  // Only a terminal gets colors and an empty page.
  assert.ok(!text.includes('\x1b'));
  assert.equal(setup.copied(), world.setupCode);
  assert.equal(usableSetupCode(world.setupCode, 'https://photos.example'), world.setupCode);
  assert.match(text, /https:\/\/anthotype\.someone\.workers\.dev/);

  const again = await setup.run([ENTER]);
  assert.equal(again.code, 0, again.text);
  assert.equal(done(again.text), 5);
  assert.equal(world.runs.length, 1);

  // The output may end up in a chat, and other programs see the arguments.
  for (const secret of [TOKEN, wrong, world.setupCode]) {
    assert.ok(!setup.everythingVisible().includes(secret));
  }
});

test('a token without a permission is not saved, and R2 can be turned on in between', async (t) => {
  const { world, run } = await setUp(t);
  world.permissions.delete('d1');
  const first = await run([ENTER, ...defaults, 's', TOKEN, 'q']);
  assert.equal(first.code, 1);
  assert.match(first.text, /不能用 D1/);
  assert.doesNotMatch(first.text, /不能用 Workers/);
  assert.equal(world.secrets.size, 0);

  world.permissions.add('d1');
  world.r2Refusals = 1;
  // Goes on at the second stage, and does not deploy without a yes.
  const second = await run([ENTER, 's', TOKEN, ENTER, 'n', 'q']);
  assert.match(second.text, /還沒啟用 R2/);
  assert.match(second.text, /r2\/overview/);
  assert.equal(world.secrets.get('CLOUDFLARE_API_TOKEN')?.value, TOKEN);
  assert.equal(world.runs.length, 0);
});

test('an account without an address below workers.dev gets one', async (t) => {
  const { world, run } = await setUp(t);
  world.subdomain = null;
  await run([ENTER, ...defaults, 's', TOKEN, 'Not Allowed', 'my-photos', 'q']);
  assert.equal(world.subdomain, 'my-photos');
  assert.ok(world.secrets.has('CLOUDFLARE_API_TOKEN'));
});

test('an own domain is only taken from other DNS records after a yes', async (t) => {
  const setup = await setUp(t);
  const { world, run } = setup;
  world.dns = [{ type: 'A' }];
  const domain = [ENTER, ENTER, '2', 'https://photos.example.com', 'Photos.example.com'];
  const first = await run([ENTER, ...domain, ENTER, TOKEN, 'n', 'q']);
  assert.match(first.text, /已經有 DNS 紀錄（A）/);
  assert.ok(!world.secrets.has('CLOUDFLARE_API_TOKEN'));
  const page = decodeURIComponent(/dash\S+permissionGroupKeys\S+/.exec(setup.calls())![0]);
  for (const key of ['workers_scripts', 'd1', 'workers_r2', 'workers_routes', 'zone', 'dns']) {
    assert.ok(page.includes(`{"key":"${key}","type":`), key);
  }

  world.dns = [];
  createPasskeyAfterSetup(setup);
  // GitHub does not tell the domain, so it is asked again.
  const second = await run([ENTER, 's', TOKEN, 'photos.example.com', 'y', ENTER]);
  assert.equal(second.code, 0, second.text);
  assert.match(second.text, /你的圖庫：https:\/\/photos\.example\.com/);
});

test('a domain of another account is refused', async (t) => {
  const { world, run } = await setUp(t);
  const { text } = await run([ENTER, ENTER, ENTER, 'd', 'photos.example.org', 's', TOKEN, 'q']);
  assert.match(text, /找不到 photos\.example\.org/);
  assert.ok(!world.secrets.has('CLOUDFLARE_API_TOKEN'));
});

test('only a run that deployed with the current settings counts', async (t) => {
  const { world, run } = await setUp(t);
  world.nextRun = { conclusion: 'failure', deployed: 'failure' };
  const first = await run([ENTER, ...defaults, 's', TOKEN, 'y', 'q']);
  assert.equal(first.code, 1);
  assert.match(first.text, /deploy：Run pnpm deploy:cloudflare/);

  world.nextRun = { conclusion: 'success', deployed: 'skipped' };
  const second = await run([ENTER, 'y', 'q']);
  assert.match(second.text, /還沒有用現在的設定部署成功過/);

  world.nextRun = { conclusion: 'success', deployed: 'success' };
  await run([ENTER, 'y', 'q']);
  const settled = await run([ENTER, 'q']);
  assert.match(settled.text, /▸ 4\/5/);

  await run([ENTER, 'y', 'weur', ENTER, ENTER, 'n', 'q'], '1');
  const changed = await run([ENTER, 'n', 'q']);
  assert.doesNotMatch(changed.text, /▸ 4\/5/);
});

test('one stage can be done again, also without a clipboard', async (t) => {
  const setup = await setUp(t, { clipboard: false });
  createPasskeyAfterSetup(setup);
  const { world, run } = setup;
  const code = 'Kq83hTz0LmWx72RbVn5cYd1P';
  const first = await run([
    ...[ENTER, ...defaults, 's', TOKEN, 'y'],
    ...['setup-code-0123456789-abcdef', code, ENTER],
  ]);
  assert.equal(first.code, 0, first.text);
  assert.equal(world.setupCode, code);

  const unchanged = await run([ENTER, 'n'], '5');
  assert.equal(unchanged.code, 0, unchanged.text);
  assert.equal(world.setupCode, code);

  const other = code.split('').toReversed().join('');
  // A new run has no token, and GitHub does not give it back.
  const again = await run([ENTER, 'y', 's', TOKEN, other, ENTER], '5');
  assert.equal(again.code, 0, again.text);
  assert.equal(done(again.text), 4);
  assert.equal(world.setupCode, other);
  for (const secret of [TOKEN, code, other]) {
    assert.ok(!setup.everythingVisible().includes(secret));
  }
});

test('the script and the workflow use the same names', () => {
  const workflow = readFileSync(path.join(root, '.github/workflows/verify.yml'), 'utf8');
  assert.match(workflow, /\n {2}deploy:\n/);
  // GitHub calls a step without a name `Run <command>`.
  assert.match(workflow, /\n {6}- run: pnpm deploy:cloudflare\n/);
});

test('names of variables end before Chinese characters', () => {
  // bash 3.2 of macOS takes the first byte of the character for a part of the name.
  assert.doesNotMatch(readFileSync(script, 'utf8'), /\$[A-Za-z_]\w*[^\0-\x7f]/);
});
