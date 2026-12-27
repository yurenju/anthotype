import { type KeyboardEvent, useRef } from 'react';
import { type Adjustment, snap } from '../adjustments.ts';
import { asShotLight, canEdit, editor, useCanEdit, useEditor } from '../app.ts';
import { useDrag } from './drag.ts';

const DIRECTIONS: Record<string, number> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
};

/** Value and handlers of one slider. `perPixel` is how far a pixel moves it. */
export function useAdjustment(adjustment: Adjustment, perPixel: () => number) {
  const { min, max, step } = adjustment;
  const value = useEditor((state) => adjustment.get(state.params, asShotLight(state)));
  const initial = useEditor((state) => adjustment.initial(asShotLight(state)));
  const disabled = !useCanEdit();
  const start = useRef(value);

  const read = () => adjustment.get(editor.state.params, asShotLight(editor.state));
  const write = (next: number) => {
    if (!canEdit()) return;
    editor.setParams(adjustment.set(editor.state.params, next, asShotLight(editor.state)));
  };

  const commit = () => editor.commit(`${adjustment.label} ${adjustment.format(read())}`);

  const drag = useDrag({
    onStart: () => {
      start.current = read();
      return canEdit();
    },
    onMove: (dx) => {
      // The light of a shot may be outside of the slider.
      const from = Math.min(Math.max(start.current, min), max);
      write(snap(adjustment, from + dx * perPixel()));
    },
    onEnd: commit,
    onDoubleTap: () => {
      write(initial);
      commit();
    },
    onCancel: () => write(start.current),
  });

  return {
    value,
    initial,
    disabled,
    text: adjustment.format(value),
    isChanged: value !== initial,
    props: {
      role: 'slider',
      tabIndex: disabled ? -1 : 0,
      'aria-label': adjustment.label,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': value,
      'aria-valuetext': adjustment.format(value),
      'aria-disabled': disabled,
      ...drag,
      onKeyDown(event: KeyboardEvent) {
        const direction = DIRECTIONS[event.key];
        if (!direction || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        write(snap(adjustment, read() + direction * step * (event.shiftKey ? 10 : 1)));
      },
      // A key that is held is one step, like a drag.
      onKeyUp(event: KeyboardEvent) {
        if (DIRECTIONS[event.key]) commit();
      },
      onBlur: commit,
    },
  };
}
