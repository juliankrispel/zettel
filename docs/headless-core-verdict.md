# Headless-core slice verdict — the transaction loop is extracted; client-core's parallel loop is deleted onto a shared replay Store

- **Status:** Written for human sign-off (Julian) — the exit deliverable for the headless-core slice
  (the deferral [ADR 017](decisions/017-mount-transaction-seam.md) named and the mount-transaction-seam
  verdict scheduled as "a file move, where client-core's loop finally dies"). Branch off `main`.
- **Date:** 2026-07-24.
- **Scope:** a new **`@zettel/editor-core`** package (DOM-free, purity-gated) holding the moved
  `txn-loop.ts` **and** a new headless replay **`Store`** (`store.ts`); `@zettel/view-dom` (`mount.ts`
  now imports the loop from editor-core; package/tsconfig rewire); `tools/collab-proto/src/client-core.ts`
  (rewritten as a wire adapter over the Store — its bespoke doc/commit/history loop deleted). Measured:
  **collab-proto 39/39** (`node --import tsx --test test/*.test.ts` — the 37 pre-existing gates + 2 new
  oracle-differential suites); **full repo 776 passed / 6 skipped** (`vitest run`); **`tsc -b` clean**;
  collab-proto, zettel-cli, and collab-proto/web (`main.ts` + `seam-demo.ts`) all typecheck clean.
- **Basis:** ADR 017 (the mount transaction seam — this discharges its scheduled headless-core
  deferral); ADR 012 (local-agent-only History, LWW); ADR 015 (the doc digest IS the convergence check).

## The decision was Option C, and the five pins are honored

The brief surfaced a real fork the ADR had not settled, decided by the architect as **Option C — build the
headless Store** — because the model's `apply` is **not order-free to byte identity** (proven: two agents
inserting at the same offset yield `"BA"` vs `"AB"`), so a client that integrated peers in *arrival* order
would diverge. The five pins, and how each landed:

- **Pin 1 — Option A (incremental applyExternal) rejected permanently, not deferred.** Not shipped. The
  Store derives its doc by **canonical-order replay** (`doc-dir.ts`'s mechanism), so the first measured
  claim — convergence bit-identical to an oracle — holds by construction, coincident anchors included.
- **Pin 2 — convergence gates unchanged, plus one differential.** The 37 existing gates pass against the
  Store as-is. New `test/store-oracle.test.ts` drives **70 randomised concurrent histories** (40 fresh-reader
  seeds + 30 active-participant seeds; low-offset-biased inserts to force coincident anchors, plus deletes
  and undo) through **both** the `loadDoc` oracle and the Store path and requires **byte-identical** docs —
  the same method `invert` was proved with.
- **Pin 3 — zero DOM imports in `@zettel/editor-core`, grep-gated.** The moved purity test now scans the
  **whole package `src/`** (txn-loop.ts, store.ts, index.ts): no DOM identifier, and every import resolves
  to `@zettel/model` or a sibling module. Green.
- **Pin 4 — `applyExternal` keeps the not-order-free truth explicit at the boundary.** Ordering is the
  caller's responsibility: the Store sorts by an explicit `OrderKey` the caller stamps (it never invents a
  clock), and re-derives by canonical replay internally. Stated in the type and its doc comment, not absorbed.
- **Pin 5 — fallback was B, never A.** Not needed: C landed green without ballooning. B was never reached.

**Sequencing note honored:** the Store landed with client-core first. `web/main.ts` follows **within the
slice, green** — but transitively: it already delegates all doc/commit to `Client`, which now drives the
Store, so it needed no rewrite (it owns projection/rendering, a view concern, not a loop). One headless loop
— the Store — now serves both `zettel-cli` and `web/main.ts` through `Client`.

## What shipped

- **`txn-loop.ts` moved verbatim** into `@zettel/editor-core` — a true file move (the grep gate's whole
  point): `mount.ts` calls in from `@zettel/editor-core` instead of `./txn-loop.js`, nothing else changed.
  It remains the **DOM mount's** incremental engine.
- **A headless replay `Store`** (`createStore`) owning the immutable base, a causal-ordered txn **log**, the
  local-agent **History**, and the id clock. Its doc is canonical-order replay (memoized). Its API mirrors
  the seam vocabulary adapted for headless: `commit(seq, build)` / `applyExternal(entries)` / `undo` /
  `redo` / `onCommit` / `subscribe` / `getDoc`. The **load-bearing decoupling**: the doc is rebuilt from
  replay, but History is maintained **incrementally and never rebuilt** (its `kind`/`targetUnit` bookkeeping
  can't be reconstructed from raw txns) — `txn-loop` couples these into one in-place doc; the Store keeps
  them apart.
- **`client-core` is now a wire adapter.** Its parallel doc/commit/history loop is gone; it keeps exactly
  the wire (serialization, filenames, the Lamport `seq` that fills each `OrderKey`, name-dedup) and drives
  the Store. The public `Client` API is **unchanged**, so `zettel-cli`, the gates, and `web/main.ts` needed
  no edits.

## Proven

- **Convergence is bit-identical to the oracle** over 70 randomised concurrent histories (Pin 2), and the
  37 existing gates — including `GATE convergence` ("read order is immaterial") and undo-over-remote — pass
  through the Store.
- **Undo/redo stay exact and convergent.** A RED-first Store test caught a real Pin-1 clock bug during
  development: `nextCounter` recomputed from `highestCounter(doc)` could not see a splice's `livenessId`
  (a liveness register, not a run/markOp), so a redo's liveness id collided with the prior undo's and the
  revive silently cancelled. Fixed by a **persistent monotonic** counter advanced by `from + used` per local
  mutation (client-core's own discipline), reconciled to `highestCounter+1` only on integrate.

## Honest notes (recorded with the same care as the passes)

- **The Store carries a `canonicalizeTxn` seam — because the model's `apply` coalesces runs
  provenance-sensitively.** The oracle differential's first RED was not a divergence in text or order
  (`materialize` was *equal*) but in run **coalescing**: an author's in-memory txn and the SAME txn after a
  `txn-io` round-trip apply to byte-distinct docs (`b:6 "☆Y"` as one run vs `"☆"`+`"Y"` as two), which fails
  the digest criterion (ADR 015). The pre-Store client never hit this because it **always** re-derived from
  its *serialized* txn files — every replica applied round-tripped txns. The Store now applies the same
  canonical form via an injected `canonicalizeTxn` (the client's `txn-io` round-trip; default identity for a
  wireless host; a pure `Transaction → Transaction`, so editor-core keeps its single `@zettel/model`
  dependency). **This is a latent model normalization gap surfaced, not hidden** — `apply`'s run-coalescing
  is not canonical over txn provenance; the Store works around it, it does not fix it.
- **Two engines still live in `editor-core`, by different convergence needs — the duplication is resolved on
  the headless side, not globally.** The DOM mount keeps the incremental `txn-loop` (single seat; peers via
  arrival-order `applyExternal`, the coincident-anchor caveat the seam verdict accepted); the collaboration
  path uses the replay Store (full canonical convergence). The seam verdict's flagged debt — *client-core's
  loop existing beside the DOM loop* — is gone: one Store serves both headless consumers. Unifying the DOM
  mount onto the Store (or retiring one engine) is a further slice, not this one.
- **`web/main.ts` moved onto the Store transitively, not by rewrite.** It drives `Client` (now the wire
  adapter over the Store); it needs the wire, which `Client` provides. Faithful to the sequencing note; no
  view-layer change was warranted.

## Deferrals

- **Same-agent multi-session id-clock gap (carried over from client-core, un-fixed).** On integrate,
  `highestCounter` cannot see a peer's splice `livenessId` (a liveness register, not a run/markOp), so two
  sessions sharing ONE agent could tie a liveness id. Not reachable when each seat has a distinct agent (the
  tested configuration); `OrderKey` documents the same-agent-uniqueness precondition, and `txn-loop.ts`'s
  `idsInOp` (which does enumerate splice liveness ids) is the pattern to reuse if that config is ever
  supported. Named here because the code comment claiming the seam verdict covered it overstated — it didn't.
- **Unify the DOM mount onto the Store** (or converge the two engines) — the last step toward "one core."
- **The model's run-coalescing normalization gap** — make `apply`/serialize canonical over txn provenance so
  the `canonicalizeTxn` workaround becomes unnecessary. Latent; owned by `@zettel/model`.
- **A production selection→model-offset seam on `Editor`** — still open from the seam slice (unblocks comment
  *creation*); untouched here.

## Bottom line

The transaction loop the mount-transaction-seam slice welded to the DOM by construction history now lives
once, DOM-free, in `@zettel/editor-core` — the moved `txn-loop.ts` for the DOM mount, and a new replay
`Store` for the headless collaboration path. **`client-core`'s parallel loop is deleted** onto that Store,
and its convergence is **bit-identical to the `loadDoc` oracle** across 70 randomised concurrent histories
(coincident anchors and undo included) — the pin the whole record rests on. The honest miss is on the books
with the same care as the wins: the Store needs a `canonicalizeTxn` seam because the model's `apply` is not
canonical over txn provenance — a latent model gap the extraction surfaced, worked around exactly as the
pre-Store client stayed convergent, and named for its owning layer. 39/39 gates, 776 repo tests, `tsc -b`
clean; nothing regressed.
