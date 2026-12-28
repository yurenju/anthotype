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
  MOST_SHAPES,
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

export const OPS = { add: '增加', subtract: '減去' } satisfies Record<MaskShape['op'], string>;

/** What the list calls a shape after the first one. */
export const partName = ({ op, kind }: Pick<MaskShape, 'op' | 'kind'>): string =>
  `${OPS[op]}${KINDS[kind]}`;

/** What steps call a shape: the name of its mask, and for a later one also its own. */
export function shapeName(mask: Mask, part: number): string {
  const shape = part > 0 ? mask.shapes[part] : undefined;
  return shape ? `${maskName(mask)} ${OPS[shape.op]}的${KINDS[shape.kind]}` : maskName(mask);
}

/** Whether there can be as many more, or what there are too many of. */
export function roomFor(
  { masks }: Params,
  more: { masks: number; shapes: number },
): 'yes' | 'masks' | 'shapes' {
  if (masks.length + more.masks > MOST_MASKS) return 'masks';
  const shapes = masks.reduce((sum, mask) => sum + mask.shapes.length, more.shapes);
  return shapes > MOST_SHAPES ? 'shapes' : 'yes';
}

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

/** Names of masks that are gone can come back only at the end. */
function withMask(params: Params, mask: Omit<Mask, 'number'>): Params {
  const same = params.masks.filter((other) => kindOf(other) === kindOf(mask));
  const number = Math.max(0, ...same.map((other) => other.number)) + 1;
  const { id, ...rest } = mask;
  return { ...params, masks: [...params.masks, { id, number, ...rest }] };
}

/** A mask that changes nothing yet. */
export const addMask = (params: Params, id: string, shape: MaskShape): Params =>
  withMask(params, { id, enabled: true, shapes: [shape], amounts: completeAmounts() });

/** The same again with other shapes, such as the same ones at another place. */
export const copyMask = (
  params: Params,
  id: string,
  { enabled, amounts }: Mask,
  shapes: readonly MaskShape[],
): Params => withMask(params, { id, enabled, shapes, amounts });

export const removeMask = (params: Params, id: string): Params => ({
  ...params,
  masks: params.masks.filter((mask) => mask.id !== id),
});

export const changeMask = (params: Params, id: string, change: Partial<Mask>): Params => ({
  ...params,
  masks: params.masks.map((mask) => (mask.id === id ? { ...mask, ...change } : mask)),
});

/** `next` is what the shape becomes. Without one, it is gone. */
export const changeShape = (params: Params, id: string, part: number, next?: MaskShape): Params => {
  const shapes = findMask(params, id)?.shapes ?? [];
  return changeMask(params, id, { shapes: shapes.toSpliced(part, 1, ...(next ? [next] : [])) });
};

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
export function softnessAdjustment(id: string, name: string, part: number): Adjustment {
  const find = (params: Params) => {
    const shape = findMask(params, id)?.shapes[part];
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
      return shape ? changeShape(params, id, part, { ...shape, softness }) : params;
    },
    format: (value) => value.toFixed(0),
  };
}

/**
 * How much a mask applies at a place, from 0 to 1. For its small picture: the
 * engine has its own, in crates/engine/src/develop.wgsl.
 */
export const coverage = ({ shapes }: Mask, photo: Size, place: Place): number =>
  shapes.reduce((before, shape) => {
    const other = 1 - shareOf(shape, photo, place);
    return shape.op === 'add' ? 1 - (1 - before) * other : before * other;
  }, 0);

function shareOf(shape: MaskShape, photo: Size, place: Place): number {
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
