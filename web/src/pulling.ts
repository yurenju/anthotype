import { canEdit, editor, showToast } from './app.ts';
import { Store, useStore } from './store.ts';

/** What dragging up and down on the photo can change. */
export type PullTarget = 'curve' | 'mix';

/** How to use it. The first is for a finger, the second for a mouse that waits on the button. */
const HINTS: Record<PullTarget, { toast: string; title: string }> = {
  curve: {
    toast: '在照片上按住，往上變亮，往下變暗',
    title: '在照片上拉：按住照片，往上變亮、往下變暗',
  },
  mix: {
    toast: '在照片上按住想改的顏色，再上下拉',
    title: '在照片上拉：按住想改的顏色，再上下拉',
  },
};
export const pullTitle = (target: PullTarget): string => HINTS[target].title;

const pulling = new Store<{
  /** What is turned on. Only one can be. */
  chosen: PullTarget | null;
  /** Whether the controls of each can be seen. */
  curve: boolean;
  mix: boolean;
}>({ chosen: null, curve: false, mix: false });

export const usePulling = <S>(select: (state: ReturnType<typeof pulling.get>) => S): S =>
  useStore(pulling, select);

export const setPullable = (target: PullTarget, visible: boolean) =>
  pulling.set({ [target]: visible });

/** What a drag on the photo changes now. Nothing when its controls are out of sight. */
export const pullTarget = (state = pulling.get()): PullTarget | null =>
  state.chosen && state[state.chosen] ? state.chosen : null;

export function togglePulling(target: PullTarget): void {
  const chosen = pulling.get().chosen === target ? null : target;
  pulling.set({ chosen });
  showToast(chosen && HINTS[chosen].toast, 2600);
}

export interface Pull {
  /** Pixels upwards since the start. */
  move: (up: number) => void;
  end: () => void;
  cancel: () => void;
}

/**
 * A pull that begins once the GPU has found what is at the place. `begin` gets
 * it, and returns null when there is nothing to change. A cancelled pull leaves
 * the parameters as they were.
 */
export function startPull<T>(
  look: () => Promise<T | null>,
  begin: (found: T) => Pull | null,
): Pull | null {
  if (!canEdit()) return null;
  const before = editor.state.params;
  /** What the pull itself has set last. Anything else, such as undo, ends it. */
  let own = before;
  let pull: Pull | null = null;
  let up = 0;
  let status: 'running' | 'ended' | 'cancelled' = 'running';
  const isInterrupted = () => editor.state.params !== own;
  const move = () => {
    if (!pull || !canEdit()) return;
    if (isInterrupted()) {
      status = 'cancelled';
      showToast(null);
      return;
    }
    pull.move(up);
    own = editor.state.params;
  };
  const finish = () => {
    showToast(null);
    if (!isInterrupted()) pull?.end();
  };
  void look().then((found) => {
    // The answer takes a moment. A fast finger may be gone already.
    if (!found || status === 'cancelled' || editor.state.params !== before) return;
    pull = begin(found);
    own = editor.state.params;
    move();
    if (pull && status === 'ended') finish();
  });
  return {
    move: (next) => {
      up = next;
      if (status === 'running') move();
    },
    end: () => {
      if (status === 'cancelled') return;
      status = 'ended';
      if (pull) finish();
    },
    cancel: () => {
      const isOver = status === 'cancelled';
      status = 'cancelled';
      if (!pull || isOver) return;
      showToast(null);
      pull.cancel();
      if (!isInterrupted()) editor.setParams(before);
    },
  };
}
