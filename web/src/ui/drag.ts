import { type PointerEvent, useRef } from 'react';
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
}

/**
 * Drags that are relative: nothing changes when a finger lands, only when it
 * moves. Returns the event handlers for the element.
 */
export function useDrag(handlers: DragHandlers) {
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const lastTap = useRef(Number.NEGATIVE_INFINITY);

  return {
    onPointerDown(event: PointerEvent) {
      // A second finger or another mouse button does not start over.
      if (drag.current || event.button !== 0 || !handlers.onStart(event)) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    },
    onPointerMove(event: PointerEvent) {
      const current = drag.current;
      if (current?.id !== event.pointerId) return;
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
      const current = drag.current;
      if (current?.id !== event.pointerId) return;
      drag.current = null;
      if (current.moved) {
        lastTap.current = Number.NEGATIVE_INFINITY;
        handlers.onEnd();
      } else if (event.timeStamp - lastTap.current < DOUBLE_TAP_MS) {
        lastTap.current = Number.NEGATIVE_INFINITY;
        handlers.onDoubleTap();
      } else {
        lastTap.current = event.timeStamp;
        handlers.onTap?.();
      }
    },
    onPointerCancel(event: PointerEvent) {
      if (drag.current?.id !== event.pointerId) return;
      drag.current = null;
      handlers.onCancel();
    },
  };
}
