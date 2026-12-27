import { customLight, type Light, type Params } from './params.ts';

/** One slider. */
export interface Adjustment {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Colors of the track, for sliders that stand for colors. */
  gradient?: 'temperature' | 'tint';
  /** `asShot` is the light of the photo. */
  initial: (asShot: Light) => number;
  get: (params: Params, asShot: Light) => number;
  set: (params: Params, value: number, asShot: Light) => Params;
  format: (value: number) => string;
}

const signed = (digits: number) => (value: number) => {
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
];

export const COLOR: Adjustment[] = [
  {
    ...light('temperature'),
    label: '色溫',
    min: 2000,
    max: 12_000,
    step: 50,
    gradient: 'temperature',
    format: (value) => `${Math.round(value)} K`,
  },
  {
    ...light('tint'),
    label: '色調',
    min: -150,
    max: 150,
    step: 1,
    gradient: 'tint',
    format: signed(0),
  },
];

/** The closest value that the slider can have. */
export function snap({ min, max, step }: Adjustment, value: number): number {
  const steps = Math.round(value / step) * step;
  // Removes what floating point adds, such as 0.15000000000000002.
  return Math.min(Math.max(Number(steps.toFixed(4)), min), max);
}
