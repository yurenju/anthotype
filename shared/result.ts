import type { AppError } from './errors.ts';

/**
 * How a step ended that may fail in expected ways. Functions that return one
 * have names that start with `try`; a lint rule then finds dropped results.
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const failed = (error: AppError): { ok: false; error: AppError } => ({ ok: false, error });
