import type { ReactNode } from 'react';
import { device, editor, soak, useDevice, useEditor } from '../../app.ts';
import { isCropping } from '../../crop-editing.ts';
import { closeNext } from '../../library/address.ts';
import { useEditing } from '../../library/edit-status.ts';
import { developer, session } from '../../library/edit.ts';
import { sameParams } from '../../params.ts';
import { useStore } from '../../store.ts';
import { EditScreen } from '../EditScreen.tsx';
import { FileThumbs } from './FileThumbs.tsx';
import { SwitchButton } from './PhotoStage.tsx';
import styles from './one-photo.module.css';

export { developer, device, session };

interface Props {
  id: string;
  isDesktop: boolean;
  /** The photo as the library shows it, until the engine has drawn it. */
  picture: ReactNode;
  /** How far the original is. */
  state: ReactNode;
  actions: ReactNode;
  hasPrevious: boolean;
  hasNext: boolean;
  onSwitch: (direction: -1 | 1) => void;
}

/** A photo of the library, as in the edit page. */
export function EditPhoto(props: Props) {
  const { id, isDesktop, picture, state, actions, hasPrevious, hasNext, onSwitch } = props;
  const isOpen = useEditing(({ photo, step }) => photo === id && step === 'open');
  // Until another file of the photo is there, the last one can still be seen.
  const isDrawn = useEditor(({ size, busy, keepsPlace }) => size !== null || (busy && keepsPlace));
  const hasProblem = useDevice((state) => (state.open?.problem ?? null) !== null);
  const hasError = useEditor((state) => state.error !== null && !state.busy);
  const cropping = useEditor(isCropping);
  const running = useStore(soak.store, (state) => state.running);
  // The test drives the editor, whichever photo it has.
  const canSwitch = (isThere: boolean) => isThere && !running;
  const switchBy = (direction: -1 | 1) => !running && onSwitch(direction);
  const isCovered = !isOpen || !(isDrawn || hasProblem || hasError);
  return (
    <EditScreen
      isDesktop={isDesktop}
      done={{ isPossible: !running, act: closeNext }}
      source={{ label: '再試一次', isPossible: true, act: session.restart }}
      actions={actions}
    >
      {isCovered && <div className={styles.cover}>{picture}</div>}
      {state}
      {!cropping && isOpen && <EditedFileThumbs id={id} />}
      {/* Swiping would get in the way of the controls, so a phone has none. */}
      {isDesktop && !cropping && (
        <>
          <SwitchButton direction={-1} isLast={!canSwitch(hasPrevious)} onSwitch={switchBy} />
          <SwitchButton direction={1} isLast={!canSwitch(hasNext)} onSwitch={switchBy} />
        </>
      )}
    </EditScreen>
  );
}

/** The one that is edited shows at once whether it has edits. */
function EditedFileThumbs({ id }: { id: string }) {
  const current = useEditing(({ file }) => file);
  const next = useEditing(({ switching }) => switching?.hash ?? null);
  const isEdited = useEditor(({ params, history }) => {
    const [first] = history.steps;
    return first !== undefined && !sameParams(params, first.params);
  });
  const isHidden = useEditor(() => editor.isChanging);
  return <FileThumbs {...{ id, current, next, isEdited, isHidden }} onSwitch={session.switchTo} />;
}
