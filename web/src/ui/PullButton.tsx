import { Pointer } from 'lucide-react';
import { useEffect } from 'react';
import { useCanEdit } from '../app.ts';
import { type PullTarget, pullTitle, setPullable, togglePulling, usePulling } from '../pulling.ts';
import { ICON } from './icon.ts';
import styles from './PullButton.module.css';

/** Lets drags on the photo change something, as long as this button can be seen. */
export function PullButton({ target }: { target: PullTarget }) {
  const disabled = !useCanEdit();
  const isOn = usePulling((state) => state.chosen === target);
  useEffect(() => {
    setPullable(target, true);
    return () => setPullable(target, false);
  }, [target]);
  return (
    <button
      type="button"
      className={styles.button}
      aria-label="在照片上拉"
      title={pullTitle(target)}
      aria-pressed={isOn}
      disabled={disabled}
      onClick={() => togglePulling(target)}
    >
      <Pointer {...ICON} />
    </button>
  );
}
