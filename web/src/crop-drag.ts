import {
  type Box,
  boxOf,
  isInside,
  lockedRatio,
  rotate,
  smallestSide,
  turnedSize,
} from './crop.ts';
import type { Crop } from './params.ts';
import type { Point, Size } from './view.ts';

/** How photo and frame are shown. Positions count from the center of the stage. */
export interface Camera {
  /** CSS pixels for one pixel of the photo. */
  scale: number;
  /** Center of the frame. */
  x: number;
  y: number;
}

/** The dragged sides of the frame. -1 is left or top, 0 is neither. */
export interface Handle {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** Shows the frame in the middle and as large as `padding` allows. */
export function fitFrame(box: Size, stage: Size, padding: number): Camera {
  const scale = Math.min(
    (stage.width - 2 * padding) / box.width,
    (stage.height - 2 * padding) / box.height,
  );
  // A stage that is not laid out yet has no size.
  return { scale: Math.max(scale, 1e-6), x: 0, y: 0 };
}

/** What is at this place of the stage. `near` is how far a handle reaches. */
export function hitFrame(
  at: Point,
  box: Size,
  camera: Camera,
  near: number,
): Handle | 'inside' | 'outside' {
  const side = (offset: number, length: number): -1 | 0 | 1 | null => {
    const beyond = Math.abs(offset) - length / 2;
    if (beyond > near) return null;
    // Leaves the middle of a flat frame free, to move the photo.
    if (beyond <= -Math.min(near, length / 3)) return 0;
    return offset < 0 ? -1 : 1;
  };
  const x = side(at.x - camera.x, box.width * camera.scale);
  const y = side(at.y - camera.y, box.height * camera.scale);
  if (x === null || y === null) return 'outside';
  return x || y ? { x, y } : 'inside';
}

/** While the pointer is outside, the photo shrinks by this per pixel and second. */
const HOLD_SPEED = 0.02;
/** Further outside than this is not faster. */
const FASTEST_PIXELS = 60;
/** Growth of a frame by less than this share is none. */
const ROUNDING = 1e-4;

/**
 * Changes the size of the frame. The opposite side stays where it is, on the
 * photo and on the screen. Where the screen has no more room for the frame, the
 * photo gets smaller instead: at once with the pointer, and then slowly for as
 * long as it is held outside.
 */
export class EdgeDrag {
  readonly #crop: Crop;
  readonly #photo: Size;
  readonly #handle: Handle;
  readonly #ratio: number | null;
  readonly #start: Box;
  /** The size at the start and the largest one, in CSS pixels. */
  readonly #startSize: Size;
  readonly #room: Size;
  /** The place that stays, on the photo and on the stage. */
  readonly #kept: Point;
  readonly #anchor: Point;
  /** From the dragged side to the pointer. */
  readonly #offset: Point;
  #camera: Camera;
  #at: Point;
  /** How many times larger than its room the frame should be. */
  #excess = 1;
  /** Pixels that it should be larger. */
  #outside = 0;

  constructor(options: {
    crop: Crop;
    photo: Size;
    camera: Camera;
    stage: Size;
    padding: number;
    handle: Handle;
    at: Point;
  }) {
    const { crop, photo, camera, stage, padding, handle, at } = options;
    const box = boxOf(crop, photo);
    const size = { width: box.width * camera.scale, height: box.height * camera.scale };
    const half = { x: (handle.x * size.width) / 2, y: (handle.y * size.height) / 2 };
    const anchor = { x: camera.x - half.x, y: camera.y - half.y };
    const room = (direction: number, from: number, length: number) => {
      const limit = length / 2 - padding;
      // Without a dragged side, it grows to both.
      return direction ? limit - direction * from : 2 * (limit - Math.abs(from));
    };
    this.#crop = crop;
    this.#photo = photo;
    this.#handle = handle;
    this.#ratio = lockedRatio(crop, photo);
    this.#start = box;
    this.#startSize = size;
    this.#room = {
      width: Math.max(room(handle.x, anchor.x, stage.width), size.width),
      height: Math.max(room(handle.y, anchor.y, stage.height), size.height),
    };
    const toCenter = this.#toCenter(box);
    this.#kept = { x: box.x - toCenter.x, y: box.y - toCenter.y };
    this.#anchor = anchor;
    this.#offset = { x: at.x - camera.x - half.x, y: at.y - camera.y - half.y };
    this.#camera = camera;
    this.#at = at;
  }

  /** Whether `hold` does something. */
  get isOutside(): boolean {
    return this.#outside > 0;
  }

  /** The pointer moved. */
  move(at: Point): { box: Box; camera: Camera } {
    this.#at = at;
    return this.#update(0);
  }

  /** Time went by without a move. */
  hold(seconds: number): { box: Box; camera: Camera } {
    return this.#update(seconds);
  }

  #update(seconds: number): { box: Box; camera: Camera } {
    const [handle, room, ratio] = [this.#handle, this.#room, this.#ratio];
    const wanted = this.#wantedSize();
    const excess = Math.max(wanted.width / room.width, wanted.height / room.height, 1);
    this.#outside = Math.max(wanted.width - room.width, wanted.height - room.height, 0);
    const before = this.#camera.scale;
    let scale = before;
    if (excess > this.#excess) scale *= this.#excess / excess;
    scale *= Math.exp(-Math.min(this.#outside, FASTEST_PIXELS) * HOLD_SPEED * seconds);
    this.#excess = excess;

    const shown = ratio
      ? { width: wanted.width / excess, height: wanted.height / excess }
      : {
          width: Math.min(wanted.width, room.width),
          height: Math.min(wanted.height, room.height),
        };
    let box = this.#resize(shown, scale);
    if (scale < before) {
      const old = this.#resize(shown, before);
      const isSame = (a: number, b: number) => a < b * (1 + ROUNDING);
      if (isSame(box.width, old.width) && isSame(box.height, old.height)) {
        // The photo ends here. Making it smaller would show no more of it.
        [box, scale] = [old, before];
      } else {
        // Not smaller than it takes for the frame to fill its room.
        const across = handle.x || ratio ? shown.width / box.width : Number.POSITIVE_INFINITY;
        const down = handle.y || ratio ? shown.height / box.height : Number.POSITIVE_INFINITY;
        const enough = Math.min(before, Math.max(scale, Math.min(across, down)));
        if (enough > scale) {
          scale = enough;
          if (!ratio) box = this.#resize(shown, scale);
        }
      }
    }
    this.#camera = {
      scale,
      x: this.#anchor.x + (handle.x * box.width * scale) / 2,
      y: this.#anchor.y + (handle.y * box.height * scale) / 2,
    };
    return { box, camera: this.#camera };
  }

  /** The size that brings the dragged side to the pointer, in CSS pixels. */
  #wantedSize(): Size {
    const handle = this.#handle;
    const length = (axis: 'x' | 'y', start: number) => {
      const pulled = this.#at[axis] - this.#offset[axis] - this.#anchor[axis];
      return handle[axis] ? Math.max(handle[axis] * pulled, 1) : start;
    };
    const width = length('x', this.#startSize.width);
    const height = length('y', this.#startSize.height);
    if (!this.#ratio) return { width, height };
    // The other side follows. At a corner, the one that is pulled further counts.
    const locked = Math.max(handle.x ? width : 0, handle.y ? height * this.#ratio : 0);
    return { width: locked, height: locked / this.#ratio };
  }

  /** The frame closest to a size in CSS pixels that the photo has room for. */
  #resize(size: Size, scale: number): Box {
    const start = this.#start;
    const least = smallestSide(this.#photo);
    const width = Math.max(size.width / scale, least);
    const height = Math.max(size.height / scale, least);
    if (this.#ratio) {
      const factor = Math.max(width / start.width, height / start.height);
      return this.#furthest(factor - 1, (by) =>
        this.#box(start.width * (1 + by), start.height * (1 + by)),
      );
    }
    // One after the other, so that one can go on when the other is at its end.
    const wide = this.#furthest(width - start.width, (by) =>
      this.#box(start.width + by, start.height),
    );
    return this.#furthest(height - start.height, (by) => this.#box(wide.width, start.height + by));
  }

  /** From the place that stays to the center of a frame, on the photo. */
  #toCenter({ width, height }: Size): Point {
    const half = { x: (this.#handle.x * width) / 2, y: (this.#handle.y * height) / 2 };
    return rotate(half, -this.#crop.angle);
  }

  #box(width: number, height: number): Box {
    const toCenter = this.#toCenter({ width, height });
    return { width, height, x: this.#kept.x + toCenter.x, y: this.#kept.y + toCenter.y };
  }

  /** Goes from 0 as far as `to`, or until the photo ends. */
  #furthest(to: number, at: (by: number) => Box): Box {
    const { angle, turns } = this.#crop;
    const photo = turnedSize(this.#photo, turns);
    const fits = (share: number) => isInside(at(share * to), angle, photo);
    if (fits(1)) return at(to);
    let [inside, outside] = [0, 1];
    for (let i = 0; i < 26; i++) {
      const middle = (inside + outside) / 2;
      if (fits(middle)) inside = middle;
      else outside = middle;
    }
    return at(inside * to);
  }
}
