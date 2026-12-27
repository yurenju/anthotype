import {
  ArrowLeftRight,
  RotateCcw,
  RotateCcwSquare,
  RotateCwSquare,
  Ruler as RulerIcon,
  SquareAxisDashedVertical,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { useCanEdit, useEditor } from '../app.ts';
import {
  ANGLE,
  changeCrop,
  cropOf,
  finishWheel,
  isLeveling,
  resetCrop,
  setLeveling,
  setTurning,
  useCropTool,
} from '../crop-editing.ts';
import { flip, RATIOS, ratioName, setRatio, swapSides, turn } from '../crop.ts';
import type { Crop } from '../params.ts';
import { ICON } from './icon.ts';
import { Ruler } from './Ruler.tsx';
import { Slider } from './Slider.tsx';
import styles from './CropPanel.module.css';

function useCrop(): Crop {
  const photo = useEditor((state) => state.photo);
  const params = useEditor((state) => state.params);
  return cropOf({ photo, params }).crop;
}

const swap = () => changeCrop(swapSides, () => '直橫互換');
const turnLeft = () =>
  changeCrop(
    (crop) => turn(crop, -1),
    () => '向左轉 90°',
  );
const turnRight = () =>
  changeCrop(
    (crop) => turn(crop, 1),
    () => '向右轉 90°',
  );
const mirror = () => changeCrop(flip, () => '左右翻轉');

/** On a phone: one row for each kind of control, below the photo. */
export function PhoneCropPanel() {
  return (
    // Whatever is used here ends the step of the wheel before.
    <div onPointerDownCapture={finishWheel} onKeyDownCapture={finishWheel}>
      <Ratios className={styles.row} />
      <Turning className={styles.ruler}>
        <Ruler adjustment={ANGLE} />
      </Turning>
      <div className={styles.tools}>
        <LevelTool label="拉平" className={styles.tool} />
        <Tool label="直橫" onClick={swap}>
          <ArrowLeftRight {...ICON} />
        </Tool>
        <Directions />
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
      <Section title="轉正">
        <Turning>
          <Slider adjustment={ANGLE} />
        </Turning>
        <LevelTool label="畫線拉平" className={styles.wide} />
      </Section>
      <Section title="方向">
        <div className={styles.directions}>
          <Directions />
        </div>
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
  const pickedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // On a phone, the row is wider than the screen.
    pickedButton.current?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [picked]);
  return (
    <div className={className} role="group" aria-label="比例">
      {RATIOS.map((ratio) => (
        <button
          key={ratio}
          ref={ratio === picked ? pickedButton : null}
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

/** Shows more lines on the photo for as long as the control in it is dragged. */
function Turning({ className, children }: { className?: string; children: ReactNode }) {
  const stop = () => setTurning(false);
  return (
    <div
      className={className}
      onPointerDown={(event) => {
        if (event.button === 0) setTurning(true);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      {children}
    </div>
  );
}

/** Draws a line on the photo that becomes level. */
function LevelTool({ label, className }: { label: string; className: string | undefined }) {
  const disabled = !useCanEdit();
  const leveling = useCropTool((state) => state.leveling);
  return (
    <button
      type="button"
      className={className}
      aria-pressed={leveling}
      disabled={disabled}
      onClick={() => setLeveling(!isLeveling())}
    >
      <RulerIcon {...ICON} />
      {label}
    </button>
  );
}

function Directions() {
  return (
    <>
      <Tool label="左轉" onClick={turnLeft}>
        <RotateCcwSquare {...ICON} />
      </Tool>
      <Tool label="右轉" onClick={turnRight}>
        <RotateCwSquare {...ICON} />
      </Tool>
      <Tool label="翻轉" onClick={mirror}>
        <SquareAxisDashedVertical {...ICON} />
      </Tool>
    </>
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
      title="只還原裁切、角度和方向"
      disabled={disabled}
      onClick={resetCrop}
    >
      <RotateCcw {...ICON} />
      {label}
    </button>
  );
}
