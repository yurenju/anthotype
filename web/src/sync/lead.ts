// One tab of this browser does some kinds of work for all of them, such as the
// sync. The last one that someone has used takes the lock, because the browser
// may freeze the others.

/** What the page needs from `navigator.locks`. */
export type Locks = {
  request(name: string, options: LockOptions, work: () => Promise<never>): Promise<unknown>;
};

/**
 * Returns how to take the lock with this name. `onLost`: another tab has it now. After that,
 * this tab waits for its turn, because the other one may be closed.
 */
export function createLead(
  locks: Locks,
  name: string,
  work: () => void,
  onLost: () => void,
): () => void {
  let isTaking = false;
  let isLeading = false;
  let isWaiting = false;
  const request = async (options: LockOptions) => {
    try {
      await locks.request(name, options, () => {
        isTaking = false;
        isWaiting = false;
        isLeading = true;
        work();
        // Until the tab is closed, or another one takes it.
        return new Promise<never>(() => {});
      });
    } catch {
      isLeading = false;
      onLost();
      if (isWaiting || isTaking) return;
      isWaiting = true;
      void request({});
    }
  };
  return () => {
    // Someone who comes back causes several events at once. If this tab took the
    // lock from itself, it would hear of the loss after it has it again.
    if (isTaking || isLeading) return;
    isTaking = true;
    void request({ steal: true });
  };
}
