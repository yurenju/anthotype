import { canEdit, editor, showToast } from './app.ts';
import { canRemove, movePoint, pointAt, removePoint } from './curve.ts';
import type { Channel, CurvePoint } from './params.ts';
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
  /** Whether dragging on the photo should change the curve. */
  pulling: boolean;
  /** Whether the curve can be seen. */
  open: boolean;
}>({ channel: 'all', point: null, pulling: false, open: false });

export const useCurveEditing = <S>(select: (state: ReturnType<typeof editing.get>) => S): S =>
  useStore(editing, select);

export const selectChannel = (channel: Channel) => editing.set({ channel, point: null });
export const selectPoint = (point: number | null) => editing.set({ point });
export const setCurveOpen = (open: boolean) => editing.set({ open });
export const isPulling = ({ pulling, open } = editing.get()): boolean => pulling && open;

export function togglePulling(): void {
  const pulling = !editing.get().pulling;
  editing.set({ pulling });
  showToast(pulling ? '在照片上按住，往上變亮，往下變暗' : null, 2600);
}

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

export interface Pull {
  /** Pixels upwards since the start. */
  move: (up: number) => void;
  end: () => void;
  cancel: () => void;
}

/** Starts to pull the curve at the brightness of this place, from 0 to 1. */
export function startPull(x: number, y: number): Pull | null {
  if (!canEdit()) return null;
  const { channel } = editing.get();
  const before = editor.state.params;
  let from: CurvePoint | null = null;
  let up = 0;
  let status: 'running' | 'ended' | 'cancelled' = 'running';
  const apply = () => {
    if (from) moveSelected([from[0], from[1] + up / PULL_PIXELS]);
  };
  const finish = () => {
    showToast(null);
    commitCurve();
  };
  void editor.pickTones(x, y).then((tones) => {
    // The answer takes a moment. A fast finger may be gone already.
    if (!tones || status === 'cancelled' || editor.state.params !== before) return;
    grabPoint(tones[channel], PULL_REACH);
    from = selectedPoint();
    apply();
    if (status === 'ended') finish();
  });
  return {
    move: (next) => {
      up = next;
      if (status === 'running') apply();
    },
    end: () => {
      status = 'ended';
      if (from) finish();
    },
    cancel: () => {
      status = 'cancelled';
      if (!from) return;
      showToast(null);
      selectPoint(null);
      editor.setParams(before);
    },
  };
}
