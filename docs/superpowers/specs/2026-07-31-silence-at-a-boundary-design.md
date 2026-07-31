# Silence at a boundary — the ruling (board rows 27, 28, 29)

*Design session, 2026-07-31. Julian's ruling of the same day: the three rows found inside M2
are one family and get ruled together, in their own session, rather than as a footnote to the
milestone that found them. Board: `docs/task-board.md` § "🔇 THE SILENCE-AT-A-BOUNDARY FAMILY".*

## 1. The definition

> **A path is silent when its outcome is indistinguishable from success.**

That sentence is ADR 021's opening line, verbatim, and everything below is its consequence.

Its achievement is not rhetorical. It converts the sweep from a judgment call into a
mechanism, because it comes with a test any reviewer can apply without knowing the
subsystem:

> **Can the caller distinguish this return from success?**

Applied to the family:

- `ops.ts:65` returns `doc`. A successful apply that happened to change nothing also returns
  `doc`. The caller cannot tell. **Silent.**
- `transaction.ts:142` returns `{ barrier: true }`. No successful invert returns that. The
  caller receives a value that says what happened and decides what to do about it.
  **Not silent — that is speech.**

So ADR 016's *graceful barrier* on the invert path — flagged on the board as a real tension,
a considered posture that "silently ignore" might have to be reconciled with — turns out not
to need adjudicating. It is not a member of the family. `{barrier: true}` is speech;
`return doc` is silence. The distinction was the whole ruling waiting to be found, and it
dissolves the tension instead of trading one posture off against the other.

## 2. The rule

Split by side of the boundary, per the board:

> **Writes refuse loudly. Readers skip visibly. Nothing ever goes silently.**

A **write** against an unregistered type, an unreachable offset, or a mid-block retract id is
a refusal with a reason — the caller can still do something about it. A **reader** replaying
history must tolerate what it finds (validity is interpretation at read time, and that
principle stands), but interpretation must confess its omissions: a counted, surfaced skip,
never a silent one.

## 3. The vocabulary, and the sink

The read half already exists in this codebase, implemented once and proved. `loadDoc`
([tools/collab-proto/src/doc-dir.ts:54](../../../tools/collab-proto/src/doc-dir.ts)) quarantines
a txn file it cannot parse or apply, collects `QuarantinedTxn { name, reason }`, and surfaces
the set through an injectable `onQuarantine` callback whose default is a `console.warn` naming
every file and its reason. It carries its own convergence argument: every replica rejects the
same files by the same rule, so the loaded doc stays digest-equal to loading the valid subset.

This design **generalizes that shape rather than inventing one**.

```ts
// @zettel/model
export type SkipCode =
  | "unregistered-island-type"
  | "island-absent"
  | "unaddressable-offset"
  | "hook-threw";

export interface Skip {
  readonly code: SkipCode;
  readonly detail: string;
}

export type SkipSink = (skip: Skip) => void;
```

`SkipCode` is a **closed union, not free strings**: gates assert on a code, so a reworded
`detail` cannot silently un-guard a test, and a new member of the family cannot be added
without the type system asking where it belongs.

`applyOp` takes an **optional third parameter**, the sink. Absent, behaviour is exactly
today's (see §7 — that equivalence is a test, not a promise).

### The two replay engines

The sink must be installable at both, because this codebase replays a record two ways and an
ADR that reaches only one of them leaves the browser silent:

- **`loadDoc`** (`tools/collab-proto/src/doc-dir.ts`) — the CLI and node path.
- **`Store`** (`packages/editor-core/src/store.ts`) — the browser path. Newsprint's `Client`
  builds a `Store`, whose memoized `getDoc` performs the full replay; `loadDoc` is never on
  that path. `StoreOptions` gains the sink.

The two are already pinned equal to each other by the ordering oracle (`compareOrder` is
"IDENTICAL to doc-dir.ts's `orderKey`, by contract"). Their skip reporting inherits that
obligation: **the same record must produce the same skips through either engine**, and that
is a differential gate, not a comment.

## 4. The four sites

### `ops.ts:47`, `:63`, `:65` — counted skip

All three report through the sink; none throw. In order: the island named by a path step is
absent (`island-absent`), the island the op targets is absent (`island-absent`), the island's
type has no registered facet (`unregistered-island-type`).

Row 27 named only the third. The other two are the same silence in the same function, reached
by the same replay, and are in scope for that reason — the board's own instruction for row 28
("a did-I-miss-one sweep is warranted, not a point fix") is honoured here rather than deferred.

The doc outcome is **unchanged** at all three. Convergence is therefore untouched, and every
existing consumer that forgets to register keeps loading the document it loads today — it just
finds out that it did.

### Row 28 (`mount.ts:1062` — refuse; `:1091` — clamp)

*Amended while planning, 2026-07-31.* This section originally filed both fallback sites under
"refuse". They are not the same case, and the principle stated below is what separates them:
`insertText` (`:1062`) uses its fallback to decide **where text goes** — content, so it refuses.
`dispatch` (`:1091`) uses its fallback only to snapshot a **selection** it rewrites immediately
afterwards — a caret, so it clamps via `nearestRenderedOffset`. Applying "refuse" to `dispatch`
would break it for a cosmetic reason; applying "clamp" to `insertText` would let the editor guess
where a sentence lands. The rest of this section concerns `:1062`.

`insertText`'s no-selection fallback is `resolveRange() ?? { lo: positionCount(doc), hi: positionCount(doc) }`.
`positionCount` counts the WHOLE document, including a region `showBlock` deliberately does not
render, so `offsetToDomPoint` throws `offset N maps to no block`. The fallback's contract — "insert
at the end" — is false for any surface using a view filter.

**Disposition:** with a view filter installed and no resolvable selection, refuse — throw an
`Error` naming the condition and the remedy (set a selection first), rather than letting
`offsetToDomPoint` throw a positional message four frames down. With no filter, today's doc-end
fallback stays, because every model offset is renderable by construction. Note this path is the
**programmatic** one — `insertText` is where the DX façade's `editor.type()` lands, and its
own comment says the fallback exists for "right after mount, before any user caret". A real
keystroke always resolves a selection, so refusing here cannot break typing for a user. That filter-conditional shape is not new; it is exactly what
`restoreCaretFromAnchor` already does ([mount.ts:846](../../../packages/view-dom/src/mount.ts)).

**The principle, which is why this differs from row 29:**

> **A caret may be clamped; content may not.**

A caret guess is ephemeral UI state that self-corrects on the next keystroke. A content guess
becomes a permanent, attributed fact in an append-only record. In this system a misplaced
sentence cannot be edited away, only annotated. The covenant — *what I said is what the record
holds* — includes **where**. So the record's own premise is what forbids guessing about content
while tolerating guesses about cursors. The asymmetry is not a convenience call; it is the data
model asserting itself at the UI boundary.

### Row 29 (`txn-loop.ts:344-348`) — containment, and a report

`applyExternal` calls `hooks.afterApply?.()` and then `hooks.restoreCaret(snap, doc)` bare. A
throw in either propagates out and skips the `notify()` that mount fires afterwards, so the rail
and pane do not repaint when a peer's write lands: the surface silently stops updating.

`ed121e2` fixed the **instance** — `nearestRenderedOffset` clamps a doc-end caret to the nearest
addressable offset — and that fix is on main. It did not fix the **class**: any other throw in a
presentation hook still takes the repaint with it.

**Disposition:** the presentation hooks (`afterApply`, `restoreCaret`) are contained **and
reported** (`hook-threw`). The doc mutation above them is not contained. Truth stays loud;
presentation stays survivable. Containment without the report would be the same bug wearing a
`try`, and would be a new member of this family created by the slice that exists to end it.

## 5. Newsprint installs a collecting sink

Row 27's original scenario was a human reading a resolved thread as unresolved. A counted skip
that only ever reaches a developer console has not answered that scenario — it has only made it
diagnosable. So the collection point is **in scope**, and named here rather than left as an
optional nicety that gets dropped under time pressure:

- Newsprint's boot path installs a **collecting** sink (count + codes, aggregated), not the bare
  `console.warn` default. The natural home is alongside `registerCommentIsland()` in
  [tools/newsprint/web/boot.ts](../../../tools/newsprint/web/boot.ts), whose module-level
  registration is already load-bearing for exactly this defect and documents why.
- **V1 may still only `console.warn`.** The requirement is that the aggregate exists and a
  surface can ask it for a count and the codes behind it.
- The pin: rendering "2 ops skipped: unregistered island type" in the UI is later a **one-line
  surface change, not a re-plumbing**. The injectable-sink shape already affords this; what this
  clause buys is that the affordance is actually wired at boot instead of being available in
  principle.

## 6. The reduce trap — kept, deliberately

`apply` is `t.ops.reduce(applyOp, doc)`
([packages/model/src/transaction.ts:18](../../../packages/model/src/transaction.ts)). `Array.prototype.reduce`
passes `(acc, value, index, array)`, so adding an optional third parameter to `applyOp` silently
feeds it the op's **index** — `0, 1, 2…` — as the sink.

This is itself a member of the family: **an API whose misuse is indistinguishable from correct
use.** It is named here, at design time, so it is a designed-around hazard rather than a fix
round. The call site becomes an explicit lambda in the same commit, and it gets its own gate
(§7).

The second call site, `transaction.ts:109`, is already an explicit loop and needs only the sink
threaded.

## 7. Gates

Red-first **and** mutation for every pin, per the board's standing rule: red-before-fix proves a
gate *can* fail; deleting the line the gate claims to guard proves it fails for the *right*
reason.

1. **Once per op, not once per transaction.** A gate asserting the sink is called per op **must
   use ≥2 ops in one transaction.** Under the reduce trap a single-op fixture passes for the
   wrong reason — index `0` is falsy and a one-op txn cannot distinguish per-op from
   per-transaction anyway. This is the honesty condition on the whole §6 hazard, and it is
   specified, not left to the implementer's taste.
2. **The explicit-lambda gate.** A transaction whose second op triggers a skip reports through
   the caller's sink and not into an integer. Fails if `reduce(applyOp, doc)` is restored.
3. **Characterization baseline, captured from the PRE-change implementation.** The doc output of
   all three `ops.ts` sites is byte-identical before and after. This is the convergence claim,
   and it should be a test rather than a paragraph. The baseline is captured from the old code —
   a baseline recomputed from the new code is a tautology.
4. **Engine differential.** The same record replayed through `loadDoc` and through `Store`
   produces the same skips (same codes, same count), extending the existing order-oracle
   contract between them.
5. **Row 28.** With a filter installed and no selection, `insertText` refuses with a named error;
   with no filter, the doc-end fallback still inserts. Both halves gated — the second is what
   stops the fix from being a regression dressed as rigour.
6. **Row 29 containment.** A deliberately-throwing `restoreCaret` hook does not prevent
   `applyExternal` returning, does not prevent the caller's `notify()`, and **does** produce a
   `hook-threw` skip. Proved by an injected throw rather than by reproducing the original
   doc-end caret — the original site is fixed; the failure class is what is being guarded.

## 8. Scope

**In:** the vocabulary and sink (`@zettel/model`), the sink at both replay engines, the three
`ops.ts` sites, row 28's refusal, row 29's containment, newsprint's collecting sink, ADR 021,
the war-stories entry (§9), and the board rows closed with their landing commits.

**Out, boarded with reasons — not silently omitted:**

- `mount.ts:616`, `:1162`, `:2098` — three `targetRangeToModel` throws degraded to a no-op. A
  keystroke over a container-addressed range does nothing and says nothing. Real, but
  input-path, and this slice is already core-heavy.
- `packages/marginalia/src/mentions.ts:116` — an unreadable island slot is skipped silently.
- `tools/zettel-cli/src/watch/seen.ts:70` — recursive `fs.watch` being unavailable degrades the
  doorbell to sweep-only, silently and permanently slower.

**Ruled non-members, with reasons:**

- `mount.ts:481` (`canAddress`) — try/catch used as a **predicate**. It is asking a question,
  not swallowing an answer, and its return distinguishes both outcomes.
- `watch/decide.ts:28` — a half-written file is documented **expected traffic**; `fs.watch` fires
  during writes and the reconcile sweep re-offers the completed file moments later.
- `seen.ts:20` — a directory that vanished mid-walk is not an error worth stopping a sweep for.

## 9. The detector goes in the war stories

`docs/war-stories.md` § "Silence at a boundary (2026-07-31, M2 — rows 27, 28, 29)" already
records the incident. It gets the **mechanical test** from §1 appended to it: the family now has
both a name and a detector, and future reviewers should inherit the question — *can the caller
distinguish this return from success?* — rather than rediscovering it one boundary at a time.

## 10. Deliverables

1. `docs/decisions/021-silence-at-a-boundary.md` — opening line per §1.
2. `Skip`/`SkipCode`/`SkipSink` + the optional `applyOp` parameter, `@zettel/model`.
3. Sink wired at `loadDoc` and `Store`.
4. `ops.ts:47`, `:63`, `:65` report.
5. Row 28's filter-conditional refusal.
6. Row 29's hook containment + report.
7. Newsprint's collecting sink at boot.
8. The gates of §7.
9. War-stories amendment (§9).
10. Board rows 27, 28, 29 closed with landing commits.
