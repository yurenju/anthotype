import { type RefObject, useEffect } from 'react';
import { canEdit, editor, showToast } from '../app.ts';
import { type Camera, EdgeDrag, fitFrame, type Handle, hitFrame } from '../crop-drag.ts';
import { commitWheel, cropOf, finishWheel, writeCrop } from '../crop-editing.ts';
import { boxOf, movePhoto, turnedSize, withBox, zoomPhoto } from '../crop.ts';
import type { Crop } from '../params.ts';
import type { Store } from '../store.ts';
import { fit, type Point, type Size } from '../view.ts';
import { wheelPixels } from './wheel.ts';

/** In CSS pixels. The position is the center, counted from the center of the stage. */
export interface ShownFrame extends Point, Size {}

/** How far from the frame a press still takes its side, in both directions. */
const REACH = { mouse: 12, touch: 26 };
const WHEEL_SPEED = 0.0008;
/** After letting go, until the frame is back in the middle. */
const SETTLE_MS = 180;

type Gesture =
  | { kind: 'edge'; drag: EdgeDrag }
  | { kind: 'move'; from: Point; crop: Crop }
  | { kind: 'pinch'; distance: number; crop: Crop };

const calm = matchMedia('(prefers-reduced-motion: reduce)');

const cursorOf = ({ x, y }: Handle): string => {
  if (x && y) return x === y ? 'nwse-resize' : 'nesw-resize';
  return x ? 'ew-resize' : 'ns-resize';
};

/**
 * Changes the crop on the photo. The whole photo is on the canvas already, so
 * only its place changes, without waiting for the GPU or React.
 */
export function useCropGestures(
  stageRef: RefObject<HTMLElement | null>,
  photoRef: RefObject<HTMLElement | null>,
  padding: number,
  shown: Store<ShownFrame>,
): void {
  useEffect(() => {
    const [stage, element] = [stageRef.current, photoRef.current];
    if (!stage || !element) return;
    let camera: Camera = { scale: 1, x: 0, y: 0 };
    let gesture: Gesture | null = null;
    /** The crop that a cancelled gesture goes back to. */
    let before: Crop | null = null;
    let { params } = editor.state;
    let isWriting = false;
    let animation = 0;
    const pointers = new Map<number, Point>();

    const stageSize = () => ({ width: stage.clientWidth, height: stage.clientHeight });
    const current = () => {
      const { crop, photo } = cropOf(editor.state);
      return { crop, photo, box: boxOf(crop, photo) };
    };

    const show = () => {
      const { crop, photo, box } = current();
      const turned = turnedSize(photo, crop.turns);
      const size = fit(turned, stageSize(), 0);
      const scale = size.width / turned.width || 1;
      element.style.visibility = editor.state.size ? '' : 'hidden';
      element.style.width = `${size.width}px`;
      element.style.height = `${size.height}px`;
      element.style.transformOrigin = '0 0';
      // From right to left: the center of the frame, which is what the photo
      // turns around, goes to its place on the stage.
      element.style.transform = [
        `translate(${camera.x}px, ${camera.y}px)`,
        `rotate(${crop.angle}deg)`,
        `scale(${camera.scale / scale})`,
        `translate(${-(box.x * scale + size.width / 2)}px, ${-(box.y * scale + size.height / 2)}px)`,
      ].join(' ');
      const [width, height] = [box.width * camera.scale, box.height * camera.scale];
      shown.set({ x: camera.x, y: camera.y, width, height });
    };
    const settle = () => {
      cancelAnimationFrame(animation);
      camera = fitFrame(current().box, stageSize(), padding);
      show();
    };
    const animate = () => {
      cancelAnimationFrame(animation);
      if (calm.matches) {
        settle();
        return;
      }
      const [from, start] = [camera, performance.now()];
      const step = () => {
        const to = fitFrame(current().box, stageSize(), padding);
        const left = 1 - Math.min((performance.now() - start) / SETTLE_MS, 1);
        const mix = (a: number, b: number) => b + (a - b) * left ** 3;
        camera = { scale: mix(from.scale, to.scale), x: mix(from.x, to.x), y: mix(from.y, to.y) };
        show();
        if (left > 0) animation = requestAnimationFrame(step);
      };
      step();
    };
    /** Changes the crop and says how it is shown. By default, in the middle. */
    const write = (crop: Crop, next?: Camera) => {
      if (!canEdit()) return;
      const { photo } = current();
      camera = next ?? fitFrame(boxOf(crop, photo), stageSize(), padding);
      // The listener below must not take this for a change from somewhere else.
      isWriting = true;
      writeCrop(crop);
      isWriting = false;
      show();
    };
    const showSize = () => {
      const { width, height } = current().box;
      showToast(`${Math.round(width)} × ${Math.round(height)}`);
    };

    const place = (event: MouseEvent): Point => {
      const box = stage.getBoundingClientRect();
      return {
        x: event.clientX - box.left - box.width / 2,
        y: event.clientY - box.top - box.height / 2,
      };
    };
    const hit = (at: Point, event: PointerEvent) =>
      hitFrame(
        at,
        current().box,
        camera,
        event.pointerType === 'mouse' ? REACH.mouse : REACH.touch,
      );
    const fingerDistance = () => {
      const [a, b] = [...pointers.values()];
      return a && b ? Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1) : 1;
    };

    const dragEdge = (update: ReturnType<EdgeDrag['move']>) => {
      const { crop, photo } = current();
      write(withBox(crop, photo, update.box), update.camera);
      showSize();
    };
    /** Goes on while the pointer rests outside of the room for the frame. */
    const hold = (drag: EdgeDrag) => {
      let last = performance.now();
      const step = () => {
        if (gesture?.kind !== 'edge' || gesture.drag !== drag) return;
        const now = performance.now();
        // After a pause, such as another tab, it must not jump.
        if (drag.isOutside) dragEdge(drag.hold(Math.min((now - last) / 1000, 0.05)));
        last = now;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || (event.target as Element).closest('button, [role=alert]')) return;
      if (!canEdit()) return;
      finishWheel();
      stage.setPointerCapture(event.pointerId);
      const at = place(event);
      pointers.set(event.pointerId, at);
      const { crop, photo } = current();
      if (pointers.size === 2) {
        gesture = { kind: 'pinch', distance: fingerDistance(), crop };
        return;
      }
      if (pointers.size > 2) return;
      cancelAnimationFrame(animation);
      before = crop;
      const target = hit(at, event);
      if (target === 'inside') {
        gesture = { kind: 'move', from: at, crop };
      } else if (target !== 'outside') {
        const options = { crop, photo, camera, stage: stageSize(), padding, at };
        const drag = new EdgeDrag({ ...options, handle: target });
        gesture = { kind: 'edge', drag };
        hold(drag);
      }
    };
    const onMove = (event: PointerEvent) => {
      const at = place(event);
      if (!pointers.has(event.pointerId)) {
        const target = hit(at, event);
        if (target === 'inside') stage.style.cursor = 'move';
        else stage.style.cursor = target === 'outside' ? '' : cursorOf(target);
        return;
      }
      pointers.set(event.pointerId, at);
      const { photo } = current();
      if (gesture?.kind === 'pinch') {
        write(zoomPhoto(gesture.crop, photo, fingerDistance() / gesture.distance));
        showSize();
      } else if (gesture?.kind === 'edge') {
        dragEdge(gesture.drag.move(at));
      } else if (gesture?.kind === 'move') {
        const { from, crop } = gesture;
        const by = { x: (at.x - from.x) / camera.scale, y: (at.y - from.y) / camera.scale };
        write(movePhoto(crop, photo, by), camera);
      }
    };
    const onUp = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId) || !gesture) return;
      // A second finger is gone, and the first one still drags.
      if (pointers.size && gesture.kind !== 'pinch') return;
      const { kind } = gesture;
      gesture = null;
      showToast(null);
      if (event.type === 'pointercancel') {
        if (before) write(before);
        return;
      }
      editor.commit(kind === 'move' ? '移動裁切' : '調整裁切框');
      animate();
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (gesture || !canEdit()) return;
      const { crop, photo } = current();
      write(zoomPhoto(crop, photo, Math.exp(-wheelPixels(event) * WHEEL_SPEED)));
      showSize();
      commitWheel();
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    // React registers wheel events as passive, which cannot stop the browser's zoom.
    stage.addEventListener('wheel', onWheel, { passive: false });
    const observer = new ResizeObserver(settle);
    observer.observe(stage);
    const unsubscribe = editor.store.subscribe(() => {
      if (editor.state.params === params) return;
      ({ params } = editor.state);
      if (isWriting) return;
      // Such as undo, or a button.
      gesture = null;
      settle();
    });
    settle();
    return () => {
      finishWheel();
      cancelAnimationFrame(animation);
      stage.style.cursor = '';
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onUp);
      stage.removeEventListener('wheel', onWheel);
      observer.disconnect();
      unsubscribe();
    };
  }, [stageRef, photoRef, padding, shown]);
}
