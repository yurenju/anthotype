import { type Adjustment, signed } from './adjustments.ts';
import { type ColorEdit, type ColorMix, MIX_COLORS, type MixColor } from './params.ts';

export const COLOR_NAMES: Record<MixColor, string> = {
  red: '紅',
  orange: '橙',
  yellow: '黃',
  green: '綠',
  aqua: '水藍',
  blue: '藍',
  purple: '紫',
  magenta: '洋紅',
};

export type MixAmount = keyof ColorEdit;
export const MIX_AMOUNTS: { id: MixAmount; label: string }[] = [
  { id: 'hue', label: '色相' },
  { id: 'saturation', label: '飽和度' },
  { id: 'luminance', label: '明度' },
];

export const isChanged = ({ hue, saturation, luminance }: ColorEdit): boolean =>
  hue !== 0 || saturation !== 0 || luminance !== 0;

export const changedColors = (mix: ColorMix): MixColor[] =>
  MIX_COLORS.filter((color) => isChanged(mix[color]));

/** What the ends of a slider turn the color into. */
function gradient(color: MixColor, amount: MixAmount): string {
  const at = MIX_COLORS.indexOf(color);
  const next = MIX_COLORS[(at + 1) % MIX_COLORS.length];
  const [from, to] = {
    hue: [`var(--mix-${MIX_COLORS.at(at - 1)})`, `var(--mix-${next})`],
    saturation: ['var(--mix-gray)', null],
    luminance: ['var(--mix-dark)', 'var(--mix-bright)'],
  }[amount];
  const stops = [from, `var(--mix-${color})`, to].filter((stop) => stop !== null);
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

const makeAdjustment = (color: MixColor, id: MixAmount, label: string): Adjustment => ({
  id: `${color}-${id}`,
  label,
  of: COLOR_NAMES[color],
  name: `混色 ${COLOR_NAMES[color]} ${label}`,
  min: -100,
  max: 100,
  step: 1,
  gradient: gradient(color, id),
  initial: () => 0,
  get: ({ colorMix }) => colorMix[color][id],
  set: (params, value) => {
    const { colorMix } = params;
    const edit = { ...colorMix[color], [id]: value };
    return { ...params, colorMix: { ...colorMix, [color]: edit } };
  },
  format: signed(0),
});

const ADJUSTMENTS = new Map(
  MIX_COLORS.flatMap((color) =>
    MIX_AMOUNTS.map(({ id, label }) => {
      const adjustment = makeAdjustment(color, id, label);
      return [adjustment.id, adjustment] as const;
    }),
  ),
);

/** The slider for one amount of a color. Always the same object. */
export const mixAdjustment = (color: MixColor, amount: MixAmount): Adjustment =>
  ADJUSTMENTS.get(`${color}-${amount}`) as Adjustment;

/** Below this, a place is gray, or so close that an edit does not show. */
const LEAST_COLOR = 0.1;
/** What a color needs, compared to the one that a place has most of. */
const LEAST_SHARE = 0.25;
const MOST_COLORS = 3;

/**
 * The colors to change together at a place with these amounts, from the most to
 * the least. The first has a share of 1. Empty where it is gray.
 */
export function pulledColors(
  amounts: Record<MixColor, number>,
): { color: MixColor; share: number }[] {
  const sorted = MIX_COLORS.map((color) => ({ color, amount: amounts[color] }));
  sorted.sort((a, b) => b.amount - a.amount);
  const most = sorted[0]?.amount ?? 0;
  if (sorted.reduce((sum, { amount }) => sum + amount, 0) < LEAST_COLOR) return [];
  return sorted
    .map(({ color, amount }) => ({ color, share: amount / most }))
    .filter(({ share }) => share >= LEAST_SHARE)
    .slice(0, MOST_COLORS);
}
