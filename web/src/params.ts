/** Same format as `Params` in crates/engine/src/params.rs, which checks it. */
export interface Params {
  version: 1;
  /** Stops. */
  exposure: number;
  whiteBalance: { mode: 'asShot' } | { mode: 'custom'; temperature: number; tint: number };
}

export const defaultParams = (): Params => ({
  version: 1,
  exposure: 0,
  whiteBalance: { mode: 'asShot' },
});
