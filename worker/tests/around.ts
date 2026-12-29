// The database and the files of the tests, where a test can stop a request at any
// point, or do something in between.
import { env } from 'cloudflare:workers';

/** What the next requests do instead, to stop them or to do something in between. */
export interface Around {
  put?: (put: () => Promise<unknown>, key: string) => Promise<unknown>;
  remove?: (remove: () => Promise<unknown>, keys: string[]) => Promise<unknown>;
  list?: () => void;
  batch?: (batch: () => Promise<unknown>, sql: string) => Promise<unknown>;
}
export const wrap = <T extends object>(target: T, own: Partial<Record<keyof T, unknown>>): T =>
  new Proxy(target, {
    get: (_, key) => {
      if (Object.hasOwn(own, key)) return own[key as keyof T];
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

/** `around` is asked each time, so a test can change its mind. */
export function createAround(around: () => Around): { DB: D1Database; FILES: R2Bucket } {
  const FILES = wrap(env.FILES, {
    put: (key: string, ...rest: [never]) => {
      const put = () => env.FILES.put(key, ...rest);
      const instead = around().put;
      return instead ? instead(put, key) : put();
    },
    delete: (keys: string | string[]) => {
      const remove = () => env.FILES.delete(keys);
      const instead = around().remove;
      return instead ? instead(remove, [keys].flat()) : remove();
    },
    list: (options: R2ListOptions) => {
      around().list?.();
      return env.FILES.list(options);
    },
  });
  const texts = new WeakMap<object, string>();
  const DB = wrap(env.DB, {
    prepare: (sql: string) => {
      const statement = env.DB.prepare(sql);
      texts.set(statement, sql);
      return wrap(statement, {
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          texts.set(bound, sql);
          return bound;
        },
      });
    },
    batch: (statements: D1PreparedStatement[]) => {
      const sql = statements.map((one) => texts.get(one) ?? '').join(';');
      const run = () => env.DB.batch(statements);
      const instead = around().batch;
      return instead ? instead(run, sql) : run();
    },
  });
  return { DB, FILES };
}
