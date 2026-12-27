import { canEdit, editor, showToast } from './app.ts';
import { originalSize, sameCrop, wholeCrop } from './crop.ts';
import type { State } from './editor.ts';
import { currentParams } from './history.ts';
import type { Crop } from './params.ts';
import type { Size } from './view.ts';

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

export function writeCrop(crop: Crop): void {
  const { params, history } = editor.state;
  const last = currentParams(history).crop;
  const next = (() => {
    // Rounding must not make a step out of a drag that ends where it began.
    if (last && sameCrop(crop, last)) return last;
    return sameCrop(crop, wholeCrop(cropOf(editor.state).photo)) ? null : crop;
  })();
  editor.setParams({ ...params, crop: next });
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
