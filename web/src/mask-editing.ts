import { canEdit, editor, showToast } from './app.ts';
import { cropOf } from './crop-editing.ts';
import type { State } from './editor.ts';
import {
  distance,
  firstLinear,
  firstPart,
  firstRadial,
  type Grip,
  gripAt,
  gripMiddle,
  middleOf,
  movedAside,
  type Placing,
  placing,
} from './mask-drag.ts';
import {
  addMask,
  changeMask,
  changeShape,
  copyMask,
  findMask,
  maskName,
  newLinear,
  newRadial,
  partName,
  removeMask,
  roomFor,
  shapeName,
} from './masks.ts';
import { type Mask, type MaskShape, MOST_MASKS, MOST_SHAPES } from './params.ts';
import { Store, useStore } from './store.ts';
import type { Point } from './view.ts';
import type { ZoomState } from './zoom.ts';

/** What the page of the masks and the photo share. None of it is an edit. */
const editing = new Store<{
  /** The mask that is changed. It can be gone, such as after undo. */
  selected: string | null;
  /** Which of its shapes. 0 is the first one, which stands for all of it. */
  part: number;
  /** How many shapes it had when that was picked. */
  parts: number;
  /** Whether the photo is red where the mask applies. */
  showing: boolean;
  /** Whether `showing` still changes by itself. Not after the user has chosen. */
  automatic: boolean;
  /** Whether a slider is held, which hides what covers the photo. */
  tuning: boolean;
}>({ selected: null, part: 0, parts: 0, showing: false, automatic: true, tuning: false });

export type MaskEditing = ReturnType<typeof editing.get>;
export const useMaskEditing = <S>(select: (state: MaskEditing) => S): S =>
  useStore(editing, select);
export const maskEditing = (): MaskEditing => editing.get();

/** Whether masks are shown on the photo. The chart has none. */
export const isMasking = ({ masking, photo }: State): boolean => masking && photo !== null;

export function selectMask(selected: string | null, part = 0): void {
  const parts = findMask(editor.state.params, selected)?.shapes.length ?? 0;
  editing.set({ selected, part, parts });
}
export const setTuning = (tuning: boolean): void => {
  if (tuning !== editing.get().tuning) editing.set({ tuning });
};
export const toggleShowing = (): void =>
  editing.set({ showing: !editing.get().showing, automatic: false });

const selectedMask = (): Mask | undefined => findMask(editor.state.params, editing.get().selected);

/**
 * The shape that is changed. After undo and redo, the picked one can be gone or
 * have another place, and then it is the first one.
 */
export const partOf = (mask: Mask, { selected, part, parts }: MaskEditing): number =>
  mask.id === selected && mask.shapes.length === parts ? part : 0;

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

/** Whether there can be as many more. Tells the user when not. */
export function hasRoom(more = { masks: 1, shapes: 1 }): boolean {
  const room = roomFor(editor.state.params, more);
  if (room === 'yes') return true;
  const reasons = {
    masks: `最多 ${MOST_MASKS} 個遮罩，先刪掉一個才能再新增`,
    shapes: `所有遮罩合計最多 ${MOST_SHAPES} 塊，先刪掉一些才能再新增`,
  };
  showToast(reasons[room], 2600);
  return false;
}

/** A new gradient or circle inside of the crop. */
export function addShape(kind: MaskShape['kind']): void {
  if (!canEdit() || !hasRoom()) return;
  const { params } = editor.state;
  const { crop, photo } = cropOf(editor.state);
  const linear = () => {
    const { from, to } = firstLinear(crop, photo);
    return newLinear(from, to);
  };
  const shape = kind === 'linear' ? linear() : newRadial(firstRadial(crop, photo));
  const id = crypto.randomUUID();
  const next = addMask(params, id, shape);
  editor.setParams(next);
  const { automatic, showing } = editing.get();
  selectMask(id);
  editing.set({ showing: automatic || showing });
  const mask = findMask(next, id);
  if (mask) editor.commit(`新增${maskName(mask)}`);
}

export const NEW_PART = { masks: 0, shapes: 1 };

/** Adds a shape to a mask, or takes one away from it. */
export function addPart(id: string, op: MaskShape['op'], kind: MaskShape['kind']): void {
  const mask = findMask(editor.state.params, id);
  const [main] = mask?.shapes ?? [];
  if (!mask || !main || !canEdit() || !hasRoom(NEW_PART)) return;
  const { crop, photo } = cropOf(editor.state);
  const shape = firstPart(kind, op, main, crop, photo);
  editor.setParams(changeMask(editor.state.params, id, { shapes: [...mask.shapes, shape] }));
  selectMask(id, mask.shapes.length);
  editor.commit(`${maskName(mask)} ${partName(shape)}`);
}

export function duplicateMask(id: string): void {
  const mask = findMask(editor.state.params, id);
  if (!mask || !canEdit() || !hasRoom({ masks: 1, shapes: mask.shapes.length })) return;
  const copy = crypto.randomUUID();
  const { crop, photo } = cropOf(editor.state);
  editor.setParams(copyMask(editor.state.params, copy, mask, movedAside(mask.shapes, crop, photo)));
  selectMask(copy);
  editor.commit(`複製${maskName(mask)}`);
}

/** Only one of its shapes, unless it is the first one. */
export function deleteShape(id: string, part: number): void {
  const mask = findMask(editor.state.params, id);
  if (!mask || !canEdit()) return;
  if (part === 0) {
    editor.setParams(removeMask(editor.state.params, id));
    editor.commit(`刪除${maskName(mask)}`);
    return;
  }
  editor.setParams(changeShape(editor.state.params, id, part));
  selectMask(id);
  editor.commit(`刪除${shapeName(mask, part)}`);
}

export function toggleMask(id: string): void {
  const mask = findMask(editor.state.params, id);
  if (!mask || !canEdit()) return;
  editor.setParams(changeMask(editor.state.params, id, { enabled: !mask.enabled }));
  editor.commit(`${mask.enabled ? '關掉' : '打開'}${maskName(mask)}`);
}

/** Makes a shape apply where it did not, and the other way round. */
export function invertShape(id: string, part: number): void {
  const mask = findMask(editor.state.params, id);
  const shape = mask?.shapes[part];
  if (!mask || !shape || !canEdit()) return;
  const next = { ...shape, invert: !shape.invert };
  editor.setParams(changeShape(editor.state.params, id, part, next));
  editor.commit(`${shapeName(mask, part)} 反轉`);
}

/** Between the masks and the stage, for what is shown now. */
export const maskPlacing = (
  state: Pick<State, 'photo' | 'params'>,
  shown: Pick<ZoomState, 'view' | 'fitted'>,
): Placing => {
  const { crop, photo } = cropOf(state);
  return placing(crop, photo, shown);
};

interface Target {
  mask: Mask;
  part: number;
  shape: MaskShape;
  grip: Grip;
  /** The point of a shape that was not selected. */
  isPin: boolean;
}

/** What a press at this place of the stage takes. */
function maskTarget(at: Point, place: Placing, reach: number): Target | null {
  if (!isMasking(editor.state) || editor.state.comparing) return null;
  const selected = selectedMask();
  const part = selected ? partOf(selected, editing.get()) : 0;
  const shape = selected?.shapes[part];
  const grip = shape ? gripAt(at, shape, place, reach) : null;
  const taken = selected && shape && grip ? { mask: selected, part, shape, grip } : null;
  if (taken?.grip.isPoint) return { ...taken, isPin: false };
  // Lines go through the whole photo, and may not cover the other shapes.
  const pins = editor.state.params.masks.flatMap((mask) =>
    mask.shapes.flatMap((other, i) => {
      // Of another mask, only the first shape has a point.
      if (other === shape || (mask !== selected && i > 0)) return [];
      const away = distance(at, place.toStage(middleOf(other)));
      return away < reach ? [{ mask, part: i, shape: other, away }] : [];
    }),
  );
  const [nearest] = pins.toSorted((a, b) => a.away - b.away);
  if (nearest) return { ...nearest, grip: gripMiddle(nearest.shape, place), isPin: true };
  return taken && { ...taken, isPin: false };
}

/** How far from a handle a press still takes it. A finger needs 44 pixels. */
const REACH = { mouse: 13, touch: 28 };
export const reachOf = ({ pointerType }: Pick<PointerEvent, 'pointerType'>): number =>
  pointerType === 'mouse' ? REACH.mouse : REACH.touch;

/** For a mouse over the photo, or nothing where it moves the photo. */
export function maskCursor(at: Point, place: Placing, reach: number): string {
  const target = maskTarget(at, place, reach);
  if (!target) return '';
  return target.isPin ? 'pointer' : target.grip.cursor;
}

/** Whether two shapes of one mask differ by no more than rounding. */
function isSameShape(a: MaskShape, b: MaskShape): boolean {
  const numbers = (shape: MaskShape) =>
    shape.kind === 'linear'
      ? [...shape.from, ...shape.to]
      : [...shape.center, ...shape.radius, shape.angle];
  const others = numbers(b);
  return numbers(a).every((value, i) => Math.abs(value - (others[i] ?? 0)) < 1e-9);
}

/** A press that moves this far, in CSS pixels, is a drag. */
const START = 4;

export interface MaskDrag {
  move: (to: Point) => void;
  /** Whether it was more than a tap on a line or inside of an ellipse, which can be one of a double tap. */
  end: () => boolean;
  /** Puts the mask back. */
  cancel: () => void;
}

/** Selects or starts to drag what is at a place of the stage, if anything. */
export function pressMask(at: Point, place: Placing, reach: number): MaskDrag | null {
  const target = canEdit() ? maskTarget(at, place, reach) : null;
  if (!target) return null;
  const { mask, part, shape, grip, isPin } = target;
  if (isPin) selectMask(mask.id, part);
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
      const { shape: next, note } = grip.drag(by);
      // Rounding must not make a step of a drag that came back.
      const isBack = isSameShape(next, shape);
      editor.setParams(isBack ? before : changeShape(before, mask.id, part, next));
      own = editor.state.params;
      showToast(note);
    },
    end: () => {
      if (isMoved) showToast(null);
      if (isMoved && isRunning()) editor.commit(`${shapeName(mask, part)} ${grip.verb}`);
      return isMoved || isPin || grip.isPoint;
    },
    cancel: () => {
      if (isMoved) showToast(null);
      if (isMoved && editor.state.params === own) editor.setParams(before);
    },
  };
}
