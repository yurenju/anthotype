import { Editor, type State } from './editor.ts';
import { type Light, usableLight } from './params.ts';
import { Soak } from './soak.ts';
import { Store, useStore } from './store.ts';

/** What all components share. There is one page with one photo. */
export const editor = new Editor();
export const soak = new Soak(editor);

const toast = new Store<{ text: string | null }>({ text: null });
let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Shows a short text above the photo, until `null` or for some time. */
export function showToast(text: string | null, forMs?: number): void {
  clearTimeout(toastTimer);
  toast.set({ text });
  if (forMs) toastTimer = setTimeout(() => toast.set({ text: null }), forMs);
}
export const useToast = () => useStore(toast, (state) => state.text);

export const useEditor = <S>(select: (state: State) => S): S => useStore(editor.store, select);

const isReady = ({ photo, gpu, busy }: State): boolean => photo !== null && gpu !== null && !busy;

/** Whether there is a photo to edit, and nothing else is going on. */
export const canEdit = (): boolean => isReady(editor.state) && !soak.store.get().running;
export const useCanEdit = (): boolean => {
  const running = useStore(soak.store, (state) => state.running);
  return useEditor(isReady) && !running;
};

/** The light of the shot, or a normal one without a photo. */
export const asShotLight = ({ photo }: State): Light =>
  usableLight({
    temperature: photo?.asShotTemperature ?? 5500,
    tint: photo?.asShotTint ?? 0,
  });
