// What the Worker answers and the page expects. A failed request has a status
// of 400 or more and a `Failure` as its body.
import type { ErrorInfo } from './errors.ts';

export interface Failure {
  error: ErrorInfo;
}

/** `GET /api/status`: whether the database and the file storage work. */
export interface Status {
  database: 'ok';
  /** `checking` only while the very first check is running. */
  storage: 'ok' | 'checking';
  /** When both were last tried, in milliseconds since 1970. */
  checkedAt: number;
}
