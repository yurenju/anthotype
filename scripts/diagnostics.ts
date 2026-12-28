// `pnpm diagnostics`: shows what devices and the Worker have written down, see
// docs/agents/diagnostics.md. Only reads.
import { parseArgs } from 'node:util';
import {
  choose,
  type CloudflareEvent,
  createQuery,
  describe,
  group,
  isDevice,
  PAGE_SIZE,
  readEvents,
  readTime,
} from './diagnostics-query.ts';

const usage = `pnpm diagnostics [options]
  --from <time>     default 1h. 90m, 2h or 3d ago, or 2026-12-28T15:00+08:00
  --to <time>       default now
  --device <which>  phone, computer, or the id of a device from an earlier answer
  --zone <name>     for the times that it prints, such as Asia/Taipei
  --json            one JSON object for each line, with all that Cloudflare has
  --all             also every request that Cloudflare has written down. These
                    may have the IP addresses of strangers: never copy them
                    into an issue, a pull request or a public log
Settings: CLOUDFLARE_LOGS_TOKEN, CLOUDFLARE_ACCOUNT_ID and ANTHOTYPE_NAME.`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    from: { type: 'string', default: '1h' },
    to: { type: 'string', default: '0m' },
    device: { type: 'string' },
    zone: { type: 'string', default: Intl.DateTimeFormat().resolvedOptions().timeZone },
    json: { type: 'boolean' },
    all: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
if (values.help) {
  console.log(usage);
  process.exit(0);
}
const now = Date.now();
const [from, to] = [readTime(values.from, now), readTime(values.to, now)];
if (from === null || to === null || from >= to) fail(`These times do not work.\n${usage}`);
const { device, zone } = values;
if (device && !isDevice(device)) fail(`There is no such device: ${device}\n${usage}`);
try {
  new Intl.DateTimeFormat('en', { timeZone: zone });
} catch {
  fail(`There is no time zone ${zone}.`);
}

const API = 'https://api.cloudflare.com/client/v4';
// A cloud session replaces it on the way, so the real one is not there.
const PLACEHOLDER = 'added-by-the-network';
const token = process.env.CLOUDFLARE_LOGS_TOKEN?.trim() || PLACEHOLDER;
const worker = process.env.ANTHOTYPE_NAME?.trim() || 'anthotype';

async function ask<T>(path: string, body?: object): Promise<T> {
  const init = body && { method: 'POST', body: JSON.stringify(body) };
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const see = 'See docs/agents/diagnostics.md.';
  const response = await fetch(API + path, { ...init, headers }).catch((error: Error) => {
    const { message } = error.cause instanceof Error ? error.cause : error;
    return fail(`api.cloudflare.com cannot be reached: ${message}\n${see}`);
  });
  const answer = (await response.json().catch(() => null)) as {
    success?: boolean;
    errors?: { message?: string }[];
    result?: T;
  } | null;
  if (!response.ok || !answer?.success || answer.result === undefined) {
    const reasons = answer?.errors?.map(({ message }) => message).join(', ');
    // The first thing to go wrong, and Cloudflare only says that a header is invalid.
    const isMissing = token === PLACEHOLDER && [400, 401, 403].includes(response.status);
    const hint = isMissing ? 'Perhaps there is no token for it yet. ' : '';
    fail(`Cloudflare answered ${response.status}: ${reasons || 'no reason'}\n${hint}${see}`);
  }
  return answer.result;
}

async function findAccount(): Promise<string> {
  const known = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (known) return known;
  const [account, ...others] = await ask<{ id: string }[]>('/accounts');
  if (!account || others.length > 0) {
    fail('Set CLOUDFLARE_ACCOUNT_ID, because the token does not say which account it is for.');
  }
  return account.id;
}
const account = await findAccount();

/** Someone who needs more should ask for less time. */
const MAX_PAGES = 200;

async function fetchEvents(
  since: number,
  until: number,
  name: string | null,
): Promise<CloudflareEvent[]> {
  const events: CloudflareEvent[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = createQuery({ from: since, to: until }, name, events.at(-1)?.$metadata.id);
    const path = `/accounts/${account}/workers/observability/telemetry/query`;
    const { events: found } = await ask<{ events?: { events?: CloudflareEvent[] } }>(path, query);
    const more = found?.events ?? [];
    events.push(...more);
    if (more.length < PAGE_SIZE) return events;
  }
  console.error(`WARNING: only the first ${events.length} events. Ask for less time.`);
  return events;
}

const events = await fetchEvents(from, to, null);
// A device without a network sends its records much later.
if (to < now) events.push(...(await fetchEvents(to, now, null)));
if (values.all) events.push(...(await fetchEvents(from, to, worker)));
const entries = choose(readEvents(events), { from, to, device });

if (values.json) {
  for (const { time, line, event } of entries) {
    console.log(
      JSON.stringify({ time: new Date(time).toISOString(), ...(line ?? { cloudflare: event }) }),
    );
  }
} else {
  for (const together of group(entries)) {
    if (together.length > 1) console.log('');
    for (const entry of together) console.log(describe(entry, zone));
  }
}
if (entries.length === 0) {
  console.error(
    'Nothing. A device sends its records about ten seconds later, or when it has a network and a login again. Cloudflare keeps them for seven days.',
  );
}
if (values.all) console.error('Do not copy lines of Cloudflare into anything public.');
