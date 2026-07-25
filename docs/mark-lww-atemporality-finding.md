# Finding — the record is append-only, but the newest append doesn't win

**Status:** open finding, Julian-gated. Escalates to [first-principles](first-principles.md) docket
**002** and [ADR 012 §(c)](decisions/012-undo-barriers-and-delivery-order.md); **corrects three claims in
[ADR 018](decisions/018-homepage-mark-supersession.md)**, which owns this question and whose "Test
coverage" consequence asked for exactly the differential that found this. Found 2026-07-25 while
building Project C Landing 3 (the mark-resolution differential).

**The one-line version for anyone holding ADR 018's model in their head:** there is no seq-LWW resolver
in the publish path. `record.ts` looks like one and isn't — `serialize()` re-sorts the mark log by
`pidCompare` before the renderer ever iterates it, so "last append wins" *is* "highest agent name wins".
The two resolvers therefore **agree** on same-range ties (both `pidCompare`) — which is why Landing 3's
differential says AGREE — and the migration that was written to exploit append order loses.

**Standing freeze while this is open** (see § Freeze): no compaction and no re-serialization of
`site/homepage.zettel`'s `base.json`, and **do not run the gloss→island migration against the live
record**.

---

## The sentence

> **The record is append-only, but the newest append doesn't win.**

`pidCompare` LWW is **atemporal**. A later agent's override loses to any earlier claim that happens
to carry a bigger pid, because the comparison is *agent-name first, counter second* — and agent names
carry no time. ADR 012 §(c) states this rule precisely and prices it for undo ("a causally-**later**
cross-agent delete does not automatically win over a causally-earlier, lower-agent revive… cross-agent
ordering follows agent-name LWW, which can disagree with causal recency" — 012, lines 189-198). It is
documented, deliberate, and convergent.

This finding is not that discovery. It is the first place the documented semantic **silently breaks a
concrete piece of working machinery**, and the first evidence that the atemporality is load-bearing
beyond undo. Per the headless-Store precedent (Pin 1: *a documented divergence is still a
divergence*), that promotes it from caveat to decision.

## The concrete defect: the gloss→island migration is reverted at render

`tools/homepage/scripts/migrate-gloss-to-island.ts` retires each legacy string-valued gloss mark by
appending, in one transaction, a `remove` **and** a new handle-valued `add` over the original's exact
anchors. Its header comment states the mechanism it relies on (lines 29-36):

> Both the remove and the add are appended AFTER the original op in the txn's op array, and this
> migration's txn always replays LAST … so the new "add" op is always the LAST entry for that (type,
> exact resolved range) in the final `doc.markOps` — the "last append wins" resolution record.ts's
> `jsonToBlocks` now applies … picks it, not the retired original. This is deliberately NOT "the new
> op's id outranks the old one": cross-agent id comparison in this system is agent-NAME ordered (ADR
> 012 §(c)), so a "cc/…"-agent op can never outrank an "import/html" one by id alone — **append/replay
> order is what actually retires the old mark.**

The author saw the atemporality clearly and routed around it — choosing append order *because*
id-order would lose. The routing does not hold:

- `serialize()` **sorts `markOps` by `pidCompare`** — `[...d.markOps].sort((a, b) => pidCompare(a.id, b.id))`,
  labelled "canonical log order" ([serialize.ts:24](../packages/model/src/serialize.ts)).
- **Every** render path serializes first: `renderHomepage(serialize(doc), chrome)`
  ([publish.ts:38](../tools/homepage/src/publish.ts)), and the web client identically.
- `record.ts`'s `marksInRange` dedups per `type|s|e` keeping the **last** op in that array
  ([record.ts:126-145](../tools/homepage/src/record.ts)) — which, post-canonicalization, is the
  **pidCompare-max**, not the last append.

So `record.ts`'s "append-order LWW" **is** `pidCompare` LWW everywhere it actually runs. The append
order the migration depends on exists only in the in-memory doc, and is destroyed by the canonical
form the renderer consumes.

**Measured.** A probe (built, run, deleted — reproduced by the committed test below) migrating a
synthetic gloss whose original is minted by each candidate agent, then reading the winner *after*
`serialize`→`deserialize`:

| original mark's agent | post-canonicalization winner | outcome |
|---|---|---|
| `import/html` | `import/html` | **old string mark wins — migration reverted** |
| `claude-cowork` | `claude-cowork` | **old string mark wins — migration reverted** |
| `advisor/board-refresh` | `cc/gloss-migrate` | migration wins |
| `aardvark` | `cc/gloss-migrate` | migration wins |

The outcome is decided purely by whether the original author's agent name sorts above or below
`cc/gloss-migrate`. **All 23 gloss-family marks in the live record (21 `gloss` + 2 `xrefgloss`) are
`add` ops minted by `import/html`** in `base.json` — the losing side. Migrating the live record today
would leave the islands present and the published page still resolving through the old string marks:
two readers (`readGlosses` vs `marksInRange`) disagreeing about live content.

**Why nothing caught it.**
- `gloss-migration.test.ts` renders through `serialize` but the migrated island's body carries the
  *same* slip text, so both winners emit identical `data-g="<slip>"`. Its byte-identity assertion
  holds whichever op wins — it cannot distinguish success from revert.
- Landing 3's differential cannot catch it either. Post-migration the contention is **same-range**,
  where both resolvers reduce to `pidCompare` and therefore **agree** that the original wins. It is
  not a resolver divergence; it is a migration-correctness bug the two resolvers **share**.

## Blast radius — this is not a gloss bug

It is a property of **every `pidCompare`-LWW register in the system**. Anything whose winner is
`pidCompare`-max inherits "the newest append doesn't win":

- **Mark values** — bold/link/gloss/xref and every `INLINE_TYPES` member (`attributesAt`,
  `marksInRange`). Already pinned as characterization: *"mark provenance under a lost LWW tie"*
  ([attribution-exposure-verdict.md:42](attribution-exposure-verdict.md)).
- **Liveness claims** — `{ deleted, livenessId }` per `Run`, resolved by `pidCompare` (ADR 012,
  lines 162-198). A lower-agent revive can outlive a later higher-agent delete.
- **Island props / `setResolved`** — comment resolve/unresolve is a `pidCompare` register: one agent
  resolving after another unresolves does not necessarily win.
- **Reactions** — the toggle is the same register shape; a later un-react can lose to an earlier react.
- **Table axes/merges** — ADR 012 line 6 records that they adopted this same higher-op-id-wins LWW.
- **`buildRetractThread`** already documents the identical hazard in-tree
  ([comments.ts](../packages/marginalia/src/comments.ts), above `buildRetractThread`): *"the anchor-mark
  remove is LWW by pidCompare(op.id, addId) — a retractor whose agent sorts below the commenter may not
  win attributesAt. Rendering is correct regardless because the tombstoned island drops the thread…"* —
  i.e. it survives only because a *second*, non-LWW mechanism (the island tombstone) rescues the
  reading. The gloss migration has no such second mechanism, which is why it fails outright.

The pattern: wherever correctness currently holds, it holds because something *other than* the LWW
order is doing the work (a tombstone, a same-agent counter chain, or the absence of contention).

## Why today's record looks fine — and why that is luck, not safety

Verified over the loaded record: **58 mark ops, all `add`, all minted by `import/html`, zero `remove`
ops, zero islands, zero same-`(type,range)` contention.** With no competing claims, every ordering
agrees, which is exactly why Landing 3's differential reports AGREE over all 74 blocks and 58 marks.

That agreement is **incidental**. It ends the first time contention appears, and the near-term
sources are ordinary usage, not exotica: **two overlapping comment threads** (comment anchors are
same-type marks — the conversation-pane slice makes this routine), any **retraction** (`remove` over
an add's exact anchors), or **running the migration**.

## Options (Julian's decision — none executed)

**A. Model change — put a temporal component in the LWW key.** Make "newest wins" true (Lamport
`seq`/hybrid logical clock participating before, or instead of, agent name). Largest blast radius:
changes ADR 012's accepted semantics for every register, and ADR 012 line 206 notes `pidCompare`
"stays agent-first for every other op family" — this is the rewrite that section contemplates and
declines. Must preserve convergence (the current winner is a commutative/idempotent max over all ops).

**B. Model change — make `remove` unconditional retirement rather than a competing LWW claim.**
Julian's formulation: migrations should use *unconditional remove + add*, not competing adds. Smaller
and more principled than A: a `remove` over an add's exact anchors retires it regardless of pid, so
retirement stops being a popularity contest. Needs its own interrogation (what does a concurrent
`add` after a `remove` mean? does this reintroduce an ordering dependence?), but it is the option that
matches how retirement is *meant* to read.

**C. Record-level repair, no model change — append a dominating re-add.** Append-only, executable
today. **Corrected from the proposal as stated:** appending `remove` ops for the superseded
`import/html` adds does **not** work. Probe-verified, all three variants:

| appended repair | winner after canonicalization | rendered |
|---|---|---|
| `remove` under `cc/repair` | `import/html` add (unchanged) | old slip — **no effect** |
| `remove` under `zz/repair` (dominating) | `zz/repair` remove | **gloss disappears entirely** |
| re-add of the handle under `zz/repair` | `zz/repair` add (handle) | correct, via the island |

Because every competing op shares one `type|s|e` key, exactly **one** op wins — the `pidCompare`-max.
A `cc/*` op can never be that (`"cc/…"` < `"claude-cowork"` < `"import/html"`), so more appends under
`cc/` change nothing; and a *winning* `remove` erases the gloss rather than handing it to the island.
The only append-only repair that works is a **re-add under an agent id that sorts above the original
author** — which is precisely the "synthetic highest-sorting agent id" ADR 012 §(c) **considered and
rejected on attribution grounds** ("the op log is the authorship record… stamping someone else's undo
with a fabricated always-wins identity would misrepresent who made the change"). Whether a
*maintenance/migration* op is a different case from an *undo* op on that principle is a genuine
question — a migration is not claiming authorship of prose — and it is Julian's to answer. Note also
that this repair pattern would have to be applied per-mark forever, and its correctness would depend
on the alphabetical relationship between agent names.

**D. Don't migrate the live record.** Keep legacy string-valued marks as the published form; use
gloss islands only for newly authored glosses (which have no competing original). Avoids creating
this contention class at all. Costs the uniform island model on old content, and leaves two gloss
representations in the record indefinitely.

## Freeze

Prophylactic, in force until this settles:

1. **Do not run the gloss→island migration against `site/homepage.zettel`.** This is the concrete
   trigger: the revert happens at *render*, immediately, no rewrite required.
2. **No compaction and no re-serialization of `base.json`.** A base rewrite persists `pidCompare`
   order into the stored log, converting a transient render-time ordering into the durable one and
   destroying the arrival-order information that code like the migration (and any future
   append-order reasoning) leans on.

**One correction for the record, stated plainly:** on *today's* record a base rewrite reverts nothing —
with 58 uncontested unique-range adds, every ordering agrees. The "first rewrite silently reverts 23
glosses" hazard requires the migration (or other contention) to have run first. The freeze is still
the right call: it is free, and it keeps the ordering question from being answered by accident while
the decision is open. This is a **pre-incident finding**, which is the good case — nothing in the
published record is currently wrong.

## What is gated on this

- **Landing 3 Task 3.2** (switching `record.ts`'s resolver to the model's `attributesAt` semantics)
  is **held**. The switch is byte-identical today and does not change the migration outcome (both
  reduce to `pidCompare` post-`serialize`), but it would ratify the premise this finding falsifies —
  that `record.ts`'s append-order "expresses later-migration-wins". It does not, through the render
  path. Julian's instruction: investigate first, then switch; not-switching is not on the table.
- `record.ts` stays unswitched; Landing 3's differential stays committed as the permanent regression
  guard for the resolver-divergence class it *can* see (overlapping different-range same-type marks).

## Evidence index

- `tools/homepage/test/gloss-migration-lww.test.ts` — the committed round-trip pin
  (serialize → deserialize → assert the migrated handle mark wins). Currently a failing `todo`: it
  encodes the invariant this finding says is broken.
- `tools/homepage/test/mark-resolution-differential.test.ts` — Landing 3's differential (AGREE over
  the live record: 74 blocks, 58 marks) plus a positive control proving it detects real divergence.
- [ADR 012 §(c)](decisions/012-undo-barriers-and-delivery-order.md) lines 113-147, 162-206 — the rule,
  the attribution-grounds rejection of synthetic dominating ids, and the cross-agent asymmetry.
- [ADR 018](decisions/018-homepage-mark-supersession.md) — the seq-LWW-vs-`attributesAt` divergence ADR,
  now carrying a measured correction section: its Context §1 premise, its migration rationale, and its
  prediction about which cases diverge are each wrong about the running system.
- [first-principles](first-principles.md) docket 002 — where the principle question lives.

## Note on Landing 3's brief

The instruction Landing 3 was started with said the differential "will LIKELY disagree (record.ts uses
append-order deliberately, because id-order can't express 'later migration op wins')". That expectation
traces to ADR 018's § "Why the divergence exists" and is the belief this finding corrects: append-order
is not what the publish path does, so there was never a disagreement of that kind to find. The
differential agreeing is the *evidence* for the finding, not a null result.
