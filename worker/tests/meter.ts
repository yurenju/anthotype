import { env } from 'cloudflare:workers';

/** What the free plan limits: per request and per day. */
export interface Usage {
  queries: number;
  read: number;
  written: number;
}

/** The database of the tests, which also counts what is asked of it. */
export function createMeter() {
  let usage: Usage = { queries: 0, read: 0, written: 0 };
  const count = <T extends D1Result>(result: T): T => {
    usage.read += result.meta.rows_read;
    usage.written += result.meta.rows_written;
    return result;
  };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const run = async () => {
      usage.queries += 1;
      return count(await statement.run());
    };
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      run,
      all: run,
      first: async () => (await run()).results[0] ?? null,
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  const DB = {
    prepare: (sql: string) => wrap(env.DB.prepare(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      // Also when it fails.
      usage.queries += statements.length;
      const results = await env.DB.batch(
        statements.map((statement) => originals.get(statement) as D1PreparedStatement),
      );
      return results.map(count);
    },
  } as unknown as D1Database;
  return {
    DB,
    /** What `work` used. */
    async measure<T>(work: () => Promise<T>): Promise<[T, Usage]> {
      usage = { queries: 0, read: 0, written: 0 };
      const result = await work();
      // A copy, because later requests go on counting.
      return [result, { ...usage }];
    },
  };
}
