# The whole-record door and the grandfather ratchet — design

**Status:** design agreed 2026-08-11. Branch `agent/whole-record-door`, off `origin/main` at `e08f336`.
**Milestone:** The Reading API — safe reads by construction (roadmap: `docs/roadmap.zettel`).
**Predecessor:** Reading API v1, merged 2026-08-05.

## Goal

Turn the milestone's acceptance criterion — *"the O(record)-read class is unwritable on
keypress-reachable layers, not merely detected"* — from a sentence into a counter.

A sentence is unfalsifiable. This slice builds the fence, the enumerated grandfather allowlist,
and the scan gate that together make the claim checkable on every run: existing unbounded reads
pass with receipts, new ones do not compile past the gate, and the allowlist only ever shrinks.

## Why this goes before the two migrations

The door-plus-gate does not compete with the row 2 and `enumerateHostBindings` migrations. It
changes the physics they happen under:

1. **The acceptance criterion becomes a number.** Not doctrine — a count that can go up (and fail).
2. **The migration backlog becomes machine-checked.** The allowlist *is* the to-do list. Each
   migration is a ratchet turn that shrinks it by a measured amount.
3. **The migrations cannot silently regress or be joined by new offenders while in flight.**

Migrate-first inverts all three: the two hardest moves happen without a fence, and the fence is
then built with an audit of whether anything snuck in during.

This is the sequencing precedent the repo already set with ADR 022 itself — the `FallbackSink`
landed *before* the fast-path builds; observability before repair. Every fast-path slice since has
been legible because the counter existed first. Same move, one layer up: enforcement before
migration.

## Naming — this slice does not take "the unbounded door"

`unbounded door` is **already occupied**, and correctly so: it names `store.runs()`, the door the
`Reading` interface structurally lacks, asserted at exactly zero calls in
`packages/view-dom/src/reading-migration.test.ts:187` and `packages/model/src/reading.test.ts:130`.

Second arrival renames (the ADR-024-collision rule). This slice builds the **whole-record door**:
the module that whole-record reads — `find`, `export`, `fsck`, audits — import from.

**The shipped exact-zero gates are not touched.** Where a count is already zero, exact-zero is the
strongest available form and the ratchet has nothing to add to it.

## Decisions

### D1 — The ban has two units: a counted denylist now, an import rule as destination

- **B (what the ratchet counts):** a denylist of banned *names*, scanned for in fenced paths, every
  call site enumerated in the allowlist with a count.
- **C (the destination):** fenced paths import from a bounded set; a whole-record read is
  unwritable because the only module exporting one is not importable there.

B is what ships. C is what B turns into (see D5).

**Admission to B's list is by receipt, not judgment.** A name joins when its cost class is
O(record) *by its own documentation* — the audit table
(`docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md`) and the Reading API docs already
state cost classes. The citation is the receipt; nobody's sense of "record-wide" is.

**The initial B list**, each admitted by a receipted cost class, and the exact set the starting
measurement above was taken with:

| name | receipt |
|---|---|
| `store.runs()` | the door `Reading` structurally lacks; O(record) by `store.ts`'s own header |
| `store.chunks()` | O(chunks); the sibling door, banned with it so a rename is not an escape |
| `doc.markOps` (the mark log, read as a whole) | O(mark log); audit rows 1 and 8 |
| `effectiveBlockTypes` | O(record) fold; audit row 2 states the cost class |

A fifth name requires a receipt, not a discussion. Note `markOps` is banned as a **read of the
record's mark log**, never as a local identifier — `const markOps: MarkChange[] = ...` builds a
transaction and is not a read. The scan must distinguish the two; an earlier count that did not
over-reported `comments.ts` by two sites, and that error is why this paragraph exists.

**B's banner tells the truth the `sel-rebuilders` slice paid to learn twice:** enumerate-the-bad
leaks by nature. A new helper wrapping a door is invisible to B until someone names it. B is a
shrinking denylist with a known hole; C is the inversion that fails closed. The gate's claim
sentence says exactly that and no more.

### D2 — The fence is directories, not a file list

Fenced: `packages/view-dom/src`, `packages/editor/src`, `packages/marginalia/src`,
`tools/newsprint/web`.

A curated *file* list cannot fence a file that does not exist yet — a new read-side layer lands
outside it and the ratchet never sees it. Directory fencing makes new files fenced by default,
which is the only way "new offenders unwritable" actually holds.

**Measured starting state** (tightened to reads: `.store.runs()`, `.store.chunks()`, `x.markOps`,
`effectiveBlockTypes`; excludes `markOps` *construction* sites, which an earlier looser grep
wrongly counted):

| file | sites |
|---|---|
| `packages/marginalia/src/comments.ts` | 13 |
| `packages/view-dom/src/mount.ts` | 11 |
| `packages/editor/src/editor.ts` | 7 |
| `tools/newsprint/web/threads.ts` | 6 |
| `packages/marginalia/src/annotations.ts` | 4 |
| `packages/marginalia/src/mentions.ts` | 2 |
| `tools/newsprint/web/attribution.ts` | 2 |
| `tools/newsprint/web/main.ts` | 1 |
| **total** | **46** |

> **Correction, 2026-08-11 (final whole-branch review).** The table above is wrong. It was drawn
> from an earlier draft's count that measured LINES, not call sites, and did not strip comments
> before counting — the same class of error the scanner itself was later built to avoid (see the
> "tightened to reads" note above, which was aspirational when this table was written, not yet
> true of it). `scripts/whole-record-scan.ts`'s `scanFence`, run against the shipped tree — and
> re-verified after closing the scanner's `.tsx`-blindness hole found in the branch's final review
> (the fence globbed `*.ts` only; `tools/newsprint/web`'s five `.tsx` files, including
> `attention-panel.tsx`, were never scanned; fixed, and they carry zero banned call sites, so the
> fix changed no count) — measures:
>
> | file | sites |
> |---|---|
> | `packages/marginalia/src/comments.ts` | 13 |
> | `packages/view-dom/src/mount.ts` | 10 |
> | `packages/editor/src/editor.ts` | 5 |
> | `tools/newsprint/web/threads.ts` | 7 |
> | `packages/marginalia/src/annotations.ts` | 4 |
> | `packages/marginalia/src/mentions.ts` | 2 |
> | `tools/newsprint/web/attribution.ts` | 2 |
> | `tools/newsprint/web/main.ts` | 1 |
> | **total** | **44** |
>
> This is the table `whole-record-allowlist.ts` and the gate actually carry. The two tables
> disagree on `mount.ts` (11 vs 10), `editor.ts` (7 vs 5), `threads.ts` (6 vs 7), and the total (46
> vs 44); where they disagree, this correction is the one a running scan reproduces. The paragraph
> below (`annotations.ts` and `mentions.ts` swept in by the directory rule) still stands as
> written.

`annotations.ts` and `mentions.ts` were swept in by the directory rule and were not part of the
audit's keypress-reachable discussion. That is the cost of D2, paid deliberately. **They are
classified during implementation from their own receipts, never assumed.**

### D3 — `comments.ts`'s by-design reads sit INSIDE the fence as permanent rows

The tempting move is to exclude the file. It is wrong, because **exclusion is growth-blind**: a
fence that excludes `comments.ts` says nothing about the *fourteenth* unbounded read someone adds
to it next month — and the file most likely to grow another one is precisely the file that is
unbounded by design today, because that is where the pattern looks locally normal.

Permanent rows fence by **call site**. Exclusion fences by **file**. Keeping the file inside means
the thirteen pass with their receipts while the fourteenth is unwritable, which is the entire
point of the ratchet.

The second leg is honesty: *a fence gerrymandered so that every row looks migratable tells a nicer
story than the truth.*

### D4 — Two row classes, typed, not annotated prose

Allowlist rows are `(file, callee, count, class)`. **Never line numbers** — line-anchored
allowlists rot on every unrelated edit. Per-file-per-callee counts, shrink-only, is the
proportional-bound gate idiom already in the house.

- **`migrate`** — shrink-only, must reach zero.
- **`by-design`** — permanent, each carrying its receipt (e.g. audit row 8: `comments.ts` *is*
  row 1's fallback body).

The ratchet's reported metric counts **`migrate` progress only**. The flip criterion is
*migratable rows zero*, not *allowlist empty* — otherwise the by-design rows hold the inversion
hostage forever.

**Named expiry, mechanically — ADR 024 applied to allowlist rows.** Where a `by-design` row's
justification has a known death — these thirteen are by-design *because* row 1's fallback exists —
the row does **not** carry that as prose. Prose is a comment wearing a checksum. It carries a
**resolvable anchor**, and the scan gate resolves every anchor on every run.

The row shape gains a field: `(file, callee, count, class, expiresWith?)`, where `expiresWith` is a
token the gate maps to a **source observable**. The gate goes red, loudly, on the first run after
that observable dies:

```
justification `audit-row-1-fallback` no longer resolves
  -> reclassify 13 rows in packages/marginalia/src/comments.ts from by-design to migrate
```

> **Correction, 2026-08-11 (final whole-branch review).** This illustration was never quite what
> ships. `comments.ts`'s by-design reads are TWO allowlist rows (`doc.markOps` count 8,
> `store.runs()` count 5 — 13 sites total, per D2's corrected table above), not one, so the gate
> emits two separate messages, each about its own row's call sites -- and "rows" was the wrong
> noun regardless: `row.count` is a count of CALL SITES within one row, not a count of rows. The
> shipped wording (`scripts/whole-record-fence.test.ts`) reads:
> ```
> justification `audit-row-1-fallback` no longer resolves (...) -> reclassify this row's 8 call
>   sites in packages/marginalia/src/comments.ts :: doc.markOps from by-design to migrate
> justification `audit-row-1-fallback` no longer resolves (...) -> reclassify this row's 5 call
>   sites in packages/marginalia/src/comments.ts :: store.runs() from by-design to migrate
> ```

Nobody remembers anything. **The referent's death is the notification.** Unresolvable ⇒ refused,
never repaired — ADR 024's corollary verbatim: *"A reference that cannot be resolved is refused or
dropped - never repaired."*

**What to anchor to, ranked.** An anchor that can rot without dying is worthless, so take the most
*functional* observable available:

1. **Best — the pin test that asserts the fallback fires.** Pins already carry expiry discipline;
   anchoring to the pin's title means a rename or a retirement fails resolution in the loud
   direction.
2. **Next — the fallback's own `FallbackSink` layer registration.** ADR 022 requires the fallback
   to be counted, so its layer name is a string the vocabulary discipline removes when the fallback
   dies.
3. **Worst — a comment or a symbol name.** These survive refactors that kill the functionality.
   Not admissible.

**`audit-row-1-fallback` therefore resolves against two observables, and red if either fails:**

| # | observable | site (verified present 2026-08-11) |
|---|---|---|
| 1 | pin title `"cold start: the first classify of a session reports cold-start, on the threads layer"` | `tools/newsprint/web/thread-cache.test.ts:430` |
| 2 | sink registration `fallbackSink({ layer: "threads"` | `tools/newsprint/web/threads.ts:393` |

The linkage the expiry rests on is verified, not assumed: `threads.ts:3` imports `readThreads` from
`@zettel/marginalia` and binds it at `:21` as the full-read path behind that sink. `comments.ts` is
row 1's fallback body in fact, not by reputation.

**Residual, stated:** an anchor can outlive its meaning if the fallback is *kept but bypassed* — the
pin still passes, the layer still registers, and nothing calls it on the hot path any more. That
hole closes only at the C-flip, the same place D1's does. Both gates' banners say so.

### D5 — Flip criterion: per-name graduation, then wholesale inversion

When a banned name's fenced count hits **zero**, it *graduates*: its remaining callers must live in
the whole-record module, enforced as an import rule **for that name**.

When every name has graduated, the fence inverts to C entirely — fenced paths import from a bounded
set, everything else unwritable — and the B-scan retires with a note.

**The ratchet becomes C by turning.** C is not a second project.

### D6 — No runtime counting in this slice; the successor is pre-ruled

**Ships: static only.** Module + allowlist + scan gate. No sink.

The acceptance criterion is static by nature: *unwritable, not merely detected* is proven by the
scan gate and the shrink-only allowlist. A runtime tally adds no falsifiability to it, and
grafting a sink mechanism into a gate slice is erratum (c)'s named mistake.

**The deferral is free, not merely small: the module's singleness is the future sink's insertion
point.** Once every whole-record read lives behind one named door, adding a sink later is one edit
at one site by construction. No optional sink parameters now, no shadow of the mechanism — the
door itself is the provision.

**Successor pre-ruled: a separate `WholeRecordSink`, not `FallbackSink`.**

**`FallbackSink` is barred, and the reason is recorded so it stays dead when someone rediscovers it
under deadline.** A `Fallback` means *a fast path declined*; `fallback.ts` is explicit that a count
is meaningful only relative to the fast path that declined. A sanctioned whole-record read declines
nothing — there is no fast path it fell back from. Routing it through `FallbackSink` would not be
reuse; it would be a category error with a counter attached. The concrete casualty list starts with
an exact-zero gate this slice rules untouchable. Its failure mode is the worst genus we track —
**quietly wrong in the permissive direction**, across every zero-assertion that does not get
amended, inside the very slice whose job is enforcement. *Its cheapness is borrowed from the gates
it weakens.*

### D7 — Stated edges

- **`packages/projection/src` is excluded, and the exclusion has an owner.** Row 10 / `projectBase`
  belongs to its own milestone; that milestone owns the deferral. A fence must name its edges — a
  named edge with an owner is a deferral, an unnamed one is a hole.
- **D2's residual hole: directory fencing cannot see a *new directory*.** The banner says so, and
  names the first future arrival by name rather than as an abstract duty: **the workspace-shelf
  slice** will create read-side surface code somewhere, and that directory must join the fenced set
  *at birth*. An abstract "add new directories" duty is remembered; a named next-arrival is
  checkable.
- **C's value arrives without C's mechanism.** Once the directories are fenced and the door module
  exists, the import rule *approximates* reachability for free. The truest fence turns out to be
  the destination state of the cheapest one.

## Gates

Both gates are **injection-proofed on arrival**, per standing doctrine — a scan verified by reading
its regex has been wrong twice this month:

- **B-scan, red direction:** paste a known offender back into a fenced file; the gate must go red.
  Verified by running, quoted in the task report.
- **B-scan, green direction (false positives are a failure, not a safe default):** paste a known
  *non*-offender — a `markOps` **construction** site, taken verbatim from the corpus below — and the
  gate must **not** count it. A ratchet with false positives inflates the allowlist, steals credit
  when a write site merely moves, and erodes exactly the trust that makes shrink-only numbers worth
  reporting.

  The false-red corpus is already certified: it is this spec's own 15→13 correction. The two sites
  the looser grep wrongly counted are **writes** —
  `const markOps: MarkChange[] = markSpecs.map(...)` and `markOps.push(...)` in `comments.ts` — and
  they are the green-direction fixture. An error found while writing the spec becomes the test that
  prevents it; that is the cheapest fixture this slice will ever get.
- **Anchor resolution:** delete each `expiresWith` observable in turn (in a scratch copy) and prove
  the gate reds with the reclassify message naming the right row count and file. An expiry
  mechanism that has never been observed firing is a mechanism that has never been tested.
- **C-rule (when it arrives):** plant a fresh helper that wraps a door; the import rule must catch
  it where B could not.

Banner discipline follows `txn-loop.purity.test.ts` and `sel-rebuilders.scan.gate.test.ts`: state
what the gate actually is, what it cannot see, and do not call a trade a win.

## Provenance — a standing law re-established

The Margin's deferral of the attention panel's anchor-snippet read was recorded in
`docs/margin.zettel`'s original standing-law section and has since been revised out of the live
body. It survives in the append-only record —
`docs/margin.zettel/txns/agent/margin-brainstorm.1-9175.json`, text run at agent
`agent/margin-brainstorm` counter 1549:

> "The attention panel's anchor-snippet read stays a named post-v1 consumer waiting on the
> unbounded-door slice. The Margin must not reach past the interface to get it early — the whole
> point of that deferral is that the door slice sets the deadline, not the consumer."

Re-established here as this spec's own claim: **this slice sets that deadline.** Nothing else on
the Reading API remainder does.

Its neighbour went with it and is restated for the same reason (counter 1405): *"Every new
read-side layer consumes the Reading API where a receipted method exists, rather than reaching into
the Store or the mark log itself."*

**Open for Julian:** the margin body's grooming dropped its standing-law section and at least two
load-bearing items went with it. Worth checking whether the trim was deliberate and what else it
took. A standing law that vanishes without landing anywhere is exactly the drift the record exists
to prevent.

## Record corrections owed when this lands

The roadmap says the whole-record reads are *"routed through the FallbackSink by default"*. That was
written before the decline/sanctioned-read distinction was sharp. Roadmap rows govern **intent**;
mechanism details in roadmap prose are recollections, and the audit-table-governs precedent applies.

**Append a correction to `docs/roadmap.zettel` when the slice lands** — separate vocabulary,
`FallbackSink` counts declines only, see this spec — rather than leaving the record contradicting
the code.

## What this slice does NOT do

- Does not migrate row 2 (`walkBlocks` / `effectiveBlockTypes` / `decorationsProvider`).
- Does not migrate `enumerateHostBindings`. It is the **first ratchet turn**, immediately after
  this gate lands; its summary-guided-island-walk brainstorm can run concurrently, since one is
  design and the other is enforcement plumbing.
- Does not touch the shipped exact-zero `runs()` gates.
- Does not add runtime counting.
- Does not build C's static analysis.

## The shape of the slice

Each of this design's four questions resolved the same way: **the smaller mechanism plus an honest
banner** — and each time the destination state turned out to make the deferred thing *cheap* rather
than *forgotten*. B's denylist becomes C by turning. The single door is the future sink's insertion
point. The cheapest fence approximates the truest one for free.

A design pulling consistently in one direction is evidence the slice was cut on a real seam.
