import { type DiagnosticRecord, type PhotoCode, shorten } from '../../shared/diagnostics.ts';
import type { ErrorCode } from '../../shared/errors.ts';
import type { State } from './editor.ts';
import type { SoakResult } from './soak.ts';
import { countUnsynced, type SyncStatus } from './sync/status.ts';

/** Photos that wait, in the diagnostics. There may be thousands. */
const MAX_WAITING = 20;

/** Of the sync on this device, or null when it is not known. */
export function describeSyncState(status: SyncStatus) {
  const { photos, trouble, problems } = status;
  if (!photos) return null;
  const waiting = [...photos].filter(([, { isSynced }]) => !isSynced);
  return {
    trouble,
    unsynced: countUnsynced(status),
    waiting: waiting.slice(0, MAX_WAITING).map(([hash, { revision }]) => ({
      photo: shorten<PhotoCode>(hash) ?? null,
      revision,
      code: problems.get(hash) ?? (null as ErrorCode | null),
    })),
  };
}

export interface Recent {
  /** See shared/diagnostics.ts. */
  records: DiagnosticRecord[];
  sync: ReturnType<typeof describeSyncState>;
}

const describePage = () => ({
  diagnosticsVersion: 2,
  commit: __COMMIT__,
  browser: navigator.userAgent,
  screen: { width: screen.width, height: screen.height, pixelRatio: devicePixelRatio },
});

/**
 * What the decoder and the engine say is about the camera and the GPU. Other
 * messages come from anywhere, and may have an address or a file name in them.
 */
const OWN_MESSAGES = /^(RAW|GPU)_|^IMAGE_(UNSUPPORTED|COLORS_UNSUPPORTED|CORRUPT)$/;

/**
 * Text to paste into a bug report. Lists every field on purpose: file names,
 * places and picture contents must never get in here. `pnpm debug:browser
 * --diagnostics` reads it back.
 */
export function createDiagnostics(
  state: State,
  soak: SoakResult | null,
  { records, sync }: Recent,
) {
  const { photo } = state;
  return {
    ...describePage(),
    gpu: state.gpu,
    params: state.params,
    photo: photo && {
      kind: photo.kind,
      make: photo.make,
      model: photo.model,
      width: photo.width,
      height: photo.height,
      ...(photo.kind === 'raw'
        ? {
            baselineExposure: photo.baselineExposure,
            whiteBalanceSource: photo.asShot.source,
          }
        : { colorProfile: photo.color.profile }),
      warnings: photo.warnings,
    },
    timings: state.timings,
    updateRate: state.updateRate,
    deviceLosses: state.deviceLosses,
    recentErrors: state.recentErrors.map(({ message, ...error }) =>
      OWN_MESSAGES.test(error.code) ? { ...error, message } : error,
    ),
    soak,
    sync,
    records,
  };
}

/** The same for the library, which has no engine. */
export const createLibraryDiagnostics = ({ records, sync }: Recent) => ({
  ...describePage(),
  sync,
  records,
});

export type Diagnostics = ReturnType<typeof createDiagnostics>;
