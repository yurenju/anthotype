import { Dialog } from '@base-ui/react/dialog';
import { useState } from 'react';
import { withImporter } from '../../import/load.ts';
import { type Moving, useImports } from '../../import/status.ts';
import { describeEnd, describeInterrupted, describeLeftOut } from '../../lightroom/describe.ts';
import { Rows } from './LightroomRows.tsx';
import noteStyles from '../DeviceNotes.module.css';
import styles from './lightroom.module.css';

/** An import from Lightroom has stopped or ended, and nobody may have seen it. */
export function LightroomNews() {
  const moving = useImports(({ lightroom }) => lightroom);
  /** What someone has put off. The panel of the backup still has it. */
  const [later, setLater] = useState<string | null>(null);
  if (!moving) return null;
  if (moving.state === 'done') return <End moving={moving} />;
  const reason = `${moving.id} ${moving.state}`;
  if (!moving.isInterrupted || later === reason) return null;
  const { text, note } = describeInterrupted(moving);
  return (
    <div className={noteStyles.note} role="status">
      <span>
        {text}
        <small className={styles.hint}>{note}</small>
      </span>
      <button
        type="button"
        onClick={() => void withImporter((importer) => importer.resumeLightroom())}
      >
        繼續
      </button>
      <button type="button" onClick={() => setLater(reason)}>
        先不要
      </button>
    </div>
  );
}

function End({ moving }: { moving: Moving }) {
  const close = () => void withImporter((importer) => importer.tryForgetLightroom());
  const left = describeLeftOut('沒有匯入', moving.leftOut);
  return (
    <Dialog.Root open onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={noteStyles.backdrop} />
        <Dialog.Popup className={`${noteStyles.dialog} ${styles.end}`}>
          <Dialog.Title className={noteStyles.title}>Lightroom 的照片匯入好了</Dialog.Title>
          <Dialog.Description className={noteStyles.text}>{describeEnd(moving)}</Dialog.Description>
          {left && <Rows rows={[left]} />}
          <button type="button" onClick={close}>
            知道了
          </button>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
