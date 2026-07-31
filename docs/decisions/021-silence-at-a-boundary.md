# ADR 021 — Silence at a boundary

**Status:** **Implemented 2026-07-31** (board rows 27, 28, 29; branch `claude/silence-at-a-boundary`,
range `0213d17..d67a486` — see `git log 0213d17..d67a486` for the commits; a commit count is
deliberately not pinned here, because it changes every time the branch grows, including by this
document's own review-fix passes, and a stale number is exactly the checkable-and-unchecked failure
this round exists to stop shipping). Ruled by Julian on 2026-07-31 out of M2's own retrospective — *every serious defect
this milestone uncovered was a silent one* — and designed in the session recorded at
[`docs/superpowers/specs/2026-07-31-silence-at-a-boundary-design.md`](../superpowers/specs/2026-07-31-silence-at-a-boundary-design.md),
whose §1 is this ADR's opening line. Sits beside
[ADR 016](016-island-liveness-registers.md), which it does **not** amend and does not overrule —
§2 below is the reason it does not have to. Incident write-up:
[`docs/war-stories.md`](../war-stories.md) § "Silence at a boundary".

> **Implementation note — this ADR's reach is narrower than its rule, and § "Disclosed by name"
> says exactly where.** Five things are named there: a fourth `apply()` call site deliberately left
> unwired, two more found while writing this document, a gate of a kind the spec did not anticipate
> (typecheck, not tests), a collection point that exists but renders nothing, and a member of the
> `SkipCode` union that **nothing emits**. An ADR about silent omissions that keeps a quiet
> appendix would refute itself in its own first sentence.
>
> Gate results: root `pnpm test` **1025 passed / 6 skipped, 154 files** · `pnpm typecheck`
> **exactly the 3 pre-existing `exactOptionalPropertyTypes` errors at 2 locations**
> (`packages/view-dom/src/mount.ts` ×2, `packages/editor/src/editor.ts` ×1), no fourth.
> Nothing in `site/homepage.zettel/` was touched.

## Context (one paragraph)

M2 uncovered four serious defects and every one of them was silent: an island op discarded by
`ops.ts` because its type had no registered facet, a retract shrinking a reply from five blocks to
two with no trace, `readThreads` returning zero replies for twelve real turns, and three gates that
guarded nothing. They looked like four unrelated bugs in four subsystems. The board's provisional
answer — *writes refuse loudly, readers skip visibly, nothing ever goes silently* — was the right
posture and a poor detector: it tells you what to **do** once you have decided a path is silent, and
nothing about how to **decide**. That gap is why all three boarded rows were found by someone
looking directly at a mechanism rather than by a test noticing a wrong answer. A silent path
produces no wrong answer to notice.

## Decision

> **A path is silent when its outcome is indistinguishable from success.**

The definition's real work is not the phrasing. It is that it carries a test a reviewer can apply
without knowing the subsystem, without reading the surrounding module, and without any judgment
about whether the author meant well:

> **Can the caller distinguish this return from success?**

Note what the test does *not* ask. It does not ask whether the code logs. It does not ask whether
the failure was foreseen, whether a comment explains it, or whether continuing was the right call —
row 27's line carried a comment naming its own choice — *"unregistered island
type: structural op is a no-op (fallback)"* — and was still the worst defect the milestone found.
Documented silence is silence, because the document is not in the return value. The test asks one
thing about the caller's **information**: given only what came back, are
these two worlds distinguishable — the world where the operation did what was asked, and the world
where it did not?

Applied to the two sites the board wanted reconciled, mechanically, in one line each:

- `applyOp` (`ops.ts`, row 27's `if (!facet) return doc`) returned `doc`. A successful apply that
  happened to change nothing also returns `doc`. The caller holds one value consistent with both
  worlds, and `Doc` carries nothing to tell them apart. **Silent.**
- `invert` (`transaction.ts:152`, the spec's `:142`) returns `{ barrier: true }`. No successful
  invert ever returns that; the
  type itself (`Inverted = {barrier:false, tx} | {barrier:true}`) forces the caller to look. The
  caller receives a value that says what happened and decides what to do about it. **Not silent.**

This is what converts the sweep from a judgment call into a mechanism. A reviewer who has never
opened `ops.ts` can classify its return; so can one who has never heard of ADR 016.

## 2. ADR 016's graceful barrier is not a member of this family — it never was

The board recorded the tension honestly rather than pretending it away: ADR 016 **deliberately**
makes an unregistered island type a *graceful barrier* on the invert path, so "silently ignore"
is a considered posture in this codebase, not an oversight, and row 27 asked whether `apply` should
share it.

Under the definition there is nothing to reconcile. **`{ barrier: true }` is speech; `return doc`
is silence.** The barrier names its own outcome in the return type, at the type level, unignorably.
The no-op hands back a value the caller already had. Two paths that read as "the same posture"
in prose — *both decline to act on an unregistered island type* — sit on opposite sides of the one
distinction that matters, and the distinction is not about how gracefully each declines. It is
about whether the caller is told.

**This is recorded so it does not get re-opened.** A future reader who arrives at ADR 016 and this
ADR in either order should find the question already answered rather than open: the family ruling
does not overrule ADR 016, narrow it, or trade it off. ADR 016 was never in scope, because a
barrier is not silent. If anything, it is the worked example of the compliant shape — declining to
act is fine; declining to say so is not.

## 3. The rule

> **Writes refuse loudly. Readers skip visibly. Nothing ever goes silently.**

Split by side of the boundary, and the split is not stylistic. A **write** against an unregistered
type, an unreachable offset, or a mid-block retract id is a refusal with a reason: the caller is
still holding the thing it wanted to write and can do something about it. A **reader** replaying
history must tolerate what it finds — validity is interpretation at read time, and that principle
stands unchanged; a replica that threw on the first op it could not interpret would be a replica
that cannot open a document written by a newer peer. But interpretation must **confess its
omissions**: a counted, surfaced skip, never a quiet one.

The read half already existed in this codebase, implemented once and proved: `loadDoc` quarantines
a txn file it cannot parse or apply, collects `QuarantinedTxn { name, reason }`, and surfaces the
set through an injectable callback. This ADR **generalizes that shape rather than inventing one**.

## 4. The asymmetry: a caret may be clamped; content may not

Row 28 and row 29 are the same defect one layer apart — an offset resolved against the whole model
while the view renders a filtered subset — and they get **opposite** dispositions. Row 29's caret is
clamped to the nearest addressable offset; row 28's `insertText` refuses outright. That looks
arbitrary until you ask what each guess becomes.

A caret guess is **ephemeral UI state**. It exists until the next keystroke, it is never written
anywhere, and if it lands a pixel off, the next thing the user does corrects it. Its wrongness has a
half-life measured in one gesture. Refusing it would cost a repaint — a real, user-visible failure —
to protect against a cosmetic one, which is precisely the trade row 29's original bug already made
in the other direction and lost.

A content guess is **a permanent, attributed fact**. In an append-only record a misplaced sentence
cannot be edited away; it can only be annotated. There is no state in which it stops having been
said, by that agent, at that place. The record's covenant is *what I said is what the record holds* —
and **that includes where**. A sentence in the wrong paragraph is not the sentence I said; it is a
different claim wearing my name, and the record will hold it under my name forever. So the editor
may guess about where a cursor is, and may not guess about where a sentence goes.

Anticipating the obvious objection, because it will be asked: **why not just clamp both?** Because
clamping is a guess that succeeds. Under the test in the Decision, a clamped insert is *exactly* the
family's shape — the caller asked for text at a place, got back a successful-looking commit, and
cannot tell that the text went somewhere else. It would be a new member of this family, created by
the slice that exists to end it, and it would be worse than the bug it replaced: today's failure is
an exception four frames down (`offset N maps to no block`), which is loud and ugly; a clamp would
be quiet and plausible. A refusal is the only disposition that is both honest and actionable — the
caller still holds the text.

And the asymmetry is **not a taste call**. It follows from the data model: ephemeral state may be
approximated because approximation expires; durable attributed state may not, because it does not.
This is the record's own premise asserting itself at the UI boundary. Any future surface deciding
what to do with an unresolvable offset should re-derive the answer from *what does this guess become
if it is wrong*, not from this ADR's two examples.

## 5. The vocabulary

[`packages/model/src/skip.ts`](../../packages/model/src/skip.ts):

```ts
export type SkipCode =
  | "unregistered-island-type"   // op:island against a type with no registered model facet
  | "island-absent"              // the op's target island, or a path step's island, is not in the doc
  | "unaddressable-offset"       // an offset the view cannot address, under a view filter
  | "hook-threw";                // a presentation hook threw; the doc mutation above it stands

export interface Skip { readonly code: SkipCode; readonly detail: string }
export type SkipSink = (skip: Skip) => void;
```

A `Skip` is deliberately **not an error**. The paths that emit one are paths where continuing is
correct; what is not correct is continuing without saying so. (Three of these four codes have
producers on this branch. `unaddressable-offset` does not — §6(e).)

`SkipCode` is a **closed union, not free strings**. Gates assert on a code, so rewording a `detail`
cannot silently un-guard a test, and — the part that matters in a year — a new member of the family
cannot be added without the type system asking where it belongs. A free-string code would make the
vocabulary itself a silent path: a typo'd code is indistinguishable from a code nobody handles.

`applyOp(doc, op, onSkip?)` and `apply(doc, t, onSkip?)` take the sink as an **optional third
parameter**. Absent, behaviour is byte-identical to before this ADR — and that is a characterization
test captured from the pre-change implementation, not a promise (§9).

The sink is installed at the paths that replay a transaction someone else wrote:

- **`loadDoc`** ([`tools/collab-proto/src/doc-dir.ts`](../../tools/collab-proto/src/doc-dir.ts)) — the
  CLI and node path. Skips are buffered **per transaction** and folded into the record-wide list only
  once `apply` returns; a transaction that throws mid-way is quarantined and its buffered skips are
  discarded with it. Otherwise one file could be reported *both* as fully rejected and as a local
  capability gap for one of its ops — two true-sounding statements that cannot both describe what
  happened.
- **`Store`** ([`packages/editor-core/src/store.ts`](../../packages/editor-core/src/store.ts)) — the
  browser replay, through `StoreOptions.onSkip`. The two engines are already pinned equal by the
  ordering oracle; their skip reporting inherits that obligation, and it is a differential gate
  (§9), not a comment.
- **`txn-loop`'s `applyExternal`** ([`packages/editor-core/src/txn-loop.ts`](../../packages/editor-core/src/txn-loop.ts))
  — the live editor's peer-transaction path, threaded from `@zettel/editor`'s `onSkip` through
  view-dom's `mount`. **Added mid-execution**, after a review found that newsprint folds every SSE
  peer transaction through this path and not through the `Store` — one running app with two
  integration paths, of which the ADR as specced would have instrumented one. A surface that reports
  a peer's undecodable op on one path and stays quiet for the identical op on the other is worse than
  uniform silence: it looks instrumented.

Row 29's containment sits in the same function. The presentation hooks (`afterApply`,
`restoreCaret`) are contained **and reported** (`hook-threw`); the `doc = apply(...)` loop above them
is deliberately **not** contained. Truth stays loud; presentation stays survivable. Containment
without the report would be this same bug wearing a `try`.

Newsprint installs a **collecting** sink at boot (`skipCollector()` in
[`tools/newsprint/web/boot.ts`](../../tools/newsprint/web/boot.ts)), fed by **both** of that
surface's integration paths from one collector instance — two collectors would just be two black
holes.

## 6. Disclosed by name

### (a) `apply()` has a fourth authoritative call site, and it is not wired

The spec said "the two replay engines"; execution found three (§5). The fourth is
**`txn-loop.ts`'s `commit()` — the LOCAL-edit path** (`txn-loop.ts:242`) — which passes no sink and
was left unwired.

The reasoning, stated as a **scope decision rather than a proof**: local commits are built by the
editor's own typed API against the doc they are about to be applied to, so an op the reducer cannot
interpret is unlikely. But this ADR's own logic cuts the other way. A `dispatch()` of a caller-built
island op, on a surface that forgot to register that island type, is a **write** — and writes are
supposed to refuse loudly, not vanish into a reducer that returns `doc`. That is an **open edge, not
a closed one**, and the next slice that touches this seam should close it rather than re-derive
whether it matters.

### (b) Two more unwired `apply()` sites, found while writing this document

A did-I-miss-one sweep over every production `apply(` occurrence (the discipline ADR 019's own
undercount made mandatory) found that `commit()` is not the only one:
[`packages/model/src/history.ts`](../../packages/model/src/history.ts) applies the composed inverse
at **`:122` (undo)** and **`:146` (redo)**, both onto the authoritative doc, both with no sink — and
`historyUndo`/`historyRedo` take no sink parameter to thread one through, so even a surface that
wired everything this ADR specifies is silent during an undo. The blast radius is small (an undo's
ops are inverses of ops that already applied, and an uninvertible island op is excluded upstream by
ADR 016's barrier before it ever reaches here) but it is not nil: `island-absent` is reachable if
the target island is gone by the time the undo lands.

Recorded rather than fixed, because widening two exported model signatures is a change with its own
blast radius and this slice's scope is closed. **The count in the plan's own supplement — "four call
sites" — was itself an undercount**, and it undercounted for exactly the reason ADR 019 undercounted
its readers: a call-site list assembled from the sites you were already thinking about is not a
sweep.

The list above is scoped to **authoritative-document `apply()` call sites in production/library
code** — paths where the doc coming back is the one a user's edits, undo, or replay actually lands
in. The remaining occurrences in that population — `comments.ts:133`, `client-core.ts:62`,
`mount.ts:1730`/`:1778` — fold a transaction the caller *just built* into a throwaway doc to resolve
anchors against, and are not authoritative-document paths. They are named here so the next sweep of
*this* population starts from a complete list rather than re-deriving it.

That scope deliberately **excludes `packages/fuzz`** (five files, on the order of fifty `apply()`
calls) and the `view-dom/demo/table.ts` browser fixture: both drive synthetic documents built for
property tests or manual e2e demonstration, and nothing either one applies ever reaches a user's
record — there is no capability gap for a real reader to inherit. This is not the same population
§6(c) below sweeps: that sub-section counts `packages/fuzz/src/delivery-order.ts` as **one of five**
sites where a *bare* `reduce(applyOp, …)` silently misfeeds the op's array index as its sink — a
repo-wide sweep for a specific footgun, gated by typecheck, orthogonal to whether the site is
authoritative. A file can be irrelevant to this list and still matter to that one; the two counts
are deliberately different scopes, not a contradiction.

### (c) The reduce trap was worse than the spec predicted, and its gate is typecheck, not tests

`Array.prototype.reduce` passes `(acc, value, index, array)`, so adding an optional third parameter
to `applyOp` silently feeds a bare `reduce(applyOp, doc)` the op's **index** as its sink — `0` for the
first op (falsy, the sink vanishes), `1` for the second (not callable, it throws). That is itself a
member of this family: **an API whose misuse is indistinguishable from correct use.** It was named at
design time and every site became an explicit lambda in the same commit.

The spec named **two** such sites. There were **five**, enumerated here from the diff that fixed
them (`af2a386`) rather than from any brief:

- `packages/model/src/transaction.ts` — **three**: `apply` (the one the spec named), and both folds
  inside `invertWith` (`after`, and the `D` fold).
- [`packages/model/src/liveness-register.test.ts`](../../packages/model/src/liveness-register.test.ts) — one.
- [`packages/fuzz/src/delivery-order.ts`](../../packages/fuzz/src/delivery-order.ts) — one, and the
  **only** one outside `packages/model`.

The **three the spec did not enumerate** — `invertWith`'s `D` fold, the liveness-register test, and
`delivery-order.ts` — were visible **only as type errors**. No test would ever have caught them: a
bare reduce hands op 0 the index `0`, which is falsy and simply vanishes, and hands later ops an
integer that is only ever called if a skip actually fires. Their gate is therefore the **pinned
`pnpm typecheck` baseline**, not unit-test coverage, and this ADR says so plainly rather than
letting "gated" imply a suite. It is a legitimate gate of a different kind, and it was proved the
way any gate here is proved: each site was reverted independently to the bare form and the resulting
compiler error recorded at the site (TS2769 / TS2345 / TS2322, `a1db18b`). Because the baseline is
pinned at exactly three pre-existing errors at two locations, a fourth is a hard build failure. The
pin is by **location and count**, never line number.

> **Corrected 2026-07-31, before merge.** This passage first said "two of them outside
> `packages/model`" and named `liveness-register.test.ts` as one of the two. That file's own path is
> `packages/model/src/liveness-register.test.ts` — inside the package, and there since it was
> created. The error came from the plan's supplement and was carried through unchecked into both
> this ADR and board row 27; a reviewer caught it. The substantive claim is untouched (five sites,
> three of them gated by typecheck alone), but an ADR arguing that a call-site list assembled from
> memory is not a sweep cannot ship a checkable location error in that very argument. Recorded
> rather than quietly amended, per this document's own subject.

### (d) Newsprint's collector is V1 — it aggregates and warns; nothing is rendered

Row 27's originating scenario was a human reading a resolved thread as unresolved. What shipped
makes that **diagnosable**, not yet **answered**: `skipCollector()` counts, breaks down by code, and
can render the line (`summary()`), and it `console.warn`s each skip. **No reader sees any of it.**
The requirement this slice actually met is that the aggregate exists and is askable, so putting
"2 ops skipped: unregistered island type" in front of a user is a one-line surface change rather than
a re-plumbing. Anyone reading this ADR as "the surface tells you now" is reading it wrong.

**The count is events, not ops — disclosed here rather than left for someone to discover by
distrusting a number.** `Store.getDoc()` ([`packages/editor-core/src/store.ts`](../../packages/editor-core/src/store.ts))
is a memoized full replay: every mutation nulls `docMemo`, and the next `getDoc()` call re-derives
the whole doc from `base` by reducing `apply` over the ordered log again, with `opts.onSkip` sitting
inside that fold. So a skip that already happened is re-emitted to the sink on every subsequent
invalidating read, not reported once. Verified directly against this branch's `Store`: one skipping
op, committed, followed by two later transactions that skip nothing themselves (each invalidating
the memo and each read back with `getDoc()`), fires the sink **three times** for that one op — not
one. Separately, and for an unrelated reason, `tools/newsprint/web/main.ts` deliberately folds every
fresh peer transaction through **both** engines this surface runs on top of — `client.integrate`
(which drives the `Store` above) and `editor.applyExternal` (the live editor's own replay) — and
wires both to the **same** collector (§5's "two integration paths," kept symmetric on purpose so
neither is silent for an op the other reports). So one op is also counted once per path, on top of
the re-derivation above. Neither cause corrupts the document or a replica; both inflate what
`skipCollector.count()`/`summary()` report. `skipCollector`'s count therefore means **"skip events
observed," not "ops skipped"** — the two would coincide only for a doc read exactly once, cold,
before or without a second integration path, which is not this surface's shape.

This does not touch gate 5 (§9) — "the same record replayed through `loadDoc` and through `Store`
produces the same skips, same codes, same count." That gate forces a **single** lazy replay per
engine (`void client.doc` once, immediately) and never invalidates either one afterward, so it sits
exactly in the case this defect does not perturb; the divergence needs a second read after
invalidation, or a second engine wired to the same op, to show up at all — neither of which the gate
exercises. Not attempted this round, because a fix belongs to a follow-up and this slice's scope is
closed: the shape it would take is either deduping the sink on `(transaction identity, op index)` so
a re-replay of an already-reported op is a no-op, or giving each replay its own bucket and reporting
only the most recent one's counts.

### (e) `unaddressable-offset` is a word with no speaker

The closed union declares four codes. **Three have producers; `unaddressable-offset` has none** —
verified by grep over `packages/` and `tools/`: every occurrence outside `skip.ts` is a comment.
The two places an unaddressable offset actually arises resolved it another way, both deliberately:
`insertText` **refuses** with a thrown `Error` (a write, per §3 — the caller keeps its text, which a
counted skip would not have given them), and `dispatch` **clamps** the caret and says nothing (§4 —
the guess expires on the next keystroke).

Which leaves an honest residual, named rather than tidied away: the code was minted for a case that
then took two different shapes, and it now sits in the vocabulary un-emitted. Either the clamp
should say so — cheap, and the one place in this branch where something is resolved without a word —
or the code should be retired from the union. Left as an open edge because both answers are
defensible and this ADR should not settle it by default. It is called out because a closed union is
only a gate while every member means something; an un-emitted code is how a vocabulary quietly stops
matching the code that uses it.

## 7. Consequences

- **Every new island type inherits this.** A type whose facet is not registered on some surface is a
  capability gap that surface now reports; it is no longer a silent divergence between two readers of
  the same record. This is the same disagreement-between-readers shape M2's own thesis is about.
- **Every new view filter inherits the asymmetry.** `showBlock` made "model offset" and "addressable
  offset" two different spaces. Any code resolving one into the other must decide which side of §4 it
  is on — and the question to ask is what the guess *becomes*, not how bad it looks.
- **Every new presentation hook inherits the containment rule**: contained, and reported. A `try`
  without a report is the bug, not the fix.
- **The detector goes into the review vocabulary**, not just this ADR. `docs/war-stories.md` carries
  the question future reviewers inherit — *can the caller distinguish this return from success?* —
  because the three rows here were found from three directions by three tasks, none of them looking,
  which is exactly what a family without a detector costs.

## 8. What this deliberately does not do

**Boarded with reasons, not silently omitted** (spec §8) — real members of the family that this slice
did not fix:

- The three `targetRangeToModel` call sites in `mount.ts` (`:621`, `:1197`, `:2133` as this branch
  leaves them; the spec's §8 quotes the pre-branch numbers `:616`, `:1162`, `:2098` — judge by name,
  never by line) — a throw degraded to a no-op. A keystroke over a container-addressed range does
  nothing and says nothing. Input-path; this slice was already core-heavy.
- `packages/marginalia/src/mentions.ts:116` — an unreadable island slot is skipped silently.
- `tools/zettel-cli/src/watch/seen.ts:70` — recursive `fs.watch` being unavailable degrades the
  doorbell to sweep-only, silently and permanently slower.
- The unwired `apply()` sites of §6(a) and §6(b).

**Ruled non-members, with reasons** — so the next sweep does not re-litigate them:

- `mount.ts`'s `renders` predicate (`:483`; the spec §8 names it `canAddress`) — a try/catch used as
  a **predicate**. It is asking a question, not swallowing an answer, and its `boolean` return
  distinguishes both outcomes by construction.
- `watch/decide.ts:28` — a half-written file is documented **expected traffic**; `fs.watch` fires
  during writes and the reconcile sweep re-offers the completed file moments later.
- `seen.ts:20` — a directory that vanished mid-walk is not an error worth stopping a sweep for.
- `transaction.ts:152` — ADR 016's graceful barrier (§2).

## 9. Gates

Red-first **and** mutation, per the board's standing rule: red-before-fix proves a gate *can* fail;
deleting the line the gate claims to guard proves it fails for the *right* reason.

1. **Characterization baseline, captured from the PRE-change implementation** — the doc output of all
   three `ops.ts` sites is byte-identical before and after (`ops.silence.test.ts`, committed at
   `4d2e03d` *before* the change at `af2a386`). This is the convergence claim, and it is a test rather
   than a paragraph. A baseline recomputed from the new code would be a tautology.
2. **Once per op, not once per transaction** — the sink gate uses **≥2 ops in one transaction**. Under
   the reduce trap a single-op fixture passes for the wrong reason: index `0` is falsy, and a one-op
   transaction cannot distinguish per-op from per-transaction anyway.
3. **The explicit-lambda gate** — a transaction whose *second* op triggers a skip reports through the
   caller's sink and not into an integer. Fails if `reduce(applyOp, doc)` is restored.
4. **Typecheck, pinned** — the four other `reduce(applyOp, …)` sites are guarded by the baseline of
   exactly three errors at two locations, each proved by revert-and-observe (§6(c)).
5. **Engine differential** — the same record replayed through `loadDoc` and through `Store` produces
   the same skips, same codes, same count, extending the existing order-oracle contract between them.
6. **Quarantine interaction** — a transaction whose skip-triggering op is followed by a throwing op is
   quarantined whole, with **no phantom skip** for an op that never took effect; and a clean record
   calls the skip callback not at all.
7. **Row 28, both halves** — with a filter installed and no selection, `insertText` refuses by name;
   with **no** filter, the doc-end fallback still inserts. The second half is what stops the fix from
   being a regression dressed as rigour. A third pin holds the asymmetry itself: under the same
   filter, `dispatch` **clamps** where `insertText` refuses.
8. **Row 29 containment** — a deliberately-throwing `restoreCaret` hook does not prevent
   `applyExternal` returning, does not prevent the caller's `notify()`, and **does** produce a
   `hook-threw` skip. Proved by an injected throw rather than by reproducing the original doc-end
   caret: the original site is fixed, and the **failure class** is what is being guarded.
