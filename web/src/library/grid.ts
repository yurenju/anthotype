// Draws the photos around the visible part of the library, and nothing else.
// It works on the elements directly: while someone scrolls, React would have to
// compare hundreds of them for each frame.
import type { ListedPhoto } from '../../../shared/library.ts';
import { Store } from '../store.ts';
import { LongPress } from '../ui/long-press.ts';
import {
  describeAmount,
  describeDay,
  describeDaysLeft,
  describeMonth,
  describeTime,
} from './dates.ts';
import {
  type Anchor,
  anchorAt,
  HEADER,
  type Layout,
  layOut,
  middleOf,
  type Months,
  neighbourRow,
  partAt,
  placeRow,
  positionOf,
  rowAt,
  rowOf,
  rowsBetween,
  type Shape,
  shapeOf,
  type ThumbnailSize,
  yearAway,
} from './layout.ts';
import { describeMarks } from './marking.ts';
import type { PhotoList } from './photo-list.ts';
import styles from './grid.module.css';

/** The limit is 200. One more can stay outside of the screen because it has the focus. */
const MAX_TILES = 199;
/** Faster than this many screens in a second, there are only colors. */
const FAST = 3;
/** No movement for this long, in milliseconds, counts as having stopped. */
const STOPPED = 150;
/** An image that is really gone must not be asked for again and again. */
const MAX_FAILURES = 3;
/** A finger on the rail rests longer before it goes on. */
const STOPPED_DRAGGING = 300;

export interface Content {
  list: PhotoList;
  missing: Months;
  size: ThumbnailSize;
  isDesktop: boolean;
  /** 1 for each selected photo of the list. Null while nobody selects. */
  picked: Uint8Array | null;
  /** In the trash, only the photos count, and not what was said about them. */
  isInTrash: boolean;
}

export interface GridOptions {
  /** Where someone was, see `destroy`. */
  anchor: Anchor | null;
  /** Null when the photo has none. */
  thumbnailOf: (photo: ListedPhoto) => string | null;
  hasFailed: (id: string) => boolean;
  onOpen: (id: string) => void;
  /** With the circle, by holding a finger on it, or while someone selects. */
  onPick: (id: string, isRange: boolean) => void;
  /** All photos of a day. */
  onPickMany: (ids: string[]) => void;
  /** All thumbnails on the screen are there. */
  onLoaded: () => void;
  onImageError: () => void;
}

interface Tile {
  id: string;
  row: number;
  button: HTMLButtonElement;
  image: HTMLImageElement;
  badge: SVGSVGElement;
  /** Its flag, the number of its stars, and a star. */
  marks: HTMLSpanElement;
  file: HTMLSpanElement;
  /** The circle for selecting it. Null until someone may want it. */
  check: HTMLElement | null;
  /** Null when there is no image to show. */
  url: string | null;
  state: 'waiting' | 'loading' | 'loaded' | 'failed';
  failures: number;
}

const NO_MARKS = { flag: 0, stars: 0 };

const SVG = 'http://www.w3.org/2000/svg';
/** The icons are defined once in ui/library/GridIcons.tsx. */
function createIcon(className: string | undefined): SVGSVGElement {
  const icon = document.createElementNS(SVG, 'svg');
  icon.setAttribute('aria-hidden', 'true');
  if (className) icon.setAttribute('class', className);
  icon.append(document.createElementNS(SVG, 'use'));
  return icon;
}
const setIcon = (icon: SVGSVGElement, name: string) =>
  icon.firstElementChild?.setAttribute('href', `#icon-${name}`);

function createCheck(): HTMLElement {
  const check = document.createElement('span');
  check.className = `${styles.check}`;
  const icon = createIcon(undefined);
  setIcon(icon, 'check');
  check.append(icon);
  return check;
}

const describe = (photo: ListedPhoto, hasFailed: boolean, isInTrash: boolean) =>
  [
    `${describeDay(photo.takenAt)} ${describeTime(photo.takenAt)}`,
    photo.name,
    !photo.displayable && '不能顯示',
    ...(isInTrash ? [] : describeMarks(photo)),
    !isInTrash && (hasFailed ? '沒有傳上去' : !photo.backedUp && '還沒備份'),
  ]
    .filter(Boolean)
    .join('，');

/** Of the day or the group that begins with this photo. */
const nameOf = (list: PhotoList, first: number): string =>
  list.groups ? describeDaysLeft(list.groups[first] ?? 0) : describeDay(list.takenAt[first] ?? 0);

const labelOf = (header: HTMLElement) =>
  header.querySelector('button')?.getAttribute('aria-label') ?? null;
const photoAt = (target: Element) =>
  target.closest<HTMLElement>('[data-photo]')?.dataset.photo ?? null;

export class Grid {
  /** Changes with every new layout, but not while scrolling. */
  readonly store = new Store<{ layout: Layout | null; list: PhotoList | null }>({
    layout: null,
    list: null,
  });
  readonly #scroller: HTMLElement;
  readonly #canvas: HTMLElement;
  readonly #options: GridOptions;
  readonly #resizes: ResizeObserver;
  /** Of all listeners. */
  readonly #end = new AbortController();
  readonly #scrollListeners = new Set<() => void>();
  #content: Content | null = null;
  /** Where someone was, also while a filter leaves no photo. */
  #anchor: Anchor | null = null;
  /** Where that has led to. With only a few photos, it may be far from the anchor. */
  #anchoredTop: number | null = null;
  /** By the index of their photo. */
  #tiles = new Map<number, Tile>();
  /** Headers and months, by their row. */
  readonly #headers = new Map<number, HTMLElement>();
  readonly #unused: Tile[] = [];
  #visible: [first: number, end: number] = [0, 0];
  #drawn: [first: number, end: number] = [0, 0];
  #frame = 0;
  #lastTop = 0;
  #lastTime = 0;
  #isMoving = false;
  #isDragging = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Index of the photo that the Tab key goes to. */
  #active = 0;
  /** Where the up and down keys are heading. */
  #column: number | null = null;
  /** The photo that a finger is on. */
  #held = '';
  readonly #press = new LongPress(() => this.#options.onPick(this.#held, false));

  constructor(scroller: HTMLElement, canvas: HTMLElement, options: GridOptions) {
    this.#scroller = scroller;
    this.#canvas = canvas;
    this.#options = options;
    this.#anchor = options.anchor;
    const { signal } = this.#end;
    scroller.addEventListener('scroll', this.#onScroll, { passive: true, signal });
    canvas.addEventListener('keydown', this.#onKeyDown, { signal });
    canvas.addEventListener('click', this.#onClick, { signal });
    canvas.addEventListener('focusin', this.#onFocus, { signal });
    canvas.addEventListener('pointerdown', this.#onPointerDown, { signal });
    canvas.addEventListener('pointerover', this.#onPointerOver, { signal });
    canvas.addEventListener('pointermove', this.#press.move, { signal });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
      canvas.addEventListener(type, this.#press.cancel, { signal });
    }
    // A long touch would open the menu of the browser.
    canvas.addEventListener('contextmenu', this.#press.menu, { signal });
    this.#resizes = new ResizeObserver(() => this.#resized());
    this.#resizes.observe(scroller);
  }

  /** Returns where someone was, for the next one. */
  destroy(): Anchor | null {
    // The element may have left the page, and then it is at the top.
    this.#follow(this.#lastTop);
    this.#resizes.disconnect();
    this.#end.abort();
    this.#press.cancel();
    cancelAnimationFrame(this.#frame);
    clearTimeout(this.#timer);
    for (const tile of this.#tiles.values()) this.#cancel(tile);
    this.#tiles.clear();
    this.#canvas.replaceChildren();
    return this.#anchor;
  }

  get #layout(): Layout | null {
    return this.store.get().layout;
  }

  /** What the photo at the top of the screen shows must not move away. */
  show(content: Content): void {
    this.#content = { ...content };
    const shape = this.#shape();
    if (!shape) return;
    this.#follow(this.#scroller.scrollTop);
    const next = layOut(content.list, content.missing, shape);
    // The size of the scrolled element first, or the position is cut off.
    this.#canvas.style.height = `${next.height}px`;
    this.store.set({ layout: next, list: content.list });
    const day = this.#takeOver(content.list);
    const anchor = this.#anchor;
    if (anchor) this.#moveTo(positionOf(next, content.list, anchor));
    this.#anchoredTop = this.#scroller.scrollTop;
    this.#draw(true);
    if (day !== null) this.#focusDay(day);
  }

  /** Finds the anchor again after someone has scrolled. */
  #follow(scrollTop: number): void {
    const { list, layout } = this.store.get();
    // Until then, a few matches of a filter do not change where they were.
    const isWhereItWas = Math.abs(scrollTop - (this.#anchoredTop ?? Infinity)) < 1;
    if (layout && list?.length && !isWhereItWas) {
      this.#anchor = anchorAt(layout, list, scrollTop);
    }
  }

  /** Other photos of the same list are selected. Nothing moves. */
  pick(picked: Uint8Array | null): void {
    if (!this.#content || this.#content.picked === picked) return;
    this.#content.picked = picked;
    for (const [index, tile] of this.#tiles) this.#fillCheck(tile, index);
    for (const [row, header] of this.#headers) this.#fillHeader(header, row);
    if (this.#layout) this.#updateTabStop(this.#layout);
  }

  #shape(): Shape | null {
    const { clientWidth, clientHeight } = this.#scroller;
    if (!this.#content || clientWidth === 0) return null;
    const { size, isDesktop } = this.#content;
    return shapeOf(size, clientWidth, clientHeight, isDesktop);
  }

  #resized(): void {
    const shape = this.#shape();
    if (!shape || !this.#content) return;
    const old = this.#layout?.shape;
    if (old?.width !== shape.width || old.gap !== shape.gap || old.target !== shape.target) {
      this.show(this.#content);
    } else {
      this.#draw();
    }
  }

  /**
   * Finds the photos of the tiles in a new list, so that their images stay.
   * Headers are made anew. Returns the day whose button had the focus.
   */
  #takeOver(list: PhotoList): string | null {
    const focused = this.#focused();
    let day: string | null = null;
    const tiles = [...this.#tiles.values()];
    this.#tiles = new Map();
    for (const tile of tiles) {
      const index = list.indexOf(tile.id);
      if (index >= 0) this.#tiles.set(index, tile);
      else this.#release(tile);
    }
    for (const header of this.#headers.values()) {
      if (header.contains(document.activeElement)) day = labelOf(header);
      header.remove();
    }
    this.#headers.clear();
    if (!focused) return day;
    const index = list.indexOf(focused.id);
    if (index >= 0) this.#active = index;
    // Someone has deleted it elsewhere.
    else queueMicrotask(() => this.focus(Math.min(this.#active, list.length - 1)));
    return day;
  }

  #focusDay(day: string): void {
    const header = [...this.#headers.values()].find((header) => labelOf(header) === day);
    if (header) header.querySelector('button')?.focus({ preventScroll: true });
    // It is far away, or its photos are gone. Nothing has to move because of that.
    else this.#tiles.get(this.#active)?.button.focus({ preventScroll: true });
  }

  /** Does not count as scrolling. */
  #moveTo(top: number): void {
    if (Math.abs(top - this.#scroller.scrollTop) < 1) return;
    this.#scroller.scrollTop = top;
    this.#lastTop = this.#scroller.scrollTop;
  }

  // -- Scrolling --

  /** Runs once for each frame while the position changes. */
  followScroll(listener: () => void): () => void {
    this.#scrollListeners.add(listener);
    return () => this.#scrollListeners.delete(listener);
  }

  /** From 0 at the newest photo to 1 at the oldest. */
  get progress(): number {
    const { scrollTop, scrollHeight, clientHeight } = this.#scroller;
    return Math.min(1, scrollTop / Math.max(1, scrollHeight - clientHeight));
  }

  /** What the rail stands at. In the library, a month such as 202612. */
  get #part(): number | null {
    const { layout, list } = this.store.get();
    if (!layout?.length || !list) return null;
    return partAt(layout, list, rowAt(layout, this.#scroller.scrollTop));
  }
  /** The same as text. */
  get place(): string {
    const part = this.#part;
    if (part === null) return '';
    return this.store.get().list?.groups ? describeDaysLeft(part) : describeMonth(part);
  }

  /** While a finger is on the rail. No thumbnail loads on the way. */
  dragTo(progress: number): void {
    this.#isDragging = true;
    const { scrollHeight, clientHeight } = this.#scroller;
    this.#moved(true);
    this.#scroller.scrollTop = progress * (scrollHeight - clientHeight);
  }

  endDrag(): void {
    this.#isDragging = false;
    this.#stopped();
  }

  /** Where each month with photos starts, the newest first. In the trash, each group. */
  #partStarts(): { part: number; top: number }[] {
    const { layout, list } = this.store.get();
    const starts: { part: number; top: number }[] = [];
    if (!layout || !list) return starts;
    for (let row = 0; row < layout.length; row++) {
      if (layout.kinds[row] === 'photos') continue;
      const part = partAt(layout, list, row);
      if (starts.at(-1)?.part !== part) starts.push({ part, top: layout.tops[row] ?? 0 });
    }
    return starts;
  }

  /** To the start of a month: 1 is the next one with photos, -1 the one before. */
  goToMonth(distance: 1 | -1): void {
    const starts = this.#partStarts();
    const top = this.#scroller.scrollTop;
    const current = starts.findLastIndex((start) => start.top <= top + 1);
    // Going back first goes to the start of this month.
    const isInside = distance < 0 && (starts[current]?.top ?? 0) < top - 1;
    const next = Math.max(0, Math.min(starts.length - 1, current + (isInside ? 0 : distance)));
    this.#scroller.scrollTop = starts[next]?.top ?? 0;
  }

  /** One year older (1) or newer (-1). The trash has no years. */
  goToYear(direction: 1 | -1): void {
    if (this.store.get().list?.groups) return this.goToMonth(direction);
    const month = this.#part;
    if (month === null) return;
    const starts = this.#partStarts();
    const next = yearAway(
      starts.map(({ part }) => part),
      month,
      direction,
    );
    this.#scroller.scrollTop = starts.find(({ part }) => part === next)?.top ?? 0;
  }

  goToEnd(end: 'newest' | 'oldest'): void {
    this.#scroller.scrollTop = end === 'newest' ? 0 : this.#scroller.scrollHeight;
  }

  #onScroll = (): void => {
    this.#press.cancel();
    const { scrollTop, clientHeight } = this.#scroller;
    const now = performance.now();
    // After a pause, the time since the last event says nothing.
    const seconds = Math.min(100, now - this.#lastTime) / 1000;
    const isFast = Math.abs(scrollTop - this.#lastTop) > FAST * clientHeight * seconds;
    this.#lastTop = scrollTop;
    this.#lastTime = now;
    this.#moved(isFast || this.#isDragging);
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      this.#draw();
    });
  };

  #moved(isFast: boolean): void {
    this.#isMoving = isFast;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(this.#stopped, this.#isDragging ? STOPPED_DRAGGING : STOPPED);
  }

  #stopped = (): void => {
    clearTimeout(this.#timer);
    this.#isMoving = false;
    // The position may be newer than what is drawn.
    this.#draw();
  };

  // -- Drawing --

  #draw(isNew = false): void {
    const { layout, list } = this.store.get();
    if (!layout || !list) return;
    const { scrollTop, clientHeight } = this.#scroller;
    this.#visible = rowsBetween(layout, scrollTop, scrollTop + clientHeight);
    const [first, end] = this.#rowsToDraw(layout, scrollTop, clientHeight);
    if (isNew || first !== this.#drawn[0] || end !== this.#drawn[1]) {
      this.#drawn = [first, end];
      this.#drawRows(layout, list, isNew);
    }
    this.#updateTabStop(layout);
    this.#load();
    for (const listener of this.#scrollListeners) listener();
  }

  /** The visible rows and up to one screen on both sides, if there are not too many photos. */
  #rowsToDraw({ kinds, tops, counts, length }: Layout, top: number, height: number) {
    let [first, end] = this.#visible;
    let tiles = 0;
    const amount = (row: number) => (kinds[row] === 'photos' ? (counts[row] ?? 0) : 0);
    for (let row = first; row < end; row++) {
      if (tiles + amount(row) > MAX_TILES) return [first, row] as const;
      tiles += amount(row);
    }
    const isFree = (row: number) => tiles + amount(row) <= MAX_TILES;
    for (;;) {
      const above = first > 0 && (tops[first] ?? 0) > top - height && isFree(first - 1);
      if (above) tiles += amount(--first);
      const below = end < length && (tops[end] ?? 0) < top + 2 * height && isFree(end);
      if (below) tiles += amount(end++);
      if (!above && !below) return [first, end] as const;
    }
  }

  #drawRows(layout: Layout, list: PhotoList, isNew: boolean): void {
    const [first, end] = this.#drawn;
    const focused = this.#focused();
    const wanted = new Set<number>();
    for (let row = first; row < end; row++) {
      if (layout.kinds[row] !== 'photos') continue;
      const start = layout.firsts[row] ?? 0;
      for (let i = start; i < start + (layout.counts[row] ?? 0); i++) wanted.add(i);
    }
    for (const [index, tile] of this.#tiles) {
      // Removing it would lose the place of someone who uses the keyboard.
      if (wanted.has(index) || tile === focused) continue;
      this.#tiles.delete(index);
      this.#release(tile);
    }
    for (const [row, header] of this.#headers) {
      if ((row >= first && row < end) || header.contains(document.activeElement)) continue;
      this.#headers.delete(row);
      header.remove();
    }

    // In the order in which they are read. What is already there stays where it
    // is, because a moved element loses the focus.
    let next = this.#canvas.firstElementChild;
    const put = (element: Element) => {
      if (element === next) next = element.nextElementSibling;
      else this.#canvas.insertBefore(element, next);
    };
    const drawRow = (row: number, only?: number) => {
      const start = layout.firsts[row] ?? 0;
      const places = placeRow(layout, list, row);
      for (const [i, place] of places.entries()) {
        const index = start + i;
        if (only !== undefined && index !== only) continue;
        let tile = this.#tiles.get(index);
        if (!tile || isNew) {
          tile ??= this.#unused.pop() ?? this.#createTile();
          this.#tiles.set(index, tile);
          this.#fill(tile, list, index, row);
          const { style } = tile.button;
          style.left = `${place.left}px`;
          style.top = `${layout.tops[row]}px`;
          style.width = `${place.width}px`;
          style.height = `${Math.round(layout.heights[row] ?? 0)}px`;
        }
        put(tile.button);
      }
    };
    const kept = focused && !wanted.has(this.#active) ? this.#active : null;
    const keptRow = kept === null ? -1 : rowOf(layout, kept);
    if (kept !== null && keptRow < first) drawRow(keptRow, kept);
    for (let row = first; row < end; row++) {
      if (layout.kinds[row] === 'photos') drawRow(row);
      else put(this.#header(layout, list, row));
    }
    if (kept !== null && keptRow >= end) drawRow(keptRow, kept);
  }

  #header(layout: Layout, list: PhotoList, row: number): HTMLElement {
    const known = this.#headers.get(row);
    if (known) return known;
    const isDay = layout.kinds[row] === 'day';
    const first = layout.firsts[row] ?? 0;
    const element = document.createElement('div');
    element.className = `${isDay ? styles.day : styles.month}`;
    element.style.top = `${layout.tops[row]}px`;
    if (!isDay) element.style.height = `${layout.heights[row]}px`;
    const title = document.createElement('h2');
    title.textContent = isDay ? nameOf(list, first) : describeMonth(first);
    const amount = document.createElement('span');
    const photos = describeAmount(layout.counts[row] ?? 0);
    amount.textContent = isDay ? photos : `${photos}，載入中…`;
    element.append(title, amount);
    this.#headers.set(row, element);
    if (this.#content?.picked) this.#fillHeader(element, row);
    return element;
  }

  /** A day or a group can be selected as a whole. */
  #fillHeader(element: HTMLElement, row: number): void {
    const { layout, list } = this.store.get();
    const picked = this.#content?.picked;
    if (!layout || !list || layout.kinds[row] !== 'day') return;
    let button = element.querySelector('button');
    if (!picked) return button?.remove();
    const first = layout.firsts[row] ?? 0;
    const end = first + (layout.counts[row] ?? 0);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.setAttribute('aria-label', `選取 ${nameOf(list, first)}`);
      button.append(createCheck());
      element.prepend(button);
    }
    const isAll = picked.subarray(first, end).every(Boolean);
    button.setAttribute('aria-pressed', `${isAll}`);
  }

  #createTile(): Tile {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `${styles.tile}`;
    button.tabIndex = -1;
    const file = document.createElement('span');
    file.className = `${styles.file}`;
    file.append(createIcon(undefined), document.createElement('span'));
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    const badge = createIcon(styles.badge);
    const marks = document.createElement('span');
    marks.className = `${styles.marks}`;
    marks.append(createIcon(undefined), document.createElement('span'), createIcon(undefined));
    setIcon(marks.lastElementChild as SVGSVGElement, 'star');
    const badges = document.createElement('span');
    badges.className = `${styles.badges}`;
    badges.append(marks, badge);
    button.append(file, image, badges);
    const tile: Tile = {
      ...{ id: '', row: 0, url: null, state: 'waiting', failures: 0 },
      ...{ button, image, badge, marks, file, check: null },
    };
    image.addEventListener('load', () => {
      if (tile.state !== 'loading') return;
      tile.state = 'loaded';
      this.#load();
    });
    image.addEventListener('error', () => {
      if (tile.state !== 'loading') return;
      this.#cancel(tile);
      tile.state = 'failed';
      tile.failures++;
      this.#options.onImageError();
      this.#load();
    });
    return tile;
  }

  /** Everything but the image, which waits for `#load`. */
  #fill(tile: Tile, list: PhotoList, index: number, row: number): void {
    const photo = list.at(index);
    const { button, image, badge, marks, file } = tile;
    const isInTrash = this.#content?.isInTrash ?? false;
    const hasFailed = this.#options.hasFailed(photo.id);
    const url = this.#options.thumbnailOf(photo);
    if (tile.id !== photo.id) button.dataset.photo = photo.id;
    tile.id = photo.id;
    tile.row = row;
    if (tile.url !== url) {
      // With another address for the same photo, the old image stays until the
      // new one is there.
      if (!url) this.#cancel(tile);
      tile.url = url;
      tile.state = 'waiting';
      tile.failures = 0;
    }
    image.hidden = !url;
    file.hidden = url !== null;
    if (!url) {
      setIcon(file.firstElementChild as SVGSVGElement, photo.displayable ? 'image' : 'image-off');
      (file.lastElementChild as HTMLElement).textContent = photo.name;
    }
    badge.toggleAttribute('hidden', isInTrash || (photo.backedUp && !hasFailed));
    if (!photo.backedUp || hasFailed) setIcon(badge, hasFailed ? 'cloud-alert' : 'cloud-upload');
    const { flag, stars } = isInTrash ? NO_MARKS : photo;
    const [flagIcon, amount, star] = marks.children as unknown as [SVGSVGElement, Element, Element];
    marks.hidden = !flag && !stars;
    flagIcon.toggleAttribute('hidden', !flag);
    if (flag) setIcon(flagIcon, flag > 0 ? 'flag' : 'flag-off');
    for (const part of [amount, star]) part.toggleAttribute('hidden', !stars);
    amount.textContent = stars ? `${stars}` : '';
    button.toggleAttribute('data-rejected', flag < 0);
    // A dark photo on its own color would hardly look darker.
    button.style.backgroundColor =
      photo.color === null || flag < 0 ? '' : `#${photo.color.toString(16).padStart(6, '0')}`;
    button.setAttribute('aria-label', describe(photo, hasFailed, isInTrash));
    this.#fillCheck(tile, index);
  }

  /** Whether it is selected. */
  #fillCheck(tile: Tile, index: number): void {
    const picked = this.#content?.picked;
    if (picked) {
      this.#addCheck(tile);
      tile.button.setAttribute('aria-pressed', `${picked[index] === 1}`);
    } else {
      tile.button.removeAttribute('aria-pressed');
    }
  }

  /** Not earlier, because the first screen can do without. */
  #addCheck(tile: Tile): void {
    if (!tile.check) tile.button.append((tile.check = createCheck()));
  }

  /** Without an address, the browser stops loading the image. */
  #cancel(tile: Tile): void {
    tile.image.removeAttribute('src');
    tile.state = 'waiting';
  }

  #release(tile: Tile): void {
    this.#cancel(tile);
    tile.url = null;
    tile.id = '';
    tile.button.remove();
    tile.button.tabIndex = -1;
    this.#unused.push(tile);
  }

  /** First what is on the screen, then what is next to it. */
  #load(): void {
    if (this.#isMoving) return;
    const [first, end] = this.#visible;
    const tiles = [...this.#tiles.values()].filter(({ url }) => url !== null);
    const isVisible = ({ row }: Tile) => row >= first && row < end;
    const visible = tiles.filter(isVisible);
    this.#request(visible, 'high');
    if (visible.some(({ state }) => state === 'loading')) return;
    this.#options.onLoaded();
    this.#request(tiles, 'low');
  }

  #request(tiles: Tile[], priority: 'high' | 'low'): void {
    for (const tile of tiles) {
      if (tile.state !== 'waiting' || !tile.url) continue;
      tile.state = 'loading';
      tile.image.fetchPriority = priority;
      tile.image.src = tile.url;
    }
  }

  /** The server has answered again, perhaps after a login. */
  retry(): void {
    for (const tile of this.#tiles.values()) {
      if (tile.state === 'failed' && tile.failures < MAX_FAILURES) tile.state = 'waiting';
    }
    this.#load();
  }

  // -- Keyboard --

  #focused(): Tile | null {
    const element = document.activeElement;
    for (const tile of this.#tiles.values()) if (tile.button === element) return tile;
    return null;
  }

  /** Tab goes to one photo: the last one that had the focus, or the first on the screen. */
  #updateTabStop(layout: Layout): void {
    if (!this.#canvas.contains(document.activeElement)) {
      const { scrollTop } = this.#scroller;
      const [first, end] = this.#visible;
      for (let row = first; row < end; row++) {
        if (layout.kinds[row] !== 'photos') continue;
        this.#active = layout.firsts[row] ?? 0;
        if ((layout.tops[row] ?? 0) >= scrollTop) break;
      }
    }
    for (const [index, { button }] of this.#tiles) {
      const tabIndex = index === this.#active ? 0 : -1;
      if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex;
    }
    if (!this.#content?.picked) return;
    // And before it, to the day that it belongs to.
    const day = layout.kinds.lastIndexOf('day', rowOf(layout, this.#active));
    for (const [row, header] of this.#headers) {
      const button = header.querySelector('button');
      if (button) button.tabIndex = row === day ? 0 : -1;
    }
  }

  /** Moves the focus to a photo and brings it onto the screen. */
  focus(index: number): void {
    const { layout, list } = this.store.get();
    if (!layout || !list || index < 0 || index >= list.length) return;
    this.#active = index;
    const row = rowOf(layout, index);
    const top = layout.tops[row] ?? 0;
    const bottom = top + (layout.heights[row] ?? 0);
    const { scrollTop, clientHeight } = this.#scroller;
    if (top - HEADER < scrollTop) this.#scroller.scrollTop = top - HEADER;
    else if (bottom > scrollTop + clientHeight) {
      this.#scroller.scrollTop = bottom - clientHeight + layout.shape.gap;
    }
    this.#draw();
    this.#tiles.get(index)?.button.focus({ preventScroll: true });
  }

  /** Back from a photo: it is on the screen and has the focus. */
  reveal(id: string): void {
    const { layout, list } = this.store.get();
    const index = list?.indexOf(id) ?? -1;
    if (!layout || index < 0) return;
    const row = rowOf(layout, index);
    const top = layout.tops[row] ?? 0;
    const { scrollTop, clientHeight } = this.#scroller;
    const isVisible =
      top >= scrollTop && top + (layout.heights[row] ?? 0) <= scrollTop + clientHeight;
    if (!isVisible) this.#scroller.scrollTop = top - clientHeight / 3;
    this.#draw();
    const tile = this.#tiles.get(index);
    this.#active = index;
    tile?.button.focus({ preventScroll: true });
  }

  #onFocus = ({ target }: FocusEvent): void => {
    for (const [index, { button }] of this.#tiles) {
      if (button !== target || index === this.#active) continue;
      this.#active = index;
      this.#column = null;
      if (this.#layout) this.#updateTabStop(this.#layout);
    }
  };

  #onClick = (event: MouseEvent): void => {
    if (this.#press.wasLong(event)) return;
    const target = event.target as Element;
    const id = photoAt(target);
    if (!id) return this.#pickDay(target);
    if (this.#content?.picked || target.closest(`.${styles.check}`)) {
      this.#options.onPick(id, event.shiftKey);
    } else {
      this.#options.onOpen(id);
    }
  };

  #pickDay(target: Element): void {
    const { layout, list } = this.store.get();
    const header = target.closest('button')?.parentElement;
    for (const [row, element] of this.#headers) {
      if (element !== header || !layout || !list) continue;
      const first = layout.firsts[row] ?? 0;
      const length = layout.counts[row] ?? 0;
      this.#options.onPickMany(Array.from({ length }, (_, i) => list.id(first + i)));
    }
  }

  #onPointerDown = (event: PointerEvent): void => {
    this.#held = photoAt(event.target as Element) ?? '';
    this.#press.down(event, this.#held !== '' && !this.#content?.picked);
  };

  /** The mouse shows the circle. */
  #onPointerOver = ({ target, pointerType }: PointerEvent): void => {
    if (pointerType !== 'mouse') return;
    const id = photoAt(target as Element);
    for (const tile of this.#tiles.values()) if (tile.id === id) this.#addCheck(tile);
  };

  #onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const next = this.#nextOf(event.key);
    if (next === undefined) return;
    // Otherwise the page scrolls as well.
    event.preventDefault();
    if (next !== null) this.focus(next);
  };

  /** Null when there is nothing in that direction, undefined for other keys. */
  #nextOf(key: string): number | null | undefined {
    const { layout, list } = this.store.get();
    if (!layout || !list) return undefined;
    const from = this.#active;
    const last = list.length - 1;
    const isVertical = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(key);
    if (isVertical) this.#column ??= middleOf(layout, list, from);
    else this.#column = null;
    const column = this.#column ?? 0;
    switch (key) {
      case 'ArrowLeft':
        return from > 0 ? from - 1 : null;
      case 'ArrowRight':
        return from < last ? from + 1 : null;
      case 'ArrowUp':
        return neighbourRow(layout, list, from, -1, column);
      case 'ArrowDown':
        return neighbourRow(layout, list, from, 1, column);
      case 'Home':
        return 0;
      case 'End':
        return last;
      case 'PageUp':
      case 'PageDown': {
        const page = this.#scroller.clientHeight * (key === 'PageUp' ? -1 : 1);
        const top = (layout.tops[rowOf(layout, from)] ?? 0) + page;
        this.#scroller.scrollTop += page;
        if (top <= 0) return 0;
        const photo = layout.firsts[rowAt(layout, top)] ?? 0;
        // A month that has not arrived has no photos to go to.
        if (layout.kinds[rowAt(layout, top)] === 'month' || photo >= last) return last;
        const above = neighbourRow(layout, list, photo, -1, column);
        // The same column in the row that is a page away.
        return above === null ? photo : (neighbourRow(layout, list, above, 1, column) ?? photo);
      }
      default:
        return undefined;
    }
  }
}
