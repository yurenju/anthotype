import type { CSSProperties } from 'react';
import { useCanEdit, useEditor } from '../app.ts';
import { selectColor, useMixEditing } from '../color-mix-editing.ts';
import { COLOR_NAMES, isChanged, MIX_AMOUNTS, mixAdjustment } from '../color-mix.ts';
import { MIX_COLORS, type MixColor } from '../params.ts';
import { Slider } from './Slider.tsx';
import styles from './ColorMix.module.css';

/** The mix in the desktop panel, below the other colors. */
export function ColorMixPanel() {
  const color = useMixEditing((state) => state.color);
  return (
    <div role="group" aria-label="混色">
      <h3 className={styles.heading}>混色：{COLOR_NAMES[color]}</h3>
      <ColorDots />
      {MIX_AMOUNTS.map(({ id }) => (
        // The key drops what is left of a drag on another color.
        <Slider key={`${color}-${id}`} adjustment={mixAdjustment(color, id)} />
      ))}
    </div>
  );
}

/** To pick one of the eight colors. */
export function ColorDots() {
  return (
    <div className={styles.dots} role="group" aria-label="混色的顏色">
      {MIX_COLORS.map((color) => (
        <Dot key={color} color={color} />
      ))}
    </div>
  );
}

function Dot({ color }: { color: MixColor }) {
  const disabled = !useCanEdit();
  const isPicked = useMixEditing((state) => state.color === color);
  const changed = useEditor((state) => isChanged(state.params.colorMix[color]));
  const name = `${COLOR_NAMES[color]}${changed ? '，已調整' : ''}`;
  return (
    <button
      type="button"
      className={`${styles.dot} ${changed ? styles.changed : ''}`}
      style={{ '--mix': `var(--mix-${color})` } as CSSProperties}
      aria-label={name}
      title={name}
      aria-pressed={isPicked}
      disabled={disabled}
      onClick={() => selectColor(color)}
    />
  );
}
