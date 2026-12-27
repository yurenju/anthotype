import { type RefObject, useEffect } from 'react';
import { editor } from '../app.ts';
import { isPulling, type Pull, startPull } from '../curve-editing.ts';
import {
  DETAIL_SCALE,
  FITTED,
  fit,
  keepInside,
  type Point,
  toPhoto,
  type View,
  zoom,
} from '../view.ts';
import { DOUBLE_TAP_MS } from './drag.ts';
import { wheelPixels } from './wheel.ts';

const TAP_DISTANCE = 6;
const DOUBLE_TAP_DISTANCE = 30;
/** How fast a wheel zooms. One notch of a mouse is about 100. */
const WHEEL_SPEED = 0.0015;

type Gesture =
  | { kind: 'pan'; from: Point; view: View; moved: boolean }
  | { kind: 'pull'; from: Point; pull: Pull }
  | { kind: 'pinch'; distance: number; middle: Point; view: View };

/**
 * Zooms and moves the photo, or pulls the curve on it. Works on the elements directly, so that the photo
 * follows a finger without waiting for React.
 */
export function usePhotoGestures(
  stageRef: RefObject<HTMLElement | null>,
  photoRef: RefObject<HTMLElement | null>,
  padding: number,
  enabled: boolean,
): void {
  useEffect(() => {
    const [stage, photo] = [stageRef.current, photoRef.current];
    if (!stage || !photo || !enabled) return;
    let view = FITTED;
    let { opened, size } = editor.state;
    /** Also known while the photo is prepared again. */
    let lastSize = size;
    let gesture: Gesture | null = null;
    let lastTap = { at: Number.NEGATIVE_INFINITY, point: { x: 0, y: 0 } };
    const pointers = new Map<number, Point>();

    const stageSize = () => ({ width: stage.clientWidth, height: stage.clientHeight });
    const fittedSize = () => fit(size ?? { width: 1, height: 1 }, stageSize(), padding);
    const show = (next: View) => {
      const fitted = fittedSize();
      view = keepInside(next, fitted, stageSize());
      // While a photo is prepared, the canvas still has the last one.
      photo.style.visibility = size ? '' : 'hidden';
      photo.style.width = `${fitted.width}px`;
      photo.style.height = `${fitted.height}px`;
      photo.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale}) translate(-50%, -50%)`;
      photo.style.transformOrigin = '0 0';
    };
    const place = (event: MouseEvent): Point => {
      const box = stage.getBoundingClientRect();
      return {
        x: event.clientX - box.left - box.width / 2,
        y: event.clientY - box.top - box.height / 2,
      };
    };
    const startPinch = () => {
      const [a, b] = [...pointers.values()];
      if (!a || !b) return;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return { distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), middle };
    };
    const startPan = (from: Point, moved: boolean) => {
      gesture = { kind: 'pan', from, view, moved };
    };

    const onDown = (event: PointerEvent) => {
      // Buttons of a message are inside of the stage too.
      if (event.button !== 0 || (event.target as Element).closest('button, [role=alert]')) return;
      stage.setPointerCapture(event.pointerId);
      const point = place(event);
      pointers.set(event.pointerId, point);
      if (pointers.size === 1) {
        const at = isPulling() && size && toPhoto(point, view, fittedSize());
        const pull = at && startPull(at.x, at.y);
        if (pull) gesture = { kind: 'pull', from: point, pull };
        else startPan(point, false);
      }
      const pinch = pointers.size === 2 && startPinch();
      // A second finger means zooming, also when the first one pulled already.
      if (pinch && gesture?.kind === 'pull') gesture.pull.cancel();
      if (pinch) gesture = { kind: 'pinch', view, ...pinch };
    };
    const onMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return;
      const point = place(event);
      pointers.set(event.pointerId, point);
      if (gesture?.kind === 'pinch') {
        const now = startPinch();
        if (!now) return;
        // Moves with the fingers first, then zooms around their middle.
        const moved = {
          ...gesture.view,
          x: gesture.view.x + now.middle.x - gesture.middle.x,
          y: gesture.view.y + now.middle.y - gesture.middle.y,
        };
        show(zoom(moved, (gesture.view.scale * now.distance) / gesture.distance, now.middle));
      } else if (gesture?.kind === 'pull') {
        gesture.pull.move(gesture.from.y - point.y);
      } else if (gesture?.kind === 'pan') {
        const [dx, dy] = [point.x - gesture.from.x, point.y - gesture.from.y];
        if (Math.hypot(dx, dy) > TAP_DISTANCE) gesture.moved = true;
        if (gesture.moved) show({ ...view, x: gesture.view.x + dx, y: gesture.view.y + dy });
      }
    };
    const onUp = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      const pinch = startPinch();
      if (pinch) {
        // The third finger is gone. The pinch goes on with the other two.
        gesture = { kind: 'pinch', view, ...pinch };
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
      const isTap = gesture?.kind === 'pan' && !gesture.moved && event.type === 'pointerup';
      gesture = null;
      if (!isTap || !size) return;
      const point = place(event);
      const distance = Math.hypot(point.x - lastTap.point.x, point.y - lastTap.point.y);
      if (event.timeStamp - lastTap.at < DOUBLE_TAP_MS && distance < DOUBLE_TAP_DISTANCE) {
        show(view.scale > 1 ? FITTED : zoom(view, DETAIL_SCALE, point));
        lastTap = { at: Number.NEGATIVE_INFINITY, point };
      } else {
        lastTap = { at: event.timeStamp, point };
      }
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      show(zoom(view, view.scale * Math.exp(-wheelPixels(event) * WHEEL_SPEED), place(event)));
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    // React registers wheel events as passive, which cannot stop the browser's zoom.
    stage.addEventListener('wheel', onWheel, { passive: false });
    const observer = new ResizeObserver(() => show(view));
    observer.observe(stage);
    const unsubscribe = editor.store.subscribe(() => {
      const { state } = editor;
      if (state.size === size && state.opened === opened) return;
      const isNew = state.opened !== opened;
      ({ size, opened } = state);
      // A crop with another shape has other places to look at.
      const isReshaped =
        size && (size.width !== lastSize?.width || size.height !== lastSize.height);
      lastSize = size ?? lastSize;
      show(isNew || isReshaped ? FITTED : view);
    });
    show(view);
    return () => {
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onUp);
      stage.removeEventListener('wheel', onWheel);
      observer.disconnect();
      unsubscribe();
    };
  }, [stageRef, photoRef, padding, enabled]);
}
