import { useRef } from 'react';
import { device, soak, useDevice, useEditor } from '../app.ts';
import { useStore } from '../store.ts';
import { DeviceList } from './DeviceList.tsx';
import { DeviceQuestion } from './DeviceNotes.tsx';
import { EditScreen } from './EditScreen.tsx';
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

  return (
    <>
      {hasPhoto || hasOther ? (
        <EditScreen
          isDesktop={isDesktop}
          // The chart does not come from the list.
          done={{ isPossible: canChoose && hasPhoto, act: device.close }}
          source={{ label: '選擇 RAW', isPossible: canChoose, act: choose }}
        />
      ) : (
        <>
          <DeviceList isDesktop={isDesktop} canChoose={canChoose} onChoose={choose} />
          <DeviceQuestion />
        </>
      )}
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
