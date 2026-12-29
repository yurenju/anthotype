// What `pnpm diagnostics` asks Cloudflare, and what it makes of the answer.
import {
  type DeviceLine,
  isShortId,
  LOG_MARK,
  type LogLine,
  type RequestLine,
} from '../shared/diagnostics.ts';

const MINUTE = 60_000;
const UNITS: Record<string, number> = { m: MINUTE, h: 60 * MINUTE, d: 24 * 60 * MINUTE };

/** `90m`, `2h` or `3d` ago, or a time with its zone. Null when it is neither. */
export function readTime(text: string, now: number): number | null {
  const [, count, unit = ''] = /^(\d+)([mhd])$/.exec(text) ?? [];
  if (count) return now - Number(count) * (UNITS[unit] ?? 0);
  // Without a zone, it would silently be the one of this machine.
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(text)) return null;
  const time = Date.parse(text);
  return Number.isNaN(time) ? null : time;
}

/** For one answer. */
export const PAGE_SIZE = 100;

interface Filter {
  key: string;
  operation: string;
  type: string;
  value?: string;
}

/** The body of `POST …/workers/observability/telemetry/query`. */
export function createQuery(
  { from, to }: { from: number; to: number },
  /** The name of the Worker for everything that Cloudflare has, or null for our own lines. */
  worker: string | null,
  /** The id of the last event so far. */
  offset?: string,
) {
  const filter: Filter = worker
    ? { key: '$metadata.service', operation: 'eq', type: 'string', value: worker }
    : { key: LOG_MARK, operation: 'exists', type: 'string' };
  return {
    queryId: 'anthotype-diagnostics',
    view: 'events',
    limit: PAGE_SIZE,
    timeframe: { from: Math.floor(from), to: Math.ceil(to) },
    parameters: { filters: [filter] },
    ...(offset && { offset }),
  };
}

/** One of the answer, as far as this needs it. */
export interface CloudflareEvent {
  timestamp: number;
  source: unknown;
  $metadata: {
    id: string;
    trigger?: string;
    statusCode?: number;
    message?: string;
    error?: string;
  };
}

export interface Entry {
  /** For the clock of Cloudflare. */
  time: number;
  /** Null for a line that Cloudflare has written itself. */
  line: LogLine | null;
  /** What Cloudflare says. May hold the data of strangers. */
  raw?: string;
  /** All of it. */
  event?: CloudflareEvent;
}

const MARKS: ReadonlySet<LogLine[typeof LOG_MARK]> = new Set(['device', 'request', 'schedule']);

function readLine(source: unknown): LogLine | null {
  let value = source;
  if (typeof source === 'string') {
    try {
      value = JSON.parse(source);
    } catch {
      return null;
    }
  }
  const mark = (value as Partial<LogLine> | null)?.[LOG_MARK];
  return mark && MARKS.has(mark) ? (value as LogLine) : null;
}

/** The clock of a device may be wrong, but was equally wrong when it has sent the record. */
const timeOf = (line: LogLine): number =>
  line[LOG_MARK] === 'device' ? line.at + line.receivedAt - line.sentAt : line.at;

/** Sorted by time. A device sends a record again when it did not hear that it had arrived. */
export function readEvents(events: readonly CloudflareEvent[]): Entry[] {
  const seen = new Set<string>();
  const entries: Entry[] = [];
  for (const event of events) {
    const { timestamp, source, $metadata } = event;
    const line = readLine(source);
    const id = line?.[LOG_MARK] === 'device' ? `${line.device} ${line.id}` : $metadata.id;
    if (seen.has(id)) continue;
    seen.add(id);
    if (line) entries.push({ time: timeOf(line), line });
    else {
      const { trigger, statusCode, message, error } = $metadata;
      const raw = [trigger, statusCode, error ?? message].filter(Boolean).join(' ');
      entries.push({ time: timestamp, line: null, raw, event });
    }
  }
  return entries.toSorted((a, b) => a.time - b.time);
}

export interface Choice {
  from: number;
  to: number;
  /** `phone`, `computer`, or the short id of a device. */
  device?: string | undefined;
}
export const isDevice = (text: string): boolean =>
  text === 'phone' || text === 'computer' || isShortId(text);

/** Lines that do not say which device it was stay, because they may matter. */
export function choose(entries: readonly Entry[], { from, to, device }: Choice): Entry[] {
  return entries.filter(({ time, line }) => {
    if (time < from || time > to) return false;
    if (!device || !line || !('device' in line) || !line.device) return true;
    return line.on === device || line.device === device;
  });
}

/** What belongs to one operation stays together, at the time of its first entry. */
export function group(entries: readonly Entry[]): Entry[][] {
  const groups = new Map<string, Entry[]>();
  for (const [i, entry] of entries.entries()) {
    const { line } = entry;
    const operation = line && 'operation' in line ? line.operation : undefined;
    const key = operation ?? `${i}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()];
}

/** These are at the beginning of the line, or only for the computer. */
const HIDDEN = new Set([LOG_MARK, 'is', 'id', 'at', 'sentAt', 'receivedAt', 'device', 'on']);

const fieldsOf = (line: LogLine, without: readonly string[] = []): string =>
  Object.entries(line)
    .filter(([name]) => !HIDDEN.has(name) && !without.includes(name))
    .map(([name, value]) => `${name}=${value}`)
    .join(' ');

const describeRequest = ({ method, route, status }: RequestLine) => `${method} ${route} ${status}`;
const describeDevice = ({ is }: DeviceLine) => is;

export function describe({ time, line, raw }: Entry, zone: string): string {
  const format = new Intl.DateTimeFormat('sv-SE', {
    ...{ timeZone: zone, dateStyle: 'short', timeStyle: 'medium' },
  });
  const at = `${format.format(time)}.${String(Math.floor(time) % 1000).padStart(3, '0')}`;
  if (!line) return `${at}  cloudflare  ${raw}`;
  if (line[LOG_MARK] === 'schedule') return [at, 'server', 'schedule', fieldsOf(line)].join('  ');
  const isRequest = line[LOG_MARK] === 'request';
  const what = isRequest ? describeRequest(line) : describeDevice(line);
  const fields = fieldsOf(line, isRequest ? ['method', 'route', 'status'] : []);
  const who = `${line.on ?? '?'} ${line.device ?? '?'}`;
  return [at, isRequest ? `server for ${who}` : who, what, fields].join('  ');
}
