import { canEdit, editor, showToast } from './app.ts';
import { selectPoint } from './curve-editing.ts';
import { defaultParams } from './params.ts';

const DONE_MS = 1200;

/** Shows another step of the history. */
export function showStep(index: number): void {
  const { steps, current } = editor.state.history;
  if (!canEdit() || !editor.goToStep(index)) return;
  selectPoint(null);
  if (index === current - 1) showToast(`復原：${steps[current]?.name}`, DONE_MS);
  if (index === current + 1) showToast(`重做：${steps[index]?.name}`, DONE_MS);
}

export const undo = () => showStep(editor.state.history.current - 1);
export const redo = () => showStep(editor.state.history.current + 1);

export function reset(): void {
  if (!canEdit()) return;
  editor.setParams(defaultParams());
  selectPoint(null);
  editor.commit('重設');
  showToast('已重設，可以按復原', DONE_MS);
}
