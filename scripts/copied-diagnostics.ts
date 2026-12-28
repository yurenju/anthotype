// What `pnpm debug:browser` takes from the diagnostics that someone has copied.
import type { Diagnostics } from '../web/src/diagnostics.ts';
import type { Backend } from '../web/src/engine.ts';
import type { Params } from '../web/src/params.ts';

export interface Copied {
  backend?: Backend | undefined;
  params?: Params | undefined;
  /** Of the camera. */
  model?: string | undefined;
  /** Why there is no backend. */
  problem?: string | undefined;
}

/**
 * Version 1 has no `records` and no `sync`. Version 2 has them, and may come
 * from the library, which knows nothing about an engine or a photo.
 */
export function readCopied(value: Partial<Diagnostics>): Copied {
  const { gpu, params, photo } = value;
  const problem =
    gpu === undefined
      ? 'These diagnostics are from the library, so they have no parameters.'
      : gpu === null
        ? 'No backend worked where these diagnostics are from.'
        : undefined;
  return { backend: gpu?.backend, params, model: photo?.model, problem };
}
