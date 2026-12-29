import type { PointerEvent } from 'react';
import { editor } from '../app.ts';
import { DOUBLE_TAP_MS } from '../view.ts';

/** Pixels before a touch counts as a drag. */
const THRESHOLD = 3;

export interface DragHandlers {
  /** Returns false to ignore the touch. */
  onStart: (event: PointerEvent) => boolean;
  /** Pixels since the drag began. */
  onMove: (dx: number, dy: number) => void;
  /** Let go after a drag. */
  onEnd: () => void;
  /** Let go without having moved. */
  onTap?: () => void;
  onDoubleTap: () => void;
  /** The browser took the touch, for example to scroll. */
  onCancel: () => void;
  /** Another photo came in the middle of it. Nothing may change that one. */
  onLost?: () => void;
}

/** What is remembered between the events of one element. */
export interface DragState {
  /** `opened`: the photo that it began with, see `State.opened`. */
  current: { id: number; x: number; y: number; moved: boolean; opened: number } | null;
  lastTap: number;
}
export const newDrag = (): DragState => ({ current: null, lastTap: Number.NEGATIVE_INFINITY });

/**
 * Drags that are relative: nothing changes when a finger lands, only when it
 * moves. Returns the event handlers for the element.
 */
export function dragEvents(drag: DragState, handlers: DragHandlers) {
  /** The drag of this pointer, unless it is about a photo that is gone. */
  const find = ({ pointerId }: PointerEvent) => {
    const { current } = drag;
    if (current?.id !== pointerId) return null;
    if (current.opened === editor.state.opened) return current;
    Object.assign(drag, newDrag());
    handlers.onLost?.();
    return null;
  };
  return {
    onPointerDown(event: PointerEvent) {
      // A second finger or another mouse button does not start over.
      if (drag.current || event.button !== 0 || !handlers.onStart(event)) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const { opened } = editor.state;
      const at = { x: event.clientX, y: event.clientY };
      drag.current = { id: event.pointerId, ...at, moved: false, opened };
    },
    onPointerMove(event: PointerEvent) {
      const current = find(event);
      if (!current) return;
      if (!current.moved) {
        const [dx, dy] = [event.clientX - current.x, event.clientY - current.y];
        const distance = Math.hypot(dx, dy);
        if (distance <= THRESHOLD) return;
        // Counts from there, so the value does not jump by the threshold.
        current.x += (dx / distance) * THRESHOLD;
        current.y += (dy / distance) * THRESHOLD;
        current.moved = true;
      }
      handlers.onMove(event.clientX - current.x, event.clientY - current.y);
    },
    onPointerUp(event: PointerEvent) {
      const current = find(event);
      if (!current) return;
      drag.current = null;
      if (current.moved) {
        drag.lastTap = Number.NEGATIVE_INFINITY;
        handlers.onEnd();
      } else if (event.timeStamp - drag.lastTap < DOUBLE_TAP_MS) {
        drag.lastTap = Number.NEGATIVE_INFINITY;
        handlers.onDoubleTap();
      } else {
        drag.lastTap = event.timeStamp;
        handlers.onTap?.();
      }
    },
    onPointerCancel(event: PointerEvent) {
      if (!find(event)) return;
      drag.current = null;
      handlers.onCancel();
    },
  };
}
