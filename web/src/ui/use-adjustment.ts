import { useEffect, useRef, useState } from 'react';
import type { Adjustment } from '../adjustments.ts';
import { asShotLight, useCanEdit, useEditor } from '../app.ts';
import { newSliding, slidingEvents } from './sliding.ts';

/** Value and handlers of one slider. `perPixel` is how far a pixel moves it. */
export function useAdjustment(adjustment: Adjustment, perPixel: () => number) {
  const { min, max } = adjustment;
  const value = useEditor((state) => adjustment.get(state.params, asShotLight(state)));
  const initial = useEditor((state) => adjustment.initial(asShotLight(state)));
  const disabled = !useCanEdit();
  const [sliding] = useState(newSliding);
  const { finish, events } = slidingEvents(sliding, adjustment, perPixel);

  // Such as another page of the panel in the middle of a drag.
  const lastFinish = useRef(finish);
  useEffect(() => {
    lastFinish.current = finish;
  });
  useEffect(() => () => lastFinish.current(), []);

  return {
    value,
    initial,
    disabled,
    text: adjustment.format(value),
    isChanged: value !== initial,
    props: {
      role: 'slider',
      tabIndex: disabled ? -1 : 0,
      'aria-label': adjustment.of ? `${adjustment.of} ${adjustment.label}` : adjustment.label,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': value,
      'aria-valuetext': adjustment.format(value),
      'aria-disabled': disabled,
      ...events,
    },
  };
}
