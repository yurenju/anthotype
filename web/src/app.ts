import { DevicePhotos, type DeviceState } from './device/photos.ts';
import { Editor, kindOf, type State } from './editor.ts';
import { Exporter } from './export.ts';
import { Offline, type OfflineState } from './offline/offline.ts';
import { type AsShot, usableLight } from './params.ts';
import { canShare, saveFile, shareFile } from './save-file.ts';
import { Soak } from './soak.ts';
import { Store, useStore } from './store.ts';

/** What all components share. There is one page with one photo. */
export const editor = new Editor();
export const device = new DevicePhotos(editor);
export const offline = new Offline();
export const soak = new Soak(editor);
export const exporter = new Exporter(editor, { save: saveFile, canShare, share: shareFile });

const toast = new Store<{ text: string | null }>({ text: null });
let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Shows a short text above the photo, until `null` or for some time. */
export function showToast(text: string | null, forMs?: number): void {
  clearTimeout(toastTimer);
  toast.set({ text });
  if (forMs) toastTimer = setTimeout(() => toast.set({ text: null }), forMs);
}

// The photo and the edits are back by themselves. This says why it paused.
let seenLosses = 0;
editor.store.subscribe(() => {
  const { deviceLosses, busy, error } = editor.state;
  if (deviceLosses === seenLosses || busy) return;
  seenLosses = deviceLosses;
  if (!error) showToast('顯示卡中斷過，已經恢復', 2600);
});

export const toastText = (): string | null => toast.get().text;
export const useToast = () => useStore(toast, (state) => state.text);

export const useEditor = <S>(select: (state: State) => S): S => useStore(editor.store, select);

export const useDevice = <S>(select: (state: DeviceState) => S): S =>
  useStore(device.store, select);

export const useOffline = <S>(select: (state: OfflineState) => S): S =>
  useStore(offline.store, select);

export const isReady = ({ photo, gpu, busy }: State): boolean =>
  photo !== null && gpu !== null && !busy;

/** Whether there is a photo to edit, and nothing else is going on. */
export const canEdit = (): boolean => isReady(editor.state) && !soak.store.get().running;
export const useCanEdit = (): boolean => {
  const running = useStore(soak.store, (state) => state.running);
  return useEditor(isReady) && !running;
};

/** Not while the page explains a problem, such as a white balance that cannot be drawn. */
export const canExport = (): boolean => canEdit() && editor.state.error === null;
export const useCanExport = (): boolean => {
  const hasError = useEditor((state) => state.error !== null);
  return useCanEdit() && !hasError;
};

/** Where the white balance starts: the light of the shot, or a normal one without a photo. */
export function asShotLight({ photo }: State): AsShot {
  if (photo?.kind === 'image') return { kind: 'image', temperature: 0, tint: 0 };
  const { asShotTemperature: temperature = 5500, asShotTint: tint = 0 } = photo ?? {};
  return { kind: 'raw', ...usableLight({ temperature, tint }) };
}

export const usePhotoKind = () => useEditor(kindOf);
