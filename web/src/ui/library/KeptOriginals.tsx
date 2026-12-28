import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import type { Cleared } from '../../device/kept.ts';
import { announce } from '../../import/status.ts';
import { describeBytes } from '../../library/details.ts';
import { kept } from '../../library/kept.ts';
import { countKept, useSyncing } from '../../sync/status.ts';
import { ErrorNote } from '../login/ErrorNote.tsx';
import noteStyles from '../DeviceNotes.module.css';
import menuStyles from '../Menu.module.css';

/** How much is here. In the menu, where someone looks for space. */
export function KeptRow({ onOpen }: { onOpen: () => void }) {
  const photos = useSyncing((status) => countKept(status).photos);
  const bytes = useSyncing((status) => countKept(status).bytes);
  return (
    <button type="button" className={menuStyles.row} disabled={photos === 0} onClick={onOpen}>
      留在這台裝置的原檔
      <span className={menuStyles.note}>
        {photos === 0 ? '沒有' : `${photos} 張，${describeBytes(bytes)}`}
      </span>
    </button>
  );
}

const describe = ({ photos, bytes }: Cleared): string =>
  `清掉 ${photos} 張，空出 ${describeBytes(bytes)}`;

export function ClearKept({ open, onClose }: { open: boolean; onClose: () => void }) {
  // What has begun cannot be taken back, and someone should see how it ends.
  const [isRunning, setRunning] = useState(false);
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !next && !isRunning && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={noteStyles.backdrop} />
        <AlertDialog.Popup className={noteStyles.dialog}>
          <Question {...{ isRunning, setRunning, onClose }} />
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

interface Props {
  isRunning: boolean;
  setRunning: (isRunning: boolean) => void;
  onClose: () => void;
}

function Question({ isRunning, setRunning, onClose }: Props) {
  const [error, setError] = useState<AppError | null>(null);
  const [cleared, setCleared] = useState<Cleared | null>(null);
  const clear = async () => {
    setRunning(true);
    const result = await kept.tryClear();
    setRunning(false);
    if (!result.ok) return setError(result.error);
    if (result.value.left > 0) return setCleared(result.value);
    announce(describe(result.value));
    onClose();
  };
  if (cleared) {
    return (
      <>
        <AlertDialog.Title className={noteStyles.title}>
          {cleared.photos > 0 ? describe(cleared) : '現在沒有可以清掉的原檔'}
        </AlertDialog.Title>
        <AlertDialog.Description className={noteStyles.text}>
          {cleared.left} 張還留著，因為還沒同步、還沒備份，或是正在打開。
        </AlertDialog.Description>
        <button type="button" onClick={onClose}>
          知道了
        </button>
      </>
    );
  }
  return (
    <>
      <AlertDialog.Title className={noteStyles.title}>清掉留在這台裝置的原檔？</AlertDialog.Title>
      <AlertDialog.Description className={noteStyles.text}>
        雲端都有這些原檔和修圖的步驟，要修的時候會再下載。還沒同步的不會清掉。
      </AlertDialog.Description>
      <button type="button" disabled={isRunning} onClick={clear}>
        {isRunning ? '清掉中…' : '清掉'}
      </button>
      <button type="button" disabled={isRunning} onClick={onClose}>
        取消
      </button>
      {error && <ErrorNote error={error} />}
    </>
  );
}
