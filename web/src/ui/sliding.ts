import type { KeyboardEvent } from 'react';
import { type Adjustment, snap } from '../adjustments.ts';
import { asShotLight, canEdit, editor, soak } from '../app.ts';
import { dragEvents, newDrag } from './drag.ts';

const DIRECTIONS: Record<string, number> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
};

/** What is remembered between the events of one slider. */
export const newSliding = () => ({
  start: 0,
  /** What may have changed something that is no step yet. */
  pending: null as 'drag' | 'keys' | null,
  drag: newDrag(),
});

/**
 * How a slider changes the photo, and when that is a step. `perPixel` is how far
 * a pixel moves it. `finish` is for when the slider goes away in the middle.
 */
export function slidingEvents(
  sliding: ReturnType<typeof newSliding>,
  adjustment: Adjustment,
  perPixel: () => number,
) {
  const { min, max, step } = adjustment;
  const read = () => adjustment.get(editor.state.params, asShotLight(editor.state));
  const set = (next: number) =>
    editor.setParams(adjustment.set(editor.state.params, next, asShotLight(editor.state)));
  const write = (next: number) => {
    if (canEdit()) set(next);
  };
  const commit = () => {
    sliding.pending = null;
    editor.commit(`${adjustment.name ?? adjustment.label} ${adjustment.format(read())}`);
  };
  // Losing the focus in any other case must not end the drag of something else.
  const commitTyping = () => {
    if (sliding.pending === 'keys') commit();
  };

  const drag = dragEvents(sliding.drag, {
    onStart: () => {
      if (!canEdit()) return false;
      sliding.start = read();
      sliding.pending = 'drag';
      return true;
    },
    onMove: (dx) => {
      // The light of a shot may be outside of the slider.
      const from = Math.min(Math.max(sliding.start, min), max);
      write(snap(adjustment, from + dx * perPixel()));
    },
    onEnd: commit,
    onDoubleTap: () => {
      write(adjustment.initial(asShotLight(editor.state)));
      commit();
    },
    onTap: () => {
      sliding.pending = null;
    },
    onCancel: () => {
      sliding.pending = null;
      // Also while another file is decoded, which waits for the end of the drag.
      if (editor.state.photo && !soak.store.get().running) set(sliding.start);
    },
    onLost: () => {
      sliding.pending = null;
    },
  });

  return {
    finish: () => {
      if (sliding.pending) commit();
    },
    events: {
      ...drag,
      onKeyDown(event: KeyboardEvent) {
        if (event.ctrlKey || event.metaKey || event.altKey || !canEdit()) return;
        const direction = DIRECTIONS[event.key];
        const next = direction
          ? read() + direction * step * (event.shiftKey ? 10 : 1)
          : ({ Home: min, End: max } as Record<string, number>)[event.key];
        if (next === undefined) return;
        event.preventDefault();
        sliding.pending ??= 'keys';
        write(snap(adjustment, next));
      },
      // A key that is held is one step, like a drag.
      onKeyUp: commitTyping,
      onBlur: commitTyping,
    },
  };
}
