import { useEffect, useRef } from 'react';
import { redo, undo } from '../actions.ts';
import { device, soak, useDevice, useEditor } from '../app.ts';
import { useStore } from '../store.ts';
import { DesktopPanel } from './DesktopPanel.tsx';
import { DeviceList } from './DeviceList.tsx';
import { DeviceQuestion } from './DeviceNotes.tsx';
import { PhonePanel } from './PhonePanel.tsx';
import { PhotoView } from './PhotoView.tsx';
import { StepsPanel } from './Steps.tsx';
import { TopBar } from './TopBar.tsx';
import { useIsDesktop } from './use-is-desktop.ts';
import styles from './App.module.css';

export function App() {
  const isDesktop = useIsDesktop();
  const input = useRef<HTMLInputElement>(null);
  const isEditorBusy = useEditor((state) => state.busy);
  const isDeviceBusy = useDevice((state) => state.busy);
  const hasPhoto = useDevice((state) => state.open !== null);
  // The chart, or a problem with the GPU, which the list could not do much about.
  const hasOther = useEditor((state) => state.size !== null || state.error !== null);
  const running = useStore(soak.store, (state) => state.running);
  const canChoose = !isEditorBusy && !isDeviceBusy && !running;
  const choose = () => input.current?.click();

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

  return (
    <>
      {hasPhoto || hasOther ? (
        <div className={`${styles.app} ${isDesktop ? styles.desktop : styles.phone}`}>
          <TopBar isDesktop={isDesktop} canChoose={canChoose} onChoose={choose} />
          {isDesktop && <StepsPanel />}
          <PhotoView
            padding={isDesktop ? 20 : 0}
            // Android takes touches near the sides of the screen to go back.
            cropPadding={isDesktop ? 36 : 32}
            onChoose={choose}
          />
          {isDesktop ? <DesktopPanel /> : <PhonePanel />}
        </div>
      ) : (
        <DeviceList isDesktop={isDesktop} canChoose={canChoose} onChoose={choose} />
      )}
      <DeviceQuestion />
      {/* No `accept`: Android hides RAW files when it is set. */}
      <input
        ref={input}
        id="file"
        className={styles.file}
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        disabled={!canChoose}
        onChange={(event) => {
          const { currentTarget } = event;
          const file = currentTarget.files?.[0];
          if (!file) return;
          void device.choose(file).finally(() => {
            // Lets the same file be chosen again.
            currentTarget.value = '';
          });
        }}
      />
    </>
  );
}
