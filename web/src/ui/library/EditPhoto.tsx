import type { ReactNode } from 'react';
import { soak, useDevice, useEditor } from '../../app.ts';
import { isCropping } from '../../crop-editing.ts';
import { closeNext } from '../../library/address.ts';
import { useEditing } from '../../library/edit-status.ts';
import { session } from '../../library/edit.ts';
import { useStore } from '../../store.ts';
import { EditScreen } from '../EditScreen.tsx';
import { FileThumbs } from './FileThumbs.tsx';
import { SwitchButton } from './PhotoStage.tsx';
import styles from './one-photo.module.css';

export { session };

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
      {!cropping && isOpen && <FileThumbs id={id} onSwitch={session.switchTo} />}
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
