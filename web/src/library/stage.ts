// Moves the open photo and the ones next to it: zooming, dragging and swiping.
// It works on the elements directly, so that they follow a finger without
// waiting for React.
import {
  DETAIL_SCALE,
  DOUBLE_TAP_DISTANCE,
  DOUBLE_TAP_MS,
  FITTED,
  keepInside,
  pinch,
  type Point,
  type Size,
  type Spread,
  spread,
  TAP_DISTANCE,
  type View,
  wheelScale,
  zoom,
} from '../view.ts';
import { resist, swipeTo } from './swipe.ts';

/** Between two photos while they move. The same as in one-photo.module.css. */
const GAP = 16;
const SLIDE_MS = 220;
/** The end of a swipe decides, not how it began. */
const SPEED_MS = 100;
/** A pinch that ends almost at the whole photo means the whole photo. */
const ALMOST_FITTED = 1.05;

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

interface Shown {
  id: string;
  hasPrevious: boolean;
  hasNext: boolean;
}

type Gesture =
  | { kind: 'press'; from: Point; start: number }
  | { kind: 'swipe'; from: Point; start: number; dx: number; moves: { at: number; x: number }[] }
  | { kind: 'pan'; from: Point; view: View }
  | { kind: 'pinch'; from: Spread; view: View }
  /** Nothing that means something here. */
  | { kind: 'other' };

export class Stage {
  readonly #stage: HTMLElement;
  readonly #track: HTMLElement;
  readonly #onSwitch: (direction: -1 | 1) => void;
  readonly #resizes: ResizeObserver;
  readonly #listeners = new AbortController();
  #shown: Shown | null = null;
  #view = FITTED;
  /** How far the photos are from their places. */
  #offset = 0;
  /** What the offset changes by when React has drawn the next photo. */
  #carry = 0;
  #frame = 0;
  #gesture: Gesture | null = null;
  readonly #pointers = new Map<number, Point>();
  #lastTap = { at: Number.NEGATIVE_INFINITY, point: { x: 0, y: 0 } };

  constructor(stage: HTMLElement, track: HTMLElement, onSwitch: (direction: -1 | 1) => void) {
    this.#stage = stage;
    this.#track = track;
    this.#onSwitch = onSwitch;
    const options = { signal: this.#listeners.signal };
    stage.addEventListener('pointerdown', this.#onDown, options);
    stage.addEventListener('pointermove', this.#onMove, options);
    stage.addEventListener('pointerup', this.#onUp, options);
    stage.addEventListener('pointercancel', this.#onUp, options);
    // React registers wheel events as passive, which cannot stop the browser's zoom.
    stage.addEventListener('wheel', this.#onWheel, { ...options, passive: false });
    this.#resizes = new ResizeObserver(() => this.#show(this.#view));
    this.#resizes.observe(stage);
  }

  destroy(): void {
    this.#listeners.abort();
    this.#resizes.disconnect();
    cancelAnimationFrame(this.#frame);
  }

  /** Call it when the photos have been drawn, before the browser shows them. */
  update(shown: Shown): void {
    const isOther = shown.id !== this.#shown?.id;
    this.#shown = shown;
    if (isOther) {
      this.#gesture = this.#pointers.size ? { kind: 'other' } : null;
      for (const box of this.#track.querySelectorAll<HTMLElement>('[data-box]')) {
        box.style.transform = '';
      }
      this.#view = FITTED;
      const offset = this.#carry && this.#offset + this.#carry;
      this.#carry = 0;
      this.#move(offset);
      this.#settle();
    }
    this.#show(this.#view);
  }

  // -- Where things are --

  get #box(): HTMLElement | null {
    return this.#track.querySelector('[data-current] [data-box]');
  }
  get #size(): Size {
    return { width: this.#stage.clientWidth, height: this.#stage.clientHeight };
  }

  /** The part of the photo that `view` describes, as far as that is possible. */
  #show(view: View): void {
    const box = this.#box;
    this.#stage.toggleAttribute('data-zoomed', box !== null && this.#view.scale > 1);
    if (!box) return;
    const fitted = { width: box.offsetWidth, height: box.offsetHeight };
    this.#view = keepInside(view, fitted, this.#size);
    const { x, y, scale } = this.#view;
    this.#stage.toggleAttribute('data-zoomed', scale > 1);
    box.style.transform = scale === 1 ? '' : `translate(${x}px, ${y}px) scale(${scale})`;
  }

  #move(offset: number): void {
    cancelAnimationFrame(this.#frame);
    this.#offset = offset;
    this.#track.style.transform = offset ? `translateX(${offset}px)` : '';
  }

  /** Everything slides back to its place, from wherever it is. */
  #settle(): void {
    if (!this.#offset) return;
    if (reducedMotion.matches) return this.#move(0);
    const from = this.#offset;
    const start = performance.now();
    const step = (now: number) => {
      const part = Math.min(1, Math.max(0, now - start) / SLIDE_MS);
      this.#move(part === 1 ? 0 : from * (1 - part) ** 3);
      if (part < 1) this.#frame = requestAnimationFrame(step);
    };
    this.#frame = requestAnimationFrame(step);
  }

  /** From the center of the stage. */
  #place(event: MouseEvent): Point {
    const box = this.#stage.getBoundingClientRect();
    return {
      x: event.clientX - box.left - box.width / 2,
      y: event.clientY - box.top - box.height / 2,
    };
  }

  // -- Fingers and the mouse --

  #fingers(): Spread | null {
    const [a, b] = [...this.#pointers.values()];
    return a && b ? spread(a, b) : null;
  }

  readonly #onDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.#stage.setPointerCapture(event.pointerId);
    const point = this.#place(event);
    this.#pointers.set(event.pointerId, point);
    const from = this.#pointers.size === 2 && this.#fingers();
    if (from) {
      this.#move(0);
      this.#gesture = { kind: 'pinch', from, view: this.#view };
    } else if (this.#pointers.size === 1) {
      // Stops photos that are still moving, right under the finger.
      this.#move(this.#offset);
      this.#gesture = { kind: 'press', from: point, start: this.#offset };
    }
  };

  readonly #onMove = (event: PointerEvent): void => {
    if (!this.#pointers.has(event.pointerId)) return;
    const point = this.#place(event);
    this.#pointers.set(event.pointerId, point);
    let gesture = this.#gesture;
    if (gesture?.kind === 'press') {
      const [dx, dy] = [point.x - gesture.from.x, point.y - gesture.from.y];
      if (Math.hypot(dx, dy) <= TAP_DISTANCE) return;
      const isSwipe = event.pointerType !== 'mouse' && Math.abs(dx) > Math.abs(dy);
      if (this.#view.scale > 1) gesture = { kind: 'pan', from: gesture.from, view: this.#view };
      // From here, so that nothing jumps.
      else if (isSwipe) gesture = { ...gesture, kind: 'swipe', from: point, dx: 0, moves: [] };
      else gesture = { kind: 'other' };
      this.#gesture = gesture;
      if (gesture.kind === 'other') this.#settle();
    }
    if (gesture?.kind === 'pinch') {
      const to = this.#fingers();
      if (to) this.#show(pinch(gesture.view, gesture.from, to));
    } else if (gesture?.kind === 'pan') {
      const { from, view } = gesture;
      this.#show({ ...view, x: view.x + point.x - from.x, y: view.y + point.y - from.y });
    } else if (gesture?.kind === 'swipe' && this.#shown) {
      gesture.dx = point.x - gesture.from.x;
      gesture.moves.push({ at: event.timeStamp, x: point.x });
      const swipe = { ...this.#shown, dx: gesture.dx, width: this.#size.width };
      this.#move(gesture.start + resist(swipe));
    }
  };

  readonly #onUp = (event: PointerEvent): void => {
    if (!this.#pointers.delete(event.pointerId)) return;
    const from = this.#fingers();
    if (from) {
      // The third finger is gone. The pinch goes on with the other two.
      this.#gesture = { kind: 'pinch', from, view: this.#view };
      return;
    }
    const [left] = this.#pointers.values();
    if (left) {
      // One finger of a pinch is still there and goes on moving the photo.
      this.#gesture = { kind: 'pan', from: left, view: this.#view };
      return;
    }
    const gesture = this.#gesture;
    this.#gesture = null;
    if (this.#view.scale < ALMOST_FITTED) this.#show(FITTED);
    const isDone = event.type === 'pointerup';
    if (gesture?.kind === 'swipe' && isDone && this.#swiped(gesture, event.timeStamp)) return;
    this.#settle();
    if (gesture?.kind === 'press' && isDone) this.#tapped(event);
  };

  #swiped({ dx, moves }: Extract<Gesture, { kind: 'swipe' }>, now: number): boolean {
    if (!this.#shown) return false;
    const recent = moves.filter(({ at }) => now - at < SPEED_MS);
    const [first, last] = [recent[0], recent.at(-1)];
    const ms = first && last ? last.at - first.at : 0;
    const speed = ms > 0 && first && last ? (last.x - first.x) / ms : 0;
    const { width } = this.#size;
    const direction = swipeTo({ ...this.#shown, dx, width, speed });
    if (!direction) return false;
    // The photo that comes is next to the old one, wherever that is now.
    this.#carry = direction * (width + GAP);
    this.#onSwitch(direction);
    return true;
  }

  #tapped(event: PointerEvent): void {
    const point = this.#place(event);
    const { at, point: last } = this.#lastTap;
    const isDouble =
      event.timeStamp - at < DOUBLE_TAP_MS &&
      Math.hypot(point.x - last.x, point.y - last.y) < DOUBLE_TAP_DISTANCE;
    this.#lastTap = { at: isDouble ? Number.NEGATIVE_INFINITY : event.timeStamp, point };
    if (!isDouble) return;
    this.#show(this.#view.scale > 1 ? FITTED : zoom(this.#view, DETAIL_SCALE, point));
  }

  readonly #onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const scale = this.#view.scale * wheelScale(event);
    this.#show(zoom(this.#view, scale, this.#place(event)));
  };
}
