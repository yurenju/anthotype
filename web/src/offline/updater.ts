// Looks for a new version of the page and changes to it when someone asks. How
// the files of a version are stored is explained in files.ts.
//
// - Looking never changes the page. It only makes the browser store the new
//   version next to the old one.
// - Without being asked, the browser changes when no page uses the old one.
//   Someone who asks does not have to close anything: every open tab first
//   stores what it has, see holding.ts, and then all of them are loaded again.
// - A tab that cannot store everything, or does not answer, stops the change.
//   Phones freeze tabs in the background, so silence is no agreement.
// - The files of the old version go when the new one starts. After that there
//   is no way back, and a tab that is not done only finishes first.
import type { Clock } from '../page.ts';
import { Store } from '../store.ts';
import type { Holding } from './holding.ts';
import type { OfflineSurroundings, OfflineWorker } from './offline.ts';

/** Between tabs. A question has a number, and answers without it are too old. */
export type TabMessage =
  | { is: 'question'; id: string }
  | { is: 'answer'; id: string; tab: string; holding: Holding | null };

export interface UpdaterSurroundings {
  /** What this page is. */
  commit: string;
  /** What the server has, past all caches. Null when it cannot be reached. */
  readLatest(): Promise<string | null>;
  workers: OfflineSurroundings['workers'];
  /** Of this tab. */
  look: () => Holding | null;
  /** The other tabs, without this one. */
  tabs: { post(message: TabMessage): void; onMessage(work: (message: TabMessage) => void): void };
  /** Someone comes back to the page, or the network is back. */
  onReturn: (work: () => void) => void;
  /** Another worker takes care of this page, which is not always another version. */
  onSwitched: (work: () => void) => void;
  /** Removes the program from this device, and nothing else. */
  clearProgram(): Promise<void>;
  /** For the page that comes next in this tab. */
  leaveNote(commit: string): void;
  /** What the page before has left. Only once. */
  takeNote: () => string | null;
  reload(): void;
  newId(): string;
  clock: Clock;
}

export type Latest = 'unknown' | 'checking' | 'known' | 'unreachable';

export interface UpdateState {
  latest: Latest;
  /** What the server had the last time that it could be asked. */
  commit: string | null;
  /** Of the new version. `ready`: it only has to start. */
  files: 'none' | 'loading' | 'ready' | 'failed';
  /** `waiting`: it can still be cancelled. */
  step: 'idle' | 'waiting' | 'switching';
  /** What it waits for. */
  reason: string | null;
  /** Why it has stopped. */
  obstacle: string | null;
  /** Someone does not want to hear about it during this visit. */
  isHidden: boolean;
  /** The page has just changed to this version. */
  updatedTo: string | null;
}

const HOUR = 60 * 60_000;
/** Between two looks at what still has to be stored. */
const LOOK_MS = 300;
/** Another tab that says nothing for so long is frozen, or does not know the question. */
const SILENCE_MS = 3000;
/** The browser changes the version in a moment. If not, a reload helps as well. */
const SWITCH_MS = 3000;
const UPDATED_MS = 2500;

const CLOSE_OTHERS = '還有其他分頁開著，沒有回應。請先關掉它們，再試一次';
const NOT_CHANGED = '沒有換成新版。請關掉所有分頁，再打開一次';

const describeWait = ({ text }: Holding) => `${text}，完成後就重新載入`;
const describeStuck = ({ text }: Holding) => `${text}，先處理好再試一次`;

export class Updater {
  readonly store = new Store<UpdateState>({
    ...{ latest: 'unknown', commit: null, files: 'none', step: 'idle' },
    ...{ reason: null, obstacle: null, isHidden: false, updatedTo: null },
  });
  readonly #around: UpdaterSurroundings;
  readonly #tab: string;
  #checking: Promise<void> | null = null;
  /** The version whose files are followed. */
  #followed: OfflineWorker | null = null;
  /** Changes when someone cancels. */
  #attempt = 0;
  #answers = new Map<string, Holding | null>();
  #question = '';
  #isReloading = false;
  /** Someone wants to change the version, in this tab or in another one. */
  #isAsked = false;

  constructor(around: UpdaterSurroundings) {
    this.#around = around;
    this.#tab = around.newId();
    const updatedTo = around.takeNote();
    // Not after a reload that has changed nothing.
    if (updatedTo !== around.commit) return;
    this.store.set({ updatedTo });
    around.clock.after(UPDATED_MS, () => this.store.set({ updatedTo: null }));
  }

  get state(): UpdateState {
    return this.store.get();
  }

  /** Call it once, when the first version is stored or cannot be. */
  start(): void {
    const { clock, onReturn } = this.#around;
    onReturn(() => void this.check());
    const again = () =>
      clock.after(HOUR, () => {
        void this.check();
        again();
      });
    again();
    void this.check();
  }

  /** Answers other tabs. As early as possible, because they wait for it. */
  listen(): void {
    const { tabs, onSwitched, look } = this.#around;
    tabs.onMessage((message) => {
      if (message.is === 'question') {
        this.#isAsked = true;
        const answer = { is: 'answer', id: message.id, tab: this.#tab, holding: look() } as const;
        tabs.post(answer);
      } else if (message.id === this.#question) {
        this.#answers.set(message.tab, message.holding);
      }
    });
    // No page is loaded again without a reason that someone knows.
    onSwitched(() => this.#isAsked && void this.#finish());
  }

  /** Only one at a time; a second call joins the first. */
  check = (): Promise<void> => {
    this.#checking ??= this.#check().finally(() => (this.#checking = null));
    return this.#checking;
  };

  async #check(): Promise<void> {
    this.store.set({ latest: 'checking' });
    const [commit] = await Promise.all([this.#around.readLatest(), this.#lookForFiles()]);
    if (commit === null) return this.store.set({ latest: 'unreachable' });
    // The next one is worth another hint.
    const isHidden = this.state.isHidden && commit === this.state.commit;
    this.store.set({ latest: 'known', commit, isHidden });
    this.#compare();
  }

  /** What the browser has of a newer version. */
  async #lookForFiles(): Promise<void> {
    const { workers } = this.#around;
    if (!workers) return;
    const asking = workers.update().catch((thrown) => {
      // Without a network, for example. One from before may be there all the same.
      console.warn(thrown);
      return workers.find();
    });
    const { active, next } = await asking;
    // The first version of all is no update.
    if (!active || !next) {
      this.#followed = null;
      this.store.set({ files: 'none' });
      return;
    }
    if (next.isStored) this.store.set({ files: 'ready' });
    else {
      this.store.set({ files: 'loading' });
      this.#followed = next;
      void next.whenStored().then((isStored) => {
        if (this.#followed === next) this.store.set({ files: isStored ? 'ready' : 'failed' });
      });
    }
  }

  /** The server says that there is a new version, but the browser has not found it. */
  #compare(): void {
    const { commit, files } = this.state;
    if (files !== 'none' || commit === this.#around.commit) return;
    void this.#hasVersion().then((hasVersion) => {
      if (this.state.files !== 'none') return;
      // Without a stored version, every reload brings the new one.
      this.store.set({ files: hasVersion ? 'failed' : 'ready' });
    });
  }

  async #hasVersion(): Promise<boolean> {
    return Boolean((await this.#around.workers?.find())?.active);
  }

  hide = (): void => this.store.set({ isHidden: true });
  dismiss = (): void => this.store.set({ obstacle: null });
  cancel = (): void => {
    if (this.state.step !== 'waiting') return;
    this.#attempt++;
    this.store.set({ step: 'idle', reason: null });
  };

  /** To the version that is ready. Every tab stores what it has before that. */
  update = async (): Promise<void> => {
    if (this.state.step !== 'idle') return;
    this.#begin();
    const attempt = this.#attempt;
    let silentMs = 0;
    for (;;) {
      this.#ask();
      await this.#wait(LOOK_MS);
      if (attempt !== this.#attempt) return;
      const own = this.#around.look();
      const holding = own ?? this.#lookAtOthers();
      if (holding?.isStuck) return this.#stop(own ? describeStuck(own) : holding.text);
      if (holding) {
        this.store.set({ reason: own ? describeWait(own) : holding.text });
        continue;
      }
      if (this.state.reason) this.store.set({ reason: null });
      // At once after the look, so that nothing can come in between.
      const { active, next } = (await this.#around.workers?.find()) ?? {};
      if (!active) return this.#finish();
      if (attempt !== this.#attempt) return;
      if (!next?.isStored) return this.#stop(NOT_CHANGED);
      const hasStarted = await this.#within(next.ask({ switchWith: 1 + this.#answers.size }));
      if (hasStarted) return this.#whenSwitched();
      if (attempt !== this.#attempt) return;
      silentMs += LOOK_MS;
      if (silentMs >= SILENCE_MS) return this.#stop(CLOSE_OTHERS);
    }
  };

  /**
   * For a device that is stuck on an old version. The program goes and comes
   * again from the server; photos, steps and everything else that is stored stay.
   */
  reset = async (): Promise<void> => {
    if (this.state.step !== 'idle') return;
    this.#begin();
    const attempt = this.#attempt;
    // Without a network, nothing would come back.
    if ((await this.#around.readLatest()) === null) {
      this.store.set({ latest: 'unreachable' });
      return this.#stop('連不到伺服器，沒有重設');
    }
    for (;;) {
      // Other tabs lose their program as well. One that says nothing does not
      // stop this, because it may be what the device is stuck on.
      this.#ask();
      await this.#wait(LOOK_MS);
      if (attempt !== this.#attempt) return;
      const own = this.#around.look();
      const holding = own ?? this.#lookAtOthers();
      if (!holding) break;
      if (holding.isStuck) return this.#stop(own ? describeStuck(own) : holding.text);
      this.store.set({ reason: own ? describeWait(own) : holding.text });
    }
    this.store.set({ step: 'switching', reason: null });
    this.#isReloading = true;
    await this.#around.clearProgram().catch(console.warn);
    this.#around.reload();
  };

  /**
   * For someone who needs the new version now, which may not be here yet. By
   * then, they may be doing something else that a reload would interrupt.
   */
  updateOnceStored = async (isStillNeeded: () => boolean): Promise<void> => {
    await this.check();
    await this.#followed?.whenStored();
    // The state says so a moment later.
    await Promise.resolve();
    if (!isStillNeeded()) return;
    const { files, latest } = this.state;
    if (files === 'ready') return this.update();
    if (latest === 'unreachable') return this.#stop('沒有網路，查不到最新版本');
    this.#stop(files === 'failed' ? '新版沒有下載完，等一下再試一次' : '還沒有更新的版本');
  };

  #begin(): void {
    this.#isAsked = true;
    this.#attempt++;
    this.store.set({ step: 'waiting', reason: null, obstacle: null, isHidden: false });
  }
  #stop(obstacle: string): void {
    this.store.set({ step: 'idle', reason: null, obstacle });
  }

  #ask(): void {
    this.#question = this.#around.newId();
    this.#answers = new Map();
    this.#around.tabs.post({ is: 'question', id: this.#question });
  }
  #lookAtOthers(): Holding | null {
    const all = [...this.#answers.values()].filter((holding) => holding !== null);
    const first = all.find(({ isStuck }) => isStuck) ?? all[0];
    if (!first) return null;
    const what = first.isStuck ? '請先處理好，或關掉那個分頁' : '等它做完，或先關掉那個分頁';
    return { ...first, text: `另一個分頁${first.text}，${what}` };
  }

  async #whenSwitched(): Promise<void> {
    this.store.set({ step: 'switching', reason: null });
    await this.#wait(SWITCH_MS);
    // Usually, `onSwitched` was faster.
    await this.#finish();
  }

  /** The old version is gone. It also comes here in the tabs that were asked. */
  async #finish(): Promise<void> {
    if (this.#isReloading) return;
    this.#isReloading = true;
    this.#attempt++;
    this.store.set({ step: 'switching', reason: null, obstacle: null });
    // Someone may have gone on in the meantime. Nothing else can stop it now.
    for (let holding = this.#around.look(); holding; holding = this.#around.look()) {
      this.store.set({ reason: describeWait(holding) });
      await this.#wait(LOOK_MS);
    }
    const { commit } = this.state;
    if (commit) this.#around.leaveNote(commit);
    this.#around.reload();
  }

  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => this.#around.clock.after(ms, resolve));
  }
  async #within(work: Promise<boolean>): Promise<boolean> {
    return Promise.race([work, this.#wait(SWITCH_MS).then(() => false)]);
  }
}
