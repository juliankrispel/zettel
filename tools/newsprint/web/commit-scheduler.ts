import { tx, type Transaction } from "@zettel/model";

// The M1 acceptance amendment ("coalesce commits in the newsprint surface"): batch a typing
// BURST's "edit"-origin commits into a handful of wire round-trips instead of one POST per
// keystroke. A PURE commit-scheduler change -- no model, butler, or wire-format change. The
// wire format already allows a multi-op `ops` array in one txn (every multi-block verb in
// client-core.ts already emits one -- see `append`'s splice+markOps shape), so a flushed
// batch is just an ordinary txn file whose `ops` happens to concatenate more than one
// keystroke's worth.
//
// Pulled out of main.ts's `load()` so it is unit-testable without a live butler/DOM
// bootstrap -- see commit-scheduler.test.ts. main.ts wires this to `editor.onCommit`,
// `client.commitLocal`, `post`, and the host element's composition/blur events; nothing
// here touches the DOM, the butler, or @zettel/model's op vocabulary.
//
// mount.ts's OWN undo grouping (the view-dom `undoGroup` continuity check) is untouched by
// this module and already coalesces a typing burst into one local undo unit regardless of
// network cadence -- verified against a real browser (Playwright) before this was written:
// typing "hello" one keystroke at a time (5 separate onCommit firings, 5 separate txn files
// pre-amendment) still undid as ONE Cmd+Z, removing the whole run, not one letter. What was
// NOT already coalesced was the NETWORK side -- one POST per keystroke -- which is what this
// schedules instead.

export type { WireFile } from "./reliable-post.ts";
import type { WireFile } from "./reliable-post.ts";

export interface CommitSchedulerOptions {
  // Maximum batching window from the first edit, including continuous typing.
  readonly idleMs?: number;
  // Folds a (possibly merged) Transaction into the wire client's own doc/ledger and returns
  // the file to POST -- exactly `Client.commitLocal`'s shape (packages/collaboration/src/client-core.ts),
  // door included: Task 6b made `door` a required parameter of `commitLocal` itself (threaded
  // through to `envelopeOf` at birth), so this scheduler now passes its own two doors
  // (`editor/commit`/`editor/dispatch`) as a real argument rather than pre-stamping them onto
  // the Transaction's `meta` before handing it here.
  readonly commitLocal: (txn: Transaction, door: string) => WireFile;
  // Sends a file to the butler. Fire-and-forget from the scheduler's point of view -- the
  // caller owns retry/error handling (main.ts's own `post`).
  readonly post: (file: WireFile) => void;
  // Timer injection (tests use vi.useFakeTimers + these, or fake handles directly).
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface CommitScheduler {
  // Feed one onCommit firing through the scheduler -- matches @zettel/editor's
  // `onCommit(listener: (txn, meta: {origin}) => void)` callback shape exactly.
  onCommit(txn: Transaction, meta: { readonly origin: string }): void;
  // Force whatever is buffered out immediately (blur, teardown, an explicit caller need).
  flush(): void;
  // Composition safety (gate 4): while composing, `flush()` is a deliberate no-op --
  // setComposing(false) (compositionend) drains anything that was buffered before or during
  // composition, since no "edit" commit is ever produced by mount.ts WHILE composing (IME
  // input is deliberately un-intercepted there), so nothing can be buffered as a *result* of
  // composition, only whatever preceded it.
  setComposing(value: boolean): void;
  // Test hook: how many un-flushed commits are currently buffered.
  pendingCount(): number;
}

// Enter/block-boundary heuristic: a split (Enter) inserts a fresh marker Run into the
// splice's content (view-dom's input.ts split-intent branch) -- a plain character insert or
// backspace never does. Flushing the instant a block boundary lands means a paragraph break
// is never left sitting in an unflushed burst, and the next block's typing starts its own
// batch.
export const isBlockBoundary = (txn: Transaction): boolean =>
  txn.ops.some((op) => op.op === "splice" && (op.insert?.content ?? []).some((r) => r.kind === "marker"));

export const createCommitScheduler = (opts: CommitSchedulerOptions): CommitScheduler & {
  /** Permanently discard buffered edits when this tab can no longer write. */
  stop(): void;
} => {
  const idleMs = opts.idleMs ?? 100;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let pending: Transaction[] = [];
  let timer: unknown = null;
  let composing = false;
  let stopped = false;

  const clearPendingTimer = (): void => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  // Merge every buffered commit's ops into ONE transaction. Safe to concatenate: every
  // buffered txn came from THIS session's own sequential allocator (mount.ts's seatAllocator
  // in main.ts), so ids are monotonic and non-overlapping across the batch -- the same
  // "one contiguous run" assumption `Client.commitLocal`'s `ownRangeOf` already documents for
  // its callers. NEVER flushes while composing (gate 4): a flush attempted mid-composition
  // (e.g. the idle timer firing) is a no-op here and is NOT rescheduled -- `setComposing(false)`
  // (compositionend) is the guaranteed next trigger that drains it.
  // meta.door: this is the ONE place a coalesced typing burst turns into a wire file, so it is
  // the only place that can label it "a coalesced edit burst" rather than "a single dispatched
  // gesture" (the onCommit branch below). Task 6b: `door` is now a real second argument to
  // `commitLocal` (threaded straight through to `envelopeOf` at birth) rather than a field
  // stamped onto the merged Transaction's `meta` beforehand -- there is no longer a reason to
  // dodge TS's excess-property check with an intermediate `meta` binding (see this module's own
  // prior comment on that trick, and `zettel-cli`'s retired `withTxnDoor`, which did the same
  // decode-patch-reencode dance one layer up).
  const flush = (): void => {
    clearPendingTimer();
    if (pending.length === 0 || composing) return;
    const batch = pending;
    pending = [];
    const merged = tx(batch[0]!.meta, ...batch.flatMap((t) => t.ops));
    const file = opts.commitLocal(merged, "editor/commit");
    opts.post(file);
  };

  const onCommit = (txn: Transaction, meta: { readonly origin: string }): void => {
    if (stopped) return;
    // Non-"edit" origins (dispatch/undo/redo) are each a single, deliberate, discrete
    // action -- coalescing those would blur intent, not help. Flush whatever burst preceded
    // it FIRST so wire order matches local commit order, then send this one immediately.
    if (meta.origin !== "edit") {
      flush();
      const file = opts.commitLocal(txn, "editor/dispatch");
      opts.post(file);
      return;
    }
    pending.push(txn);
    if (isBlockBoundary(txn)) {
      flush();
      return;
    }
    // Do not restart this clock on each key: an idle-only debounce can withhold a whole
    // sentence from peers until its writer pauses. Local undo grouping is independent.
    if (timer === null) timer = setTimer(flush, idleMs);
  };

  return {
    onCommit,
    flush,
    stop() {
      stopped = true;
      clearPendingTimer();
      pending = [];
    },
    setComposing: (value: boolean): void => {
      composing = value;
      if (!value) flush();
    },
    pendingCount: () => pending.length,
  };
};
