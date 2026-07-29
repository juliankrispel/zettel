import type { Transaction } from "@zettel/model";

// The composition gate: a DOM-free state machine that buffers external
// transactions while the browser is composing (IME) and drains them
// atomically when composition ends. Extracted from mount.ts so its
// contract is testable without a jsdom fixture.
//
// Never manipulate the DOM here. This module has ONE responsibility: decide
// whether a transaction should apply now or later. The applier is passed in
// by mount.ts (which owns `applyExternal`'s real implementation).
export interface CompositionGate {
  readonly composing: () => boolean;
  start(): void;
  end(): void;
  // Apply `txn` now if not composing; otherwise buffer for the current
  // window's end(). FIFO order preserved across the buffer.
  enqueue(txn: Transaction): void;
  // Test/verify only: total txns drained by end() across this gate's
  // lifetime. Exposed so mount.composition.test.ts can gate on the count
  // separately from the doc state (G-A3's "not lost" half).
  drainedCount(): number;
}

export const createCompositionGate = (
  applyNow: (txns: readonly Transaction[]) => void,
): CompositionGate => {
  let composing = false;
  let queue: Transaction[] = [];
  let drained = 0;
  return {
    composing: () => composing,
    start: () => { composing = true; },
    end: () => {
      if (!composing) return;
      composing = false;
      if (queue.length === 0) return;
      const batch = queue;
      queue = [];
      drained += batch.length;
      applyNow(batch);
    },
    enqueue: (txn) => {
      if (composing) { queue.push(txn); return; }
      applyNow([txn]);
    },
    drainedCount: () => drained,
  };
};
