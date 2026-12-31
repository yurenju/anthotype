import { type ReactNode, useState } from 'react';
import type { importer as Importer } from '../../import/importer.ts';
import { withImporter } from '../../import/load.ts';
import { Popup } from '../Popup.tsx';
import menuStyles from '../Menu.module.css';
import styles from './lightroom.module.css';

interface Props {
  trigger: ReactNode;
  className: string | undefined;
  onFiles: () => void;
  /** Null where no folder can be chosen. */
  onFolder: (() => void) | null;
}

/** Also false on a phone: Chrome on Android has the window, but no Lightroom Classic. */
const canReadLightroom = (): boolean =>
  'showDirectoryPicker' in window && !matchMedia('(pointer: coarse)').matches;

const openLightroom = async (importer: typeof Importer) => {
  const problem = await importer.start();
  if (!problem) await importer.lightroom.open();
};

/** Browsers have no window that offers both. Starts open, like the menu. */
export function Sources({ trigger, className, onFiles, onFolder }: Props) {
  const [open, setOpen] = useState(true);
  const row = (name: string, note: string, onClick: () => void) => (
    <button
      type="button"
      className={menuStyles.row}
      onClick={() => {
        setOpen(false);
        onClick();
      }}
    >
      {name}
      <span className={menuStyles.note}>{note}</span>
    </button>
  );
  return (
    <Popup
      trigger={trigger}
      className={className}
      title="匯入"
      align="end"
      open={open}
      onOpenChange={setOpen}
    >
      {row('選檔案', '可以一次選很多個', onFiles)}
      {onFolder && row('選資料夾', '例如記憶卡，裡面的資料夾也會看', onFolder)}
      {canReadLightroom() ? (
        row('從 Lightroom', '連同旗標、星等和相簿', () => void withImporter(openLightroom))
      ) : (
        <button type="button" className={`${menuStyles.row} ${styles.unavailable}`} disabled>
          <span>從 Lightroom</span>
          <span className={menuStyles.note}>要用電腦版的 Chrome 或 Edge</span>
        </button>
      )}
    </Popup>
  );
}
