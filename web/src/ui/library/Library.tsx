import { CircleAlert, CloudOff, Menu as MenuIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { ERROR_TEXTS } from '../../errors.ts';
import { useOpenPhoto } from '../../library/address.ts';
import { describeAmount } from '../../library/dates.ts';
import type { ThumbnailSize } from '../../library/layout.ts';
import { library, useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import { useIsDesktop } from '../use-is-desktop.ts';
import { OnePhoto } from './OnePhoto.tsx';
import { PhotoGrid } from './PhotoGrid.tsx';
import barStyles from '../TopBar.module.css';
import styles from './library.module.css';

// The popups need as much code as everything else here, so it comes after the
// first thumbnails.
const loadMenu = () => import('./LibraryMenu.tsx');
const LibraryMenu = lazy(async () => ({ default: (await loadMenu()).LibraryMenu }));

const SIZE = 'library-size';
const readSize = (): ThumbnailSize => {
  const saved = localStorage.getItem(SIZE);
  return saved === 'small' || saved === 'large' ? saved : 'medium';
};

export function Library() {
  const isDesktop = useIsDesktop();
  const [size, setSize] = useState(readSize);
  const [wantsMenu, setWantsMenu] = useState(false);
  const photos = useLibrary(({ list, missing }) =>
    list ? missing.reduce((sum, [, amount]) => sum + amount, list.length) : null,
  );
  const open = useOpenPhoto();

  useEffect(() => {
    void library.afterFirstScreen.then(loadMenu);
  }, []);

  const menuButton = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      onClick={() => setWantsMenu(true)}
    >
      <MenuIcon {...ICON} />
      選單
    </button>
  );
  return (
    <div className={styles.library}>
      <header className={barStyles.bar} inert={open !== null}>
        <h1 className={styles.title}>
          圖庫
          {photos ? <small>{describeAmount(photos)}</small> : null}
        </h1>
        <span className={barStyles.gap} />
        <Problem />
        {wantsMenu ? (
          <Suspense fallback={menuButton}>
            <LibraryMenu
              size={size}
              onSize={(size) => {
                localStorage.setItem(SIZE, size);
                setSize(size);
              }}
            />
          </Suspense>
        ) : (
          menuButton
        )}
      </header>
      {photos ? (
        <PhotoGrid size={size} isDesktop={isDesktop} />
      ) : (
        <Nothing isLoaded={photos === 0} />
      )}
      {open !== null && <OnePhoto id={open} />}
    </div>
  );
}

/** The photos on the screen may be old. Pressing it tries again. */
function Problem() {
  const error = useLibrary((state) => (state.list?.length ? state.error : null));
  // Always there, or screen readers would not say what appears in it.
  return <div role="status">{error && <TryAgain error={error} />}</div>;
}

function TryAgain({ error }: { error: AppError }) {
  const isOffline = error.code === 'OFFLINE';
  const { title, text } = ERROR_TEXTS[error.code];
  const Icon = isOffline ? CloudOff : CircleAlert;
  return (
    <button
      type="button"
      className={barStyles.button}
      title={`${title}。${text}`}
      onClick={library.refresh}
    >
      <Icon {...ICON} />
      {isOffline ? '沒有連線' : '沒有更新'}
    </button>
  );
}

/** Instead of the photos. */
function Nothing({ isLoaded }: { isLoaded: boolean }) {
  const error = useLibrary((state) => state.error);
  if (error) {
    const { title, text } = ERROR_TEXTS[error.code];
    return (
      <main className={styles.message} role="alert">
        <CircleAlert {...ICON} />
        <h2>{title}</h2>
        <p>{text}</p>
        <button type="button" className={styles.primary} onClick={library.refresh}>
          再試一次
        </button>
      </main>
    );
  }
  if (!isLoaded) {
    return (
      <main className={styles.message}>
        <p role="status">載入中…</p>
      </main>
    );
  }
  return (
    <main className={styles.message}>
      <h2>還沒有照片</h2>
      <p>匯入第一批照片之後，會依日期出現在這裡。匯入功能還在製作中。</p>
    </main>
  );
}
