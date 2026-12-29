import { type RefObject, useEffect } from 'react';
import { editor } from '../app.ts';
import { clamp } from '../clamp.ts';
import { startMixPull } from '../color-mix-editing.ts';
import { cropOf } from '../crop-editing.ts';
import { startCurvePull } from '../curve-editing.ts';
import { type Spot, spotOf, viewOf } from '../mask-drag.ts';
import {
  isMasking,
  maskCursor,
  type MaskDrag,
  maskPlacing,
  pressMask,
  reachOf,
} from '../mask-editing.ts';
import { type Pull, pullTarget } from '../pulling.ts';
import {
  detailScale,
  DOUBLE_TAP_DISTANCE,
  DOUBLE_TAP_MS,
  FITTED,
  fit,
  fullScale,
  hasMoreDetail,
  keepInside,
  maxScale,
  pinch,
  placeSection,
  type Point,
  type Section,
  type Size,
  type Spread,
  TAP_DISTANCE,
  toPhoto,
  type View,
  visibleSection,
  wholeSection,
  wheelScale,
  zoom,
} from '../view.ts';
import { onZoomIn, setZoom } from '../zoom.ts';
import { pinchOf, placeOn } from './pointers.ts';

/** Width of what a finger points at, in pixels of the screen. */
const FINGER = 28;

/** From here on, the whole photo looks blurred. */
const ENLARGED = 1.25;

type Gesture =
  | { kind: 'pan'; from: Point; view: View; moved: boolean }
  | { kind: 'pull'; from: Point; pull: Pull }
  | { kind: 'mask'; drag: MaskDrag }
  | { kind: 'pinch'; from: Spread; view: View };

/**
 * Zooms and moves the photo, pulls the curve or the colors on it, or changes its
 * masks, until the returned function is called. Works on the elements directly, so that the photo follows a
 * finger without waiting for React.
 */
export function followPhoto(stage: HTMLElement, photo: HTMLElement, padding: number): () => void {
  let view = FITTED;
  let { opened, size, fullSize, section } = editor.state;
  /** Also known while the photo is prepared again. */
  let lastSize = size;
  let last = editor.state;
  /**
   * Another file of the photo is on its way. Until it can be drawn, the last one
   * stays on the canvas. `spot`: where someone was looking, unless they saw all of it.
   */
  let kept: { spot: Spot | null; isGone: boolean } | null = null;
  let gesture: Gesture | null = null;
  let lastTap = { at: Number.NEGATIVE_INFINITY, point: { x: 0, y: 0 } };
  const pointers = new Map<number, Point>();

  const stageSize = () => ({ width: stage.clientWidth, height: stage.clientHeight });
  const fittedSize = () => fit(size ?? { width: 1, height: 1 }, stageSize(), padding);
  /** The scale of 100%. The chart has no more pixels than what is on the canvas. */
  const full = () => {
    const picture = fullSize ?? size ?? { width: 1, height: 1 };
    return fullScale(fittedSize(), picture, devicePixelRatio);
  };
  const seen = (full: Size) => {
    // Unlike `clientWidth`, this is not rounded, which would blur the pixels.
    const box = stage.getBoundingClientRect();
    return { view, fitted: fittedSize(), full, stage: box, density: devicePixelRatio };
  };
  /** The whole canvas, if the photo has no more pixels. */
  const allPixels = () =>
    size && fullSize && size.width === fullSize.width ? wholeSection(fullSize) : null;
  /** Puts the canvas where its part of the picture belongs. */
  const place = () => {
    const fitted = fittedSize();
    // While a photo is prepared, the canvas still has the last one.
    photo.style.visibility = size ? '' : 'hidden';
    photo.style.transformOrigin = '0 0';
    // A canvas with all pixels of the photo has to be on those of the screen too.
    const drawn = section ?? (view.scale > 1 ? allPixels() : null);
    if (drawn && fullSize) {
      const { x, y, width, height, scale } = placeSection(drawn, seen(fullSize));
      photo.style.width = `${width}px`;
      photo.style.height = `${height}px`;
      photo.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      return;
    }
    photo.style.width = `${fitted.width}px`;
    photo.style.height = `${fitted.height}px`;
    photo.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale}) translate(-50%, -50%)`;
  };
  const show = (next: View) => {
    const fitted = fittedSize();
    view = keepInside(next, fitted, stageSize());
    // The canvas with the whole picture is enough while the screen shows no more
    // pixels than it has, or the photo has no more.
    let wanted: Section | null = null;
    if (size && fullSize && size.width < fullSize.width) {
      const pixels = fitted.width * view.scale * devicePixelRatio;
      // A small crop is blurred without zooming. On a large screen, the whole
      // photo has a few pixels too little, which is not worth computing it all.
      if (pixels > size.width * (view.scale > 1 ? 1 : ENLARGED))
        wanted = visibleSection(seen(fullSize));
    }
    editor.setSection(wanted);
    place();
    const hasMore = size !== null && hasMoreDetail(full());
    setZoom({ view, fitted, ratio: view.scale / full(), hasMore });
  };
  const placeOf = (event: MouseEvent) => placeOn(stage, event);
  const fingers = () => pinchOf(pointers);
  const startPan = (from: Point, moved: boolean) => {
    gesture = { kind: 'pan', from, view, moved };
  };

  const zoomIn = (at: Point) => {
    const scale = full();
    show(view.scale > 1 ? FITTED : zoom(view, detailScale(scale), at, maxScale(scale)));
  };

  const pullAt = (point: Point): Pull | null => {
    const target = pullTarget();
    const fitted = fittedSize();
    const at = target && size && toPhoto(point, view, fitted);
    if (!at) return null;
    if (target === 'curve') return startCurvePull(at.x, at.y);
    return startMixPull(at.x, at.y, FINGER / (fitted.width * view.scale));
  };

  const maskPlaces = () => maskPlacing(editor.state, { view, fitted: fittedSize() });
  const maskAt = (event: PointerEvent, point: Point): MaskDrag | null =>
    size && isMasking(editor.state) ? pressMask(point, maskPlaces(), reachOf(event)) : null;
  /** Says what a press would do. */
  const hover = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const isOver = size && isMasking(editor.state);
    stage.style.cursor = isOver ? maskCursor(placeOf(event), maskPlaces(), reachOf(event)) : '';
  };

  const onDown = (event: PointerEvent) => {
    // Buttons of a message are inside of the stage too.
    if (event.button !== 0 || (event.target as Element).closest('button, [role=alert]')) return;
    stage.setPointerCapture(event.pointerId);
    const point = placeOf(event);
    pointers.set(event.pointerId, point);
    if (pointers.size === 1) {
      const drag = maskAt(event, point);
      const pull = drag ? null : pullAt(point);
      if (drag) gesture = { kind: 'mask', drag };
      else if (pull) gesture = { kind: 'pull', from: point, pull };
      else startPan(point, false);
    }
    const from = pointers.size === 2 && fingers();
    // A second finger means zooming, also when the first one pulled already.
    if (from && gesture?.kind === 'pull') gesture.pull.cancel();
    if (from && gesture?.kind === 'mask') gesture.drag.cancel();
    if (from) gesture = { kind: 'pinch', view, from };
  };
  const onMove = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) {
      hover(event);
      return;
    }
    const point = placeOf(event);
    pointers.set(event.pointerId, point);
    if (gesture?.kind === 'pinch') {
      const to = fingers();
      if (to) show(pinch(gesture.view, gesture.from, to, maxScale(full())));
    } else if (gesture?.kind === 'pull') {
      gesture.pull.move(gesture.from.y - point.y);
    } else if (gesture?.kind === 'mask') {
      gesture.drag.move(point);
    } else if (gesture?.kind === 'pan') {
      const [dx, dy] = [point.x - gesture.from.x, point.y - gesture.from.y];
      if (Math.hypot(dx, dy) > TAP_DISTANCE) gesture.moved = true;
      if (gesture.moved) show({ ...view, x: gesture.view.x + dx, y: gesture.view.y + dy });
    }
  };
  const onUp = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    const from = fingers();
    if (from) {
      // The third finger is gone. The pinch goes on with the other two.
      gesture = { kind: 'pinch', view, from };
      return;
    }
    const [left] = pointers.values();
    if (left) {
      // One finger of a pinch is still there and goes on moving the photo.
      startPan(left, true);
      return;
    }
    if (gesture?.kind === 'pull') {
      if (event.type === 'pointerup') gesture.pull.end();
      else gesture.pull.cancel();
    }
    let isTap = gesture?.kind === 'pan' && !gesture.moved && event.type === 'pointerup';
    if (gesture?.kind === 'mask') {
      if (event.type === 'pointerup') isTap = !gesture.drag.end();
      else gesture.drag.cancel();
    }
    gesture = null;
    if (!isTap || !size) return;
    const point = placeOf(event);
    const distance = Math.hypot(point.x - lastTap.point.x, point.y - lastTap.point.y);
    if (event.timeStamp - lastTap.at < DOUBLE_TAP_MS && distance < DOUBLE_TAP_DISTANCE) {
      zoomIn(point);
      lastTap = { at: Number.NEGATIVE_INFINITY, point };
    } else {
      lastTap = { at: event.timeStamp, point };
    }
  };
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    // A handle would jump away from the pointer.
    if (gesture?.kind === 'mask') return;
    show(zoom(view, view.scale * wheelScale(event), placeOf(event), maxScale(full())));
  };

  stage.addEventListener('pointerdown', onDown);
  stage.addEventListener('pointermove', onMove);
  stage.addEventListener('pointerup', onUp);
  stage.addEventListener('pointercancel', onUp);
  // React registers wheel events as passive, which cannot stop the browser's zoom.
  stage.addEventListener('wheel', onWheel, { passive: false });
  const refresh = () => show(view);
  // Another screen can have more pixels in the same size.
  addEventListener('resize', refresh);
  const observer = new ResizeObserver(refresh);
  observer.observe(stage);
  /** The same place on the file that has just arrived. */
  const returnTo = (spot: Spot): View => {
    const { crop, photo } = cropOf(editor.state);
    const next = viewOf(spot, crop, photo, fittedSize());
    const scale = clamp(next.scale, 1, maxScale(full()));
    return zoom(next, scale, { x: 0, y: 0 }, scale);
  };
  const unsubscribe = editor.store.subscribe(() => {
    const { state } = editor;
    const before = last;
    last = state;
    const isNew = state.opened !== opened;
    if (isNew && state.keepsPlace && size) {
      const isZoomed = view.scale > 1;
      const shown = { view, fitted: fittedSize() };
      kept = { spot: isZoomed ? spotOf(maskPlacing(before, shown)) : null, isGone: false };
    } else if (isNew) kept = null;
    ({ opened } = state);
    if (kept) {
      kept.isGone ||= !state.size;
      if (!kept.isGone || (!state.size && state.busy)) return;
      const { spot } = kept;
      kept = null;
      ({ size, section, fullSize } = state);
      lastSize = size ?? lastSize;
      show(spot && size ? returnTo(spot) : FITTED);
      return;
    }
    const isMoved = state.section !== section;
    ({ section, fullSize } = state);
    if (state.size === size && !isNew) {
      if (isMoved) place();
      return;
    }
    ({ size } = state);
    // A crop with another shape has other places to look at.
    const isReshaped = size && (size.width !== lastSize?.width || size.height !== lastSize.height);
    lastSize = size ?? lastSize;
    show(isNew || isReshaped ? FITTED : view);
  });
  const leaveZoom = onZoomIn(() => zoomIn({ x: 0, y: 0 }));
  show(view);
  return () => {
    // Such as the crop in the middle of a drag, which must not leave a change
    // without a step.
    if (gesture?.kind === 'mask') gesture.drag.end();
    stage.style.cursor = '';
    leaveZoom();
    // Whoever shows the photo next starts with all of it.
    editor.setSection(null);
    setZoom({ view: FITTED });
    stage.removeEventListener('pointerdown', onDown);
    stage.removeEventListener('pointermove', onMove);
    stage.removeEventListener('pointerup', onUp);
    stage.removeEventListener('pointercancel', onUp);
    stage.removeEventListener('wheel', onWheel);
    removeEventListener('resize', refresh);
    observer.disconnect();
    unsubscribe();
  };
}

export function usePhotoGestures(
  stageRef: RefObject<HTMLElement | null>,
  photoRef: RefObject<HTMLElement | null>,
  padding: number,
  enabled: boolean,
): void {
  useEffect(() => {
    const [stage, photo] = [stageRef.current, photoRef.current];
    if (stage && photo && enabled) return followPhoto(stage, photo, padding);
  }, [stageRef, photoRef, padding, enabled]);
}
