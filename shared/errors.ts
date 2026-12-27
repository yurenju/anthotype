/**
 * Every way something can fail, for the page and the API. The first group is
 * `ErrorCode` in crates/frame/src/error.rs; Rust never reports the others.
 */
export type ErrorCode =
  | 'PARAMS_INVALID'
  | 'RAW_UNSUPPORTED'
  | 'RAW_SENSOR_UNSUPPORTED'
  | 'RAW_CORRUPT'
  | 'GPU_UNAVAILABLE'
  | 'GPU_DEVICE_LOST'
  | 'GPU_OUT_OF_MEMORY'
  | 'GPU_FAILED'
  | 'IMAGE_TOO_LARGE'
  | 'NO_IMAGE'
  // From the API.
  | 'NOT_FOUND'
  | 'DATABASE_FAILED'
  | 'STORAGE_FAILED'
  /** A bug in the page or the Worker itself. */
  | 'INTERNAL';

export interface ErrorInfo {
  code: ErrorCode;
  stage: string;
  message: string;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly stage: string;

  constructor({ code, stage, message }: ErrorInfo) {
    super(message);
    this.code = code;
    this.stage = stage;
  }

  toJSON(): ErrorInfo {
    return { code: this.code, stage: this.stage, message: this.message };
  }
}

/** Turns anything thrown into an AppError. Rust throws errors as JSON strings. */
export function toAppError(thrown: unknown, stage: string): AppError {
  if (thrown instanceof AppError) return thrown;
  if (typeof thrown === 'string' && thrown.startsWith('{')) {
    return new AppError(JSON.parse(thrown));
  }
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  return new AppError({ code: 'INTERNAL', stage, message });
}
