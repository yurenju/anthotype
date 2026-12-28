import { hasNewVersion } from '../offline/describe-update.ts';
import { updater, useUpdate } from '../offline/updates.ts';
import { Store } from '../store.ts';
import styles from './Menu.module.css';

/** The dialogs outlive the menus, see library/Versions.tsx. */
export const versions = new Store<{ open: 'version' | 'reset' | null }>({ open: null });

/** Which version this is. It looks for a newer one at once. */
export function VersionRow({ onOpen }: { onOpen: () => void }) {
  const hasNew = useUpdate((state) => hasNewVersion(state, __COMMIT__));
  const open = () => {
    onOpen();
    versions.set({ open: 'version' });
    void updater.check();
  };
  return (
    <button type="button" className={styles.row} onClick={open}>
      版本
      <span className={styles.note}>{hasNew ? '有新版本' : __COMMIT__}</span>
    </button>
  );
}
