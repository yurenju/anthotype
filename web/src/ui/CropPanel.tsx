import { ArrowLeftRight, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCanEdit, useEditor } from '../app.ts';
import { changeCrop, cropOf, finishWheel, resetCrop } from '../crop-editing.ts';
import { RATIOS, ratioName, setRatio, swapSides } from '../crop.ts';
import type { Crop } from '../params.ts';
import { ICON } from './icon.ts';
import styles from './CropPanel.module.css';

function useCrop(): Crop {
  const photo = useEditor((state) => state.photo);
  const params = useEditor((state) => state.params);
  return cropOf({ photo, params }).crop;
}

const swap = () => changeCrop(swapSides, () => '直橫互換');

/** On a phone: one row for each kind of control, below the photo. */
export function PhoneCropPanel() {
  return (
    // Whatever is used here ends the step of the wheel before.
    <div onPointerDownCapture={finishWheel} onKeyDownCapture={finishWheel}>
      <Ratios className={styles.row} />
      <div className={styles.tools}>
        <Tool label="直橫" onClick={swap}>
          <ArrowLeftRight {...ICON} />
        </Tool>
        <ResetCrop label="還原" className={styles.tool} />
      </div>
    </div>
  );
}

/** In the panel of a wide screen. */
export function DesktopCropPanel() {
  const disabled = !useCanEdit();
  return (
    <div onPointerDownCapture={finishWheel} onKeyDownCapture={finishWheel}>
      <Section title="比例">
        <Ratios className={styles.grid} />
        <button type="button" className={styles.wide} disabled={disabled} onClick={swap}>
          <ArrowLeftRight {...ICON} />
          直橫互換
        </button>
      </Section>
      <div className={styles.section}>
        <ResetCrop label="還原裁切" className={styles.wide} />
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section} aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Ratios({ className }: { className: string | undefined }) {
  const { ratio: picked, landscape } = useCrop();
  const disabled = !useCanEdit();
  return (
    <div className={className} role="group" aria-label="比例">
      {RATIOS.map((ratio) => (
        <button
          key={ratio}
          type="button"
          aria-pressed={ratio === picked}
          disabled={disabled}
          onClick={() =>
            changeCrop(
              (crop, photo) => setRatio(crop, photo, ratio),
              (crop) => `比例 ${ratioName(ratio, crop.landscape)}`,
            )
          }
        >
          {ratioName(ratio, landscape)}
        </button>
      ))}
    </div>
  );
}

function Tool(props: { label: string; onClick: () => void; children: ReactNode }) {
  const { label, onClick, children } = props;
  const disabled = !useCanEdit();
  return (
    <button type="button" className={styles.tool} disabled={disabled} onClick={onClick}>
      {children}
      {label}
    </button>
  );
}

function ResetCrop({ label, className }: { label: string; className: string | undefined }) {
  const isCropped = useEditor((state) => state.params.crop !== null);
  const disabled = !useCanEdit() || !isCropped;
  return (
    <button
      type="button"
      className={className}
      title="只還原裁切和角度"
      disabled={disabled}
      onClick={resetCrop}
    >
      <RotateCcw {...ICON} />
      {label}
    </button>
  );
}
