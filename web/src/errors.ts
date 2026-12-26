export interface ErrorInfo {
  /** See `ErrorCode` in crates/frame/src/error.rs. `INTERNAL` is a bug. */
  code: string;
  stage: string;
  message: string;
}

export class AppError extends Error {
  readonly code: string;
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
