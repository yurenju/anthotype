import type { KeyboardEvent } from 'react';
import { canEdit, editor, showToast } from '../app.ts';
import { clamp } from '../clamp.ts';
import {
  commitCurve,
  grabPoint,
  moveSelected,
  pointText,
  removeSelected,
  selectedPoint,
  selectPoint,
  selection,
} from '../curve-editing.ts';
import { closestPoint } from '../curve.ts';
import type { CurvePoint } from '../params.ts';
import { dragEvents, newDrag } from './drag.ts';

/** How far from a point a press still takes it, in pixels. */
const REACH = { mouse: 14, touch: 34 };
/** One level of the display. */
const KEY_STEP = 1 / 255;
const KEYS: Record<string, CurvePoint> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

/** What is remembered between the events of the chart. */
export const newChartMemory = () => ({
  grab: { start: [0, 0] as CurvePoint, isNew: false, before: editor.state.params },
  /** Input of the point that the last tap was on, if it was there before. */
  tapped: null as number | null,
  /** Whether keys changed something that is no step yet. */
  typing: false,
  /** Whether the next render brings a new point, which should get the focus. */
  wantsFocus: false,
  drag: newDrag(),
});

interface Chart {
  frame(): Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> | undefined;
  focusPoint(index: number): void;
}

/** How a mouse, a finger and keys change the points of the curve. */
export function chartEvents(memory: ReturnType<typeof newChartMemory>, chart: Chart) {
  const size = () => chart.frame() ?? { left: 0, top: 0, width: 1, height: 1 };
  const showSelected = () => {
    const point = selectedPoint();
    if (point) showToast(pointText(point));
  };
  const finish = () => {
    memory.typing = false;
    showToast(null);
    commitCurve();
  };
  const drag = dragEvents(memory.drag, {
    onStart: (event) => {
      if (!canEdit()) return false;
      const { left, top, width, height } = size();
      const [x, y] = [event.clientX - left, event.clientY - top];
      const distance = ([input, output]: CurvePoint) =>
        Math.hypot(input * width - x, (1 - output) * height - y);
      const reach = event.pointerType === 'mouse' ? REACH.mouse : REACH.touch;
      const near = closestPoint(selection().points, distance, reach);
      const before = editor.state.params;
      if (near === null) grabPoint(clamp(x / width, 0, 1), 0);
      else {
        selectPoint(near);
        chart.focusPoint(near);
      }
      const isNew = before !== editor.state.params;
      memory.grab = { start: selectedPoint() ?? [0, 0], isNew, before };
      memory.wantsFocus = isNew;
      showSelected();
      return true;
    },
    onMove: (dx, dy) => {
      const { width, height } = size();
      const [input, output] = memory.grab.start;
      moveSelected([input + dx / width, output - dy / height]);
    },
    onEnd: finish,
    onTap: () => {
      memory.tapped = memory.grab.isNew ? null : memory.grab.start[0];
      finish();
    },
    onDoubleTap: () => {
      // Two fast taps on an empty place add one point, and do not remove it.
      if (memory.grab.start[0] === memory.tapped) removeSelected();
      finish();
    },
    onCancel: () => {
      showToast(null);
      selectPoint(null);
      editor.setParams(memory.grab.before);
    },
    onLost: () => showToast(null),
  });

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !canEdit()) return;
    // The focus stays when a step or a removal takes the selection away.
    selectPoint(index);
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      // Holding the key would go on with the next points.
      if (!event.repeat) removeSelected();
      return;
    }
    const direction = KEYS[event.key];
    const point = selectedPoint();
    if (!direction || !point) return;
    event.preventDefault();
    memory.typing = true;
    const step = KEY_STEP * (event.shiftKey ? 10 : 1);
    moveSelected([point[0] + direction[0] * step, point[1] + direction[1] * step]);
  };
  /** A key that is held is one step, like a drag. */
  const finishTyping = () => {
    if (memory.typing) finish();
  };
  /** Once the chart has been drawn again. */
  const focusNewPoint = () => {
    const { index } = selection();
    if (memory.wantsFocus && index !== null) chart.focusPoint(index);
    memory.wantsFocus = false;
  };
  return { drag, onKeyDown, finishTyping, focusNewPoint };
}
