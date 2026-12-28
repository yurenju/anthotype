import { canEdit, editor, showToast } from './app.ts';
import { cropOf } from './crop-editing.ts';
import type { State } from './editor.ts';
import {
  distance,
  dragLinear,
  firstLinear,
  hitLinear,
  lineAngle,
  type LinearHandle,
  middleOf,
  type Placing,
  placing,
} from './mask-drag.ts';
import { addMask, changeMask, findMask, isFull, maskName, newLinear, removeMask } from './masks.ts';
import { type Mask, MOST_MASKS, type Place } from './params.ts';
import { Store, useStore } from './store.ts';
import type { Point } from './view.ts';
import type { ZoomState } from './zoom.ts';

/** What the page of the masks and the photo share. None of it is an edit. */
const editing = new Store<{
  /** The mask that is changed. It can be gone, such as after undo. */
  selected: string | null;
  /** Whether the photo is red where the mask applies. */
  showing: boolean;
  /** Whether `showing` still changes by itself. Not after the user has chosen. */
  automatic: boolean;
  /** Whether a slider is held, which hides what covers the photo. */
  tuning: boolean;
}>({ selected: null, showing: false, automatic: true, tuning: false });

export type MaskEditing = ReturnType<typeof editing.get>;
export const useMaskEditing = <S>(select: (state: MaskEditing) => S): S =>
  useStore(editing, select);
export const maskEditing = (): MaskEditing => editing.get();

/** Whether masks are shown on the photo. The chart has none. */
export const isMasking = ({ masking, photo }: State): boolean => masking && photo !== null;

export const selectMask = (selected: string | null): void => editing.set({ selected });
export const setTuning = (tuning: boolean): void => {
  if (tuning !== editing.get().tuning) editing.set({ tuning });
};
export const toggleShowing = (): void =>
  editing.set({ showing: !editing.get().showing, automatic: false });

const selectedMask = (): Mask | undefined => findMask(editor.state.params, editing.get().selected);

/** The red is over the photo for as long as the button says so. */
function follow(): void {
  const { showing, selected } = editing.get();
  editor.showMask(showing && isMasking(editor.state) ? selected : null);
}
let lastSelected = selectedMask();
editor.store.subscribe(() => {
  const mask = selectedMask();
  const last = lastSelected;
  lastSelected = mask;
  // The first edit of what is in the mask should be seen, not the mask.
  if (mask && mask.id === last?.id && mask.amounts !== last.amounts) {
    const { showing, automatic } = editing.get();
    if (showing && automatic) editing.set({ showing: false });
  }
  follow();
});
editing.subscribe(follow);

/** A new gradient inside of the crop. */
export function addLinear(): void {
  if (!canEdit()) return;
  const { params } = editor.state;
  if (isFull(params)) {
    showToast(`最多 ${MOST_MASKS} 個遮罩，先刪掉一個才能再新增`, 2600);
    return;
  }
  const { crop, photo } = cropOf(editor.state);
  const { from, to } = firstLinear(crop, photo);
  const id = crypto.randomUUID();
  const next = addMask(params, id, newLinear(from, to));
  editor.setParams(next);
  const { automatic, showing } = editing.get();
  editing.set({ selected: id, showing: automatic || showing });
  const mask = findMask(next, id);
  if (mask) editor.commit(`新增${maskName(mask)}`);
}

export function deleteMask(id: string): void {
  const mask = findMask(editor.state.params, id);
  if (!mask || !canEdit()) return;
  editor.setParams(removeMask(editor.state.params, id));
  editor.commit(`刪除${maskName(mask)}`);
}

export function toggleMask(id: string): void {
  const mask = findMask(editor.state.params, id);
  if (!mask || !canEdit()) return;
  editor.setParams(changeMask(editor.state.params, id, { enabled: !mask.enabled }));
  editor.commit(`${mask.enabled ? '關掉' : '打開'}${maskName(mask)}`);
}

/** Between the masks and the stage, for what is shown now. */
export const maskPlacing = (
  state: Pick<State, 'photo' | 'params'>,
  shown: Pick<ZoomState, 'view' | 'fitted'>,
): Placing => {
  const { crop, photo } = cropOf(state);
  return placing(crop, photo, shown);
};

type Target =
  | { kind: 'handle'; mask: Mask; handle: LinearHandle }
  /** The point of a mask that is not selected. */
  | { kind: 'pin'; mask: Mask };

/** What a press at this place of the stage takes. */
function maskTarget(at: Point, place: Placing, reach: number): Target | null {
  if (!isMasking(editor.state) || editor.state.comparing) return null;
  const selected = selectedMask();
  const shape = selected?.shapes[0];
  const handle = shape ? hitLinear(at, shape, place, reach) : null;
  const isPoint = handle && !handle.endsWith('Line');
  if (selected && handle && isPoint) return { kind: 'handle', mask: selected, handle };
  // A line goes through the whole photo, and may not cover the other masks.
  const pins = editor.state.params.masks
    .filter((mask) => mask !== selected)
    .flatMap((mask) => {
      const away = mask.shapes[0] && distance(at, place.toStage(middleOf(mask.shapes[0])));
      return away !== undefined && away < reach ? [{ mask, away }] : [];
    });
  const [nearest] = pins.toSorted((a, b) => a.away - b.away);
  if (nearest) return { kind: 'pin', mask: nearest.mask };
  return selected && handle ? { kind: 'handle', mask: selected, handle } : null;
}

/** How far from a handle a press still takes it. A finger needs 44 pixels. */
const REACH = { mouse: 13, touch: 28 };
export const reachOf = ({ pointerType }: Pick<PointerEvent, 'pointerType'>): number =>
  pointerType === 'mouse' ? REACH.mouse : REACH.touch;

/** For a mouse over the photo, or nothing where it moves the photo. */
export function maskCursor(at: Point, place: Placing, reach: number): string {
  const target = maskTarget(at, place, reach);
  if (!target) return '';
  if (target.kind === 'pin') return 'pointer';
  return target.handle === 'middle' ? 'move' : 'crosshair';
}

const isSamePlace = (a: Place, b: Place): boolean =>
  Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

/** A press that moves this far, in CSS pixels, is a drag. */
const START = 4;
const VERBS: Record<LinearHandle, string> = {
  middle: '移動',
  from: '方向',
  to: '方向',
  fromLine: '範圍',
  toLine: '範圍',
};

export interface MaskDrag {
  move: (to: Point) => void;
  /** Whether it was more than a tap on a line, which can be one of a double tap. */
  end: () => boolean;
  /** Puts the mask back. */
  cancel: () => void;
}

/** Selects or starts to drag what is at a place of the stage, if anything. */
export function pressMask(at: Point, place: Placing, reach: number): MaskDrag | null {
  const target = canEdit() ? maskTarget(at, place, reach) : null;
  if (!target) return null;
  const { mask } = target;
  const handle = target.kind === 'pin' ? 'middle' : target.handle;
  const [shape] = mask.shapes;
  if (!shape) return null;
  if (target.kind === 'pin') selectMask(mask.id);
  const before = editor.state.params;
  /** What the drag itself has set last. Anything else, such as undo, ends it. */
  let own = before;
  let isMoved = false;
  const isRunning = () => editor.state.params === own;
  return {
    move: (to) => {
      const by = { x: to.x - at.x, y: to.y - at.y };
      isMoved ||= Math.hypot(by.x, by.y) >= START;
      if (!isMoved || !canEdit() || !isRunning()) return;
      const next = dragLinear(shape, handle, by, place);
      // Rounding must not make a step of a drag that came back.
      const isBack = isSamePlace(next.from, shape.from) && isSamePlace(next.to, shape.to);
      editor.setParams(isBack ? before : changeMask(before, mask.id, { shapes: [next] }));
      own = editor.state.params;
      if (handle === 'from' || handle === 'to') showToast(`${lineAngle(next, place)}°`);
    },
    end: () => {
      if (isMoved) showToast(null);
      if (isMoved && isRunning()) editor.commit(`${maskName(mask)} ${VERBS[handle]}`);
      return isMoved || target.kind === 'pin' || !handle.endsWith('Line');
    },
    cancel: () => {
      if (isMoved) showToast(null);
      if (isMoved && editor.state.params === own) editor.setParams(before);
    },
  };
}
