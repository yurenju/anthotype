// What the Worker answers and the page expects. A failed request has a status
// of 400 or more and a `Failure` as its body.
import type { ErrorInfo } from './errors.ts';

export interface Failure {
  error: ErrorInfo;
}

/** `GET /api/login`: what the page has to show. */
export interface Login {
  state:
    | 'logged-in'
    /** There is a passkey, but no session. */
    | 'login'
    /** Nobody has registered yet, and the setup code is ready. */
    | 'setup'
    /** Like `login`, but someone has set a new setup code. */
    | 'setup-again'
    /** Nobody has registered, and the setup code is missing or too simple. */
    | 'setup-unusable'
    /** The passkeys belong to another address. */
    | 'wrong-address';
}

/** `POST /api/device-links`: what a new device needs to register. */
export interface DeviceLink {
  /** Belongs into the fragment of an address, which browsers keep to themselves. */
  token: string;
  /** Not a time, because the clock of the device may be wrong. */
  expiresInMs: number;
}

/** `GET /api/status`: whether the database and the file storage work. */
export interface Status {
  database: 'ok';
  /** `checking` only while the very first check is running. */
  storage: 'ok' | 'checking';
  /** When both were last tried, in milliseconds since 1970. */
  checkedAt: number;
}
