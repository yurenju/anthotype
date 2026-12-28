import { ArrowLeft, History, Redo2, RotateCcw, SquareSplitHorizontal, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { redo, reset, undo } from '../actions.ts';
import { canEdit, device, editor, showToast, useCanEdit, useDevice, useEditor } from '../app.ts';
import { defaultParams, sameParams } from '../params.ts';
import { ExportPanel } from './ExportPanel.tsx';
import { ICON } from './icon.ts';
import { Menu } from './Menu.tsx';
import { Popup } from './Popup.tsx';
import { StepList } from './Steps.tsx';
import styles from './TopBar.module.css';

interface Props {
  isDesktop: boolean;
  canChoose: boolean;
  onChoose: () => void;
}

export function TopBar({ isDesktop, canChoose, onChoose }: Props) {
  const ready = useCanEdit();
  // The chart does not come from the list.
  const hasList = useDevice((state) => state.open !== null);
  const canUndo = useEditor(({ history }) => history.current > 0);
  const canRedo = useEditor(({ history }) => history.current < history.steps.length - 1);
  return (
    <header className={styles.bar}>
      <button
        type="button"
        className={styles.icon}
        aria-label="回到照片清單"
        title="回到照片清單"
        disabled={!canChoose || !hasList}
        onClick={device.close}
      >
        <ArrowLeft {...ICON} />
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
      <Menu className={styles.button} choose={{ isPossible: canChoose, onChoose }} />
    </header>
  );
}

function StepsButton() {
  const [open, setOpen] = useState(false);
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
      onOpenChange={setOpen}
    >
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
  const isEdited = useEditor((state) => !sameParams(state.params, defaultParams()));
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
