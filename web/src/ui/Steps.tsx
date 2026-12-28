import { CloudCheck, CloudOff, CloudUpload } from 'lucide-react';
import { Fragment, useEffect, useRef } from 'react';
import { showStep } from '../actions.ts';
import { device, editor, useCanEdit, useDevice, useEditor } from '../app.ts';
import { askForLogin, useCloud } from '../cloud/api.ts';
import { headSteps } from '../step-groups.ts';
import { isSynced } from '../sync/state.ts';
import { describeSync, type SyncText, useSyncing } from '../sync/status.ts';
import { ICON } from './icon.ts';
import styles from './Steps.module.css';

export function StepsPanel() {
  return (
    <nav id="steps" className={styles.panel} aria-label="步驟">
      <h2>步驟</h2>
      <SyncLine />
      <StepList />
    </nav>
  );
}

const ICONS = {
  done: <CloudCheck {...ICON} />,
  sending: <CloudUpload {...ICON} />,
  waiting: <CloudOff {...ICON} />,
};

/** Null when there is nothing to say: in the edit page, or before the first step. */
function useSyncText(): SyncText | null {
  const id = useDevice(({ open }) => open?.id ?? null);
  const isUnsaved = useDevice(({ open }) => (open?.unsaved ?? null) !== null);
  const stored = useDevice(({ photos }) => photos?.find((photo) => photo.id === id));
  const history = useEditor((state) => state.history);
  const problem = useSyncing(({ problems, trouble }) => (id && problems.get(id)) || trouble);
  const isExpired = useCloud((cloud) => cloud.expired);
  // Another note says that they are not even here.
  if (!device.isLibrary || isUnsaved) return null;
  if (history.steps.length === 1 && !stored?.sync?.write) return null;
  const isDone = stored !== undefined && device.isStored && isSynced(stored);
  return describeSync(isDone, isExpired ? 'LOGIN_REQUIRED' : problem);
}

/** Whether other devices can have the steps. */
export function SyncLine() {
  const status = useSyncText();
  return (
    // Every step is sent, which nobody wants to hear each time.
    <div
      id="sync"
      className={styles.sync}
      aria-live={status?.icon === 'waiting' ? 'polite' : 'off'}
    >
      {status && ICONS[status.icon]}
      {status?.text}
      {status?.needsLogin && (
        <button type="button" onClick={askForLogin}>
          登入
        </button>
      )}
    </div>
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
  const heads = headSteps(steps, editor.author);
  return (
    <ol className={styles.list} reversed>
      {steps
        .map((step, i) => (
          <Fragment key={step.id}>
            {/* The list is upside down, so the last one of a group comes first. */}
            {heads && heads[i] !== heads[i + 1] && <li className={styles.head}>{heads[i]}</li>}
            <li>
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
          </Fragment>
        ))
        .toReversed()}
    </ol>
  );
}
