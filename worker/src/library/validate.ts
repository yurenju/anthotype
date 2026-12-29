import {
  type AddFiles,
  type CheckFiles,
  type FileDetails,
  type FileKind,
  isRatio,
  isTime,
  MAX_FILE_SIZE,
  MAX_FILES_PER_CHECK,
  MAX_FILES_PER_REQUEST,
  type NewFile,
} from '../../../shared/library.ts';
import { nameOf } from '../../../shared/photos.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { invalid } from './failure.ts';

export type Unknown<T> = { [K in keyof T]?: unknown };

export const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;
/** Canonical, so that one id is always the same text. */
export const isId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
export const isHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const isInteger = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
const isOffset = (value: unknown): value is number => isInteger(value, -1440, 1440);
const isSize = (value: unknown): value is number => isInteger(value, 0, MAX_FILE_SIZE);
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= 1000 && !value.includes('\0');
/** As the database keeps it. */
export const toThousandths = (ratio: number): number => Math.max(1, Math.round(ratio * 1000));

const orNull = (value: unknown, check: (value: unknown) => boolean) =>
  value === null || check(value);

const KINDS: Record<FileKind, true> = { jpeg: true, tiff: true, raw: true, other: true };
const isKind = (value: unknown): value is FileKind =>
  typeof value === 'string' && Object.hasOwn(KINDS, value);

const DETAILS: Record<keyof FileDetails, 'string' | 'number'> = {
  make: 'string',
  model: 'string',
  lens: 'string',
  exposureTime: 'number',
  aperture: 'number',
  iso: 'number',
  focalLength: 'number',
  focalLength35: 'number',
  width: 'number',
  height: 'number',
};
/** Cameras write strange things. A bad value must not keep the photo from being backed up. */
function readDetails(value: unknown): FileDetails {
  const details: Record<string, string | number> = {};
  for (const [key, type] of Object.entries(DETAILS)) {
    const detail = (value as Record<string, unknown> | undefined)?.[key];
    if (typeof detail === 'string' && type === 'string') {
      details[key] = detail.toWellFormed().slice(0, 200);
    } else if (typeof detail === 'number' && type === 'number') {
      details[key] = detail;
    }
  }
  return details;
}

function readNewFile(value: unknown): NewFile | null {
  if (!isObject(value)) return null;
  const file = value as Unknown<NewFile>;
  const { hash, photoId, name, size, modifiedAt, modifiedOffset, kind, displayable } = file;
  const { capturedAt, utcOffset, ratio, details, giveBack = false } = file;
  const { belongsTo, orNew = false } = file;
  if (!isHash(hash) || !isId(photoId) || !isName(name) || !nameOf(name)) return null;
  if (!isSize(size) || !isTime(modifiedAt) || !isOffset(modifiedOffset)) return null;
  if (!isKind(kind) || typeof displayable !== 'boolean') return null;
  if (typeof giveBack !== 'boolean' || typeof orNew !== 'boolean') return null;
  if (belongsTo !== undefined && !isId(belongsTo)) return null;
  if (!orNull(capturedAt, isTime) || !orNull(utcOffset, isOffset) || !orNull(ratio, isRatio)) {
    return null;
  }
  return {
    ...(file as NewFile),
    name: nameOf(name).toWellFormed(),
    details: readDetails(details),
    giveBack,
    orNew,
  };
}

export function tryReadNewFiles(body: unknown): Result<AddFiles> {
  const { importId, files } = (body ?? {}) as Unknown<AddFiles>;
  if (!isId(importId)) return invalid('The import has no id.');
  if (!Array.isArray(files) || files.length > MAX_FILES_PER_REQUEST) {
    return invalid(`Send up to ${MAX_FILES_PER_REQUEST} files.`);
  }
  const read = files.map(readNewFile);
  const wrong = read.indexOf(null);
  if (wrong !== -1) return invalid(`File ${wrong} is not complete.`);
  return ok({ importId, files: read as NewFile[] });
}

export function tryReadFilesToCheck(body: unknown): Result<CheckFiles['files']> {
  const { files } = (body ?? {}) as Unknown<CheckFiles>;
  if (!Array.isArray(files) || files.length > MAX_FILES_PER_CHECK) {
    return invalid(`Send up to ${MAX_FILES_PER_CHECK} files.`);
  }
  const fine = files.every((file: unknown) => {
    if (!isObject(file)) return false;
    const { name, size, capturedAt } = file as {
      name?: unknown;
      size?: unknown;
      capturedAt?: unknown;
    };
    if ('hash' in file) {
      const isNamed = name === undefined || isName(name);
      return isHash(file.hash) && isNamed && orNull(capturedAt ?? null, isTime);
    }
    return isName(name) && isSize(size) && orNull(capturedAt, isTime);
  });
  return fine ? ok(files as CheckFiles['files']) : invalid('A file is not complete.');
}
