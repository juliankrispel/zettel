# The per-verb mutation table (Task 9)

**What this document is.** The instrument the slice's own spec calls for (§ Gates, gate 2):
*"the consolidation is only real if the builder is the only place that refuses."* A prose claim
cannot prove that; a mutation can. This document enumerates every write path in the system,
re-derived from the current tree (not the plan's `b6ae83f`-era line numbers), names the gate for
every path this slice migrated onto its canonical builder, and records what happened when each
builder's refusal was silenced and the gates were run.

**Headline result: 4/4 migrated rows reddened. Zero private doors found.**

Gate file: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts`.

**This document completes at Task 11 of structured-writes slice two (2026-08-19).** Eleven
previously-blank `its gate` cells in §3 are now filled and a `rule` row this document predated has
been added, the call-site counts in §2 are recorded against the current HEAD, and every
choke-point mutation Tasks 4-8 ran is recorded verbatim in §9. Updated headline as of HEAD
`3ee049bc`: **17/17 rows in `builder-is-the-only-refuser.test.ts` pass**, but only **9 of those
17** land on an unambiguous builder-level refusal (the four Task-9 rows, the three
`validateReplyBlocks` rows Task 4 added, and `image`/`revise/legacy`, which land on the same
`refuseTables` choke — see §9.3's co-red set, and its 2026-08-28 amendment: `image` lost its row
when row 78 made that choke unreachable through its door, so the count is 8 of 16 from 0.39.0) — the other **8** land on a DOOR-side choke. Read §8
before trusting this document's own title.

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

**Recount at Task 11 (2026-08-19, structured-writes slice two), HEAD `3ee049bc` (`refactor(cli):
one retracted-reply receipt template -- byte-identical, char-gated (Pin 2: own commit)`):**

```
grep -rn "writeTxn(dir" tools/zettel-cli/src/*.ts | wc -l
```
→ **19** call sites, not 18 — `append.ts:154` (1), `init.ts:48` (1, shifted from `:52`),
`index.ts` (17: lines 535, 536, 591, 680, 820, 873, 916, 969, 1125, 1164, 1191, 1219, 1229, 1233,
**1643**, 1672, 1714). The extra site over the original 18 is `index.ts:1643`, `cmdRule`'s write —
`rule` is not a new verb this slice added (unlike `revise --batch`, which the 13→15 correction
above already accounts for); `cmdRule` existed in the tree when this document was first written
and was simply missing from the original enumeration, an omission a document titled "every write
path in the system" cannot let stand silently once found. Every other `index.ts` line number above
has shifted from the original 18 (ordinary accretion across Tasks 1-9 of this slice) but the SET of
verbs each site belongs to is unchanged — re-derived by walking the nearest preceding `const cmd*`
boundary for every line, not by assuming the old grouping still held:

- `535,536` → `cmdComment` (was `461,462`)
- `591` → `cmdRevise` / revise-legacy (was `500`)
- `680` → `cmdSurgicalRevise` / revise/flags (was `588`)
- `820` → `cmdBatchRevise` / revise/batch (was `713`)
- `873` → `cmdRemove` (was `765`)
- `916` → `cmdReply` (was `803`)
- `969` → `cmdAnswer` (was `855`)
- `1125` → `cmdResolve` (was `870`)
- `1164,1191` → `cmdReact` (was `906,933`)
- `1219,1229,1233` → `cmdRetract` (was `958,968,972`)
- `1643` → `cmdRule` (new to this recount, not new to the tree)
- `1672,1714` → `cmdMark` set/unset (was `1372,1414`)

Collapsed to distinct write paths, this makes **16 CLI paths**, not 15 — the `rule` row this
document predates is added to the table in §3 below. The 10 browser paths are unchanged and were
not re-verified as part of Task 11 (no browser-side work landed in this slice; the note above that
they are "unchanged since Task 6b" still stands, now unchanged since Task 6b *and* since this
recount).

## 3. The table

`its gate` is filled only for the four paths this slice migrated onto a canonical builder
(`append/markdown`, `append/blocks`, `revise/flags`, `revise/batch`). Every other row's gate cell
is **deliberately blank** — that is slice two's to-do list, not a gap in enumeration. `stamps its
door` is filled for every row: door provenance (Task 6b) covers the whole system already, whether
or not the write path itself has been migrated onto a shared builder yet.

### CLI (16 paths)

`its gate` cells that name a builder-refusal test refer to
`tools/zettel-cli/test/builder-is-the-only-refuser.test.ts`; cells that name a
`S2-G1/G2/G3 <verb>/<scenario> ...` pattern refer to the per-verb `char-<verb>.test.ts` byte-replay
gate (Task 3), one test per scenario named in the golden fixture. "door-side" flags a row whose
refusal is not a builder's own check — see §8 for what that means and why it does not weaken the
row.

| write path | site (current tree) | its gate | stamps its door |
|---|---|---|---|
| `append` (markdown) | `append.ts:154` (via `cmdAppend`) | `append/markdown refuses through the canonical builder, not a private branch` | `append/markdown` |
| `append --blocks` | `append.ts:154` (via `cmdAppend`) | `append/blocks refuses through the canonical builder, not a private branch` | `append/blocks` |
| `image` | `append.ts:154` (via `cmdAppend`, called from `image.ts`) | **NO REACHABLE BUILDER REFUSAL through this door as of 0.39.0** — row 78 sanitized `alt`, the Task-6 row's forged-delimiter fixture became unconstructible, and that row was deleted rather than re-aimed (see §9.3's 2026-08-28 amendment). Boundary held by `image-alt-escaping.test.ts`'s delimiter arm on the deleted row's exact bytes; `char-image.test.ts`: 5× `S2-G1/G2/G3 image/<scenario> replays byte-identical to the merge-base golden` | `image` |
| `init` | `init.ts:48` | `init refuses through the canonical builder, not a private branch` (Task 8, door-side — `recordDirName`, shelf.ts; see §9.5); `char-init.test.ts`: 4× `S2-G1/G2/G3 init/<scenario> replays byte-identical to the merge-base golden` | `init` |
| `comment` (thread + opening reply) | `index.ts:535,536` | `comment refuses through the canonical builder, not a private branch` (Task 4, `validateReplyBlocks`); `char-comment.test.ts`: 5× `S2-G1/G2/G3 comment/<scenario> replays byte-identical to the merge-base golden` | `comment` |
| `revise` (legacy whole-block) | `index.ts:591` | `revise/legacy refuses through the canonical builder, not a private branch` (Task 6, `refuseTables`); `char-revise-legacy.test.ts`: 5× `S2-G1/G2/G3 revise-legacy/<scenario> replays byte-identical to the merge-base golden` | `revise/legacy` |
| `revise` (surgical / `--old`+`--new`) | `index.ts:680` | `revise/flags refuses through the canonical builder, not a private branch` | `revise/flags` |
| `revise --batch` | `index.ts:820` | `revise/batch refuses through the canonical builder, not a private branch` | `revise/batch` |
| `remove` | `index.ts:873` | `remove refuses through the canonical builder, not a private branch` (Task 7, door-side by construction — `commit`'s `blockedDeletes` liveness guard, Class B blessed in place; see §9.4); `char-remove.test.ts`: 5× `S2-G1/G2/G3 remove/<scenario> replays byte-identical to the merge-base golden` | `remove` |
| `reply` | `index.ts:916` | `reply refuses through the canonical builder, not a private branch` (Task 4, `validateReplyBlocks`); `char-reply.test.ts`: 6× `S2-G1/G2/G3 reply/<scenario> replays byte-identical to the merge-base golden` | `reply` |
| `answer` | `index.ts:969` | `answer refuses through the canonical builder, not a private branch` (Task 4, `validateReplyBlocks`); `char-answer.test.ts`: 5× `S2-G1/G2/G3 answer/<scenario> replays byte-identical to the merge-base golden` | `answer` |
| `resolve` | `index.ts:1125` | `resolve refuses through the canonical builder, not a private branch` (Task 5, door-side — `requireHandle`'s wrong-grain branch; see §9.2); `char-resolve.test.ts`: 4× `S2-G1/G2/G3 resolve/<scenario> replays byte-identical to the merge-base golden` | `resolve` |
| `react` (thread + reply branches) | `index.ts:1164,1191` | `react refuses through the canonical builder, not a private branch` (Task 5, door-side — same `requireHandle` wrong-grain branch as `resolve`; see §9.2); `char-react.test.ts`: 6× `S2-G1/G2/G3 react/<scenario> replays byte-identical to the merge-base golden` | `react` |
| `retract` (thread + 2 reply branches) | `index.ts:1219,1229,1233` | `retract refuses through the canonical builder, not a private branch` (Task 5, door-side — `requireHandle`'s no-such-handle branch; repositioned off the unreachable `comments.ts:629`, see §9.2); `char-retract.test.ts`: 5× `S2-G1/G2/G3 retract/<scenario> replays byte-identical to the merge-base golden` | `retract` |
| `rule` | `index.ts:1643` | `rule refuses through the canonical builder, not a private branch` (Task 5, door-side — `requireQuestionParent`'s no-structure refusal; `buildQuestionRuling`'s own builder-level refusals, `comments.ts:280/285/293`, are NOT exercised by this or any scenario, see §9.6); `char-rule.test.ts`: 4× `S2-G1/G2/G3 rule/<scenario> replays byte-identical to the merge-base golden` | `rule` |
| `mark` (set + unset) | `index.ts:1672,1714` | `mark --set refuses through the canonical builder, not a private branch` + `mark --unset refuses through the canonical builder, not a private branch` (Task 7, both door-side by decision — spec §3's closing paragraph; see §9.4); `char-mark.test.ts`: 8× `S2-G1/G2/G3 mark/<scenario> replays byte-identical to the merge-base golden` | `mark` |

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

**Note on 15 → 16 (Task 11, 2026-08-19):** the table above now carries 16 CLI rows, not 15 — the
`rule` row this document predated (§2's recount). `rule` was not a new verb; it was an omission in
the original enumeration, found and fixed rather than left to decay further.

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

---

## 8. Corrected framing (Task 11, 2026-08-19): "the choke point for that door's input shape," not one universal builder

§1 already walked back "one canonical builder" to "three real choke points behind four migrated
rows" for slice one's own set. Slice two's twelve new/completed rows push the correction further:
this document's title and its `its gate` header both still read as if every row measures the same
kind of thing — a shared, named builder function that owns vocabulary/addressing validation for
its input shape. That was true for 9 of the table's 17 gated rows (the four slice-one rows plus
`reply`/`answer`/`comment` through `validateReplyBlocks`, plus `image`/`revise/legacy` through the
same `refuseTables` choke — see §9.3's own co-red set, `{append/markdown, image, revise/legacy}` as
measured in August and `{append/markdown, revise/legacy}` from 0.39.0 onward, per §9.3's
2026-08-28 amendment).
It is not true for the other **8**:

- **`resolve`, `react`, `retract`** refuse through `requireHandle` (`tools/zettel-cli/src/handles.ts`)
  — shared addressing-grain policy that sits at the door, before any builder is reached, per the
  one-handle-grammar spec's grain law
  (`docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md`, "## The refusal/courtesy table
  — decided once") and the slice-two spec's own per-verb table
  (`docs/superpowers/specs/2026-08-19-structured-writes-slice-two-design.md`, "## 3 · The per-verb
  table").
- **`rule`** refuses through `requireQuestionParent` (`index.ts:122-129`), also door-side, per Task
  3's mini-census.
- **`init`** refuses through `recordDirName` (`tools/zettel-cli/src/shelf.ts`) — record-naming
  policy decided before a `Client` is even constructed (Task 8, Class C).
- **`remove`, `mark --set`, `mark --unset`** are Class B rows (spec §2/§3): blessed *in place*, not
  moved. `remove`'s refusal is `commit`'s shared `blockedDeletes` liveness guard, not `deleteRange`
  itself. `mark --set`'s structural-mark denylist and `mark --unset`'s no-live-claim refusal are
  door-side **by decision**, recorded in `client-core.ts`'s blessing comments as "the one named
  policy-at-the-door this table does not move" (Task 7) rather than an oversight this slice failed
  to close.

The slice-two spec's own corrected definition is the one this document now uses: a row's gate
proves **"the choke point for that door's input shape,"** wherever that choke actually lives —
builder, door-shared utility, or door-private policy blessed on purpose — not "the door defers to
one canonical, packages-level builder function." Eight of the sixteen CLI rows now on the table
land on a door-side choke under that definition. That is not a defect this slice failed to fix;
four of those eight (`remove`, `mark --set`, `mark --unset`, `init`) are Class B/C rows the spec
explicitly rules stay at the door, and the other four (`resolve`, `react`, `retract`, `rule`) were
investigated and found to have no reachable builder-level choke through the CLI at all (§9.2, §9.6).
The title and the "canonical builder" language in §1/§4/§5 above are left as originally written — they are
slice one's own, correct for slice one's four rows — but a reader relying on this document for
slice two's rows should read this section first, not infer "builder" from the title.

## 9. Slice two mutation round (2026-08-19)

Every choke-point mutation Tasks 4-8 ran against `builder-is-the-only-refuser.test.ts`'s then-
current row set, in commit order. Each mutation was applied alone, the full gate file was run, the
row's disposition observed, then restored with `git checkout -- <file>` and diffed byte-identical
to the primary checkout before the next mutation — no mutation round below left residue for the
next. Full run tails and liveness proofs live in the cited task reports
(`.superpowers/sdd/2026-08-19-structured-writes-slice-two/task-{4,5,6,7,8}-report.md`); this
section reproduces the predicted/observed red-sets and restore verification verbatim, not a
paraphrase.

### 9.1 Task 4 — `reply`, `answer`, `comment` (`validateReplyBlocks`)

Anchor: `grep -c "if (!REPLY_BLOCK_KIND_SET.has(kind)) {" packages/marginalia/src/comments.ts` → `1`.

Mutation (`comments.ts:410`): `if (!REPLY_BLOCK_KIND_SET.has(kind)) {` →
`if (false && !REPLY_BLOCK_KIND_SET.has(kind)) {`.

Predicted red-set: `{reply, answer, comment}` (the three rows whose `run()` posts a heading beat
through `validateReplyBlocks`; the four slice-one rows use different chokes).

Observed (verbatim tail):
```
# Subtest: reply refuses through the canonical builder, not a private branch
not ok 5
  error: 'Missing expected exception.'
# Subtest: answer refuses through the canonical builder, not a private branch
not ok 6
  error: 'Missing expected exception.'
# Subtest: comment refuses through the canonical builder, not a private branch
not ok 7
  error: 'Missing expected exception.'
1..7
# tests 7
# pass 4
# fail 3
```
Exactly `{reply, answer, comment}` — matches the prediction; all four slice-one rows stayed green.

Restore: `git checkout -- packages/marginalia/src/comments.ts`; diffed byte-identical to the
primary checkout's copy; `git status --porcelain -- packages/marginalia/src/comments.ts` clean.

**Environment finding, recorded because it could have produced a false "still passes" green:**
this worktree's `node_modules` for `tools/zettel-cli`, `tools/collab-proto`, and
`packages/marginalia` were whole-directory symlinks into the primary checkout, not the usual
per-package `@zettel/*` mirror — the first mutation attempts edited this worktree's `comments.ts`
and the CLI kept refusing with the unmutated message because the primary's untouched copy was what
actually ran. Fixed by converting those three `node_modules` into real directories holding
per-package `@zettel/*` links into this worktree, verified with `realpath` before trusting any
result above. Root `node_modules` was left alone (holds no `@zettel` entries).

### 9.2 Task 5 — `resolve`, `react`, `retract`, `rule` (door-side chokes); the `comments.ts:629` empty-set finding

All four rows target a DOOR-side choke, not a builder — including `retract`, whose brief-assigned
target (`replyBlockRange`'s not-found throw, `comments.ts:629`) was investigated and found
**unreachable through the CLI**: `readReplies` never hands a continuation marker's id out as any
`Reply.handle` (comments.ts:1112-1113), so `resolveHandle` returns `null` for it and
`requireHandle`'s own no-such-handle branch (`handles.ts:88-93`) throws first. Confirmed by hand:
`retract <dir> <thread> <continuation-marker-id>` prints `retract: no REPLY ... in this record` and
never reaches `comments.ts:629`. The row was repositioned to the choke `retract` actually hits.

**(a) `handles.ts:88` — `requireHandle`'s no-such-handle branch**

Anchor: `grep -c "if (found === null) {" tools/zettel-cli/src/handles.ts` → `1`.
Mutation: `if (found === null) {` → `if (false && found === null) {`.

Predicted: `{retract}` alone (the only row passing an unresolvable handle).

Observed: `# tests 11 / # pass 10 / # fail 1` — exactly `{retract}`. Matches.

Restore: `git checkout -- tools/zettel-cli/src/handles.ts`; byte-identical diff against the primary.

**(b) `comments.ts:629` — `replyBlockRange`'s not-found throw (the empty-set finding)**

Anchor: two occurrences of the identical throw text (lines 629 and 645); line 629 targeted via
surrounding-comment context, confirmed unique before editing.
Mutation: `if (!opensNewReply(r, openAuthor)) {` → `if (false && !opensNewReply(r, openAuthor)) {`
(guarding only the line-629 throw).

**Predicted red-set: empty (∅)** — written *before* running, as the direct consequence of the
retract disposition above: no row in the table can reach this line through the CLI door at all.

**Observed: `# tests 11 / # pass 11 / # fail 0` — empty, exactly as predicted.** This confirms
`comments.ts:629` (and its after-loop sibling at `:645`) carries **zero table coverage by
construction**, not by an oversight in mutation technique — the door (`requireHandle`) always
intercepts first. Liveness of the mutation itself (since the CLI cannot demonstrate it) was proven
with a direct, door-bypassing call to `buildRetractReply`: pre-mutation this throws
`retract-reply: reply block not found: 64.anVsaWFu`; post-mutation, same call, `NO THROW -- txn
ops: [...]`. **These two throws are defense-in-depth with no CLI-reachable path and no coverage
from this table; genuine coverage would require a builder-level unit test inside
`packages/marginalia` itself (this repo has no vitest harness there), which is out of this
slice's scope.** Restored: `git checkout -- packages/marginalia/src/comments.ts`; byte-identical
diff; the scratch script used for the direct call was never committed.

**(c) `index.ts:123-129` — `requireQuestionParent`'s no-structure throw (`rule`)**

Anchor: `grep -n "is not an option of a question" tools/zettel-cli/src/index.ts` → one match.
Mutation: wrapped the `throw` in `if (false) throw ...` plus a `return undefined as never;` fallthrough.

Predicted: `{rule}` alone (the only row calling `requireQuestionParent`).

Observed: `# tests 11 / # pass 10 / # fail 1` — exactly `{rule}`. Matches.

Restore: `git checkout -- tools/zettel-cli/src/index.ts`; byte-identical diff.

**Fix round 1 — the grain-mismatch choke `resolve`/`react` actually name was never mutation-tested
in the original round.** `requireHandle` has two throw sites: `found === null` (mutated in (a)
above) and the wrong-grain branch behind `if (opts.accept.includes(found.kind)) return found;`
(`handles.ts:94`). Mutation (a) cannot touch a wrong-grain call — `resolve`/`react`'s own row
comments claim the wrong-grain branch as their choke, so that branch needed its own mutation.

Anchor: `grep -c "if (opts.accept.includes(found.kind)) return found;" tools/zettel-cli/src/handles.ts`
→ `1`. Mutation: `if (opts.accept.includes(found.kind)) return found;` → `if (true) return found;`.

Predicted: `{resolve, react}` alone.

Observed (verbatim):
```
ok 1 - append/markdown ... ok 7 - comment
not ok 8 - resolve refuses through the canonical builder, not a private branch
not ok 9 - react refuses through the canonical builder, not a private branch
ok 10 - retract ... ok 11 - rule
# tests 11
# pass 9
# fail 2
```
Exactly `{resolve, react}`. Liveness: pre-mutation `resolve <dir> <block-handle>` refuses;
post-mutation the same call succeeds outright (`resolved ... as julian`) — the addressing check is
bypassed entirely, not merely re-worded.

Restore: `git checkout -- tools/zettel-cli/src/handles.ts`; byte-identical diff against the primary.

### 9.3 Task 6 — `image`, `revise/legacy` (`refuseTables`); the board-row-78 coupling

Both rows target `refuseTables` (`tools/collab-proto/src/client-core.ts:48-57`) — the same choke
slice one's `append/markdown` row already covers, reached through two more doors.

Anchor: `grep -n 'TABLE_DELIMITER.test(line)' tools/collab-proto/src/client-core.ts` → exactly 1
match, `client-core.ts:49`.
Mutation: `if (markdown.split("\n").some((line) => TABLE_DELIMITER.test(line))) {` →
`if (false && markdown.split("\n").some((line) => TABLE_DELIMITER.test(line))) {`.

Predicted red-set: `{append/markdown, image, revise/legacy}`.

Observed: `not ok 1 (append/markdown)`, `ok 2-11`, `not ok 12 (image)`, `not ok 13 (revise/legacy)`
— `pass 10 / fail 3`, matching the prediction exactly, set-for-set. Liveness: pre-mutation `image`
refuses ("markdown tables are not yet supported..."), post-mutation the same invocation succeeds
and actually copies the asset (`appended 1 block ... asset=assets/<hash>.png`, exit 0) — the
refusal is bypassed, not re-worded.

Restore: `git checkout -- tools/collab-proto/src/client-core.ts`; `git status`/`git diff --stat`
afterward showed only the test file modified. Full 13-row set re-run green.

**The image row reaches `refuseTables` via a bypass this codebase already knows is frozen, not via
a fixed, un-gameable wrapper — recorded here as a coupling, per the run's own ledger
(`.superpowers/sdd/2026-08-19-structured-writes-slice-two/progress.md`, Task 6 minor note).**
`cmdImage` builds a fixed `![alt](assets/<hash>.<ext>)` wrapper; only `alt` is free CLI text. The
row's `run()` passes `alt = "caption\n|---|---|\nmore"` — a literal embedded newline, deliverable
because this harness calls `execFileSync` with an argv array (no shell in between) and `text(1)`
passes the argument through unmangled. That is board row 78's frozen alt-newline sanitizer bypass:
when row 78's fix lands (sanitizing or rejecting a newline inside `alt`), this row's fixture stops
reaching `refuseTables` through `alt` at all and needs re-aiming (e.g. constructing the table
delimiter some other way, or moving to a different choke). This is not a defect in the row today —
it correctly proves `image` shares `append/markdown`'s choke, against the codebase as it currently
stands — but it is a known, dated expiry, not a permanent guarantee.

#### AMENDMENT 2026-08-28 — the expiry above FIRED. Predicted red-set is now TWO, not three.

Board row 78 landed in `zettel` **0.39.0** (`cc/cli-findings-sweep`, merged `f5508e3f`). `cmdImage`
now builds its markdown through `imageMarkdown`, which replaces `]`, CR and LF in `alt` with a
space, so an embedded newline can no longer contribute a second line and the forged
`|---|---|` delimiter is **unconstructible through the `image` door**. The paragraph above called
this exactly; it has happened.

**The §9.3 mutation now yields `{append/markdown, revise/legacy}` — two co-reds, MEASURED, not
predicted.** Re-run 2026-08-28 against `packages/collaboration/src/client-core.ts` (the choke moved
there with row 76's graduation; the §9.3 header's `tools/collab-proto/src/…` path is historical).
Anchor `grep -c 'TABLE_DELIMITER.test(line)'` → 1, mutation `if (false && markdown.split…)`,
observed **`not ok 1 (append/markdown)`, `not ok 12 (revise/legacy)`, `pass 14 / fail 2`** — `image`
did not red, because it no longer can. Restored, tree clean.

A sweep that still predicts three and observes two would be reporting a failure that is not one.
The August observation (`pass 10 / fail 3` over 13 rows) stands as what was true on 2026-08-19 and
is not rewritten; only the forward-looking prediction changes.

**The `image` row was DELETED rather than re-aimed** (`b9aad7a3`; advisor ruling 2026-08-28:
deletion accepted, reconstruction not required). The reasoning: that row proved choke-point
*attribution* — that `image`'s refusal came from `refuseTables` and not a private branch — and an
unreachable choke has no attribution left to prove. Re-aiming it would have meant inventing a new
path to a refusal the door can no longer reach. This is the same shape as §9.2's mutation-4 result
(empty red-set, recorded as defense-in-depth rather than erased): recorded, not silently dropped.
Probed after the fix, all through the `image` door: the forged-delimiter alt, an all-brackets alt,
a pipe alt, an h4 alt and a three-deep nested-list alt **all exit 0**. `image` has no reachable
builder refusal as of 0.39.0.

**Where the coverage went, so the boundary is not merely asserted:**

| what | held by |
|---|---|
| `refuseTables` itself | the `append/markdown` and `revise/legacy` rows, unchanged |
| hostile `alt` through the `image` door | `tools/zettel-cli/test/image-alt-escaping.test.ts` — 6 tests |
| **the reachability boundary** | that file's `a newline forging a GFM table delimiter` arm, carrying the deleted row's **exact** bytes, `"caption\n|---|---|\nmore"` |

That last row is the one that matters. Measured 2026-08-28 by removing the sanitizer (restoring
`cmdImage`'s hand-built literal) and re-running: **5 of 6 red, the delimiter arm among them**, the
control (a well-formed alt still yields an island) staying green so the mutation is not merely
breaking everything. Driven by hand under the same mutation, the forged-delimiter alt reaches
`refuseTables` again exactly as it used to — `exit=1`, `zettel append: markdown tables are not yet
supported`, no `assets/` directory created. **If the sanitizer is ever removed, the same bytes that
once proved the choke red again.**

One thing that probe incidentally confirms, for board row 82's assessment: under the mutated build
the refusal reads `zettel append: …` through the `image` door — the wrong-verb hazard row 82 named.
It is latent, not reachable, and only surfaces if the sanitizer goes. That is why row 82 was closed
as assessed-not-fixable rather than fixed.

### 9.4 Task 7 — `remove`, `mark --set`, `mark --unset` (Class B, blessed in place)

Blessing comments were added to `client-core.ts` naming `commit`'s `blockedDeletes` call as
`remove`'s refusing choke, `replaceMarkerMark` as `mark --set`'s (with the structural-mark denylist
explicitly left at the door, spec §3's closing paragraph quoted verbatim in the comment), and
`unsetMarkerMark` as `mark --unset`'s (with its four refusals explicitly left at the door).
`git diff | grep -E "^[+-]" | grep -vE "^\+\+\+|^---|^\+\s*//"` returned nothing — every added line
is a comment, no code line changed.

**(a) `client-core.ts:682` — `blockedDeletes` neutralized** (`const blocked = blockedDeletes(...)`
→ `const blocked: ReturnType<typeof blockedDeletes> = [];`, 1 match confirmed before editing).
Predicted: `{remove}` alone (only `remove`'s row constructs a real splice-delete against a
liveness-blocked position; `mark`'s rows never reach this guard and mark ops are not `splice` ops
regardless). Observed: `pass 15 / fail 1`, exactly `{remove}`. Liveness: pre-mutation `remove`
refuses loud with `... liveness stamp held by zzz, which outranks this seat. ... Nothing was
written.`; post-mutation it exits 0 and claims `removed 1.anVsaWFu as julian` — a **false** claim,
caught by the second, independent defence layer on stderr: `NOT REMOVED: 22 of 22 positions this
remove tried to delete are still live ...`. `read` afterward still shows the original text.
Restored: `git checkout -- tools/collab-proto/src/client-core.ts`; diff empty.

**(b) `index.ts:1653` — structural-mark denylist neutralized** (`if (STRUCTURAL_MARKS.has(name)) {`
→ `if (false && STRUCTURAL_MARKS.has(name)) {`, 1 match confirmed). Predicted: `{mark --set}`
alone. Observed: `pass 15 / fail 1`, exactly `{mark --set}`. Liveness: pre-mutation refuses
(`blockType is a structural mark and is not writable through this verb. ... Nothing was written.`);
post-mutation exits 0, the mark is genuinely written. Restored: `git checkout -- tools/zettel-cli/src/index.ts`; diff empty.

**(c) `index.ts:1692` — no-live-claim refusal neutralized** (`if (named.length === 0) {` →
`if (false && named.length === 0) {`, 1 match confirmed). Predicted: `{mark --unset}` alone, with
the caveat that the failure mode downstream might not be a clean throw. Observed: `pass 15 / fail
1`, exactly `{mark --unset}` — but the failure is a **message mismatch, not a missing exception**:
with the guard gone, execution falls through to `chosen = named[0]` (`undefined`), and
`chosen!.mark` throws `Cannot read properties of undefined (reading 'mark')` — the row still reds
(this does not match `DEFAULT_MATCH`, so `assert.throws` fails on the mismatch), but for "wrong
words," not "no refusal at all." Restored: `git checkout -- tools/zettel-cli/src/index.ts`; diff empty.

Zero-behaviour proof after all three mutations reverted (blessing-only state): `builder-is-the-
only-refuser.test.ts` 16/16 pass; full `char-*.test.ts` 62/62 pass (byte-identical replay survives
the comment-only blessing); adjacent liveness/mark suites 18/18 pass.

### 9.5 Task 8 — `init` (`Client.birth` / `recordDirName`)

The birth op itself (`spliceAt(doc, 0, 0, [marker(id, "paragraph")])`) refuses nothing; `init`'s
only refusals live in `recordDirName` (`shelf.ts`), decided before a `Client` is even constructed —
the same door-side disposition class as Task 5/6's rows. Row targets the wrong-suffix (case-variant)
branch, `shelf.ts:98-106`.

Anchor: `grep -c` on `if (!base.endsWith(RECORD_SUFFIX) && base.toLowerCase().endsWith(RECORD_SUFFIX)) {`
→ `1`. Mutation: guarded with `if (false && ...)`.

Predicted: `{init}` alone (the only row that reaches `recordDirName`'s naming refusal at all; every
other row seeds its fixture through `init()`'s success path).

Observed (verbatim tail):
```
ok 16 - mark --unset refuses through the canonical builder, not a private branch
not ok 17 - init refuses through the canonical builder, not a private branch
# tests 17
# pass 16
# fail 1
```
Exactly `{init}`. Liveness: pre-mutation `init <dir>/Foo.ZETTEL` refuses (`a record directory ends
in '.zettel' exactly, and "Foo.ZETTEL" does not ...`, exit 1, nothing created); post-mutation the
same call falls through to the generic correction path and creates `Foo.ZETTEL.zettel` — the exact
filesystem-collision ambiguity (case-insensitive clash with `foo.zettel`) the guard exists to
prevent, exit 0.

Restore: `git checkout -- tools/zettel-cli/src/shelf.ts`; `git diff --stat` empty; `git status
--short` showed only the three intended files modified. Re-ran clean afterward: `char-init` 4/4,
full char suite 62/62, `builder-is-the-only-refuser` 17/17.

### 9.6 `rule`'s builder-level refusals: exercised only partially

Per Task 3's mini-census and Task 5's row (§9.2c): `rule`'s table row proves the DOOR-side
`requireQuestionParent` choke. `buildQuestionRuling`'s own three builder-level refusals
(`comments.ts:280/285/293` — "not in the same document slot" / "was removed from this record" /
"was never seen in this record") are reached only through a cross-slot (table-cell) path or genuine
cross-replica staleness between the door's read and the builder's own re-resolution — neither is
constructible by this harness's sequential `CliStep` model. No scenario in `char-rule.test.ts` and
no mutation in this round exercises those three lines. This is the gated choke's partial coverage,
named plainly rather than implied complete by the row's presence in the table.

### 9.7 Restore verification (overall)

Every mutation in this section was applied to exactly one file, proven live against the real CLI
(or, for `comments.ts:629`, against a direct builder call — the one case where the CLI itself
cannot reach the mutated line), then restored with `git checkout --` and diffed byte-identical to
the primary checkout before the next mutation began. After the full round, `git status --porcelain`
against every touched path (`packages/marginalia/src/comments.ts`, `tools/zettel-cli/src/handles.ts`,
`tools/zettel-cli/src/index.ts`, `tools/collab-proto/src/client-core.ts`, `tools/zettel-cli/src/shelf.ts`)
showed clean in every task's own report, and the final green counts confirm no mutation's residue
survived into the committed state: `builder-is-the-only-refuser.test.ts` **17/17 pass**, full
`char-*.test.ts` **62/62 pass**, both reconfirmed at HEAD `3ee049bc` as part of writing this
section.
