// What scripts/deploy.ts makes out of worker/wrangler.jsonc.

export interface Deployment {
  /** Of the Worker, the database and the bucket. */
  name: string;
  databaseId: string;
  /** Without one, the address is below workers.dev. */
  domain?: string | undefined;
  /** The version, for the log. */
  commit?: string | undefined;
}

export interface WranglerConfig {
  name: string;
  d1_databases: { binding: string; database_name: string; database_id?: string }[];
  r2_buckets: { binding: string; bucket_name: string }[];
  workers_dev?: boolean;
  vars?: Record<string, string>;
  routes?: { pattern: string; custom_domain: boolean }[];
  [other: string]: unknown;
}

/** Reads JSON with comments on lines of their own and trailing commas. */
export const parseConfig = (text: string): WranglerConfig =>
  JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));

export function withDeployment(
  base: WranglerConfig,
  { name, databaseId, domain, commit }: Deployment,
): WranglerConfig {
  return {
    ...base,
    name,
    d1_databases: base.d1_databases.map((database) => ({
      ...database,
      database_name: name,
      database_id: databaseId,
    })),
    r2_buckets: base.r2_buckets.map((bucket) => ({ ...bucket, bucket_name: name })),
    // A passkey only works at the address where it was made, so there is one.
    workers_dev: !domain,
    ...(commit && { vars: { COMMIT: commit } }),
    ...(domain && { routes: [{ pattern: domain, custom_domain: true }] }),
  };
}

/** The log of a public repository is public, the address of the photos is not. */
export function hideAddresses(log: string, domain?: string): string {
  const hidden = log.replace(/[\w.-]+\.workers\.dev/g, '***');
  return domain ? hidden.replaceAll(domain, '***') : hidden;
}
