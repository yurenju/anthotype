import { useRef, useSyncExternalStore } from 'react';
import { editor, soak, useEditor } from '../app.ts';
import { useStore } from '../store.ts';
import { DesktopPanel } from './DesktopPanel.tsx';
import { PhonePanel } from './PhonePanel.tsx';
import { PhotoView } from './PhotoView.tsx';
import { TopBar } from './TopBar.tsx';
import styles from './App.module.css';

const wide = matchMedia('(min-width: 900px)');
const onWide = (listener: () => void) => {
  wide.addEventListener('change', listener);
  return () => wide.removeEventListener('change', listener);
};

export function App() {
  const isDesktop = useSyncExternalStore(onWide, () => wide.matches);
  const input = useRef<HTMLInputElement>(null);
  const busy = useEditor((state) => state.busy);
  const running = useStore(soak.store, (state) => state.running);
  const canChoose = !busy && !running;
  const choose = () => input.current?.click();

  return (
    <div className={`${styles.app} ${isDesktop ? styles.desktop : styles.phone}`}>
      <TopBar canChoose={canChoose} onChoose={choose} />
      <PhotoView padding={isDesktop ? 20 : 0} onChoose={choose} />
      {isDesktop ? <DesktopPanel /> : <PhonePanel />}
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
          void editor.loadFile(file).finally(() => {
            // Lets the same file be chosen again.
            currentTarget.value = '';
          });
        }}
      />
    </div>
  );
}
