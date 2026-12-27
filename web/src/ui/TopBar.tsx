import { RotateCcw } from 'lucide-react';
import { editor, useCanEdit, useEditor } from '../app.ts';
import { defaultParams, sameParams } from '../params.ts';
import { ICON } from './icon.ts';
import { Menu } from './Menu.tsx';
import styles from './TopBar.module.css';

export function TopBar(props: { canChoose: boolean; onChoose: () => void }) {
  const canEdit = useCanEdit();
  const isEdited = useEditor((state) => !sameParams(state.params, defaultParams()));
  return (
    <header className={styles.bar}>
      <span className={styles.gap} />
      <button
        type="button"
        className={styles.button}
        disabled={!canEdit || !isEdited}
        onClick={() => editor.setParams(defaultParams())}
      >
        <RotateCcw {...ICON} />
        重設
      </button>
      <Menu className={styles.button} {...props} />
    </header>
  );
}
