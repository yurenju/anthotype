import { Menu as MenuIcon } from 'lucide-react';
import { useState } from 'react';
import type { AppError } from '../../../shared/errors.ts';
import { tryLogOut } from '../cloud/login.ts';
import { ICON } from './icon.ts';
import { AddDevice } from './login/AddDevice.tsx';
import { ErrorNote } from './login/ErrorNote.tsx';
import { Popup } from './Popup.tsx';
import styles from './Library.module.css';
import menuStyles from './Menu.module.css';
import barStyles from './TopBar.module.css';

/** Holds the menu until the library itself exists (#32). */
export function Library() {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const logOut = async () => {
    const result = await tryLogOut();
    if (!result.ok) setError(result.error);
  };
  return (
    <div className={styles.library}>
      <header className={barStyles.bar}>
        <h1 className={styles.title}>圖庫</h1>
        <span className={barStyles.gap} />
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
          onOpenChange={(next) => {
            setOpen(next);
            setError(null);
          }}
        >
          <a className={`${menuStyles.row} ${styles.link}`} href="./">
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
          <button type="button" className={menuStyles.row} onClick={logOut}>
            登出
          </button>
          {error && <ErrorNote error={error} />}
        </Popup>
      </header>
      <main className={styles.empty}>
        <h2>已經登入</h2>
        <p>圖庫還在製作中。</p>
      </main>
      <AddDevice open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
