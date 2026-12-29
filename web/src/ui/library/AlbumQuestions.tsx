import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog } from '@base-ui/react/dialog';
import { useRef, useState } from 'react';
import { cleanAlbumName, MAX_ALBUM_NAME } from '../../../../shared/albums.ts';
import { createAlbum, removeAlbum, renameAlbum } from '../../albums/here.ts';
import { nameFor } from '../../albums/names.ts';
import { type AlbumQuestion, albumQuestion, askNothing as close } from '../../albums/question.ts';
import { albums } from '../../albums/this-page.ts';
import { describeAmount } from '../../library/dates.ts';
import { library } from '../../library/library.ts';
import { previews } from '../../library/previews.ts';
import { shown } from '../../library/showing.ts';
import { startAtTop } from './AlbumsPage.tsx';
import noteStyles from '../DeviceNotes.module.css';
import styles from './albums.module.css';

/** Otherwise to what had the focus before. */
const focusAfter = () => {
  const { from } = albumQuestion.get();
  return from?.isConnected ? from : true;
};

function suggestName(ids: readonly string[]): string {
  const { list } = library.state;
  const { opened } = previews.store.get();
  const places = list?.indexesOf(ids);
  const times = ids.flatMap((id, i) => {
    // The list may not have come as far as a photo that is open.
    const time = list?.takenAt[places?.[i] ?? -1] ?? opened.get(id)?.photo?.takenAt;
    return time === undefined ? [] : [time];
  });
  if (times.length === 0) return '';
  // Not all of them as arguments, because there may be thousands.
  return nameFor(
    times.reduce((first, time) => Math.min(first, time)),
    times.reduce((last, time) => Math.max(last, time)),
  );
}

export function AskAboutAlbum({ question }: { question: AlbumQuestion }) {
  if (question.about === 'removal') return <RemoveAlbum id={question.album} />;
  if (question.about === 'name') {
    const { album } = question;
    return (
      <NameAlbum
        title="改名稱"
        action="改好了"
        suggest={() => albums.state.albums.get(album)?.name ?? ''}
        onDone={(name) => renameAlbum(album, name)}
      />
    );
  }
  const { ids } = question;
  return (
    <NameAlbum
      title="新相簿"
      action="建立"
      suggest={() => suggestName(ids)}
      onDone={(name) => {
        if (ids.length === 0) startAtTop();
        createAlbum(name, ids);
      }}
    />
  );
}

interface NameProps {
  title: string;
  action: string;
  suggest: () => string;
  onDone: (name: string) => void;
}

function NameAlbum({ title, action, suggest, onDone }: NameProps) {
  const [text, setText] = useState(suggest);
  const name = cleanAlbumName(text);
  return (
    <Dialog.Root open onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={noteStyles.backdrop} />
        <Dialog.Popup className={noteStyles.dialog} finalFocus={focusAfter}>
          <Dialog.Title className={noteStyles.title}>{title}</Dialog.Title>
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              if (!name) return;
              close();
              onDone(name);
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
              {action}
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

function describeRemoval(id: string) {
  const { all, isComplete } = shown.state;
  const photos = all?.length ?? 0;
  const which = !isComplete ? '裡面的照片' : `裡面的 ${describeAmount(photos)}照片`;
  return {
    title: `刪除「${albums.state.albums.get(id)?.name ?? '相簿'}」？`,
    text:
      isComplete && photos === 0 ? '裡面沒有照片。' : `${which}不會刪除，仍然在「全部照片」裡。`,
  };
}

/** Asks before the open album is deleted. */
function RemoveAlbum({ id }: { id: string }) {
  // What it says must not change while someone reads it.
  const [{ title, text }] = useState(() => describeRemoval(id));
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog.Root open onOpenChange={(next) => !next && close()}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={noteStyles.backdrop} />
        <AlertDialog.Popup
          className={noteStyles.dialog}
          initialFocus={cancel}
          finalFocus={focusAfter}
        >
          <AlertDialog.Title className={`${noteStyles.title} ${styles.question}`}>
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description className={noteStyles.text}>{text}</AlertDialog.Description>
          <button
            type="button"
            onClick={() => {
              close();
              removeAlbum(id);
            }}
          >
            刪除相簿
          </button>
          <button type="button" ref={cancel} onClick={close}>
            取消
          </button>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
