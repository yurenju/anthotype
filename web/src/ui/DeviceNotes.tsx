import { AlertDialog } from '@base-ui/react/alert-dialog';
import { retrySaving } from '../actions.ts';
import { device, useDevice } from '../app.ts';
import type { OpenPhoto, Question } from '../device/photos.ts';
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

/** Stays above the photo as long as something is not stored. */
export function UnsavedNote() {
  const unsaved = useDevice((state) => state.open?.unsaved ?? null);
  const note = unsaved && UNSAVED[unsaved];
  if (!note) return null;
  return (
    <div className={styles.note} role="alert">
      {note.text}
      <button type="button" onClick={note.act}>
        {note.label}
      </button>
    </div>
  );
}

interface Texts {
  title: string;
  text: string;
  yes: string;
  no: string;
}
const QUESTIONS: Record<Question, Texts> = {
  full: {
    title: '空間不夠，存不下這張照片',
    text: '可以只在這次修它，關掉網頁後就不見了。',
    yes: '這次先修，不存',
    no: '取消',
  },
  leave: {
    title: '離開之後調整會不見',
    text: '這張照片的調整沒有存起來。需要的話，可以先匯出。',
    yes: '不存，離開',
    no: '留在這張照片',
  },
};

/** What only someone can decide. Escape is a no. */
export function DeviceQuestion() {
  const question = useDevice((state) => state.question);
  if (!question) return null;
  return (
    <AlertDialog.Root open onOpenChange={() => device.answer(false)}>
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
  const { title, text, yes, no } = QUESTIONS[question];
  const buttons = [
    { label: yes, isYes: true },
    { label: no, isYes: false },
  ];
  // The one that loses nothing comes first.
  if (question === 'leave') buttons.reverse();
  return (
    <>
      <AlertDialog.Title className={styles.title}>{title}</AlertDialog.Title>
      <AlertDialog.Description className={styles.text}>{text}</AlertDialog.Description>
      {buttons.map(({ label, isYes }) => (
        <button key={label} type="button" onClick={() => device.answer(isYes)}>
          {label}
        </button>
      ))}
    </>
  );
}
