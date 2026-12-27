import { type Adjustment, signed, snap } from './adjustments.ts';
import { canEdit, editor, showToast } from './app.ts';
import { MAX_ANGLE, originalSize, sameCrop, setAngle, tilt, wholeCrop } from './crop.ts';
import type { State } from './editor.ts';
import { currentParams } from './history.ts';
import type { Crop, Params } from './params.ts';
import { Store, useStore } from './store.ts';
import type { Point, Size } from './view.ts';

/** The crop of the photo and its size before the crop. Without a photo, any. */
export function cropOf({ photo, params }: Pick<State, 'photo' | 'params'>): {
  crop: Crop;
  photo: Size;
} {
  const size = photo ? originalSize(photo) : { width: 4, height: 3 };
  return { crop: params.crop ?? wholeCrop(size), photo: size };
}

/** Whether the photo is shown with a frame on it. The chart has no crop. */
export const isCropping = ({ cropping, photo }: State): boolean => cropping && photo !== null;

function withCrop(params: Params, crop: Crop): Params {
  const { history, photo } = editor.state;
  const last = currentParams(history).crop;
  // Rounding must not make a step out of a drag that ends where it began.
  if (last && sameCrop(crop, last)) return { ...params, crop: last };
  const isWhole = sameCrop(crop, wholeCrop(cropOf({ photo, params }).photo));
  return { ...params, crop: isWhole ? null : crop };
}

export const writeCrop = (crop: Crop): void =>
  editor.setParams(withCrop(editor.state.params, crop));

const signedTenths = signed(1);

/** How far the photo is turned clockwise, to make it level. */
export const ANGLE: Adjustment = {
  id: 'angle',
  label: '角度',
  min: -MAX_ANGLE,
  max: MAX_ANGLE,
  step: 0.1,
  initial: () => 0,
  get: (params) => params.crop?.angle ?? 0,
  set: (params, angle) => {
    const { crop, photo } = cropOf({ photo: editor.state.photo, params });
    return withCrop(params, setAngle(crop, photo, angle));
  },
  format: (angle) => `${signedTenths(angle)}°`,
};

/** What the page of the crop and the photo share. */
const tool = new Store<{
  /** Whether the angle is being dragged, which shows more lines to compare with. */
  turning: boolean;
  /** Whether a drag on the photo draws a line to make level. */
  leveling: boolean;
}>({ turning: false, leveling: false });

export const isLeveling = (): boolean => tool.get().leveling;
export const useCropTool = <S>(select: (state: ReturnType<typeof tool.get>) => S): S =>
  useStore(tool, select);
export const onLevelingChange = (listener: () => void): (() => void) => {
  let { leveling } = tool.get();
  return tool.subscribe(() => {
    if (tool.get().leveling === leveling) return;
    ({ leveling } = tool.get());
    listener();
  });
};

export const setTurning = (turning: boolean): void => tool.set({ turning });

export function setLeveling(leveling: boolean): void {
  if (leveling === isLeveling()) return;
  tool.set({ leveling });
  showToast(leveling ? '沿著地平線或牆邊畫一條線' : null, 2600);
}

/** A line shorter than this, in CSS pixels, was not meant. */
const SHORTEST_LINE = 30;

/** Turns the photo so that a line on the screen is level or upright. */
export function levelAlong(from: Point, to: Point): void {
  if (Math.hypot(to.x - from.x, to.y - from.y) < SHORTEST_LINE) return;
  setLeveling(false);
  changeCrop(
    (crop, photo) => setAngle(crop, photo, snap(ANGLE, crop.angle - tilt(from, to))),
    (crop) => `拉平 ${ANGLE.format(crop.angle)}`,
  );
}

/** One finished change, such as from a button. */
export function changeCrop(
  change: (crop: Crop, photo: Size) => Crop,
  name: (crop: Crop) => string,
) {
  if (!canEdit()) return;
  finishWheel();
  const { crop, photo } = cropOf(editor.state);
  const next = change(crop, photo);
  writeCrop(next);
  editor.commit(name(next));
}

export const resetCrop = () =>
  changeCrop(
    (_, photo) => wholeCrop(photo),
    () => '還原裁切',
  );

/** Without another turn of the wheel in this time, it is one step. */
const WHEEL_MS = 350;
let wheelTimer: ReturnType<typeof setTimeout> | undefined;

/** Makes a step after the last turn of the wheel. */
export function commitWheel(): void {
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(finishWheel, WHEEL_MS);
}

/** Makes the step now, before something else changes. */
export function finishWheel(): void {
  if (wheelTimer === undefined) return;
  clearTimeout(wheelTimer);
  wheelTimer = undefined;
  showToast(null);
  editor.commit('調整裁切框');
}
