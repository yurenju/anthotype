// Diagnostic records: what the devices of someone who is logged in have done,
// for finding out later why something went wrong. They end up in the log of the
// Worker, and what an agent finds there may get into a public issue. So no
// field can hold a text: no file names, places, adjustments or messages.
//
// To add a kind of record, add it to `FIELDS`. The Worker drops what it does
// not know, so an older one keeps working with a newer page.
import { ERROR_CODES, type ErrorCode } from './errors.ts';

/** `POST`: a `DiagnosticBatch`. */
export const DIAGNOSTICS_PATH = '/api/diagnostics';
/** Who sends a request, see `describeSender`. */
export const SENDER_HEADER = 'x-sender';
/** The operation that a request is part of. */
export const OPERATION_HEADER = 'x-operation';

/** One request may write 256 KB into the log, and the browser sends up to 64 KB when a page closes. */
export const MAX_RECORDS = 100;
export const MAX_BATCH_SIZE = 60_000;

declare const brand: unique symbol;
type Checked<Name> = string & { readonly [brand]: Name };
/** Random. Also a device, shortened. */
export type ShortId = Checked<'id'>;
/** The beginning of the hash of an original. */
export type PhotoCode = Checked<'photo'>;
/** A position in our own program, such as `library-B2x.js:1:2345`. */
export type Place = Checked<'place'>;
/** The short id of a commit. */
export type Commit = Checked<'commit'>;

const SHORT_ID = /^[0-9a-f]{8}$/;
const RECORD_ID = /^[0-9a-f]{8}-\d{1,8}$/;
const PLACE = /^[\w-]{1,60}\.(js|ts|tsx):\d{1,7}:\d{1,7}$/;
const COMMIT = /^([0-9a-f]{7,40}|unknown)$/;

const isMatch =
  <T extends string>(pattern: RegExp) =>
  (value: unknown): value is T =>
    typeof value === 'string' && pattern.test(value);
const isOneOf =
  <const T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    (values as readonly unknown[]).includes(value);

export const isShortId = isMatch<ShortId>(SHORT_ID);
export const isCommit = isMatch<Commit>(COMMIT);
export const isPlace = isMatch<Place>(PLACE);
export const toErrorName = (name: unknown): ErrorName => (isErrorName(name) ? name : 'other');
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isCode = isOneOf<ErrorCode>(ERROR_CODES);
const isPhoto = isMatch<PhotoCode>(SHORT_ID);

const isWork = isOneOf([
  /** The steps of one photo, to the cloud. */
  'sync',
  /** Which photos are in the library, before their steps can be sent. */
  'sync-check',
  /** The steps of other devices, for the open photo. */
  'sync-pull',
  /** How an edited photo looks. */
  'sync-picture',
  /** What someone has chosen, until all of it has been looked at. An import may come before that. */
  'choose',
  /** What someone has chosen, from the card to this device. */
  'import',
  /** The images of one file for the library. */
  'images',
  /** Whether the library has these files already. */
  'upload-check',
  /** Tells the library about files, before they are sent. */
  'upload-add',
  /** One file, with its images. */
  'upload',
  /** The catalog of Lightroom, until it is known which photos may come over. */
  'lightroom-catalog',
  /** Flags and stars from Lightroom, to the cloud. */
  'lightroom-marks',
  /** Albums from Lightroom, to the cloud. */
  'lightroom-albums',
  /** One photo, turned the way Lightroom shows it. */
  'lightroom-turn',
  /** A photo of the library, until someone can edit it. */
  'open',
  /** The large image of an open photo, or of one next to it. Only when it was slow or has failed. */
  'preview',
  /** What someone has said about photos, such as stars. Only when it was slow or has failed. */
  'photo-update',
  /** The same for albums, and which photos are in them. */
  'album-update',
  /** Photos of the trash that someone deletes for good. After it, none of them can come back. */
  'erase',
  /**
   * Their files in the cloud, however many requests that takes. Without someone who has just
   * asked for it, only when it was slow or has failed.
   */
  'erase-files',
]);
const isStep = isOneOf([
  'begin',
  /** Asks the cloud for the steps, and puts them together with the ones here. */
  'pull',
  /** Reads and writes on the device. */
  'device',
  'request',
  // Of `upload`.
  'thumbnail',
  'original',
  'preview',
  // Of `open`.
  /** Waits until it is known which files the photo has. Of `choose`: looks into the files. */
  'files',
  'download',
  'engine',
  /** Decodes it and draws it for the first time. */
  'load',
  // Of `preview`, after `download`.
  'decode',
]);
/** What an error is called. Everything else could come from anywhere. */
const isErrorName = isOneOf([
  ...['AbortError', 'AggregateError', 'AppError', 'DataCloneError', 'Error', 'EvalError'],
  ...['InvalidStateError', 'NetworkError', 'NotAllowedError', 'NotFoundError'],
  ...['NotReadableError', 'NotSupportedError', 'OperationError', 'QuotaExceededError'],
  ...['RangeError', 'ReferenceError', 'SecurityError', 'SyntaxError', 'TimeoutError'],
  ...['TransactionInactiveError', 'TypeError', 'URIError', 'UnknownError'],
  'other',
]);
export type Work = Checks<typeof isWork>;
export type WorkStep = Checks<typeof isStep>;
export type ErrorName = Checks<typeof isErrorName>;

type Checks<Check> = Check extends ((value: unknown) => value is infer T) ? T : never;

const OPERATION = { work: isWork, operation: isShortId, photo: isPhoto };
/** How much it was. */
const AMOUNTS = { files: isNumber, photos: isNumber, bytes: isNumber };
const RESULTS = {
  /** Of `import`: files that are not on this device. */
  missed: isNumber,
  // Of `open` and `preview`.
  downloadMs: isNumber,
  decodeMs: isNumber,
  /** From the decoded photo to the first picture on the screen. */
  drawMs: isNumber,
};
export type Amounts = { [name in keyof typeof AMOUNTS | keyof typeof RESULTS]?: number };
const FIELDS = {
  /** Without an `end`, it still runs, or the page was closed. */
  start: { ...OPERATION, ...AMOUNTS, attempt: isNumber },
  /** Nothing has happened for `ms`. */
  stuck: { ...OPERATION, step: isStep, ms: isNumber },
  /** It goes on after it was stuck for `ms`. */
  moved: { ...OPERATION, step: isStep, ms: isNumber },
  end: {
    ...OPERATION,
    ...AMOUNTS,
    ...RESULTS,
    attempt: isNumber,
    result: isOneOf(['done', 'failed', 'cancelled']),
    code: isCode,
    ms: isNumber,
    /** Where it has failed. */
    step: isStep,
    slowest: isStep,
    slowestMs: isNumber,
  },
  /** Steps are not in the cloud, and none got there for `ms`, whoever should have sent them. */
  waits: {
    photos: isNumber,
    ms: isNumber,
    /** Whether this tab is the one that sends. */
    leads: isFlag,
    /** Whether it is sending something right now. */
    runs: isFlag,
    code: isCode,
  },
  /** Something that no part of the page has expected. */
  bug: { name: isErrorName, code: isCode, place: isPlace },
} as const satisfies Record<string, Record<string, (value: unknown) => boolean>>;

type Fields = typeof FIELDS;
type Kind = keyof Fields;
/** What someone records. All fields may be missing. */
export type DiagnosticEvent = {
  [K in Kind]: { is: K } & { [F in keyof Fields[K]]?: Checks<Fields[K][F]> | undefined };
}[Kind];

export type DiagnosticRecord = DiagnosticEvent & {
  /** Which page has written it, and how many it had written before. */
  id: string;
  /** When, for the clock of the device. */
  at: number;
  /** The version of the page. */
  commit: Commit;
};

export interface Sender {
  device: ShortId;
  /** What someone would call the device. */
  on: 'phone' | 'computer';
  commit: Commit;
}
const isDeviceKind = isOneOf(['phone', 'computer']);

export interface DiagnosticBatch {
  device: ShortId;
  on: Sender['on'];
  /** For the clock of the device, which may be wrong. */
  sentAt: number;
  records: DiagnosticRecord[];
}

export const newShortId = (): ShortId => crypto.randomUUID().slice(0, 8) as ShortId;
/** Undefined for something that is neither a hash nor an id. */
export function shorten<T extends ShortId | PhotoCode>(id: string): T | undefined {
  const short = id.slice(0, 8);
  return SHORT_ID.test(short) ? (short as T) : undefined;
}

/** Only what is known, and nothing else that came along. Null when it is no record. */
export function readRecord(value: unknown): DiagnosticRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const { is, id, at, commit, ...rest } = value as Record<string, unknown>;
  if (typeof is !== 'string' || !Object.hasOwn(FIELDS, is)) return null;
  if (!isMatch(RECORD_ID)(id) || !isNumber(at) || !isCommit(commit)) return null;
  const fields: Record<string, (value: unknown) => boolean> = FIELDS[is as Kind];
  const known = Object.entries(rest).filter(
    ([name, field]) => Object.hasOwn(fields, name) && fields[name]?.(field),
  );
  return { is, id, at, commit, ...Object.fromEntries(known) } as DiagnosticRecord;
}

/** Null when it is no batch. Records that this version does not know are left out. */
export function readBatch(value: unknown): DiagnosticBatch | null {
  if (typeof value !== 'object' || value === null) return null;
  const { device, on, sentAt, records } = value as Record<string, unknown>;
  if (!isShortId(device) || !isDeviceKind(on) || !isNumber(sentAt)) return null;
  if (!Array.isArray(records) || records.length > MAX_RECORDS) return null;
  const known = records.map(readRecord).filter((record) => record !== null);
  return { device, on, sentAt, records: known };
}

/** For `SENDER_HEADER`. */
export const describeSender = ({ device, on, commit }: Sender): string =>
  `${device} ${on} ${commit}`;
export function readSender(header: string | undefined): Sender | null {
  const [device, on, commit, ...more] = header?.split(' ') ?? [];
  if (!isShortId(device) || !isDeviceKind(on) || !isCommit(commit) || more.length) return null;
  return { device, on, commit };
}

// ---- What the Worker writes into its log, one object for each line.

/** Marks our own lines between those that Cloudflare writes. */
export const LOG_MARK = 'anthotype';

export type DeviceLine = DiagnosticRecord & {
  [LOG_MARK]: 'device';
  device: ShortId;
  on: Sender['on'];
  sentAt: number;
  /** For the clock of the Worker. The difference to `sentAt` shows how wrong `at` is. */
  receivedAt: number;
};
export interface RequestLine {
  [LOG_MARK]: 'request';
  at: number;
  method: string;
  /** As in the program, so without ids. */
  route: string;
  status: number;
  code?: ErrorCode;
  ms: number;
  operation?: ShortId;
  device?: ShortId;
  on?: Sender['on'];
  /** The version of the page. */
  page?: Commit;
  /** The version of the Worker. */
  commit: Commit;
}
/** Something that the Worker does by itself. Without one, there was nothing to do. */
export interface ScheduleLine {
  [LOG_MARK]: 'schedule';
  /** `expire`: erases photos that were in the trash for their whole time. */
  work: 'expire';
  at: number;
  ms: number;
  result: 'done' | 'failed';
  code?: ErrorCode;
  /** Where it has ended. `mark`: finds them, and nobody can bring them back anymore. */
  step: 'mark' | 'erase';
  /** How many it has found. */
  marked: number;
  /** How many are gone, also of those that were found earlier. */
  photos: number;
  /** How many still wait for it. Missing when it has failed. */
  left?: number;
  commit: Commit;
}
export type LogLine = DeviceLine | RequestLine | ScheduleLine;
