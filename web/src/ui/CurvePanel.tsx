import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef } from 'react';
import { canEdit, editor, showToast, useCanEdit, useEditor } from '../app.ts';
import { clamp } from '../clamp.ts';
import {
  CHANNELS,
  commitCurve,
  grabPoint,
  moveSelected,
  pointText,
  removeSelected,
  selectChannel,
  selectedPoint,
  selectPoint,
  setCurveOpen,
  togglePulling,
  useCurveEditing,
} from '../curve-editing.ts';
import { canRemove, closestPoint } from '../curve.ts';
import { curveOutputs } from '../engine.ts';
import { histogramPath } from '../histogram.ts';
import type { Channel, CurvePoint } from '../params.ts';
import { useDrag } from './drag.ts';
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

/** How far from a point a press still takes it, in pixels. */
const REACH = { mouse: 14, touch: 34 };
/** One level of the display. */
const KEY_STEP = 1 / 255;
const KEYS: Record<string, CurvePoint> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

function Chart(props: {
  channel: Channel;
  points: readonly CurvePoint[];
  selected: number | null;
  disabled: boolean;
}) {
  const { channel, points, selected, disabled } = props;
  const frame = useRef<HTMLDivElement>(null);
  const grab = useRef({ start: [0, 0] as CurvePoint, isNew: false, before: editor.state.params });
  /** Input of the point that the last tap was on, if it was there before. */
  const tapped = useRef<number | null>(null);
  /** Whether keys changed something that is no step yet. */
  const typing = useRef(false);
  /** Whether the next render brings a new point, which should get the focus. */
  const wantsFocus = useRef(false);
  const line = useMemo(() => linePath(points), [points]);
  const bins = useEditor((state) => state.histogram?.curveInput[channel]);
  useEffect(() => editor.watchHistogram(), []);
  const focusPoint = (index: number) =>
    frame.current
      ?.querySelectorAll<HTMLElement>('[role=slider]')
      [index]?.focus({ preventScroll: true });
  useEffect(() => {
    if (wantsFocus.current && selected !== null) focusPoint(selected);
    wantsFocus.current = false;
  });

  const size = () => {
    const box = frame.current?.getBoundingClientRect();
    return box ?? { left: 0, top: 0, width: 1, height: 1 };
  };
  const drag = useDrag({
    onStart: (event) => {
      if (!canEdit()) return false;
      const { left, top, width, height } = size();
      const [x, y] = [event.clientX - left, event.clientY - top];
      const distance = ([input, output]: CurvePoint) =>
        Math.hypot(input * width - x, (1 - output) * height - y);
      const reach = event.pointerType === 'mouse' ? REACH.mouse : REACH.touch;
      const near = closestPoint(points, distance, reach);
      const before = editor.state.params;
      if (near === null) grabPoint(clamp(x / width, 0, 1), 0);
      else {
        selectPoint(near);
        focusPoint(near);
      }
      const isNew = before !== editor.state.params;
      grab.current = { start: selectedPoint() ?? [0, 0], isNew, before };
      wantsFocus.current = isNew;
      showSelected();
      return true;
    },
    onMove: (dx, dy) => {
      const { width, height } = size();
      const [input, output] = grab.current.start;
      moveSelected([input + dx / width, output - dy / height]);
    },
    onEnd: finish,
    onTap: () => {
      tapped.current = grab.current.isNew ? null : grab.current.start[0];
      finish();
    },
    onDoubleTap: () => {
      // Two fast taps on an empty place add one point, and do not remove it.
      if (grab.current.start[0] === tapped.current) removeSelected();
      finish();
    },
    onCancel: () => {
      showToast(null);
      selectPoint(null);
      editor.setParams(grab.current.before);
    },
  });
  function finish() {
    typing.current = false;
    showToast(null);
    commitCurve();
  }

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !canEdit()) return;
    // The focus stays when a step or a removal takes the selection away.
    selectPoint(index);
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      // Holding the key would go on with the next points.
      if (!event.repeat) removeSelected();
      return;
    }
    const direction = KEYS[event.key];
    const point = selectedPoint();
    if (!direction || !point) return;
    event.preventDefault();
    typing.current = true;
    const step = KEY_STEP * (event.shiftKey ? 10 : 1);
    moveSelected([point[0] + direction[0] * step, point[1] + direction[1] * step]);
  };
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
        <div ref={frame} className={styles.frame}>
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
              onKeyUp={() => typing.current && finish()}
              onBlur={() => typing.current && finish()}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

const QUARTERS = [0, 0.25, 0.5, 0.75, 1];
const GRID = QUARTERS.map((v) => `M${v} 0V1M0 ${v}H1`).join('');

function showSelected() {
  const point = selectedPoint();
  if (point) showToast(pointText(point));
}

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
