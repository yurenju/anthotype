/**
 * Every way something can fail, for the page and the API. The first group is
 * `ErrorCode` in crates/frame/src/error.rs; Rust never reports the others.
 */
export const ERROR_CODES = [
  'PARAMS_INVALID',
  'RAW_UNSUPPORTED',
  'RAW_SENSOR_UNSUPPORTED',
  'RAW_CORRUPT',
  /** A picture in a format that cannot be edited. */
  'IMAGE_UNSUPPORTED',
  /** A picture in colors for printing. */
  'IMAGE_COLORS_UNSUPPORTED',
  'IMAGE_CORRUPT',
  /** The browser decodes this format, and could not. It does not say why. */
  'IMAGE_NOT_DECODED',
  'GPU_UNAVAILABLE',
  'GPU_DEVICE_LOST',
  'GPU_OUT_OF_MEMORY',
  'GPU_FAILED',
  'IMAGE_TOO_LARGE',
  /** Not enough memory outside of the GPU. */
  'OUT_OF_MEMORY',
  /** The picture could not be written as a file. */
  'EXPORT_FAILED',
  'NO_IMAGE',
  // From the API.
  'NOT_FOUND',
  'DATABASE_FAILED',
  'STORAGE_FAILED',
  'REQUEST_INVALID',
  'REQUEST_TOO_LARGE',
  /** Another website sent the request. */
  'CROSS_SITE',
  'TOO_MANY_TRIES',
  /** Never logged in, logged out, or the login has expired. */
  'LOGIN_REQUIRED',
  /** The passkey was used too long after the question, or a second time. */
  'LOGIN_TIMED_OUT',
  'PASSKEY_UNKNOWN',
  'PASSKEY_REJECTED',
  /** Passkeys only work at the address of the setup. */
  'WRONG_ADDRESS',
  /** Missing, too short or an example. */
  'SETUP_CODE_UNUSABLE',
  'SETUP_CODE_WRONG',
  'SETUP_CODE_USED',
  /** The link for a new device is too old or was already used. */
  'LINK_INVALID',
  /** Two devices kept changing the library at the same moment. */
  'DATABASE_BUSY',
  /** An original that was not announced before its upload. */
  'FILE_UNKNOWN',
  /** Someone has erased the photo from the trash. It must not come back. */
  'PHOTO_ERASED',
  /** The upload is too old or already over. Start it again with a new id. */
  'UPLOAD_GONE',
  /** Parts are missing. The upload goes on: ask which ones, and send them. */
  'UPLOAD_INCOMPLETE',
  /** The content does not match its hash or size. */
  'UPLOAD_CORRUPT',
  /** The database is older than what the page knows. */
  'LIST_OUTDATED',
  /** Another device has changed the steps of a photo since this one has asked for them. */
  'EDITS_CONFLICT',
  /** The cloud does not have all steps that were named. Send them again. */
  'EDITS_INCOMPLETE',
  // In the page, around the API.
  'OFFLINE',
  /** Cloudflare answered instead of the Worker, for example at the daily limit. */
  'CLOUD_UNAVAILABLE',
  'PASSKEY_CANCELLED',
  'PASSKEY_EXISTS',
  'PASSKEY_UNSUPPORTED',
  // On this device, during an import.
  /** A chosen file cannot be read, for example because the card is gone. */
  'FILE_UNREADABLE',
  'DEVICE_FULL',
  'DEVICE_STORAGE_FAILED',
  /** A file that waited for its upload is not on this device anymore. */
  'DEVICE_FILE_MISSING',
  /** Another tab has the photo open. Two would replace each other's steps. */
  'EDITED_ELSEWHERE',
  /** A newer version of the page has stored something that this one does not know. */
  'EDITS_TOO_NEW',
  /** A downloaded original does not match its hash. */
  'ORIGINAL_CORRUPT',
  /** An original that only another device has, because it still waits for its upload there. */
  'ORIGINAL_ELSEWHERE',
  /** The page was closed before it had copied this file. */
  'IMPORT_INTERRUPTED',
  /** A part of the page could not be loaded: no network, or there is a newer version. */
  'PROGRAM_NOT_LOADED',
  /** The same for the decoder for HEIC, which is downloaded for the first one. */
  'DECODER_NOT_LOADED',
  /** The browser cannot draw it. */
  'IMAGE_UNREADABLE',
  'IMAGE_TOO_SLOW',
  // Bringing photos over from Lightroom.
  /** The chosen folder has no catalog. */
  'CATALOG_MISSING',
  /** Lightroom Classic has it open, so the last changes may not be in it. */
  'CATALOG_OPEN',
  /** Not one of those that are synced with the cloud version of Lightroom. */
  'CATALOG_UNSUPPORTED',
  'CATALOG_UNREADABLE',
  /** A bug in the page or the Worker itself. */
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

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
