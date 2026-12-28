/** What wrangler.jsonc connects to the Worker. */
export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  /** A secret that someone sets in the dashboard, see docs/deploy.md. */
  SETUP_CODE?: string;
  /** The version, which scripts/deploy.ts fills in. */
  COMMIT?: string;
}
