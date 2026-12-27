import { type ReactNode, useState } from 'react';
import { Popup } from '../Popup.tsx';
import menuStyles from '../Menu.module.css';

interface Props {
  trigger: ReactNode;
  className: string | undefined;
  onFiles: () => void;
  onFolder: () => void;
}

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
      {row('選資料夾', '例如記憶卡，裡面的資料夾也會看', onFolder)}
    </Popup>
  );
}
