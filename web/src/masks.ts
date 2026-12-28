import { type Adjustment, signed } from './adjustments.ts';
import { clamp } from './clamp.ts';
import { rotate } from './crop.ts';
import {
  completeAmounts,
  type LinearShape,
  type Mask,
  type MaskAmount,
  type MaskShape,
  MOST_MASKS,
  type Params,
  type Place,
  type RadialShape,
} from './params.ts';
import type { Point, Size } from './view.ts';

export const KINDS = { linear: '線性', radial: '圓形' } satisfies Record<MaskShape['kind'], string>;

const kindOf = ({ shapes }: Pick<Mask, 'shapes'>): MaskShape['kind'] => shapes[0]?.kind ?? 'linear';

/** What steps and the list call a mask. The first shape names it. */
export const maskName = (mask: Pick<Mask, 'number' | 'shapes'>): string =>
  `${KINDS[kindOf(mask)]} ${mask.number}`;

export const findMask = ({ masks }: Params, id: string | null): Mask | undefined =>
  masks.find((mask) => mask.id === id);

export const isFull = ({ masks }: Params): boolean => masks.length >= MOST_MASKS;

export const newLinear = (from: Place, to: Place): LinearShape => ({
  op: 'add',
  invert: false,
  kind: 'linear',
  from,
  to,
});

export const newRadial = (
  shape: Pick<RadialShape, 'center' | 'radius' | 'angle'>,
): RadialShape => ({
  op: 'add',
  invert: false,
  kind: 'radial',
  ...shape,
  softness: 50,
});

/** A mask that changes nothing yet. Names of masks that are gone can come back only at the end. */
export function addMask(params: Params, id: string, shape: MaskShape): Params {
  const same = params.masks.filter((mask) => kindOf(mask) === shape.kind);
  const number = Math.max(0, ...same.map((mask) => mask.number)) + 1;
  const mask: Mask = { id, number, enabled: true, shapes: [shape], amounts: completeAmounts() };
  return { ...params, masks: [...params.masks, mask] };
}

export const removeMask = (params: Params, id: string): Params => ({
  ...params,
  masks: params.masks.filter((mask) => mask.id !== id),
});

export const changeMask = (params: Params, id: string, change: Partial<Mask>): Params => ({
  ...params,
  masks: params.masks.map((mask) => (mask.id === id ? { ...mask, ...change } : mask)),
});

/** Labels like those of the whole photo. */
const GROUPS = {
  light: {
    exposure: '曝光',
    contrast: '對比',
    highlights: '亮部',
    shadows: '陰影',
    whites: '白色',
    blacks: '黑色',
  },
  color: { temperature: '色溫', tint: '色調', saturation: '飽和度' },
  effects: { texture: '紋理', clarity: '清晰度', dehaze: '去朦朧' },
} satisfies Record<string, { [amount in MaskAmount]?: string }>;

const GRADIENTS: { [amount in MaskAmount]?: string } = {
  temperature: 'var(--gradient-temperature)',
  tint: 'var(--gradient-tint)',
};

const EXPOSURE = { min: -5, max: 5, step: 0.05, format: signed(2) };
const AMOUNT = { min: -100, max: 100, step: 1, format: signed(0) };

/** The sliders of one mask. When it is gone, they show 0 and change nothing. */
export function maskAdjustments(
  id: string,
  name: string,
  group: keyof typeof GROUPS,
): Adjustment[] {
  const labels = Object.entries(GROUPS[group]) as [MaskAmount, string][];
  return labels.map(([amount, label]) => ({
    ...(amount === 'exposure' ? EXPOSURE : AMOUNT),
    id: amount,
    label,
    name: `${name} ${label}`,
    gradient: GRADIENTS[amount],
    initial: () => 0,
    get: (params) => findMask(params, id)?.amounts[amount] ?? 0,
    set: (params, value) => {
      const before = findMask(params, id);
      if (!before) return params;
      return changeMask(params, id, { amounts: { ...before.amounts, [amount]: value } });
    },
  }));
}

/** The slider for how far an ellipse fades. On a phone, nothing else names it. */
export function softnessAdjustment(id: string, name: string): Adjustment {
  const find = (params: Params) => {
    const shape = findMask(params, id)?.shapes[0];
    return shape?.kind === 'radial' ? shape : null;
  };
  return {
    id: 'softness',
    label: '柔邊',
    name: `${name} 柔邊`,
    min: 0,
    max: 100,
    step: 1,
    initial: () => 50,
    get: (params) => find(params)?.softness ?? 50,
    set: (params, softness) => {
      const shape = find(params);
      return shape ? changeMask(params, id, { shapes: [{ ...shape, softness }] }) : params;
    },
    format: (value) => value.toFixed(0),
  };
}

/**
 * How much a mask applies at a place, from 0 to 1. For its small picture: the
 * engine has its own, in crates/engine/src/develop.wgsl.
 */
export function coverage({ shapes: [shape] }: Mask, photo: Size, place: Place): number {
  if (!shape) return 0;
  const gone = shape.kind === 'linear' ? along(shape, photo, place) : outside(shape, photo, place);
  const t = clamp(gone, 0, 1);
  const share = 1 - t * t * (3 - 2 * t);
  return shape.invert ? 1 - share : share;
}

/** 0 at the start of a gradient and 1 at its end. */
function along({ from, to }: LinearShape, photo: Size, [x, y]: Place): number {
  const line = [(to[0] - from[0]) * photo.width, (to[1] - from[1]) * photo.height] as const;
  const at = [(x - from[0]) * photo.width, (y - from[1]) * photo.height] as const;
  return (at[0] * line[0] + at[1] * line[1]) / (line[0] ** 2 + line[1] ** 2);
}

/** 0 where an ellipse starts to fade and 1 at its edge. */
function outside(shape: RadialShape, photo: Size, place: Place): number {
  const { x, y } = inEllipse(shape, photo, place);
  const soft = Math.max(shape.softness / 100, 0.002);
  return (Math.hypot(x, y) - 1 + soft) / soft;
}

/** A place as seen from the center of an ellipse, along its axes. Its edge is 1 away. */
export function inEllipse(
  { center, radius, angle }: RadialShape,
  { width, height }: Size,
  [x, y]: Place,
): Point {
  const long = Math.max(width, height);
  const away = { x: ((x - center[0]) * width) / long, y: ((y - center[1]) * height) / long };
  const turned = rotate(away, -angle);
  return { x: turned.x / radius[0], y: turned.y / radius[1] };
}
