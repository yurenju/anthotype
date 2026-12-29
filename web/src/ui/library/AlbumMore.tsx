import { type ReactNode, useState } from 'react';
import { ask } from '../../albums/question.ts';
import { startAdding } from '../../library/address.ts';
import { Popup } from '../Popup.tsx';
import menuStyles from '../Menu.module.css';
import barStyles from '../TopBar.module.css';

interface Props {
  trigger: ReactNode;
  album: string;
  /** When the bar has no room for that button. */
  canAdd: boolean;
}

/** What can be done with an album. Starts open, because it only loads when someone presses the button. */
export function AlbumMore({ trigger, album, canAdd }: Props) {
  const [open, setOpen] = useState(true);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const rowOf = (text: string, work: () => void, note?: string) => (
    <button
      type="button"
      className={menuStyles.row}
      onClick={() => {
        setOpen(false);
        work();
      }}
    >
      {text}
      {note && <span className={menuStyles.note}>{note}</span>}
    </button>
  );
  return (
    <Popup
      {...{ trigger, open }}
      button={setButton}
      className={barStyles.button}
      title="更多"
      align="end"
      onOpenChange={setOpen}
    >
      {canAdd && rowOf('加照片', startAdding)}
      {rowOf('改名稱', () => ask({ about: 'name', album }, button))}
      {rowOf('刪除相簿', () => ask({ about: 'removal', album }, button), '照片不會刪除')}
    </Popup>
  );
}
