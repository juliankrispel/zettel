# The per-verb mutation table (Task 9)

**What this document is.** The instrument the slice's own spec calls for (§ Gates, gate 2):
*"the consolidation is only real if the builder is the only place that refuses."* A prose claim
cannot prove that; a mutation can. This document enumerates every write path in the system,
re-derived from the current tree (not the plan's `b6ae83f`-era line numbers), names the gate for
every path this slice migrated onto its canonical builder, and records what happened when each
builder's refusal was silenced and the gates were run.

**Headline result: 4/4 migrated rows reddened. Zero private doors found.**

Gate file: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts`.

---

## 1. What "canonical builder" means here — and a correction to the plan's premise

The plan's finding text and the spec's architecture section both speak of *one* canonical
builder, in the singular, citing the reply door's `parseMarkdownToParas` / `buildReplyRich` split
as the shape to copy. Walking the actual code for the four paths this slice migrated shows that
is not quite the shape that shipped, and the difference matters enough to record rather than
paper over:

- **`append/markdown`** refuses through two functions in `tools/collab-proto/src/client-core.ts`:
  `refuseTables` (pre-parse, because the markdown parser has no table construct and would
  flatten one into prose before anything downstream could refuse it) and `validateForAppend`
  (post-parse, block-kind/mark/heading-level/list-nesting vocabulary).
- **`append/blocks`** refuses through `validateBlocks` in `tools/zettel-cli/src/block-input.ts` —
  a *different* function, on a *different* input shape (flat `InputBlockSpec[]`, not a parsed
  `MdBlock[]` tree), living in a different package (`zettel-cli`, not `collab-proto`). It shares
  the *tables* with the markdown door (`APPEND_ALLOWED_MARKS` imported from `client-core.ts`,
  `CONTAINMENT`/`canContain` imported from `@zettel/projection`) but is a genuinely separate
  refusing function, called by the CLI (`append.ts:134`) **before** `Client.appendBlocks` is ever
  reached — `buildBlocksOps` itself does not validate; its own comment says vocabulary and
  containment "are `validateBlocks`'s job... and are assumed already checked by the time this
  runs."
- **`revise/flags`** and **`revise/batch`** share one function outright:
  `quotedTarget`/`tokenTarget` in `tools/zettel-cli/src/structured-writes.ts`. Both
  `cmdSurgicalRevise` and `cmdBatchRevise` (`index.ts`) call the identical exported function —
  this is the one case among the four where "the canonical builder" is literally one function
  reached by two doors, not two functions sharing tables.

So there are **three** real refusal choke points behind four migrated rows, not one universal
function. That is not itself a defect — `append/markdown` and `append/blocks` parse genuinely
different input shapes and cannot share a parser-level check by construction — but it means "plant
one mutation in the canonical builder" had to become "plant the corresponding mutation in each
migrated row's own canonical builder, and confirm none of the four leans on anything else." The
distinction the task actually polices is not "is there exactly one function" but "does any row's
refusal come from a branch that function does **not** own" — a private door. None did (§4).

## 2. Enumeration method

Every `writeTxn` call site was re-grepped from the current tree, HEAD `3df810b` (`cli: revise
--batch drops only on transaction-log evidence, never text search`) at the time this document was
written. Browser call sites were re-grepped from
`tools/newsprint/web/writes.ts` and `commit-scheduler.ts`. Counts below are call **sites**, which
collapse doors that share one call site parameterized by an argument (`append`/`image` share
`append.ts:154`; `comment`'s thread+opening-reply share one function; `react`/`retract`/`mark`
each write from more than one branch of the same verb).

```
grep -rn "writeTxn(dir" tools/zettel-cli/src/*.ts
```
→ 18 call sites: `append.ts:154` (1), `init.ts:52` (1), `index.ts` (16: lines 461, 462, 500, 588,
713, 765, 803, 855, 870, 906, 933, 958, 968, 972, 1372, 1414).

Collapsed to distinct write **paths** (door values), this is **15 CLI paths**, not the spec's
stale 13 (the spec predates `revise --batch`, which this slice added) and not its own literal
15-row table miscounted as "13" in its prose — another instance of the exact decay this task
exists to correct for. **10 browser paths**, matching the plan's own correction of the spec
(`tools/newsprint/web/writes.ts`'s 8 `createWriter` verbs + `commit-scheduler.ts`'s 2 stamps) —
re-confirmed against the current tree, unchanged since Task 6b.

**Out of scope, noted rather than silently dropped:** `tools/collab-proto/web/main.ts` and
`tools/homepage/web/main.ts` are two more live write surfaces over the same `Client` (Task 6b's
report flagged both). Neither is "the browser" in the spec/plan's sense — that phrase names
newsprint specifically, the largest single write source — so this table follows the plan's own
scope and does not enumerate them as rows. They stamp doors (Task 6b) but are not part of this
slice's migration surface and are not claimed as covered by anything below.

## 3. The table

`its gate` is filled only for the four paths this slice migrated onto a canonical builder
(`append/markdown`, `append/blocks`, `revise/flags`, `revise/batch`). Every other row's gate cell
is **deliberately blank** — that is slice two's to-do list, not a gap in enumeration. `stamps its
door` is filled for every row: door provenance (Task 6b) covers the whole system already, whether
or not the write path itself has been migrated onto a shared builder yet.

### CLI (15 paths)

| write path | site (current tree) | its gate | stamps its door |
|---|---|---|---|
| `append` (markdown) | `append.ts:154` (via `cmdAppend`) | `append/markdown refuses through the canonical builder, not a private branch` | `append/markdown` |
| `append --blocks` | `append.ts:154` (via `cmdAppend`) | `append/blocks refuses through the canonical builder, not a private branch` | `append/blocks` |
| `image` | `append.ts:154` (via `cmdAppend`, called from `image.ts:24`) | | `image` |
| `init` | `init.ts:52` | | `init` |
| `comment` (thread + opening reply) | `index.ts:461,462` | | `comment` |
| `revise` (legacy whole-block) | `index.ts:500` | | `revise/legacy` |
| `revise` (surgical / `--old`+`--new`) | `index.ts:588` | `revise/flags refuses through the canonical builder, not a private branch` | `revise/flags` |
| `revise --batch` | `index.ts:713` | `revise/batch refuses through the canonical builder, not a private branch` | `revise/batch` |
| `remove` | `index.ts:765` | | `remove` |
| `reply` | `index.ts:803` | | `reply` |
| `answer` | `index.ts:855` | | `answer` |
| `resolve` | `index.ts:870` | | `resolve` |
| `react` (thread + reply branches) | `index.ts:906,933` | | `react` |
| `retract` (thread + 2 reply branches) | `index.ts:958,968,972` | | `retract` |
| `mark` (set + unset) | `index.ts:1372,1414` | | `mark` |

### Browser — `tools/newsprint` (10 paths)

| write path | site (current tree) | its gate | stamps its door |
|---|---|---|---|
| editor comment | `writes.ts:180` | | `editor/comment` |
| editor reply (blocks) | `writes.ts:186` | | `editor/replyBlocks` |
| editor resolve | `writes.ts:191` | | `editor/resolve` |
| editor reopen | `writes.ts:196` | | `editor/reopen` |
| editor react | `writes.ts:201` | | `editor/react` |
| editor retract reply | `writes.ts:205` | | `editor/retractReply` |
| editor edit-reply (blocks) | `writes.ts:210` | | `editor/editReplyBlocks` |
| editor image insert | `writes.ts:216` | | `editor/image` |
| editor commit (coalesced typing) | `commit-scheduler.ts:108` | | `editor/commit` |
| editor dispatch (immediate gesture / undo / redo) | `commit-scheduler.ts:118` | | `editor/dispatch` |

**Note on `--13 CLI + 10 browser--` vs. what this table shows:** the brief's own headline count
("13 CLI paths + 10 browser paths") is itself `b6ae83f`/pre-`revise --batch` vintage — this table
re-derives 15 CLI rows, one more than the spec's original 14 (13 pre-existing + the spec's own
miscount) plus the one new `revise --batch` row this slice added. Recording the discrepancy here
rather than quietly matching the brief's number is the point of re-deriving rather than trusting
inherited counts.

## 4. The mutation

One combined mutation, applied to all three refusal choke points identified in §1 at once (each
is the specific `throw`/check that the row's liveness gate exercises), then the gate file was run
once against all four migrated rows together:

1. **`tools/collab-proto/src/client-core.ts`**, `refuseTables`: guarded the table-delimiter check
   with `false &&`, so a GFM table is silently flattened into prose instead of refused.
   (`append/markdown`'s row.)
2. **`tools/zettel-cli/src/block-input.ts`**, `validateBlocks`: guarded **both** the
   `WRITABLE_KINDS` membership check and the `canContain(parentType, block.kind)` check with
   `false &&`. Both had to be neutralized together — mutating only the kind-membership check left
   the containment check as an independent second net inside the *same* function (an unknown kind
   is also never a legal child of anything, so `canContain` alone would have kept catching it,
   producing a false "still red" that would have hidden whether anything *outside* `validateBlocks`
   also guards this). That double coverage is a property of the canonical builder's own
   thoroughness, not evidence of a private door — see §5. (`append/blocks`'s row.)
3. **`tools/zettel-cli/src/structured-writes.ts`**, `quotedTarget`: replaced the entire function
   body with an early return that trusts `oldText` unconditionally (`from: block.from, to:
   block.from + oldText.length`, no occurrence search, no multiplicity check, no placeholder
   check, no belt-and-suspenders offset-verification check) rather than mutating only the "does
   not occur" throw — `quotedTarget` also carries its own defense-in-depth belt check
   (`live !== oldText` → throw), so a narrower mutation would have hit the same double-coverage
   issue as `validateBlocks` above. (Both `revise/flags`'s and `revise/batch`'s rows — they call
   this exact function, not two copies of it.)

All three mutations were reverted to their exact pre-mutation source (`git diff --stat` on the
three files is empty after reverting) before this document was written.

### Result

```
node --import tsx --test tools/zettel-cli/test/builder-is-the-only-refuser.test.ts
```

**Before the mutation:** `# tests 4 / # pass 4 / # fail 0`.

**Under the mutation:** `# tests 4 / # pass 0 / # fail 4` — every one of the four migrated rows
failed with `AssertionError: Missing expected exception` (the CLI call that used to refuse now
exits 0 and writes a transaction). This is the correct failure shape: it is not a crash from an
unrelated cause, it is precisely "the command that used to refuse now silently succeeds," which
is what "the builder is the only place that refuses" predicts when the builder's refusal is
removed and nothing else in the call path independently refuses the same input.

**After reverting:** `# tests 4 / # pass 4 / # fail 0`, confirmed a second time.

## 5. Private doors found: **none**

All four migrated rows reddened under the mutation with no residual refusal from anywhere else in
the call path — `cmdAppend` (`append.ts`), `cmdSurgicalRevise`/`cmdBatchRevise` (`index.ts`), and
`Client.appendBlocks`/`Client.edit` (`client-core.ts`) hold no private vocabulary or addressing
check of their own for these four paths. The one thing that looked at first like it might be a
private door — `validateBlocks`'s second, independent `canContain` check surviving the first
mutation attempt — turned out on inspection to be defense-in-depth **inside the same canonical
function**, not a duplicate check living outside it; §4.2 records why that distinction was worth
chasing down rather than assuming.

## 6. What was fixed in this task

Nothing in production code. This task is instrumentation: it adds the gate file
(`tools/zettel-cli/test/builder-is-the-only-refuser.test.ts`) and this table. No private door
survived the mutation round, so there was nothing to fix.

## 7. Concerns for slice two

- The eleven unmigrated CLI rows and all ten browser rows have **no gate at all** yet — their
  blank `its gate` cells are the to-do list, not evidence of anything. In particular `image`
  reaches the record *through* `cmdAppend` (`append.ts:154`), so any future gate for it must pass
  `door: "image"` explicitly the same way `image.ts:24` already does, or it will silently measure
  as `append/markdown`.
- `revise` (legacy whole-block) already routes through `refuseTables`/`validateForAppend` — the
  *same* functions `append/markdown` was just proven to depend on — but it is not in this slice's
  migrated set and was deliberately not gated here. Its refusal is very likely to redden under the
  identical mutation used above (mutation 1), but that was not verified as part of this task and
  should not be assumed; it is slice two's row to prove, not this task's to claim.
- `tools/collab-proto/web/main.ts` and `tools/homepage/web/main.ts` are real write surfaces this
  table does not enumerate (§2). If slice two's scope grows to "every write path in the repo"
  rather than "every write path the spec's table named," those two surfaces will need their own
  rows.
