import { Menu as MenuIcon } from 'lucide-react';
import { useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { tryLogOut } from '../../cloud/session.ts';
import { createLibraryDiagnostics } from '../../diagnostics.ts';
import { collectRecent, recorder } from '../../diagnostics/diagnostics.ts';
import type { ThumbnailSize } from '../../library/layout.ts';
import { library, useLibrary } from '../../library/library.ts';
import { countUnsynced, useSyncing } from '../../sync/status.ts';
import { CopyDiagnostics } from '../CopyDiagnostics.tsx';
import { ICON } from '../icon.ts';
import { AddDevice } from '../login/AddDevice.tsx';
import { ErrorNote } from '../login/ErrorNote.tsx';
import { Popup } from '../Popup.tsx';
import menuStyles from '../Menu.module.css';
import barStyles from '../TopBar.module.css';

const SIZES: { id: ThumbnailSize; name: string }[] = [
  { id: 'small', name: '小' },
  { id: 'medium', name: '中' },
  { id: 'large', name: '大' },
];

interface Props {
  size: ThumbnailSize;
  onSize: (size: ThumbnailSize) => void;
}

/** Starts open, because it only loads when someone presses the button. */
export function LibraryMenu({ size, onSize }: Props) {
  const [open, setOpen] = useState(true);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Popup
        trigger={
          <>
            <MenuIcon {...ICON} />
            選單
          </>
        }
        className={barStyles.button}
        title="選單"
        align="end"
        open={open}
        onOpenChange={setOpen}
      >
        <div className={menuStyles.row}>
          縮圖大小
          <span className={menuStyles.backends} role="group" aria-label="縮圖大小">
            {SIZES.map(({ id, name }) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === size}
                onClick={() => {
                  onSize(id);
                  setOpen(false);
                }}
              >
                {name}
              </button>
            ))}
          </span>
        </div>
        <a className={`${menuStyles.row} ${menuStyles.link}`} href="./edit">
          修單張照片
        </a>
        <button
          type="button"
          className={menuStyles.row}
          onClick={() => {
            setOpen(false);
            setAdding(true);
          }}
        >
          新增裝置
        </button>
        <LogOut />
        <div className={menuStyles.section}>
          <CopyDiagnostics create={async () => createLibraryDiagnostics(await collectRecent())} />
        </div>
      </Popup>
      <AddDevice open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function LogOut() {
  const [error, setError] = useState<AppError | null>(null);
  const [asked, setAsked] = useState(false);
  const unsent = useLibrary((state) => state.local.size);
  const unsynced = useSyncing(countUnsynced);
  const isWaiting = unsent + unsynced > 0;
  const logOut = async () => {
    if (isWaiting && !asked) return setAsked(true);
    const result = await tryLogOut();
    if (!result.ok) return setError(result.error);
    await library.clear();
    await recorder.look();
  };
  return (
    <>
      <button type="button" className={menuStyles.row} onClick={logOut}>
        {asked && isWaiting ? '還是要登出' : '登出'}
      </button>
      {asked && isWaiting && (
        <div role="alert">
          {unsent > 0 && (
            <p className={menuStyles.status}>
              還有 {unsent} 張照片沒有上傳。登出後它們會留在這台裝置，再登入才會接著傳。
            </p>
          )}
          {unsynced > 0 && (
            <p className={menuStyles.status}>
              還有 {unsynced} 張照片的修改沒有同步。登出後它們會留在這台裝置，再登入才會接著送。
            </p>
          )}
        </div>
      )}
      {error && <ErrorNote error={error} />}
    </>
  );
}
