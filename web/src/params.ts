/** Same format as `Params` in crates/engine/src/params.rs, which checks it. */
export interface Params {
  version: 1;
  /** Stops. */
  exposure: number;
  whiteBalance: { mode: 'asShot' } | { mode: 'custom'; temperature: number; tint: number };
}

/** Color of the light in a photo. */
export interface Light {
  temperature: number;
  tint: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** The light of a photo, as far as the engine accepts it as a parameter. */
export const usableLight = ({ temperature, tint }: Light): Light => ({
  temperature: clamp(temperature, 2000, 50_000),
  tint: clamp(tint, -150, 150),
});

/**
 * Where the white balance sliders start. The light of a shot, such as a
 * candle, can be outside of what the engine accepts as a parameter.
 */
export const customLight = (params: Params, asShot: Light): Light =>
  params.whiteBalance.mode === 'custom'
    ? { temperature: params.whiteBalance.temperature, tint: params.whiteBalance.tint }
    : usableLight(asShot);

export const defaultParams = (): Params => ({
  version: 1,
  exposure: 0,
  whiteBalance: { mode: 'asShot' },
});

/** Both must come from `defaultParams`, so that the fields have one order. */
export const sameParams = (a: Params, b: Params): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
