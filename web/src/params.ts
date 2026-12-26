/** Same format as `Params` in crates/engine/src/params.rs, which checks it. */
export interface Params {
  version: 1;
  /** Stops. */
  exposure: number;
  whiteBalance: { mode: 'asShot' } | { mode: 'custom'; temperature: number; tint: number };
}

interface Light {
  temperature: number;
  tint: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * Where the white balance sliders start. The light of a shot, such as a
 * candle, can be outside of what the engine accepts as a parameter.
 */
export const customLight = (params: Params, asShot: Light): Light =>
  params.whiteBalance.mode === 'custom'
    ? { temperature: params.whiteBalance.temperature, tint: params.whiteBalance.tint }
    : {
        temperature: clamp(asShot.temperature, 2000, 50_000),
        tint: clamp(asShot.tint, -150, 150),
      };

export const defaultParams = (): Params => ({
  version: 1,
  exposure: 0,
  whiteBalance: { mode: 'asShot' },
});
