import { useEffect, useRef, useState } from 'react';
import type { Adjustment } from '../adjustments.ts';
import { asShotLight, useCanEdit, useEditor } from '../app.ts';
import { Ruler } from './Ruler.tsx';
import styles from './Items.module.css';

/** A row to pick an adjustment from, and a ruler for the picked one. */
export function OneAtATime({ adjustments }: { adjustments: Adjustment[] }) {
  const [picked, setPicked] = useState(adjustments[0]);
  return (
    <div className={styles.content}>
      <div className={styles.items} role="group" aria-label="調整項目">
        {adjustments.map((adjustment) => (
          <Item
            key={adjustment.id}
            adjustment={adjustment}
            isPicked={adjustment === picked}
            onPick={() => setPicked(adjustment)}
          />
        ))}
      </div>
      {/* The key drops what is left of a drag on the last one. */}
      {picked && <Ruler key={picked.id} adjustment={picked} />}
    </div>
  );
}

/** Shows what the adjustment is at. */
export function Item(props: { adjustment: Adjustment; isPicked: boolean; onPick: () => void }) {
  const { adjustment, isPicked, onPick } = props;
  const value = useEditor((state) => adjustment.get(state.params, asShotLight(state)));
  const initial = useEditor((state) => adjustment.initial(asShotLight(state)));
  return (
    <ItemButton
      label={adjustment.label}
      value={adjustment.format(value)}
      isChanged={value !== initial}
      isPicked={isPicked}
      onPick={onPick}
    />
  );
}

export function ItemButton(props: {
  label: string;
  value: string;
  isChanged: boolean;
  isPicked: boolean;
  onPick: () => void;
}) {
  const { label, value, isChanged, isPicked, onPick } = props;
  const button = useRef<HTMLButtonElement>(null);
  const disabled = !useCanEdit();
  useEffect(() => {
    if (isPicked) button.current?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [isPicked]);
  return (
    <button
      ref={button}
      type="button"
      className={`${styles.item} ${isChanged ? styles.changed : ''}`}
      aria-pressed={isPicked}
      disabled={disabled}
      onClick={onPick}
    >
      {label}
      <small>{value}</small>
    </button>
  );
}
