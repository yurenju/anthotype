import { useEffect, useRef } from 'react';
import { showStep } from '../actions.ts';
import { useCanEdit, useEditor } from '../app.ts';
import styles from './Steps.module.css';

export function StepsPanel() {
  return (
    <nav className={styles.panel} aria-label="步驟">
      <h2>步驟</h2>
      <StepList />
    </nav>
  );
}

/** All steps, the newest on top. */
export function StepList() {
  const { steps, current } = useEditor((state) => state.history);
  const hasPhoto = useEditor((state) => state.photo !== null);
  const ready = useCanEdit();
  const shown = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    shown.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  if (!hasPhoto) return null;
  return (
    <ol className={styles.list} reversed>
      {steps
        .map((step, i) => (
          // Steps are only added and dropped at the end, so the index stays the same.
          <li key={i}>
            <button
              ref={i === current ? shown : undefined}
              type="button"
              className={styles.step}
              aria-current={i === current ? 'step' : undefined}
              disabled={!ready}
              onClick={() => showStep(i)}
            >
              <span>{step.name}</span>
              {i > current && <small>已復原</small>}
            </button>
          </li>
        ))
        .toReversed()}
    </ol>
  );
}
