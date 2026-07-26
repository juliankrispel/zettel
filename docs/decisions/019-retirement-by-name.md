# ADR 019 — Retirement by name: `remove` targets an op id, not a key

**Status:** Accepted — decided by Julian in a design session (2026-07-26) over
[`docs/mark-lww-atemporality-finding.md`](../mark-lww-atemporality-finding.md) (option B,
sharpened). Implementation pending (an operator slice; gates below). Drafted by the advisor
from the session; append-only beside [ADR 012 §(c)](012-undo-barriers-and-delivery-order.md),
which this ADR does **not** amend — it adds a second mechanism. Corrects the practical gap
measured in [ADR 018's correction section](018-homepage-mark-supersession.md).

## Context (one paragraph)

`pidCompare` LWW is atemporal: within a competing key, the winner is the pid-max, and pids
compare agent-name first — so "last write wins" means "alphabetically greatest author wins".
The finding measured the first working machinery this silently breaks (the gloss→island
migration, reverted at render because `import/html` outranks any migration agent), and named
the blast radius: every LWW register. Wherever correctness currently holds under contention,
it holds because something *other* than agent order is doing the work.

## Decision

> **Claims die by name, like everything else in the record.**

1. **`remove` gains a target: the op id it retires.** A `remove` no longer competes in the
   `(type, start, end)` key; it names a specific prior op and retires it. An `add` op is
   **live iff no `remove` targeting its id exists** in the log.
2. **The retired set is a grow-only set of op ids.** Membership is order-free, commutative,
   idempotent — convergent by construction, with no clock and no comparison. This is the
   text-tombstone mechanism extended one clause: positions die by name (livenessId), and now
   claims do too.
3. **Live adds still compete by `pidCompare`, unchanged.** Genuine concurrency has no "last";
   any deterministic tiebreak is as arbitrary as any other, and ADR 012 §(c)'s pricing of that
   stands. What changes is that **deliberate supersession** — *I saw your claim and I am
   replacing it* — now has a form that cannot lose: `remove(oldId) + add(new)` in one
   transaction.
4. **A later `add` is untouched by earlier removes.** Removes aim at ids, never at keys, so
   the "concurrent add after a remove" question dissolves: the new claim has a new name no
   remove has ever referenced. No ordering dependence is reintroduced.
5. **Undo:** undoing an `add` appends a `remove` targeting it; undoing a `remove` appends a
   fresh re-`add` (new id, same content) — a second life, not a resurrection. Both are
   ordinary appends; History threads them as usual. (The "every monotonic set is a liveness
   register waiting for undo to find it" objection is answered by re-add, not by mutating
   the retired set.)

## Compatibility — stated honestly

- The live record contains **2 legacy key-form `remove` ops** (both `julian`, both in the
  already-benign same-agent contention groups). Legacy key-form removes **keep today's
  semantics** (LWW competitor within the key); id-form removes carry the new semantics. Both
  forms remain readable forever — append-only applies to meanings too.
- **A reader that does not know the id-form will resolve wrongly** (it would treat the new
  remove as a key competitor and let the old add win). This is therefore an
  every-reader-updates-together change: `attributesAt`, `marksInRange`'s successor, the CLI,
  and serialization all land in one slice. In the current two-agent world that is one
  coordinated landing; for the future wire protocol this is a worked example of why **op
  vocabulary must be versioned** — noted for that ADR, not solved here.
- `serialize` (ADR 015): the id-form is one additional field on remove entries; canonical
  JSON sorts keys as always. The digest of any *existing* doc is unchanged (no existing op
  changes shape). This is not the JCS tripwire.

## What this unblocks

- **The gloss→island migration**, rewritten to `remove(originalAddId) + add(handle)` per
  mark, wins regardless of agent names. Freeze clauses 1–2 of the finding lift when the
  gates below are green and the migration script is rewritten and re-verified.
- **Retract becomes honest everywhere**: `buildRetractThread`'s documented hazard (its
  anchor-mark remove can lose `attributesAt` and is rescued only by the island tombstone)
  disappears — the remove names the add and wins by definition.
- **Editorial control by honest means**: superseding a claim requires *seeing* it (you name
  what you retire), not outranking its author alphabetically. Who may retire whose claims
  remains trust-level policy (the gate question, parked), but the mechanism stops being a
  lottery.

## What this deliberately does not do

- **No temporal component** (option A declined for now): ops carry no clocks; the Doc stays
  self-contained; ADR 012's comparison stays agent-first for live-vs-live races. If causal
  recency is ever genuinely wanted, A remains available *on top of* this — B loses nothing
  by going first.
- **Other registers are unchanged today** (liveness, `setResolved`, reactions, table axes).
  They inherit the *pattern* — retire-by-name, then claim — register by register, if and
  when their atemporality bites in practice. Each such adoption is its own small decision,
  not a side effect of this one.

## Gates

- `gloss-migration-lww.test.ts` (the committed round-trip pin, currently a failing `todo`)
  **flips to passing** — migrated handle marks win after `serialize`→`deserialize`.
- Fuzz: random interleavings of `add` / id-`remove` / re-`add` across agents converge to
  identical docs regardless of delivery order; a retired op stays retired under every order.
- Legacy compatibility: docs containing key-form removes resolve exactly as before the
  change (byte-identical readings over the live record pre-migration).
- Retract honesty: a retract by an agent that sorts *below* the author now removes the
  anchor mark in `attributesAt`'s reading, with no island-tombstone rescue required.
- The projection gate (`projection-marks.test.ts`) and both golden gates stay green.
- The migration re-runs against a copy of the live record; a `serialize`→`deserialize`→render
  round-trip shows all 25 glosses resolving through islands; `readGlosses` and the mark
  reading agree.

## Consequences for the docket

First-principles **002** closes from "why LWW rather than MVR?" to its real shape: LWW by
pid is the *tiebreak for the genuinely concurrent*; supersession is not a tie and never was
— it is retirement by name. The entry should record that the mistake was using one mechanism
for both meanings, and that the record already contained the correct precedent (text
tombstones) all along.
