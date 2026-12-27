import { type KeyboardEvent, useEffect, useRef } from 'react';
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
  /** What may have changed something that is no step yet. */
  const pending = useRef<'drag' | 'keys' | null>(null);

  const read = () => adjustment.get(editor.state.params, asShotLight(editor.state));
  const write = (next: number) => {
    if (!canEdit()) return;
    editor.setParams(adjustment.set(editor.state.params, next, asShotLight(editor.state)));
  };

  const commit = () => {
    pending.current = null;
    editor.commit(`${adjustment.label} ${adjustment.format(read())}`);
  };
  // Losing the focus in any other case must not end the drag of something else.
  const commitTyping = () => {
    if (pending.current === 'keys') commit();
  };
  // Such as another page of the panel in the middle of a drag.
  const commitPending = useRef(() => {});
  useEffect(() => {
    commitPending.current = () => {
      if (pending.current) commit();
    };
  });
  useEffect(() => () => commitPending.current(), []);

  const drag = useDrag({
    onStart: () => {
      if (!canEdit()) return false;
      start.current = read();
      pending.current = 'drag';
      return true;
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
    onTap: () => {
      pending.current = null;
    },
    onCancel: () => {
      pending.current = null;
      write(start.current);
    },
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
        if (event.ctrlKey || event.metaKey || event.altKey || !canEdit()) return;
        const direction = DIRECTIONS[event.key];
        const next = direction
          ? read() + direction * step * (event.shiftKey ? 10 : 1)
          : ({ Home: min, End: max } as Record<string, number>)[event.key];
        if (next === undefined) return;
        event.preventDefault();
        pending.current ??= 'keys';
        write(snap(adjustment, next));
      },
      // A key that is held is one step, like a drag.
      onKeyUp: commitTyping,
      onBlur: commitTyping,
    },
  };
}
