import { Check, CircleAlert, Image as ImageIcon, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { describeError } from '../../errors.ts';
import { layoutCells } from '../../import/cells.ts';
import { bytesNeeded, type Choice, useChoice } from '../../import/chooser.ts';
import { type ChosenPhoto, filesToImport, placeOf, takenAtOf } from '../../import/chosen.ts';
import { importer } from '../../import/importer.ts';
import { describeAmount, describeDay, describeTime } from '../../library/dates.ts';
import { ICON } from '../icon.ts';
import { useIsDesktop } from '../use-is-desktop.ts';
import libraryStyles from '../library/library.module.css';
import barStyles from '../TopBar.module.css';
import styles from './import.module.css';

type Place = ReturnType<typeof placeOf>;

/** Rounded up, because this is about whether something fits. */
function describeNeededBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(Math.ceil(bytes / 1e8) / 10).toFixed(1)} GB`;
  return `${Math.max(1, Math.ceil(bytes / 1e6)).toLocaleString('en-US')} MB`;
}

/** What someone has chosen, before anything is copied. */
export function Confirm() {
  const choice = useChoice();
  return choice && <Screen choice={choice} />;
}

function Screen({ choice }: { choice: Choice }) {
  const { photos, files, filesDone, freeBytes, isMeasuring, problem } = choice;
  const [tab, setTab] = useState<Place>('new');
  // New photos are chosen until someone leaves them out, and those of the trash
  // are not until someone wants them back.
  const [toggled, setToggled] = useState<ReadonlySet<number>>(new Set());
  const isReading = filesDone < files;
  const places = useMemo(() => {
    const places: Record<Place, ChosenPhoto[]> = { new: [], library: [], trash: [] };
    for (const photo of photos) places[placeOf(photo)].push(photo);
    return places;
  }, [photos]);
  const chosen = useMemo(
    () => photos.filter((photo) => isChosen(photo, toggled)),
    [photos, toggled],
  );
  const bytes = chosen.flatMap(filesToImport).reduce((sum, { file }) => sum + file.size, 0);
  const missing = freeBytes === null ? 0 : Math.max(0, bytesNeeded(chosen) - freeBytes);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (key === 'Escape') importer.cancel();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  const toggle = (key: number) =>
    setToggled((toggled) => {
      const next = new Set(toggled);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const tabs: [Place, string][] = [
    ['new', '新的'],
    ['library', '已經在圖庫'],
    // Most imports have none of these.
    ...(places.trash.length > 0 ? [['trash', '在垃圾桶'] as [Place, string]] : []),
  ];
  const shown = places[tab];
  return (
    <section className={styles.confirm} aria-label="匯入">
      <header className={barStyles.bar}>
        <button
          ref={close}
          type="button"
          className={barStyles.icon}
          aria-label="取消匯入"
          title="取消匯入"
          onClick={importer.cancel}
        >
          <X {...ICON} />
        </button>
        <h1 className={libraryStyles.title}>
          <span role="status">
            {isReading
              ? `正在看檔案 ${filesDone} / ${files}`
              : `選了 ${describeAmount(photos.length)}`}
          </span>
        </h1>
      </header>
      <div className={styles.options}>
        <div role="group" aria-label="要看的照片" className={styles.tabs}>
          {tabs.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={id === tab} onClick={() => setTab(id)}>
              {name} {places[id].length.toLocaleString('en-US')}
            </button>
          ))}
        </div>
        <Notes choice={choice} />
      </div>
      {shown.length > 0 ? (
        <Cells key={tab} photos={shown} toggled={toggled} isReading={isReading} onToggle={toggle} />
      ) : (
        <div className={libraryStyles.message}>
          <p>{isReading ? '…' : describeNothing(tab, photos.length, places.trash.length)}</p>
        </div>
      )}
      <footer className={styles.foot}>
        {problem || missing > 0 ? (
          <p role="alert">
            <CircleAlert {...ICON} />
            <span>
              {problem
                ? describeError(problem)
                : `這台裝置的空間不夠，還差 ${describeNeededBytes(missing)}。可以清出空間，或取消選一些照片。`}
            </span>
          </p>
        ) : (
          <p>
            {chosen.length ? `約 ${describeNeededBytes(bytes)}` : '沒有選照片'}
            {isMeasuring && '，正在確認空間夠不夠'}
          </p>
        )}
        <button
          type="button"
          className={libraryStyles.primary}
          disabled={isMeasuring || chosen.length === 0 || problem !== null || missing > 0}
          onClick={() => importer.import(chosen)}
        >
          匯入 {describeAmount(chosen.length)}
        </button>
      </footer>
    </section>
  );
}

const isChosen = (photo: ChosenPhoto, toggled: ReadonlySet<number>): boolean => {
  const place = placeOf(photo);
  return place !== 'library' && toggled.has(photo.key) === (place === 'trash');
};

const describeNothing = (tab: Place, photos: number, inTrash: number): string => {
  if (photos === 0) return '裡面沒有照片。';
  if (tab !== 'new') return '沒有已經在圖庫的照片。';
  return inTrash > 0 ? '沒有新的照片。' : '這些照片都已經在圖庫。';
};

/** What is not imported, and why something may look strange. */
function Notes({ choice }: { choice: Choice }) {
  const { videos, others, checkFailed } = choice;
  const amount = [...others.values()].reduce((sum, count) => sum + count, 0);
  const names = [...others.keys()].filter(Boolean).slice(0, 4);
  return (
    <>
      {videos > 0 && <p>略過 {videos} 個影片，還不支援。</p>}
      {amount > 0 && (
        <p>
          略過 {amount} 個不是照片的檔案
          {names.length > 0 && `（${names.map((name) => `.${name}`).join('、')}）`}。
        </p>
      )}
      {checkFailed && <p>現在連不到圖庫，重複的照片會在存好之後再略過。</p>}
    </>
  );
}

interface CellsProps {
  photos: readonly ChosenPhoto[];
  toggled: ReadonlySet<number>;
  isReading: boolean;
  onToggle: (key: number) => void;
}

function Cells({ photos, toggled, isReading, onToggle }: CellsProps) {
  const isDesktop = useIsDesktop();
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0, top: 0 });
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const update = () =>
      setView({
        width: element.clientWidth,
        height: element.clientHeight,
        top: element.scrollTop,
      });
    update();
    const resizes = new ResizeObserver(update);
    resizes.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    return () => {
      resizes.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, []);

  const { side, height, start, end, placeOf } = layoutCells(photos.length, view, isDesktop);
  return (
    <div ref={scroller} className={styles.cells} role="group" aria-label="選到的照片">
      {view.width > 0 && (
        <div style={{ height }}>
          {photos.slice(start, end).map((photo, index) => {
            const style = { width: side, height: side, ...placeOf(start + index) };
            return (
              <Cell
                key={photo.key}
                {...{ photo, style, isReading, onToggle }}
                isChosen={isChosen(photo, toggled)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

interface CellProps {
  photo: ChosenPhoto;
  style: Record<'width' | 'height' | 'left' | 'top', number>;
  isChosen: boolean;
  isReading: boolean;
  onToggle: (key: number) => void;
}
function Cell({ photo, style, isChosen, isReading, onToggle }: CellProps) {
  const { files, key } = photo;
  const [first] = files;
  const showThumbnail = useThumbnail(photo);
  const place = placeOf(photo);
  const isKnown = place === 'library';
  if (!first) return null;
  const has = files.filter(({ known }) => known).map(({ label }) => label);
  const formats = isKnown ? '已在圖庫' : files.map(({ label }) => label).join(' + ');
  // Someone may wonder why a photo with a JPEG in the library is here again.
  const partly = !isKnown && has.length ? `${has.join('、')} 已在圖庫` : null;
  const note = place === 'trash' ? '在垃圾桶' : partly;
  const takenAt = takenAtOf(first);
  const name = `${first.name}，${describeDay(takenAt)} ${describeTime(takenAt)}，${formats}`;
  const turn = showThumbnail ? TURNS[first.metadata?.orientation ?? 1] : undefined;
  return (
    <button
      type="button"
      className={styles.cell}
      style={style}
      // While files are still being read, photos move.
      disabled={isKnown || isReading}
      aria-pressed={isKnown ? undefined : isChosen}
      aria-label={note ? `${name}，${note}` : name}
      title={files.map((file) => file.name).join('\n')}
      onClick={() => onToggle(key)}
    >
      {showThumbnail ? (
        <img ref={showThumbnail} alt="" decoding="async" style={{ transform: turn }} />
      ) : (
        <span className={styles.blank}>
          <ImageIcon {...ICON} />
          {first.name}
        </span>
      )}
      {!isKnown && (
        <span className={styles.mark}>
          {isChosen && <Check {...ICON} size={16} strokeWidth={3} />}
        </span>
      )}
      <span className={styles.label}>
        {formats}
        {note && <small>{note}</small>}
      </span>
    </button>
  );
}

/** For EXIF orientations. The small pictures are not turned, and cells are square. */
const TURNS: Record<number, string> = {
  2: 'scaleX(-1)',
  3: 'rotate(180deg)',
  4: 'scaleY(-1)',
  5: 'rotate(90deg) scaleY(-1)',
  6: 'rotate(90deg)',
  7: 'rotate(-90deg) scaleY(-1)',
  8: 'rotate(-90deg)',
};

/**
 * Shows the small picture inside one of the files, or null when there is none.
 * Making one would take too long here.
 */
function useThumbnail({ files }: ChosenPhoto) {
  const source = files.find(({ metadata }) => metadata?.thumbnail);
  const show = useCallback(
    (image: HTMLImageElement) => {
      const thumbnail = source?.metadata?.thumbnail;
      if (!thumbnail) return;
      const url = URL.createObjectURL(thumbnail);
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [source],
  );
  return source ? show : null;
}
