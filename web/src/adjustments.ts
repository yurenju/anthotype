import { customLight, defaultParams, type Light, type Params } from './params.ts';

/** One slider. */
export interface Adjustment {
  id: string;
  label: string;
  /** What it belongs to, when the label alone does not say it, such as a color. */
  of?: string;
  /** What steps call it, if not by its label. */
  name?: string;
  min: number;
  max: number;
  step: number;
  /** Background of the track in CSS, for sliders that stand for colors. */
  gradient?: string;
  /** `asShot` is the light of the photo. */
  initial: (asShot: Light) => number;
  get: (params: Params, asShot: Light) => number;
  set: (params: Params, value: number, asShot: Light) => Params;
  format: (value: number) => string;
}

export const signed = (digits: number) => (value: number) => {
  const text = value.toFixed(digits);
  // Rounding must not show "-0" or "+0.00".
  if (Number(text) === 0) return (0).toFixed(digits);
  return value > 0 ? `+${text}` : text;
};

/** A slider of the white balance. The other one keeps its exact value. */
const light = (id: keyof Light): Pick<Adjustment, 'id' | 'initial' | 'get' | 'set'> => ({
  id,
  initial: (asShot) => asShot[id],
  get: (params, asShot) =>
    params.whiteBalance.mode === 'custom' ? params.whiteBalance[id] : asShot[id],
  set: (params, value, asShot) => {
    const next = { ...customLight(params, asShot), [id]: value };
    const isAsShot = next.temperature === asShot.temperature && next.tint === asShot.tint;
    return { ...params, whiteBalance: isAsShot ? { mode: 'asShot' } : { mode: 'custom', ...next } };
  },
});

type Amount =
  | 'contrast'
  | 'highlights'
  | 'shadows'
  | 'whites'
  | 'blacks'
  | 'texture'
  | 'clarity'
  | 'dehaze'
  | 'vibrance'
  | 'saturation';

type Strength = 'sharpen' | 'denoise';

const amount = (id: Amount, label: string): Adjustment => ({
  id,
  label,
  min: -100,
  max: 100,
  step: 1,
  initial: () => 0,
  get: (params) => params[id],
  set: (params, value) => ({ ...params, [id]: value }),
  format: signed(0),
});

export const LIGHT: Adjustment[] = [
  {
    id: 'exposure',
    label: '曝光',
    min: -5,
    max: 5,
    step: 0.05,
    initial: () => 0,
    get: (params) => params.exposure,
    set: (params, exposure) => ({ ...params, exposure }),
    format: signed(2),
  },
  amount('contrast', '對比'),
  amount('highlights', '亮部'),
  amount('shadows', '陰影'),
  amount('whites', '白色'),
  amount('blacks', '黑色'),
];

export const COLOR: Adjustment[] = [
  {
    ...light('temperature'),
    label: '色溫',
    min: 2000,
    max: 12_000,
    step: 50,
    gradient: 'var(--gradient-temperature)',
    format: (value) => `${Math.round(value)} K`,
  },
  {
    ...light('tint'),
    label: '色調',
    min: -150,
    max: 150,
    step: 1,
    gradient: 'var(--gradient-tint)',
    format: signed(0),
  },
  amount('vibrance', '鮮豔度'),
  amount('saturation', '飽和度'),
];

/** An amount that cannot be negative, so it needs no sign. */
const strength = (id: Strength, label: string): Adjustment => ({
  id,
  label,
  min: 0,
  max: 100,
  step: 1,
  initial: () => defaultParams()[id],
  get: (params) => params[id],
  set: (params, value) => ({ ...params, [id]: value }),
  format: (value) => value.toFixed(0),
});

/** From the smallest details to the largest. */
export const EFFECTS: Adjustment[] = [
  amount('texture', '紋理'),
  amount('clarity', '清晰度'),
  amount('dehaze', '去朦朧'),
];

export const DETAIL: Adjustment[] = [strength('sharpen', '銳利化'), strength('denoise', '降噪')];

/** The closest value that the slider can have. */
export function snap({ min, max, step }: Adjustment, value: number): number {
  const steps = Math.round(value / step) * step;
  // Removes what floating point adds, such as 0.15000000000000002.
  return Math.min(Math.max(Number(steps.toFixed(4)), min), max);
}
