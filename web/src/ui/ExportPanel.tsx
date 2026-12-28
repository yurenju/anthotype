import { Popover } from '@base-ui/react/popover';
import { CircleAlert, CircleCheck, Download, ImageDown, Share2, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { openExport } from '../actions.ts';
import { exporter, useCanExport } from '../app.ts';
import { describeProblem, type ExportSize, type ExportState } from '../export.ts';
import { describeBytes } from '../library/details.ts';
import { useStore } from '../store.ts';
import type { Size } from '../view.ts';
import { ICON } from './icon.ts';
import { ProgressBar } from './ProgressBar.tsx';
import styles from './ExportPanel.module.css';
import popup from './popup.module.css';

const describeSize = ({ width, height }: Size) =>
  `${width.toLocaleString('en')} × ${height.toLocaleString('en')}`;

const useExport = <S,>(select: (state: ExportState) => S): S => useStore(exporter.store, select);

interface Props {
  className: string | undefined;
  isDesktop: boolean;
}

/** The button in the top bar, and everything until the file is saved. */
export function ExportPanel({ className, isDesktop }: Props) {
  const ready = useCanExport();
  const step = useExport((state) => state.step);
  const isOpen = step !== 'closed';
  const isRunning = step === 'running';
  const panel = useRef<HTMLDivElement>(null);

  // The button that had the focus is gone with the step before.
  useEffect(() => {
    if (isOpen) panel.current?.querySelector<HTMLElement>('[data-main]')?.focus();
  }, [step, isOpen]);

  return (
    <Popover.Root
      open={isOpen}
      // Nothing behind it can be changed, so that what it says stays true.
      modal
      onOpenChange={(open, { reason }) => {
        if (open) openExport();
        // A finished file would have to be computed again.
        else if (step !== 'choose' && reason === 'outside-press') return;
        else if (!isRunning) exporter.close();
        // Neither does Escape end an export.
        else if (reason === 'close-press') exporter.cancel();
      }}
    >
      <Popover.Trigger className={className} disabled={!ready && !isOpen}>
        <ImageDown {...ICON} />
        匯出
      </Popover.Trigger>
      <Popover.Portal>
        {isRunning && <Popover.Backdrop className={styles.backdrop} />}
        <Popover.Positioner
          className={styles.positioner}
          align="end"
          sideOffset={4}
          collisionPadding={8}
        >
          <Popover.Popup ref={panel} className={popup.popup} initialFocus={false}>
            <div className={styles.head}>
              <Popover.Title className={popup.title}>
                {isRunning ? '正在匯出' : '匯出 JPEG'}
              </Popover.Title>
              {!isRunning && (
                <Popover.Close className={styles.close} aria-label="關閉" title="關閉">
                  <X {...ICON} />
                </Popover.Close>
              )}
            </div>
            {step === 'choose' && <Choose isDesktop={isDesktop} />}
            {isRunning && <Running />}
            {/* Always there, so that screen readers hear what comes into it. */}
            <div role="status">
              {step === 'failed' && <Failed />}
              {step === 'done' && <Done />}
            </div>
            {step === 'failed' && <FailedButtons isDesktop={isDesktop} />}
            {step === 'done' && <DoneButtons isDesktop={isDesktop} />}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Choose({ isDesktop }: { isDesktop: boolean }) {
  const { full, small } = useExport((state) => state.sizes);
  return (
    <>
      <div role="radiogroup" aria-label="尺寸">
        <SizeRow size="full" name="全尺寸" note={describeSize(full)} />
        <SizeRow
          size="small"
          name="長邊 2048"
          note={small ? describeSize(small) : '照片沒有這麼大'}
          disabled={!small}
        />
      </div>
      <PlaceSwitch />
      <button
        type="button"
        data-main
        className={`${styles.action} ${styles.main}`}
        onClick={() => exporter.start(isDesktop)}
      >
        匯出
      </button>
    </>
  );
}

interface SizeRowProps {
  size: ExportSize;
  name: string;
  note: string;
  disabled?: boolean;
}

function SizeRow({ size, name, note, disabled = false }: SizeRowProps) {
  const chosen = useExport((state) => state.size);
  return (
    <label className={styles.size}>
      <input
        type="radio"
        name="export-size"
        checked={chosen === size}
        disabled={disabled}
        onChange={() => exporter.choose(size)}
      />
      {name}
      <span className={styles.note}>{note}</span>
    </label>
  );
}

function PlaceSwitch() {
  const hasPlace = useExport((state) => state.hasPlace);
  const wantsPlace = useExport((state) => state.wantsPlace);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={hasPlace && wantsPlace}
      className={styles.switch}
      disabled={!hasPlace}
      onClick={() => exporter.setWantsPlace(!wantsPlace)}
    >
      <span>
        放進拍攝地點
        <small>{hasPlace ? '收到檔案的人看得到地點' : '這張照片沒有記錄地點'}</small>
      </span>
      <i />
    </button>
  );
}

function Running() {
  const { size, sizes, progress, cancelling } = useExport((state) => state);
  const percent = Math.round(progress * 100);
  return (
    <>
      <div className={styles.progress}>
        <span className={styles.note}>{describeSize(sizes[size] ?? sizes.full)}</span>
        {percent}%
      </div>
      <div className={styles.bar}>
        <ProgressBar name="匯出進度" done={progress} all={1} />
      </div>
      <Popover.Close data-main className={styles.action} disabled={cancelling}>
        {cancelling ? '正在取消…' : '取消'}
      </Popover.Close>
    </>
  );
}

function Message({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.message}>
      {icon}
      <div>
        <b>{title}</b>
        {children}
      </div>
    </div>
  );
}

function Failed() {
  const problem = useExport((state) => state.problem);
  return (
    <Message icon={<CircleAlert {...ICON} />} title="沒有匯出">
      <p>{problem && describeProblem(problem, exporter.canShrink)}</p>
    </Message>
  );
}

function FailedButtons({ isDesktop }: { isDesktop: boolean }) {
  const { canShrink } = exporter;
  return (
    <>
      {canShrink && (
        <button
          type="button"
          data-main
          className={`${styles.action} ${styles.main}`}
          onClick={() => exporter.startSmaller(isDesktop)}
        >
          改用長邊 2048
        </button>
      )}
      <button
        type="button"
        data-main={canShrink ? undefined : true}
        className={`${styles.action} ${canShrink ? '' : styles.main}`}
        onClick={() => exporter.start(isDesktop)}
      >
        再試一次
      </button>
    </>
  );
}

function Done() {
  const { file, saved, size, sizes, shareFailed } = useExport((state) => state);
  if (!file) return null;
  return (
    <Message icon={<CircleCheck {...ICON} />} title={saved ? '已存到「下載」' : '照片準備好了'}>
      <p>{file.name}</p>
      <p>
        {describeSize(sizes[size] ?? sizes.full)}，約 {describeBytes(file.size)}
      </p>
      {shareFailed && <p>沒有分享出去。可以再試一次，或先存到手機。</p>}
    </Message>
  );
}

function DoneButtons({ isDesktop }: { isDesktop: boolean }) {
  const saved = useExport((state) => state.saved);
  const canShare = useExport((state) => state.canShare);
  if (isDesktop && saved) {
    return (
      <Popover.Close data-main className={`${styles.action} ${styles.main}`}>
        完成
      </Popover.Close>
    );
  }
  return (
    <>
      {canShare && (
        <button
          type="button"
          data-main
          className={`${styles.action} ${styles.main}`}
          onClick={() => exporter.share()}
        >
          <Share2 {...ICON} />
          分享
        </button>
      )}
      <button
        type="button"
        data-main={canShare ? undefined : true}
        className={`${styles.action} ${canShare ? '' : styles.main}`}
        onClick={() => exporter.save()}
      >
        <Download {...ICON} />
        {saved ? '再存一次' : '存到手機'}
      </button>
    </>
  );
}
