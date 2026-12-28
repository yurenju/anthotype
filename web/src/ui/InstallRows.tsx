import type { OfflineState } from '../offline/offline.ts';
import { offline, useOffline } from '../offline/this-page.ts';
import styles from './Menu.module.css';

const OFFLINE_TEXTS: Record<OfflineState['files'], string> = {
  preparing: '準備中',
  ready: '可以打開和修圖',
  unavailable: '還不能用',
};

/** Whether the page opens without a network. Nothing to press. */
export function OfflineRow() {
  const files = useOffline((state) => state.files);
  return (
    <div className={styles.row}>
      沒有網路時
      <span className={styles.note} role="status">
        {OFFLINE_TEXTS[files]}
      </span>
    </div>
  );
}

/** Only where the browser can install it, and has not done it yet. */
export function InstallRow({ onDone }: { onDone: () => void }) {
  const canInstall = useOffline((state) => state.canInstall);
  if (!canInstall) return null;
  return (
    <button
      type="button"
      className={styles.row}
      onClick={() => {
        void offline.install();
        onDone();
      }}
    >
      安裝成 app
    </button>
  );
}
