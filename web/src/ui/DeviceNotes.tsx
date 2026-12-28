import { AlertDialog } from '@base-ui/react/alert-dialog';
import { retrySaving } from '../actions.ts';
import { device, editor, useDevice } from '../app.ts';
import { nameAuthor } from '../author.ts';
import type { Answer, DeletionNote, DeviceState, OpenPhoto, Question } from '../device/photos.ts';
import { describeBytes } from '../library/details.ts';
import { showSteps } from './steps-popup.ts';
import styles from './DeviceNotes.module.css';

const UNSAVED: Record<
  NonNullable<OpenPhoto['unsaved']>,
  { text: string; label: string; act: () => unknown }
> = {
  steps: { text: '剛才的調整沒有存起來', label: '再試一次', act: retrySaving },
  photo: { text: '這張照片沒有存起來', label: '再試一次', act: retrySaving },
  'no-storage': {
    text: '這個瀏覽器不能存照片，這張不會存起來',
    label: '知道了',
    act: () => device.dismiss(),
  },
};

/** Whether there is one above the photo. */
export const hasPhotoNote = ({ open }: DeviceState): boolean =>
  Boolean(open?.unsaved ?? open?.apart);

/** Stays above the photo as long as something is not stored, or until it is read. */
export function PhotoNote() {
  const unsaved = useDevice((state) => state.open?.unsaved ?? null);
  const apart = useDevice((state) => state.open?.apart ?? null);
  const note = unsaved && UNSAVED[unsaved];
  if (note) {
    return (
      <div className={`${styles.note} ${styles.overPhoto}`} role="alert">
        {note.text}
        <button type="button" onClick={note.act}>
          {note.label}
        </button>
      </div>
    );
  }
  if (!apart) return null;
  const look = () => {
    device.dismissApart();
    showSteps();
  };
  return (
    <div className={`${styles.note} ${styles.overPhoto}`} role="status">
      <span>{nameAuthor(apart, editor.author)}也改過這張，兩邊的步驟都留著</span>
      <button type="button" onClick={look}>
        看步驟
      </button>
    </div>
  );
}

function describeDeletion(note: DeletionNote): string {
  if (note.is === 'failed') return '沒有刪掉，照片都還在';
  if (note.is === 'elsewhere') return '正在另一個分頁修的照片不能刪';
  if (note.is === 'replaced') return '另一個分頁又存了同樣的照片，留著那一份';
  if (note.isStuck) return '沒有復原成功，可以再試一次';
  const text = `已刪除 ${note.photos} 張，空出 ${describeBytes(note.bytes)}`;
  if (note.elsewhere === 0) return text;
  return `${text}。${note.elsewhere} 張正在另一個分頁修，沒有刪`;
}

/** Below the list: what can be undone, and the photo that still has to be stored. */
export function ListNotes() {
  const deletion = useDevice((state) => state.deletion);
  // While someone selects, the line below says how much is missing.
  const waiting = useDevice((state) => (state.picks ? null : state.waiting));
  const missing = useDevice((state) => state.missing ?? 0);
  const canUndo = deletion?.is === 'deleted';
  return (
    <div className={styles.list} role="status">
      {deletion && (
        <div className={styles.note}>
          <span>{describeDeletion(deletion)}</span>
          <button type="button" onClick={canUndo ? device.undoDeletion : device.dismissDeletion}>
            {canUndo ? '復原' : '知道了'}
          </button>
        </div>
      )}
      {waiting !== null && (
        <div className={styles.note}>
          <span>
            {waiting} 還沒有存起來{missing > 0 && `，還差 ${describeBytes(missing)}`}
          </span>
          <button type="button" onClick={device.resume}>
            接著修
          </button>
        </div>
      )}
    </div>
  );
}

interface Texts {
  title: string;
  text: string;
  /** From top to bottom. The first one stands out. */
  answers: [label: string, answer: Answer][];
}

function textsOf(question: Question, missing: number | null, canDelete: boolean): Texts {
  if (question === 'full') {
    const amount = missing === null ? '' : `還差 ${describeBytes(missing)}。`;
    const once = '只在這次修它，關掉網頁後就不見了。';
    return {
      title: '空間不夠，存不下這張照片',
      text: amount + (canDelete ? `可以先刪掉一些修完的照片，或${once}` : `可以${once}`),
      answers: [
        ...(canDelete ? [['刪除照片', 'delete'] satisfies [string, Answer]] : []),
        ['這次先修，不存', 'yes'],
        ['取消', 'no'],
      ],
    };
  }
  // The one that loses nothing comes first.
  if (question === 'drop') {
    return {
      title: '還沒有存的調整會不見',
      text: '剛才那張照片在等空間，它的調整還沒有存起來。',
      answers: [
        ['留著它', 'no'],
        ['不存，繼續', 'yes'],
      ],
    };
  }
  return {
    title: '離開之後調整會不見',
    text: '這張照片的調整沒有存起來。需要的話，可以先匯出。',
    answers: [
      ['留在這張照片', 'no'],
      ['不存，離開', 'yes'],
    ],
  };
}

/** What only someone can decide. Escape is a no. */
export function DeviceQuestion() {
  const question = useDevice((state) => state.question);
  if (!question) return null;
  return (
    <AlertDialog.Root open onOpenChange={() => device.answer('no')}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={styles.backdrop} />
        <AlertDialog.Popup className={styles.dialog}>
          <Asked question={question} />
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function Asked({ question }: { question: Question }) {
  const missing = useDevice((state) => state.missing);
  const canDelete = useDevice((state) => (state.photos?.length ?? 0) > 0);
  const { title, text, answers } = textsOf(question, missing, canDelete);
  return (
    <>
      <AlertDialog.Title className={styles.title}>{title}</AlertDialog.Title>
      <AlertDialog.Description className={styles.text}>{text}</AlertDialog.Description>
      {answers.map(([label, answer]) => (
        <button key={answer} type="button" onClick={() => device.answer(answer)}>
          {label}
        </button>
      ))}
    </>
  );
}
