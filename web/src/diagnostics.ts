import type { State } from './editor.ts';
import type { SoakResult } from './soak.ts';

/**
 * Text to paste into a bug report. Lists every field on purpose: file names,
 * places and picture contents must never get in here. `pnpm debug:browser
 * --diagnostics` reads it back.
 */
export function createDiagnostics(state: State, soak: SoakResult | null) {
  const { photo } = state;
  return {
    diagnosticsVersion: 1,
    commit: __COMMIT__,
    browser: navigator.userAgent,
    screen: { width: screen.width, height: screen.height, pixelRatio: devicePixelRatio },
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
    recentErrors: state.recentErrors,
    soak,
  };
}

export type Diagnostics = ReturnType<typeof createDiagnostics>;
