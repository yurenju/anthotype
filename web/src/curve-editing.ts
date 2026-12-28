import { canEdit, editor, showToast } from './app.ts';
import { canRemove, movePoint, pointAt, removePoint } from './curve.ts';
import type { Channel, CurvePoint } from './params.ts';
import { type Pull, startPull } from './pulling.ts';
import { Store, useStore } from './store.ts';

export const CHANNELS: { id: Channel; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'red', label: '紅' },
  { id: 'green', label: '綠' },
  { id: 'blue', label: '藍' },
];

/** What the curve panel and the photo share. */
const editing = new Store<{
  channel: Channel;
  /** Index of the selected point. */
  point: number | null;
}>({ channel: 'all', point: null });

export const useCurveEditing = <S>(select: (state: ReturnType<typeof editing.get>) => S): S =>
  useStore(editing, select);

export const selectChannel = (channel: Channel) => editing.set({ channel, point: null });
export const selectPoint = (point: number | null) => editing.set({ point });

/** The curve that is shown, and which of its points is selected. */
export const selection = () => {
  const { channel, point } = editing.get();
  const points = editor.state.params.curve[channel];
  return { channel, points, index: point !== null && points[point] ? point : null };
};

function write(channel: Channel, points: readonly CurvePoint[]): void {
  const { params } = editor.state;
  if (points === params.curve[channel]) return;
  editor.setParams({ ...params, curve: { ...params.curve, [channel]: points } });
}

const LEVELS = 255;
const toLevel = (value: number) => Math.round(value * LEVELS);

/** Makes a step, such as "曲線（紅） 128 → 140". */
export function commitCurve(): void {
  const { channel } = editing.get();
  const point = selectedPoint();
  const values = point ? ` ${point.map(toLevel).join(' → ')}` : '';
  editor.commit(`${curveName(channel)}${values}`);
}

function curveName(channel: Channel): string {
  const label = CHANNELS.find(({ id }) => id === channel)?.label;
  return channel === 'all' ? '曲線' : `曲線（${label}）`;
}

/** Selects the point for an input, or a new one. `reach` is a distance between inputs. */
export function grabPoint(input: number, reach: number): void {
  const { channel, points } = selection();
  const grabbed = pointAt(points, input, reach, (curve, inputs) =>
    editor.around.curveOutputs(curve, inputs),
  );
  write(channel, grabbed.points);
  selectPoint(grabbed.index);
}

/** The selected point, or null. */
export function selectedPoint(): CurvePoint | null {
  const { points, index } = selection();
  return index === null ? null : (points[index] ?? null);
}

/** As levels of the display, such as "輸入 128，輸出 140". */
export const pointText = ([input, output]: CurvePoint): string =>
  `輸入 ${toLevel(input)}，輸出 ${toLevel(output)}`;

export function moveSelected(to: CurvePoint): void {
  const { channel, points, index } = selection();
  if (index === null || !canEdit()) return;
  const moved = movePoint(points, index, to);
  write(channel, moved);
  if (moved[index]) showToast(pointText(moved[index]));
}

export function removeSelected(): void {
  const { channel, points, index } = selection();
  if (!canRemove(points, index) || !canEdit()) return;
  const [input = 0] = points[index] ?? [];
  write(channel, removePoint(points, index));
  selectPoint(null);
  editor.commit(`${curveName(channel)} 刪除點 ${toLevel(input)}`);
}

/** How close the brightness in the photo has to be to an existing point. */
const PULL_REACH = 0.045;
/** Finger movement from black to white. */
const PULL_PIXELS = 260;

/** Starts to pull the curve at the brightness of this place, from 0 to 1. */
export const startCurvePull = (x: number, y: number): Pull | null =>
  startPull(
    () => editor.pickTones(x, y),
    (tones) => {
      grabPoint(tones[editing.get().channel], PULL_REACH);
      const from = selectedPoint();
      return (
        from && {
          move: (up) => moveSelected([from[0], from[1] + up / PULL_PIXELS]),
          end: commitCurve,
          cancel: () => selectPoint(null),
        }
      );
    },
  );
