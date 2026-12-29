import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useRef, useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { announce } from '../../import/status.ts';
import { describeErased, describeErasing, eraseQuestion } from '../../library/erase-question.ts';
import { tryErasePhotos } from '../../library/erasing-here.ts';
import { library } from '../../library/library.ts';
import { ErrorNote } from '../login/ErrorNote.tsx';
import noteStyles from '../DeviceNotes.module.css';

const close = () => eraseQuestion.set({ ids: null });

/** Asks before photos are deleted for good. */
export function ErasePhotos({ ids }: { ids: readonly string[] }) {
  const [isRunning, setRunning] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  // What it says must not change while someone reads it.
  const [{ title, text }] = useState(() => describeErasing(ids, library.state));
  const cancel = useRef<HTMLButtonElement>(null);
  const erase = async () => {
    setRunning(true);
    setError(null);
    const result = await tryErasePhotos(ids);
    setRunning(false);
    if (!result.ok) return setError(result.error);
    announce(describeErased(result.value.erased, result.value.refused));
    close();
  };
  return (
    <AlertDialog.Root open onOpenChange={(next) => !next && !isRunning && close()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={noteStyles.backdrop} />
        <AlertDialog.Popup className={noteStyles.dialog} initialFocus={cancel}>
          <AlertDialog.Title className={noteStyles.title}>{title}</AlertDialog.Title>
          <AlertDialog.Description className={noteStyles.text}>{text}</AlertDialog.Description>
          <button type="button" disabled={isRunning} onClick={erase}>
            {isRunning ? '刪除中…' : '永久刪除'}
          </button>
          <button type="button" ref={cancel} disabled={isRunning} onClick={close}>
            取消
          </button>
          {error && <ErrorNote error={error} />}
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
