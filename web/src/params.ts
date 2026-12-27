/** Same format as `Params` in crates/engine/src/params.rs, which checks it. */
export interface Params {
  version: 1;
  /** Stops. */
  exposure: number;
  whiteBalance: { mode: 'asShot' } | { mode: 'custom'; temperature: number; tint: number };
  // From -100 to 100. The engine takes a missing one as 0.
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  vibrance: number;
  saturation: number;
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
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  vibrance: 0,
  saturation: 0,
});

/** Adds what may be missing in parameters from outside, such as diagnostics. */
export const completeParams = (params: Partial<Params>): Params => ({
  ...defaultParams(),
  ...params,
});

/** Both must start from `defaultParams`, so that the fields have one order. */
export const sameParams = (a: Params, b: Params): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
