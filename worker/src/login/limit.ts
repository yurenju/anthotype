import type { AppContext } from '../app.ts';

const PER_MINUTE = 10;
const MINUTE = 60_000;

/** One connection. With IPv6, it often has all addresses with the same first 56 bits. */
function clientOf(c: AppContext): string {
  const address = c.req.header('cf-connecting-ip') ?? 'unknown';
  if (!address.includes(':')) return address;
  const [start = '', end] = address.split('::');
  const groups = start.split(':').filter(Boolean);
  // `::` stands for as many zeros as are missing.
  const missing = end === undefined ? 0 : 8 - groups.length - end.split(':').filter(Boolean).length;
  const all = [...groups, ...Array<string>(missing).fill('0'), ...(end?.split(':') ?? [])];
  const fourth = (all[3] ?? '').padStart(4, '0').slice(0, 2);
  return [...all.slice(0, 3), fourth].join(':');
}

/** Counts this attempt. False when there were too many in this minute. */
export async function mayTry(c: AppContext): Promise<boolean> {
  const { DB } = c.env;
  const minute = Math.floor(Date.now() / MINUTE);
  const [, counted] = await DB.batch([
    DB.prepare('DELETE FROM attempts WHERE minute < ?').bind(minute),
    // Refused attempts write nothing. Accepted ones do, so many connections
    // together can still use up the writes of the free plan until midnight UTC.
    DB.prepare(
      `INSERT INTO attempts (client, minute, count) VALUES (?1, ?2, 1)
       ON CONFLICT (client) DO UPDATE SET count = count + 1 WHERE count < ?3
       RETURNING count`,
    ).bind(clientOf(c), minute, PER_MINUTE),
  ]);
  return counted?.results.length === 1;
}
