import { Dialog } from '@base-ui/react/dialog';
import { useState } from 'react';
import { cleanAlbumName, MAX_ALBUM_NAME } from '../../../../shared/albums.ts';
import { createAlbum, newAlbum } from '../../albums/here.ts';
import { nameFor } from '../../albums/names.ts';
import { library } from '../../library/library.ts';
import noteStyles from '../DeviceNotes.module.css';
import styles from './albums.module.css';

const close = () => newAlbum.set({ ids: null });

function suggestName(ids: readonly string[]): string {
  const { list } = library.state;
  const places = list?.indexesOf(ids).filter((index) => index >= 0) ?? [];
  if (!list || places.length === 0) return '';
  const times = places.map((index) => list.takenAt[index] ?? 0);
  // Not all of them as arguments, because there may be thousands.
  return nameFor(
    times.reduce((first, time) => Math.min(first, time)),
    times.reduce((last, time) => Math.max(last, time)),
  );
}

/** Asks for the name of a new album with these photos. */
export function NewAlbum({ ids }: { ids: readonly string[] }) {
  const [text, setText] = useState(() => suggestName(ids));
  const name = cleanAlbumName(text);
  return (
    <Dialog.Root open onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={noteStyles.backdrop} />
        <Dialog.Popup className={noteStyles.dialog}>
          <Dialog.Title className={noteStyles.title}>新相簿</Dialog.Title>
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              if (!name) return;
              close();
              createAlbum(name, ids);
            }}
          >
            <input
              className={styles.name}
              aria-label="相簿名稱"
              placeholder="相簿名稱"
              maxLength={MAX_ALBUM_NAME}
              value={text}
              autoComplete="off"
              enterKeyHint="done"
              // So that typing replaces it.
              onFocus={(event) => event.target.select()}
              onChange={(event) => setText(event.target.value)}
            />
            <button type="submit" disabled={!name}>
              建立
            </button>
            <button type="button" onClick={close}>
              取消
            </button>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
