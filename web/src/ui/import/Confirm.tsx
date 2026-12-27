import { Check, CircleAlert, Image as ImageIcon, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { describeError } from '../../errors.ts';
import { bytesNeeded, type Choice, useChoice } from '../../import/chooser.ts';
import { type ChosenPhoto, filesToImport, takenAtOf } from '../../import/chosen.ts';
import { importer } from '../../import/importer.ts';
import { describeAmount, describeDay, describeTime } from '../../library/dates.ts';
import { ICON } from '../icon.ts';
import { useIsDesktop } from '../use-is-desktop.ts';
import libraryStyles from '../library/library.module.css';
import barStyles from '../TopBar.module.css';
import styles from './import.module.css';

type Tab = 'new' | 'known';
const isNew = (photo: ChosenPhoto) => filesToImport(photo).length > 0;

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
  const [tab, setTab] = useState<Tab>('new');
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const isReading = filesDone < files;
  const [fresh, known] = useMemo(
    () => [photos.filter(isNew), photos.filter((photo) => !isNew(photo))],
    [photos],
  );
  const chosen = useMemo(() => fresh.filter(({ key }) => !left.has(key)), [fresh, left]);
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
    setLeft((left) => {
      const next = new Set(left);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const tabs: [Tab, string, number][] = [
    ['new', '新的', fresh.length],
    ['known', '已經在圖庫', known.length],
  ];
  const shown = tab === 'new' ? fresh : known;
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
          {tabs.map(([id, name, amount]) => (
            <button key={id} type="button" aria-pressed={id === tab} onClick={() => setTab(id)}>
              {name} {amount.toLocaleString('en-US')}
            </button>
          ))}
        </div>
        <Notes choice={choice} />
      </div>
      {shown.length > 0 ? (
        <Cells photos={shown} left={left} isReading={isReading} onToggle={toggle} />
      ) : (
        <div className={libraryStyles.message}>
          <p>{isReading ? '…' : describeNothing(tab, photos.length)}</p>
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
          disabled={
            isReading || isMeasuring || chosen.length === 0 || problem !== null || missing > 0
          }
          onClick={() => importer.import(chosen)}
        >
          匯入 {describeAmount(chosen.length)}
        </button>
      </footer>
    </section>
  );
}

const describeNothing = (tab: Tab, photos: number): string => {
  if (photos === 0) return '裡面沒有照片。';
  return tab === 'new' ? '這些照片都已經在圖庫。' : '沒有已經在圖庫的照片。';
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

const GAPS = { desktop: 4, phone: 2 };

interface CellsProps {
  photos: readonly ChosenPhoto[];
  left: ReadonlySet<number>;
  isReading: boolean;
  onToggle: (key: number) => void;
}

/** Only the rows near the screen exist, because a card can have thousands of photos. */
function Cells({ photos, left, isReading, onToggle }: CellsProps) {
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

  const gap = isDesktop ? GAPS.desktop : GAPS.phone;
  const columns = isDesktop ? Math.max(1, Math.floor((view.width - gap) / 154)) : 3;
  const side = (view.width - gap * (columns + 1)) / columns;
  const step = side + gap;
  const rows = Math.ceil(photos.length / columns);
  const first = Math.max(0, Math.floor(view.top / step) - 2);
  const last = Math.min(rows, Math.ceil((view.top + view.height) / step) + 2);
  return (
    <div ref={scroller} className={styles.cells} role="group" aria-label="選到的照片">
      {view.width > 0 && (
        <div style={{ height: rows * step + gap }}>
          {photos.slice(first * columns, last * columns).map((photo, index) => {
            const at = first * columns + index;
            const style = {
              width: side,
              height: side,
              left: gap + (at % columns) * step,
              top: gap + Math.floor(at / columns) * step,
            };
            return (
              <Cell
                key={photo.key}
                {...{ photo, style, isReading, onToggle }}
                isChosen={!left.has(photo.key)}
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
  const isKnown = !isNew(photo);
  if (!first) return null;
  const has = files.filter(({ known }) => known).map(({ label }) => label);
  const formats = isKnown ? '已在圖庫' : files.map(({ label }) => label).join(' + ');
  // Someone may wonder why a photo with a JPEG in the library is here again.
  const note = !isKnown && has.length ? `${has.join('、')} 已在圖庫` : null;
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
      const range = source?.metadata?.thumbnail;
      if (!range) return;
      const url = URL.createObjectURL(source.file.slice(range.start, range.end, 'image/jpeg'));
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [source],
  );
  return source ? show : null;
}
