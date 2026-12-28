import { useEffect } from 'react';
import { Store, useStore } from './store.ts';
import { FITTED, type Size, type View } from './view.ts';

/** How the photo is looked at. */
const zoom = new Store<{
  view: View;
  /** Size of the picture at scale 1, in CSS pixels. */
  fitted: Size;
  /** Pixels of the screen per pixel of the photo. */
  ratio: number;
  /** Whether zooming to 100% would show more. */
  hasMore: boolean;
  /** Whether the sliders of the detail group can be seen. */
  detailOpen: boolean;
}>({ view: FITTED, fitted: { width: 0, height: 0 }, ratio: 1, hasMore: false, detailOpen: false });

export type ZoomState = ReturnType<typeof zoom.get>;

export const zoomState = (): ZoomState => zoom.get();
export const setZoom = (change: Partial<ZoomState>): void => zoom.set(change);
export const useZoom = <S>(select: (state: ZoomState) => S): S => useStore(zoom, select);

/** For the panel that has the detail group. */
export function useDetailOpen(open: boolean): void {
  useEffect(() => {
    setZoom({ detailOpen: open });
    return () => setZoom({ detailOpen: false });
  }, [open]);
}

/** What to show in the corner while the photo is zoomed. */
export const ratioText = ({ view, ratio }: ZoomState): string | null =>
  view.scale > 1 ? `${Math.round(ratio * 100)}%` : null;

/** Sharpening and noise can only be judged at 100%, so the way there is offered. */
export const offersFullSize = ({ view, hasMore, detailOpen }: ZoomState): boolean =>
  detailOpen && hasMore && view.scale === 1;

let zoomIn: () => void = () => {};
/** The stage says how to zoom to 100% in its middle. */
export const onZoomIn = (work: () => void): (() => void) => {
  zoomIn = work;
  return () => {
    if (zoomIn === work) zoomIn = () => {};
  };
};
export const zoomToFullSize = (): void => zoomIn();
