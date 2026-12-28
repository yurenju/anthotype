import { clamp } from './clamp.ts';
/** From 0 to 1, like the display shows it. */
export type CurvePoint = readonly [input: number, output: number];
/** `all` applies to every channel first, and then each channel has its own. */
export type Channel = 'all' | 'red' | 'green' | 'blue';
export type Curves = Record<Channel, readonly CurvePoint[]>;

/**
 * A rectangle on the photo after its quarter turns. Everything is a share of the
 * width or height of that photo, and `x` and `y` are the center.
 */
export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Named after the horizontal version. `Crop.landscape` says which one it is. */
export type Ratio = 'original' | 'free' | '1:1' | '5:4' | '4:3' | '3:2' | '16:9';

/** The photo is flipped first, then turned, and then the frame is cut out. */
export interface Crop {
  /** Left and right change places. */
  flip: boolean;
  /** Quarter turns clockwise. */
  turns: number;
  /** Degrees that the photo is turned clockwise, from -45 to 45. */
  angle: number;
  ratio: Ratio;
  /** Whether the long side of the ratio is horizontal. */
  landscape: boolean;
  /** What is left of the photo. */
  frame: Frame;
  /**
   * The last frame that the user chose. An angle may need a smaller one, which
   * starts from here every time, so that turning back also brings the size back.
   */
  chosen: Frame;
}

/** In the order of the hues. Magenta is followed by red again. */
export const MIX_COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'aqua',
  'blue',
  'purple',
  'magenta',
] as const;
export type MixColor = (typeof MIX_COLORS)[number];

/** From -100 to 100. The engine takes a missing one as 0. */
export interface ColorEdit {
  hue: number;
  saturation: number;
  luminance: number;
}
export type ColorMix = Record<MixColor, ColorEdit>;

/** What a mask can change: stops of exposure, and the others from -100 to 100. */
export const MASK_AMOUNTS = [
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'temperature',
  'tint',
  'saturation',
  'texture',
  'clarity',
  'dehaze',
] as const;
export type MaskAmount = (typeof MASK_AMOUNTS)[number];
export type MaskAmounts = Record<MaskAmount, number>;

/**
 * A share of the width and height of the upright photo before its crop. It can
 * be outside of the photo.
 */
export type Place = readonly [x: number, y: number];

interface AnyShape {
  /** What it does to the shapes before it. The first one is always added. */
  op: 'add' | 'subtract';
  /** Applies where it would not, and the other way round. */
  invert: boolean;
}

/** Applies fully before `from`, not at all behind `to`, and fades in between. */
export interface LinearShape extends AnyShape {
  kind: 'linear';
  from: Place;
  to: Place;
}

/** Applies inside of an ellipse. */
export interface RadialShape extends AnyShape {
  kind: 'radial';
  center: Place;
  /** Shares of the long side of the photo. */
  radius: readonly [x: number, y: number];
  /** Degrees clockwise. */
  angle: number;
  /** How far it fades from its edge towards the center, from 0 to 100. */
  softness: number;
}

export type MaskShape = LinearShape | RadialShape;

/** Edits of a part of the photo. */
export interface Mask {
  id: string;
  /** Part of the name. */
  number: number;
  enabled: boolean;
  /** At least one. */
  shapes: readonly MaskShape[];
  /** On top of the edits of the whole photo. */
  amounts: MaskAmounts;
}

/** The engine has room for as many. Fewer would break photos that were stored. */
export const MOST_MASKS = 16;
/** In all masks together. */
export const MOST_SHAPES = 32;

/** Same format as `Params` in crates/engine/src/params.rs, which checks it. */
export interface Params {
  version: 1;
  /** Stops. */
  exposure: number;
  /**
   * `custom` is in kelvin and only for RAW. `relative` is from -100 to 100 and only
   * for images. The engine refuses the other one.
   */
  whiteBalance:
    | { mode: 'asShot' }
    | { mode: 'custom' | 'relative'; temperature: number; tint: number };
  // From -100 to 100. The engine takes a missing one as 0.
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  texture: number;
  clarity: number;
  dehaze: number;
  // From 0 to 100, because there is nothing to take away.
  sharpen: number;
  denoise: number;
  vibrance: number;
  saturation: number;
  /** Edits of single colors. */
  colorMix: ColorMix;
  /** Points from left to right. A curve is flat outside of them. */
  curve: Curves;
  /** Edits of parts of the photo. */
  masks: readonly Mask[];
  /** Null shows the whole photo. */
  crop: Crop | null;
}

/** An image is a file whose colors are settled, such as a JPEG. */
export type PhotoKind = 'raw' | 'image';

/** Color of the light in a photo. */
export interface Light {
  temperature: number;
  tint: number;
}

/** The light of a photo, as far as the engine accepts it as a parameter. */
export const usableLight = ({ temperature, tint }: Light): Light => ({
  temperature: clamp(temperature, 2000, 50_000),
  tint: clamp(tint, -150, 150),
});

/** Where the white balance of a photo starts. Images have no light, so it is 0. */
export interface AsShot extends Light {
  kind: PhotoKind;
}

/**
 * Where the white balance sliders start. The light of a shot, such as a
 * candle, can be outside of what the engine accepts as a parameter.
 */
export function customLight({ whiteBalance }: Params, asShot: AsShot): Light {
  if (whiteBalance.mode !== 'asShot') {
    return { temperature: whiteBalance.temperature, tint: whiteBalance.tint };
  }
  const { kind, temperature, tint } = asShot;
  return kind === 'raw' ? usableLight(asShot) : { temperature, tint };
}

/** With every field, always in the same order. */
export const completeMix = (mix: { [color in MixColor]?: Partial<ColorEdit> } = {}): ColorMix => {
  const entries = MIX_COLORS.map((color) => {
    const { hue = 0, saturation = 0, luminance = 0 } = mix[color] ?? {};
    return [color, { hue, saturation, luminance }];
  });
  return Object.fromEntries(entries) as ColorMix;
};

type PartialShape = Partial<LinearShape> | (Partial<RadialShape> & { kind: 'radial' });
type PartialMask = Partial<Omit<Mask, 'shapes' | 'amounts'>> & {
  shapes?: readonly PartialShape[];
  amounts?: Partial<MaskAmounts>;
};

export const completeAmounts = (amounts: Partial<MaskAmounts> = {}): MaskAmounts =>
  Object.fromEntries(MASK_AMOUNTS.map((id) => [id, amounts[id] ?? 0])) as MaskAmounts;

const completeShape = (shape: PartialShape): MaskShape => {
  const { op = 'add', invert = false } = shape;
  if (shape.kind === 'radial') {
    const { center = [0.5, 0.5], radius = [0.25, 0.25], angle = 0, softness = 50 } = shape;
    return { op, invert, kind: 'radial', center, radius, angle, softness };
  }
  const { from = [0.5, 0], to = [0.5, 1] } = shape;
  // The engine refuses a kind that it does not know, and says which.
  return { op, invert, kind: shape.kind ?? 'linear', from, to };
};

/** With every field, always in the same order. */
const completeMask = (mask: PartialMask): Mask => ({
  id: mask.id ?? '',
  number: mask.number ?? 1,
  enabled: mask.enabled ?? true,
  shapes: (mask.shapes ?? []).map(completeShape),
  amounts: completeAmounts(mask.amounts),
});

const STRAIGHT: readonly CurvePoint[] = [
  [0, 0],
  [1, 1],
];

/** Those of a RAW that was just opened. Cameras leave it a little soft. */
export const defaultParams = (): Params => ({
  version: 1,
  exposure: 0,
  whiteBalance: { mode: 'asShot' },
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  sharpen: 40,
  denoise: 0,
  vibrance: 0,
  saturation: 0,
  colorMix: completeMix(),
  curve: { all: STRAIGHT, red: STRAIGHT, green: STRAIGHT, blue: STRAIGHT },
  masks: [],
  crop: null,
});

/** Those of a photo that was just opened. An image looks like its file. */
export const initialParams = (kind: PhotoKind): Params =>
  kind === 'raw' ? defaultParams() : { ...defaultParams(), sharpen: 0 };

const WHOLE: Frame = { x: 0.5, y: 0.5, width: 1, height: 1 };
/** What the engine takes for missing fields of a crop. */
export const DEFAULT_CROP: Crop = {
  flip: false,
  turns: 0,
  angle: 0,
  ratio: 'original',
  landscape: true,
  frame: WHOLE,
  chosen: WHOLE,
};

type PartialParams = Partial<Omit<Params, 'colorMix' | 'curve' | 'masks' | 'crop'>> & {
  colorMix?: Parameters<typeof completeMix>[0];
  curve?: Partial<Curves>;
  masks?: readonly PartialMask[];
  crop?: Partial<Crop> | null;
};

/**
 * Adds what may be missing in parameters from outside, such as diagnostics or
 * those that an older version has stored. A missing field has no effect.
 *
 * Also brings the fields into one order, which `sameParams` depends on. A new
 * field with fields of its own has to be completed here too, down to each of
 * its values.
 */
export const completeParams = (params: PartialParams): Params => {
  const defaults = defaultParams();
  const { whiteBalance = defaults.whiteBalance, crop } = params;
  return {
    ...defaults,
    // The engine takes a missing one as 0.
    sharpen: 0,
    ...params,
    whiteBalance:
      whiteBalance.mode === 'asShot'
        ? { mode: 'asShot' }
        : {
            mode: whiteBalance.mode,
            temperature: whiteBalance.temperature,
            tint: whiteBalance.tint,
          },
    colorMix: completeMix(params.colorMix),
    curve: { ...defaults.curve, ...params.curve },
    masks: (params.masks ?? []).map(completeMask),
    crop: crop
      ? {
          ...DEFAULT_CROP,
          ...crop,
          frame: { ...WHOLE, ...crop.frame },
          chosen: { ...WHOLE, ...crop.chosen },
        }
      : null,
  };
};

/** Every field that this version knows. One that can be null has an example here. */
const example = () => ({
  ...defaultParams(),
  whiteBalance: { mode: 'custom', temperature: 0, tint: 0 },
  crop: DEFAULT_CROP,
});
// As objects, so that the compiler misses a new one.
const MODES: Record<Params['whiteBalance']['mode'], true> = {
  asShot: true,
  custom: true,
  relative: true,
};
const RATIOS: Record<Crop['ratio'], true> = {
  ...{ original: true, free: true },
  ...{ '1:1': true, '5:4': true, '4:3': true, '3:2': true, '16:9': true },
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether `value` has no field that is missing in `known`, at any depth. */
export function hasOnly(known: object, value: object): boolean {
  return Object.entries(value).every(([name, field]) => {
    if (!Object.hasOwn(known, name)) return false;
    const inside = (known as Record<string, unknown>)[name];
    if (!isObject(field)) return !isObject(inside) || field === null;
    return isObject(inside) && hasOnly(inside, field);
  });
}

const EXAMPLE_MASK = completeMask({});
const EXAMPLE_SHAPES: { [kind in MaskShape['kind']]: object } = {
  linear: completeShape({ kind: 'linear' }),
  radial: completeShape({ kind: 'radial' }),
};

function knowsMask(mask: unknown): boolean {
  if (!isObject(mask) || !hasOnly(EXAMPLE_MASK, mask)) return false;
  const { shapes = [] } = mask as PartialMask;
  return (
    shapes.length > 0 &&
    shapes.every(
      (shape, i) =>
        isObject(shape) &&
        Object.hasOwn(EXAMPLE_SHAPES, String(shape.kind)) &&
        hasOnly(EXAMPLE_SHAPES[shape.kind as MaskShape['kind']], shape) &&
        ((shape.op ?? 'add') === 'add' || (i > 0 && shape.op === 'subtract')),
    )
  );
}

/**
 * Whether this version understands everything in stored parameters. A newer one
 * may have written more, which must neither be ignored nor dropped.
 */
export function knowsParams(params: unknown): params is PartialParams {
  if (!isObject(params) || params.version !== 1 || !hasOnly(example(), params)) return false;
  const { whiteBalance, masks = [], crop } = params as PartialParams;
  return (
    (whiteBalance === undefined || Object.hasOwn(MODES, whiteBalance.mode)) &&
    masks.length <= MOST_MASKS &&
    masks.every(knowsMask) &&
    masks.reduce((sum, { shapes = [] }) => sum + shapes.length, 0) <= MOST_SHAPES &&
    (crop?.ratio === undefined || Object.hasOwn(RATIOS, crop.ratio))
  );
}

/** Both must start from `defaultParams` or `initialParams`, so that the fields have one order. */
export const sameParams = (a: Params, b: Params): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
