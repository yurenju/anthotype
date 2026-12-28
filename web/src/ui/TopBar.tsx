import { History, Redo2, RotateCcw, SquareSplitHorizontal, Undo2 } from 'lucide-react';
import { useEffect } from 'react';
import { redo, reset, undo } from '../actions.ts';
import { canEdit, device, editor, showToast, useCanEdit, useEditor } from '../app.ts';
import { kindOf } from '../editor.ts';
import { initialParams, sameParams } from '../params.ts';
import { useStore } from '../store.ts';
import { ExportPanel } from './ExportPanel.tsx';
import { ICON } from './icon.ts';
import { Menu } from './Menu.tsx';
import type { FileSource } from './PhotoView.tsx';
import { Popup } from './Popup.tsx';
import { stepsPopup } from './steps-popup.ts';
import { StepList, SyncLine } from './Steps.tsx';
import styles from './TopBar.module.css';

/** The way back to where the photo was opened. */
export interface Done {
  isPossible: boolean;
  act: () => unknown;
}

interface Props {
  isDesktop: boolean;
  done: Done;
  source: FileSource;
}

export function TopBar({ isDesktop, done, source }: Props) {
  const ready = useCanEdit();
  const canUndo = useEditor(({ history }) => history.current > 0);
  const canRedo = useEditor(({ history }) => history.current < history.steps.length - 1);
  return (
    <header className={styles.bar}>
      {/* No arrow, which would look like the one for undo next to it. */}
      <button type="button" className={styles.done} disabled={!done.isPossible} onClick={done.act}>
        完成
      </button>
      <button
        type="button"
        className={styles.icon}
        aria-label="復原"
        title="復原"
        disabled={!ready || !canUndo}
        onClick={undo}
      >
        <Undo2 {...ICON} />
      </button>
      <button
        type="button"
        className={styles.icon}
        aria-label="重做"
        title="重做"
        disabled={!ready || !canRedo}
        onClick={redo}
      >
        <Redo2 {...ICON} />
      </button>
      {!isDesktop && <StepsButton />}
      <span className={styles.gap} />
      <CompareButton disabled={!ready} />
      {isDesktop && <ResetButton className={styles.button}>重設</ResetButton>}
      <ExportPanel className={styles.button} isDesktop={isDesktop} />
      {/* The library knows which file it is. */}
      <Menu className={styles.button} choose={device.isLibrary ? undefined : source} />
    </header>
  );
}

function StepsButton() {
  const open = useStore(stepsPopup, (state) => state.open);
  // Not open the next time either.
  useEffect(() => () => stepsPopup.set({ open: false }), []);
  return (
    <Popup
      trigger={
        <>
          <History {...ICON} />
          步驟
        </>
      }
      className={styles.button}
      title="步驟"
      align="start"
      open={open}
      onOpenChange={(open) => stepsPopup.set({ open })}
    >
      <SyncLine />
      <StepList />
      {/* The bar of a phone has no room for it. */}
      <div className={styles.below}>
        <ResetButton className={styles.wide}>重設成沒有修圖</ResetButton>
      </div>
    </Popup>
  );
}

function ResetButton({ className, children }: { className: string | undefined; children: string }) {
  const ready = useCanEdit();
  const isEdited = useEditor((state) => !sameParams(state.params, initialParams(kindOf(state))));
  return (
    <button type="button" className={className} disabled={!ready || !isEdited} onClick={reset}>
      <RotateCcw {...ICON} />
      {children}
    </button>
  );
}

const stopComparing = () => {
  if (!editor.state.comparing) return;
  editor.compare(false);
  showToast(null);
};
const startComparing = () => {
  if (!canEdit()) return;
  editor.compare(true);
  showToast('原圖');
};

/** Shows the unedited photo while it is held. */
function CompareButton({ disabled }: { disabled: boolean }) {
  // The button cannot end it when it is disabled or gone while held.
  useEffect(() => {
    if (disabled) stopComparing();
    return stopComparing;
  }, [disabled]);
  return (
    <button
      type="button"
      className={`${styles.button} ${styles.hold}`}
      title="按住看原圖"
      disabled={disabled}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        startComparing();
      }}
      onPointerUp={stopComparing}
      onPointerCancel={stopComparing}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter') startComparing();
      }}
      onKeyUp={stopComparing}
      onBlur={stopComparing}
      // A long touch would open the menu of the browser.
      onContextMenu={(event) => event.preventDefault()}
    >
      <SquareSplitHorizontal {...ICON} />
      比較
    </button>
  );
}
