import { canEdit, canExport, editor, exporter, showToast } from './app.ts';
import { finishWheel } from './crop-editing.ts';
import { selectPoint } from './curve-editing.ts';
import { defaultParams } from './params.ts';

const DONE_MS = 1200;

/** Shows another step of the history. */
export function showStep(index: number): void {
  finishWheel();
  const { steps, current } = editor.state.history;
  if (!canEdit() || !editor.goToStep(index)) return;
  selectPoint(null);
  if (index === current - 1) showToast(`復原：${steps[current]?.name}`, DONE_MS);
  if (index === current + 1) showToast(`重做：${steps[index]?.name}`, DONE_MS);
}

/** By this many steps. */
function go(by: number): void {
  // Behind the panel, nobody would see it.
  if (exporter.isOpen) return;
  // What the wheel did is a step of its own, also when it is not over yet.
  finishWheel();
  showStep(editor.state.history.current + by);
}
export const undo = () => go(-1);
export const redo = () => go(1);

export function reset(): void {
  if (!canEdit()) return;
  finishWheel();
  editor.setParams(defaultParams());
  selectPoint(null);
  editor.commit('重設');
  showToast('已重設，可以按復原', DONE_MS);
}

export function openExport(): void {
  if (!canExport()) return;
  finishWheel();
  exporter.open();
}
