import { type RefObject, useState } from 'react';
import { useCropTool } from '../crop-editing.ts';
import { Store, useStore } from '../store.ts';
import type { Size } from '../view.ts';
import { type Line, type ShownFrame, useCropGestures } from './use-crop-gestures.ts';
import styles from './CropFrame.module.css';

interface Props {
  stageRef: RefObject<HTMLElement | null>;
  photoRef: RefObject<HTMLElement | null>;
  /** Space that is left around the frame. */
  padding: number;
}

/** The frame of the crop over the photo, with everything that a pointer does there. */
export function CropFrame({ stageRef, photoRef, padding }: Props) {
  const [shown] = useState(
    () => new Store<ShownFrame>({ x: 0, y: 0, width: 0, height: 0, line: null }),
  );
  useCropGestures(stageRef, photoRef, padding, shown);
  const turning = useCropTool((state) => state.turning);
  const { x, y, width, height, line } = useStore(shown, (frame) => frame);
  const [left, top] = [x - width / 2, y - height / 2];
  return (
    <svg id="crop-frame" className={styles.frame} aria-hidden="true">
      <path
        className={styles.shade}
        d={`M-9999-9999H9999V9999H-9999ZM${left} ${top}h${width}v${height}h${-width}Z`}
      />
      <path className={styles.grid} d={gridPath(left, top, { width, height }, turning ? 9 : 3)} />
      <rect className={styles.border} x={left} y={top} width={width} height={height} />
      <path className={styles.handles} d={handlePath(left, top, { width, height })} />
      {line && <path className={styles.line} d={linePath(line)} />}
    </svg>
  );
}

const linePath = ({ from, to }: Line): string => `M${from.x} ${from.y}L${to.x} ${to.y}`;

function gridPath(left: number, top: number, { width, height }: Size, parts: number): string {
  return Array.from({ length: parts - 1 }, (_, i) => (i + 1) / parts)
    .map((at) => `M${left + width * at} ${top}v${height}M${left} ${top + height * at}h${width}`)
    .join('');
}

/** Thick lines around the corners and at the middle of the sides. */
function handlePath(left: number, top: number, { width, height }: Size): string {
  const length = Math.min(22, width / 3, height / 3);
  // Next to the border, so that they cover nothing of the picture.
  const [x0, y0, x1, y1] = [left - 2, top - 2, left + width + 2, top + height + 2];
  const [x, y] = [left + width / 2, top + height / 2];
  return [
    `M${x0} ${y0 + length}V${y0}H${x0 + length}`,
    `M${x1 - length} ${y0}H${x1}V${y0 + length}`,
    `M${x1} ${y1 - length}V${y1}H${x1 - length}`,
    `M${x0 + length} ${y1}H${x0}V${y1 - length}`,
    `M${x - length / 2} ${y0}h${length}M${x - length / 2} ${y1}h${length}`,
    `M${x0} ${y - length / 2}v${length}M${x1} ${y - length / 2}v${length}`,
  ].join('');
}
