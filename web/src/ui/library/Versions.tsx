import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { describeLatest, hasNewVersion } from '../../offline/describe-update.ts';
import { updater, useUpdate } from '../../offline/updates.ts';
import { useStore } from '../../store.ts';
import { ICON } from '../icon.ts';
import { versions } from '../VersionRow.tsx';
import noteStyles from '../DeviceNotes.module.css';
import dialogStyles from '../login/login.module.css';

const close = () => versions.set({ open: null });

/** What the menu opens. */
export function Versions() {
  const open = useStore(versions, (state) => state.open);
  return (
    <>
      <Dialog.Root open={open === 'version'} onOpenChange={(next) => !next && close()}>
        <Dialog.Portal>
          <Dialog.Backdrop className={dialogStyles.backdrop} />
          <Dialog.Popup className={dialogStyles.dialog}>
            <Dialog.Title className={dialogStyles.dialogTitle}>版本</Dialog.Title>
            <Dialog.Close className={dialogStyles.close} aria-label="關閉" title="關閉">
              <X {...ICON} />
            </Dialog.Close>
            <Version />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      <AlertDialog.Root open={open === 'reset'} onOpenChange={(next) => !next && close()}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className={noteStyles.backdrop} />
          <AlertDialog.Popup className={noteStyles.dialog}>
            <Reset />
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}

function subscribeToNetwork(work: () => void): () => void {
  addEventListener('online', work);
  addEventListener('offline', work);
  return () => {
    removeEventListener('online', work);
    removeEventListener('offline', work);
  };
}

function Version() {
  const state = useUpdate((state) => state);
  const isOnline = useSyncExternalStore(subscribeToNetwork, () => navigator.onLine);
  const isBusy = state.step !== 'idle';
  const isReady = state.files === 'ready' && hasNewVersion(state, __COMMIT__);
  const update = () => {
    close();
    void updater.update();
  };
  return (
    <>
      <p className={dialogStyles.note}>目前版本 {__COMMIT__}</p>
      <p className={dialogStyles.note} role="status">
        {describeLatest(state, __COMMIT__)}
      </p>
      {isReady ? (
        <button type="button" className={dialogStyles.primary} disabled={isBusy} onClick={update}>
          更新
        </button>
      ) : (
        <button
          type="button"
          className={dialogStyles.primary}
          disabled={state.latest === 'checking' || state.files === 'loading'}
          onClick={() => void updater.check()}
        >
          檢查更新
        </button>
      )}
      <button
        type="button"
        className={dialogStyles.secondary}
        // The program has to come from the server again.
        disabled={!isOnline || state.latest === 'unreachable' || isBusy}
        onClick={() => versions.set({ open: 'reset' })}
      >
        強制重設
      </button>
    </>
  );
}

function Reset() {
  const reset = () => {
    close();
    void updater.reset();
  };
  return (
    <>
      <AlertDialog.Title className={noteStyles.title}>清除程式並重新載入？</AlertDialog.Title>
      <AlertDialog.Description className={noteStyles.text}>
        卡在舊版時才需要。只清掉這台裝置上的程式檔案，照片、修圖的步驟和等著上傳的檔案都不受影響。
      </AlertDialog.Description>
      <button type="button" onClick={reset}>
        清除並重新載入
      </button>
      <button type="button" onClick={close}>
        取消
      </button>
    </>
  );
}
