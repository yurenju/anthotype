import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { editor, useCanEdit, useEditor } from '../app.ts';
import {
  CHANNELS,
  pointText,
  removeSelected,
  selectChannel,
  selectPoint,
  setCurveOpen,
  togglePulling,
  useCurveEditing,
} from '../curve-editing.ts';
import { canRemove } from '../curve.ts';
import { curveOutputs } from '../engine.ts';
import { histogramPath } from '../histogram.ts';
import type { Channel, CurvePoint } from '../params.ts';
import { chartEvents, newChartMemory } from './curve-chart.ts';
import styles from './CurvePanel.module.css';

/** The curves with everything that belongs to them. The same on every screen. */
export function CurvePanel() {
  const disabled = !useCanEdit();
  const channel = useCurveEditing((state) => state.channel);
  const pulling = useCurveEditing((state) => state.pulling);
  const point = useCurveEditing((state) => state.point);
  const points = useEditor((state) => state.params.curve[channel]);
  const opened = useEditor((state) => state.opened);
  useEffect(() => {
    setCurveOpen(true);
    return () => setCurveOpen(false);
  }, []);
  useEffect(() => selectPoint(null), [opened]);
  return (
    <div className={styles.panel}>
      <div className={styles.row}>
        <div className={styles.channels} role="group" aria-label="曲線的顏色">
          {CHANNELS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={styles.button}
              aria-pressed={id === channel}
              disabled={disabled}
              onClick={() => selectChannel(id)}
            >
              {id !== 'all' && <span className={styles.dot} style={colorOf(id)} />}
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles.button}
          disabled={disabled || !canRemove(points, point)}
          onClick={removeSelected}
        >
          刪除點
        </button>
      </div>
      <Chart channel={channel} points={points} selected={point} disabled={disabled} />
      <button
        type="button"
        className={styles.button}
        aria-pressed={pulling}
        disabled={disabled}
        onClick={togglePulling}
      >
        在照片上拉
      </button>
    </div>
  );
}

const colorOf = (channel: Channel) =>
  ({
    '--curve': channel === 'all' ? 'var(--color-text)' : `var(--color-${channel})`,
  }) as CSSProperties;

const INPUTS = Array.from({ length: 129 }, (_, i) => i / 128);
const linePath = (points: readonly CurvePoint[]) =>
  curveOutputs(points, INPUTS)
    .map((output, i) => `${i ? 'L' : 'M'}${INPUTS[i]} ${(1 - output).toFixed(4)}`)
    .join('');

function Chart(props: {
  channel: Channel;
  points: readonly CurvePoint[];
  selected: number | null;
  disabled: boolean;
}) {
  const { channel, points, selected, disabled } = props;
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [memory] = useState(newChartMemory);
  const line = useMemo(() => linePath(points), [points]);
  const bins = useEditor((state) => state.histogram?.curveInput[channel]);
  useEffect(() => editor.watchHistogram(), []);
  const focusPoint = (index: number) =>
    frame?.querySelectorAll<HTMLElement>('[role=slider]')[index]?.focus({ preventScroll: true });
  const { finishTyping, onKeyDown, drag, focusNewPoint } = chartEvents(memory, {
    frame: () => frame?.getBoundingClientRect(),
    focusPoint,
  });
  useEffect(focusNewPoint);

  return (
    <div className={styles.area} role="group" aria-label="色調曲線">
      <div
        className={`${styles.chart} ${disabled ? styles.disabled : ''}`}
        style={colorOf(channel)}
        role="presentation"
        // The selected point gets the focus, not what is under the mouse.
        onMouseDown={(event) => event.preventDefault()}
        {...drag}
      >
        <div ref={setFrame} className={styles.frame}>
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            {bins && <path className={styles.histogram} d={histogramPath(bins)} />}
            <path className={styles.grid} d={GRID} />
            <path className={styles.diagonal} d="M0 1L1 0" />
            {channel === 'all' && <ChannelLines />}
            <path className={styles.line} d={line} />
          </svg>
          {points.map(([input, output], i) => (
            <span
              // Points have no other name than their place in the row.
              // oxlint-disable-next-line react/no-array-index-key
              key={i}
              className={`${styles.point} ${i === selected ? styles.selected : ''}`}
              style={{ left: `${input * 100}%`, top: `${(1 - output) * 100}%` }}
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label={`曲線點 ${i + 1}`}
              aria-valuemin={0}
              aria-valuemax={255}
              aria-valuenow={Math.round(output * 255)}
              aria-valuetext={pointText([input, output])}
              aria-disabled={disabled}
              onFocus={() => selectPoint(i)}
              onKeyDown={(event) => onKeyDown(event, i)}
              // A key that is held is one step, like a drag.
              onKeyUp={finishTyping}
              onBlur={finishTyping}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

const QUARTERS = [0, 0.25, 0.5, 0.75, 1];
const GRID = QUARTERS.map((v) => `M${v} 0V1M0 ${v}H1`).join('');

/** The other curves behind the one for all, when they are in use. */
function ChannelLines() {
  const curves = useEditor((state) => state.params.curve);
  return (['red', 'green', 'blue'] as const)
    .filter((channel) => curves[channel].some(([input, output]) => input !== output))
    .map((channel) => (
      <path
        key={channel}
        className={`${styles.line} ${styles.behind}`}
        style={colorOf(channel)}
        d={linePath(curves[channel])}
      />
    ));
}
