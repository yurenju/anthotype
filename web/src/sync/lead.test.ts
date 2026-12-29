// Which tab syncs. The lock is made up, and behaves like the one of Chrome.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settle } from '../testing/edit-page.ts';
import { createLead, type Locks } from './lead.ts';

/** One lock for all tabs. */
class FakeLock {
  #lose: ((reason: Error) => void) | null = null;
  #waiting: { tab: Tab; grant: () => void }[] = [];

  open(): Tab {
    const tab: Tab = { isLeader: false, lead: () => {} };
    const request: Locks['request'] = (_name, { steal }, work) =>
      new Promise((_, reject) => {
        const grant = () => {
          const lose = this.#lose;
          this.#lose = reject;
          void work();
          // Chrome says it to the last one after the next one has begun.
          if (lose) setImmediate(() => lose(new DOMException('stolen', 'AbortError')));
        };
        if (steal || !this.#lose) setImmediate(grant);
        else this.#waiting.push({ tab, grant });
      });
    tab.lead = createLead(
      { request },
      'work',
      () => (tab.isLeader = true),
      () => (tab.isLeader = false),
    );
    return tab;
  }
  /** The tab that has it. Its other requests are gone as well. */
  close(closed: Tab): void {
    this.#lose = null;
    this.#waiting = this.#waiting.filter(({ tab }) => tab !== closed);
    this.#waiting.shift()?.grant();
  }
}
interface Tab {
  isLeader: boolean;
  lead: () => void;
}

test('a tab that takes the lead twice at once keeps it', async () => {
  const tab = new FakeLock().open();
  tab.lead();
  tab.lead();
  await settle();
  assert.equal(tab.isLeader, true);
  tab.lead();
  await settle();
  assert.equal(tab.isLeader, true);
});

test('the last tab that someone uses has it, and the other one after that', async () => {
  const lock = new FakeLock();
  const [first, second] = [lock.open(), lock.open()];
  first.lead();
  await settle();
  second.lead();
  await settle();
  assert.deepEqual([first.isLeader, second.isLeader], [false, true]);
  first.lead();
  first.lead();
  await settle();
  assert.deepEqual([first.isLeader, second.isLeader], [true, false]);
  lock.close(first);
  await settle();
  assert.equal(second.isLeader, true);
});
