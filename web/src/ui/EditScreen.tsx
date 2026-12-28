import { type ReactNode, useEffect } from 'react';
import { redo, undo } from '../actions.ts';
import { DesktopPanel } from './DesktopPanel.tsx';
import { DeviceQuestion } from './DeviceNotes.tsx';
import { PhonePanel } from './PhonePanel.tsx';
import { type FileSource, PhotoView } from './PhotoView.tsx';
import { StepsPanel } from './Steps.tsx';
import { type Done, TopBar } from './TopBar.tsx';
import styles from './EditScreen.module.css';

/** Undo and redo, on the whole page. */
export function useUndoKeys(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);
}

interface Props {
  isDesktop: boolean;
  done: Done;
  source: FileSource;
  /** Over the photo, for example while it is not there yet. */
  children?: ReactNode;
  /** At the right edge of a computer. */
  actions?: ReactNode;
}

/** One photo with everything to edit it. The edit page and the library share it. */
export function EditScreen({ isDesktop, done, source, children, actions }: Props) {
  useUndoKeys();
  return (
    <>
      <div className={`${styles.screen} ${isDesktop ? styles.desktop : styles.phone}`}>
        <TopBar isDesktop={isDesktop} done={done} source={source} />
        {isDesktop && <StepsPanel />}
        <PhotoView
          padding={isDesktop ? 20 : 0}
          // Android takes touches near the sides of the screen to go back.
          cropPadding={isDesktop ? 36 : 32}
          source={source}
        >
          {children}
        </PhotoView>
        {isDesktop ? <DesktopPanel /> : <PhonePanel />}
        {isDesktop && actions}
      </div>
      <DeviceQuestion />
    </>
  );
}
