import { Menu as MenuIcon } from 'lucide-react';
import { useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { recentAlbums } from '../../albums/here.ts';
import { albumOutbox } from '../../albums/this-page.ts';
import { tryLogOut } from '../../cloud/session.ts';
import { createLibraryDiagnostics } from '../../diagnostics.ts';
import { collectRecent, recorder } from '../../diagnostics/diagnostics.ts';
import { withImporter } from '../../import/load.ts';
import { countOwn } from '../../import/local-photos.ts';
import { queue } from '../../import/queue.ts';
import { useImports } from '../../import/status.ts';
import { openTrash } from '../../library/address.ts';
import { describeAmount } from '../../library/dates.ts';
import { kept } from '../../library/kept.ts';
import { known } from '../../library/known.ts';
import type { ThumbnailSize } from '../../library/layout.ts';
import { library, useLibrary } from '../../library/library.ts';
import { type Staying, tryLeave } from '../../library/log-out.ts';
import { looks } from '../../library/looks.ts';
import { plain, stopViewing } from '../../library/viewing.ts';
import { moveStore } from '../../lightroom/move-store.ts';
import { outbox } from '../../outbox/this-page.ts';
import { CopyDiagnostics } from '../CopyDiagnostics.tsx';
import { ICON } from '../icon.ts';
import { InstallRow, OfflineRow } from '../InstallRows.tsx';
import { AddDevice } from '../login/AddDevice.tsx';
import { ErrorNote } from '../login/ErrorNote.tsx';
import { Popup } from '../Popup.tsx';
import { VersionRow } from '../VersionRow.tsx';
import { startAtTop } from './AlbumsPage.tsx';
import { ClearKept, KeptRow } from './KeptOriginals.tsx';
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
  const [clearing, setClearing] = useState(false);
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
        <TrashRow
          onOpen={() => {
            setOpen(false);
            openTrash();
          }}
        />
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
        <KeptRow
          onOpen={() => {
            setOpen(false);
            setClearing(true);
          }}
        />
        <OfflineRow />
        <InstallRow onDone={() => setOpen(false)} />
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
          <VersionRow onOpen={() => setOpen(false)} />
          <CopyDiagnostics create={async () => createLibraryDiagnostics(await collectRecent())} />
        </div>
      </Popup>
      <ClearKept open={clearing} onClose={() => setClearing(false)} />
      <AddDevice open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function TrashRow({ onOpen }: { onOpen: () => void }) {
  const photos = useLibrary(({ trash }) => trash.length);
  return (
    <button type="button" className={menuStyles.row} onClick={onOpen}>
      垃圾桶
      {photos > 0 && <span className={menuStyles.note}>{describeAmount(photos)}</span>}
    </button>
  );
}

function LogOut() {
  const [error, setError] = useState<AppError | null>(null);
  const [staying, setStaying] = useState<Staying | null>(null);
  const [isRunning, setRunning] = useState(false);
  const local = useLibrary((state) => state.local);
  const moving = useImports(({ lightroom }) => lightroom);
  const logOut = async () => {
    setRunning(true);
    setError(null);
    const clear = async () => {
      // First, because it may still have something to show.
      await looks.clear();
      plain.clear();
      await library.clear();
      recentAlbums.set([]);
      startAtTop();
      await known.clear();
      // The records that nobody has sent go as well.
      await recorder.look();
    };
    const tryForgetLightroom = async () => {
      // Not with the importer, because that one may not load.
      const cleared = await moveStore.tryClear();
      if (cleared.ok) await withImporter((importer) => importer.tryForgetLightroom());
      return cleared;
    };
    const around = { kept, stop: stopViewing, tryForgetLightroom, tryLogOut, clear };
    const left = await tryLeave(
      around,
      {
        unsent: countOwn(local, [...queue.files.values()]),
        unmoved: moving && moving.state !== 'done' ? moving.photos - moving.photosDone : 0,
        unsentMarks: outbox.countUnsent(),
        unsentAlbums: albumOutbox.countUnsent(),
      },
      staying !== null,
    );
    setRunning(false);
    if (left.ok) setStaying(left.value);
    else setError(left.error);
  };
  return (
    <>
      <button type="button" className={menuStyles.row} disabled={isRunning} onClick={logOut}>
        {isRunning ? '登出中…' : staying ? '還是要登出' : '登出'}
      </button>
      {staying && (
        <div role="alert">
          {describeStaying(staying).map((text) => (
            <p key={text} className={menuStyles.status}>
              {text}
            </p>
          ))}
        </div>
      )}
      {error && <ErrorNote error={error} />}
    </>
  );
}

function describeStaying(staying: Staying): string[] {
  const { unsent, unmoved, unsentMarks, unsentAlbums, unsynced, notStored, isUnsure } = staying;
  const texts = [];
  if (unsent > 0) {
    texts.push(`還有 ${unsent} 張照片沒有上傳。登出後它們會留在這台裝置，再登入才會接著傳。`);
  }
  if (unmoved > 0) {
    texts.push(
      `Lightroom 還有 ${unmoved.toLocaleString('en-US')} 張沒匯入。登出後會停下來，要再選一次資料夾才會接著傳。`,
    );
  }
  if (unsynced > 0) {
    texts.push(
      `還有 ${unsynced} 張照片的修改沒有同步。登出後它們會留在這台裝置，再登入才會接著送。`,
    );
  }
  if (unsentMarks > 0) {
    texts.push(
      `還有 ${unsentMarks} 張照片的標記或刪除沒有送到雲端。登出後它們會留在這台裝置，再登入才會接著送。`,
    );
  }
  if (unsentAlbums > 0) {
    texts.push('相簿的變動還沒有送到雲端。登出後會留在這台裝置，再登入才會接著送。');
  }
  if (notStored > 0) {
    texts.push(`有 ${notStored} 張修過的照片，原檔還沒有備份到雲端。登出後它們會留在這台裝置。`);
  }
  if (isUnsure) {
    texts.push(
      '現在沒辦法確認雲端有哪些照片。登出後，修過的照片都會留在這台裝置。先重新登入，再登出就會清掉。',
    );
  }
  return texts;
}
