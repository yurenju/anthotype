import { type Adjustment, signed } from './adjustments.ts';
import { clamp } from './clamp.ts';
import {
  completeAmounts,
  type Mask,
  type MaskAmount,
  type MaskShape,
  MOST_MASKS,
  type Params,
  type Place,
} from './params.ts';
import type { Size } from './view.ts';

/** What steps and the list call a mask. The first shape names it. */
export const maskName = ({ number }: Pick<Mask, 'number'>): string => `線性 ${number}`;

export const findMask = ({ masks }: Params, id: string | null): Mask | undefined =>
  masks.find((mask) => mask.id === id);

export const isFull = ({ masks }: Params): boolean => masks.length >= MOST_MASKS;

export const newLinear = (from: Place, to: Place): MaskShape => ({
  op: 'add',
  invert: false,
  kind: 'linear',
  from,
  to,
});

/** A mask that changes nothing yet. Names of masks that are gone can come back only at the end. */
export function addMask(params: Params, id: string, shape: MaskShape): Params {
  const number = Math.max(0, ...params.masks.map((mask) => mask.number)) + 1;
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
  mask: Pick<Mask, 'id' | 'number'>,
  group: keyof typeof GROUPS,
): Adjustment[] {
  const labels = Object.entries(GROUPS[group]) as [MaskAmount, string][];
  return labels.map(([amount, label]) => ({
    ...(amount === 'exposure' ? EXPOSURE : AMOUNT),
    id: amount,
    label,
    name: `${maskName(mask)} ${label}`,
    gradient: GRADIENTS[amount],
    initial: () => 0,
    get: (params) => findMask(params, mask.id)?.amounts[amount] ?? 0,
    set: (params, value) => {
      const before = findMask(params, mask.id);
      if (!before) return params;
      return changeMask(params, mask.id, { amounts: { ...before.amounts, [amount]: value } });
    },
  }));
}

/**
 * How much a mask applies at a place, from 0 to 1. For its small picture: the
 * engine has its own, in crates/engine/src/develop.wgsl.
 */
export function coverage({ shapes: [shape] }: Mask, photo: Size, [x, y]: Place): number {
  if (!shape) return 0;
  const { from, to } = shape;
  const line = [(to[0] - from[0]) * photo.width, (to[1] - from[1]) * photo.height] as const;
  const at = [(x - from[0]) * photo.width, (y - from[1]) * photo.height] as const;
  const along = (at[0] * line[0] + at[1] * line[1]) / (line[0] ** 2 + line[1] ** 2);
  const t = clamp(along, 0, 1);
  return 1 - t * t * (3 - 2 * t);
}
