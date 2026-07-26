import type { Wake } from "./decide.ts";

export interface Queue {
  add(wake: Wake): void;
  /** Resolves when nothing is pending or in flight. Exists for tests; the verb never awaits it. */
  drained(): Promise<void>;
}

// Debounce a burst into ONE dispatch, and run dispatches one at a time.
//
// The distinction this module exists to hold: **the session is deduplicated, the summons never
// is.** Five files that each mention this seat must produce one spawn — five would race each
// other's counters and waste four model calls — but that one spawn is told about all five files.
// Collapsing to a single filename would mark four mentions seen and surface them to nobody,
// reproducing the 668 s failure inside the machinery built to prevent it. That is why the gate
// asserts the batch's CONTENTS and not merely the dispatch count: a naive debounce passes a
// count-only gate perfectly.
//
// Serializing is NOT about lost writes. `writeTxn` has used `{ flag: "wx" }` since row 14, so a
// collision fails loudly with EEXIST rather than silently. It is about not burning two model
// sessions on one wake, and not handing a spawned session a counter that is already doomed.
export const createQueue = (
  dispatch: (wakes: readonly Wake[]) => Promise<void>,
  opts?: { debounceMs?: number },
): Queue => {
  const debounceMs = opts?.debounceMs ?? 250;
  const pending = new Map<string, Wake>(); // keyed by file: the same file twice is one summons
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let idleWaiters: (() => void)[] = [];

  const settle = (): void => {
    if (running || pending.size > 0 || timer !== undefined) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const w of waiters) w();
  };

  const run = async (): Promise<void> => {
    if (running || pending.size === 0) return;
    running = true;
    const batch = [...pending.values()];
    pending.clear();
    try {
      await dispatch(batch);
    } catch (err) {
      // One failed answer must never wedge the doorbell for every mention that follows.
      console.error(`zettel watch: dispatch failed for ${batch.map((w) => w.file).join(", ")}:`, err);
    } finally {
      running = false;
      if (pending.size > 0) void run();
      else settle();
    }
  };

  return {
    add: (wake: Wake): void => {
      pending.set(wake.file, wake);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void run();
      }, debounceMs);
      // Deliberately NOT unref'd: a summons already accepted must keep the process alive until
      // it has been dispatched. Unref'ing here meant a pending wake could not hold the event
      // loop — `drained()` never settled, and in the verb an exit could race the debounce and
      // drop the wake entirely.
    },
    drained: (): Promise<void> =>
      new Promise((resolve) => {
        idleWaiters.push(resolve);
        settle();
      }),
  };
};
