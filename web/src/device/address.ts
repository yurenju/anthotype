// Which photo of this device is open is part of the address, as in the
// library. So a reload comes back to it, and the back button of the browser or
// the phone goes to the list. A photo that is not stored has no id yet.
const PHOTO = '#photo=';
const UNSTORED = 'new';
const ID = /^[0-9a-f]{64}$/;

/** The part of a browser that this needs. */
export interface Browser {
  history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'back'>;
  location: Pick<Location, 'hash' | 'pathname' | 'search'>;
  onMove(listener: () => void): void;
}

interface State {
  /** The list is the entry before this one. */
  overList?: boolean;
  /** Someone selects photos of the list. */
  picking?: boolean;
}

export class Address {
  readonly #browser: Browser;
  /** The browser goes back a moment after it was asked to. */
  #arrive: (() => void) | null = null;
  settled: Promise<void> = Promise.resolve();

  /** `onMove`: someone else than this class has changed the address. */
  constructor(browser: Browser, onMove: () => void) {
    this.#browser = browser;
    browser.onMove(() => {
      const arrive = this.#arrive;
      this.#arrive = null;
      if (arrive) arrive();
      else onMove();
    });
  }

  get isOpen(): boolean {
    return this.#browser.location.hash.startsWith(PHOTO);
  }
  get photo(): string | null {
    const id = this.isOpen ? this.#browser.location.hash.slice(PHOTO.length) : '';
    return ID.test(id) ? id : null;
  }

  /** Whether this entry of the history is the selection. It is over the list. */
  get isPicking(): boolean {
    const state = this.#browser.history.state as State | null;
    return !this.isOpen && state?.picking === true;
  }
  /** So the back button ends the selection, and does not leave the page. */
  startPicking(): void {
    const { history, location } = this.#browser;
    if (this.isPicking) return;
    history.pushState({ picking: true } satisfies State, '', location.pathname + location.search);
  }
  stopPicking(): void {
    if (this.isPicking) this.#goBack();
  }

  /** Over the list, or instead of the photo that is open. */
  show(id: string | null): void {
    const { history } = this.#browser;
    const hash = PHOTO + (id ?? UNSTORED);
    if (this.isOpen) history.replaceState(history.state, '', hash);
    else history.pushState({ ...history.state, overList: true }, '', hash);
  }

  /** Back to the list. */
  leave(): void {
    const { history, location } = this.#browser;
    if (!this.isOpen) return;
    if ((history.state as State | null)?.overList) this.#goBack();
    else {
      // The page was opened with this photo, so no list is behind it.
      history.replaceState(history.state, '', location.pathname + location.search);
    }
  }

  #goBack(): void {
    this.settled = new Promise((resolve) => (this.#arrive = resolve));
    this.#browser.history.back();
  }
}
