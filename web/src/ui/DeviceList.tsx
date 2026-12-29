import { Check, CircleCheck, Image as ImageIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { device, useDevice } from '../app.ts';
import { bytesOf, groupPhotos } from '../device/list.ts';
import type { ListedPhoto } from '../device/records.ts';
import { describeBytes } from '../library/details.ts';
import { fillRow, usableRatio } from '../library/layout.ts';
import { useOffline } from '../offline/this-page.ts';
import { ListNotes } from './DeviceNotes.tsx';
import { SelectionBar, SelectionFoot } from './DeviceSelection.tsx';
import { ICON } from './icon.ts';
import { LongPress } from './long-press.ts';
import { Menu } from './Menu.tsx';
import styles from './DeviceList.module.css';
import barStyles from './TopBar.module.css';

const GAP = 4;
/** How high a row should be. */
const TARGET = { phone: 150, desktop: 230 };

interface Props {
  isDesktop: boolean;
  canChoose: boolean;
  onChoose: () => void;
}

/** What someone sees first: the photos of this device, to go on with one of them. */
export function DeviceList({ isDesktop, canChoose, onChoose }: Props) {
  const photos = useDevice((state) => state.photos);
  const hasProblem = useDevice((state) => state.storageProblem !== null);
  const isPicking = useDevice((state) => state.picks !== null);
  const isEmpty = photos?.length === 0;
  const startButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isPicking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void device.stopPicking();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [isPicking]);
  // The button that ended it is gone, and a keyboard would start at the top again.
  const wasPicking = useRef(false);
  useEffect(() => {
    if (wasPicking.current && !isPicking) startButton.current?.focus();
    wasPicking.current = isPicking;
  }, [isPicking]);
  return (
    <div className={styles.page}>
      {isPicking ? (
        <SelectionBar />
      ) : (
        <header className={`${barStyles.bar} ${styles.bar}`}>
          <h1 className={styles.title}>
            裝置上的照片
            <small role="status">{hasProblem ? '讀不到照片' : describe(photos)}</small>
          </h1>
          {photos && !isEmpty && (
            <button
              ref={startButton}
              type="button"
              className={barStyles.button}
              onClick={() => device.startPicking()}
            >
              <CircleCheck {...ICON} />
              選取
            </button>
          )}
          <Menu className={barStyles.button} />
          {photos && !isEmpty && <ChooseButton {...{ canChoose, onChoose }} />}
        </header>
      )}
      {isEmpty ? (
        <Empty {...{ canChoose, onChoose }} />
      ) : (
        <Photos photos={photos ?? []} isDesktop={isDesktop} />
      )}
      <footer>
        <ListNotes />
        {isPicking && <SelectionFoot />}
      </footer>
    </div>
  );
}

function describe(photos: ListedPhoto[] | null): string {
  if (!photos) return '載入中…';
  if (photos.length === 0) return '還沒有照片';
  return `${photos.length} 張，用了 ${describeBytes(bytesOf(photos))}`;
}

function ChooseButton({ canChoose, onChoose }: Omit<Props, 'isDesktop'>) {
  return (
    <button type="button" className={styles.primary} disabled={!canChoose} onClick={onChoose}>
      選擇照片
    </button>
  );
}

function Empty(props: Omit<Props, 'isDesktop'>) {
  const hasProblem = useDevice((state) => state.storageProblem !== null);
  const isOfflineReady = useOffline((state) => state.files === 'ready');
  if (hasProblem) {
    return (
      <main className={styles.empty}>
        <h2>讀不到裝置上的照片</h2>
        <p>
          瀏覽器現在不能讀寫這台裝置的檔案，私密瀏覽的視窗可能不允許。還是可以選一張來修，但不會存起來。
        </p>
        <ChooseButton {...props} />
        <button type="button" disabled={!props.canChoose} onClick={device.readAgain}>
          再試一次
        </button>
      </main>
    );
  }
  return (
    <main className={styles.empty}>
      <h2>選一張照片開始</h2>
      <p>
        照片和調整會存在這台裝置的瀏覽器裡，下次打開可以接著修{isOfflineReady && '，沒有網路也可以'}
        。
      </p>
      <ChooseButton {...props} />
    </main>
  );
}

function Photos({ photos, isDesktop }: { photos: ListedPhoto[]; isDesktop: boolean }) {
  const canvas = useRef<HTMLDivElement>(null);
  // It is there again whenever someone comes back to the list.
  const [now] = useState(() => Date.now());
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    const resizes = new ResizeObserver(update);
    resizes.observe(element);
    return () => resizes.disconnect();
  }, []);
  const shape = { width, gap: GAP, target: TARGET[isDesktop ? 'desktop' : 'phone'] };
  return (
    <main className={styles.scroller}>
      <div ref={canvas}>
        {width > 0 &&
          groupPhotos(photos, now).map(({ title, photos }) => (
            <section key={title} aria-label={title}>
              <h2>{title}</h2>
              {rowsOf(photos, shape).map(({ row, height }) => (
                <div key={row[0]?.id} className={styles.row}>
                  {row.map((photo) => (
                    <Photo key={photo.id} photo={photo} height={height} />
                  ))}
                </div>
              ))}
            </section>
          ))}
      </div>
    </main>
  );
}

const ratioOf = (photo: ListedPhoto | undefined) => usableRatio(photo?.ratio ?? 0);

function rowsOf(photos: ListedPhoto[], shape: Parameters<typeof fillRow>[3]) {
  const rows: { row: ListedPhoto[]; height: number }[] = [];
  for (let start = 0; start < photos.length;) {
    const { after, height } = fillRow((i) => ratioOf(photos[i]), start, photos.length, shape);
    rows.push({ row: photos.slice(start, after), height });
    start = after;
  }
  return rows;
}

function Photo({ photo, height }: { photo: ListedPhoto; height: number }) {
  const { id, name, thumbnail } = photo;
  /** Undefined while nobody selects. */
  const isPicked = useDevice((state) => state.picks?.has(id));
  const [press] = useState(() => new LongPress(() => void device.startPicking(id)));
  useEffect(() => press.cancel, [press]);
  const showThumbnail = useCallback(
    (image: HTMLImageElement) => {
      if (!thumbnail) return;
      image.src = URL.createObjectURL(thumbnail);
      return () => URL.revokeObjectURL(image.src);
    },
    [thumbnail],
  );
  return (
    <button
      type="button"
      className={styles.photo}
      style={{ width: ratioOf(photo) * height, height }}
      aria-label={name}
      aria-pressed={isPicked}
      title={name}
      onPointerDown={(event) => press.down(event, isPicked === undefined)}
      onPointerMove={press.move}
      onPointerUp={press.cancel}
      onPointerCancel={press.cancel}
      onPointerLeave={press.cancel}
      // A long touch would open the menu of the browser.
      onContextMenu={press.menu}
      onClick={(event) => {
        if (press.wasLong(event)) return;
        if (isPicked === undefined) void device.open(id);
        else device.pick(id);
      }}
    >
      {thumbnail ? (
        <img ref={showThumbnail} alt="" draggable={false} />
      ) : (
        <span className={styles.blank}>
          <ImageIcon {...ICON} />
          {name}
        </span>
      )}
      {isPicked !== undefined && (
        <span className={styles.mark}>{isPicked && <Check {...ICON} size={16} />}</span>
      )}
    </button>
  );
}
