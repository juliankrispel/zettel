# Structured Writes v2 — the door that is not markdown

- **Status:** Approved by the owner in the brainstorming sitting of 2026-08-15, section by section.
- **Board row:** [59](../../task-board.md), claimed `cc/structured-writes-v2`.
- **Branch:** `structured-writes-v2`.
- **Scope:** **Slice one of two.** The two new doors (`--blocks`, `--batch`), the canonical builder
  they require, `append` and `revise` migrated onto it, and the `door` stamp on **every** write
  path. No new storage, no new merge engine, no change to how a transaction is named, ordered, or
  delivered. **Slice two** migrates the remaining eleven write paths onto the builder — see
  § The consolidation, and why it is split.

## Question this slice answers

Can an agent say *this block belongs inside that one* — naming a block that already exists in the
record — and can it make several corrections as one attributed act, without either capability
turning the everyday edit into JSON?

## What is already shipped, and is therefore not this slice

Row 59 names four follow-ups. One of them is substantially done and re-implementing it would be
waste:

**Pre-minted span lists ship.** `revise`'s duplicate-match refusal already mints one `span=` token
per occurrence, with surrounding context, and prints the retry command
(`tools/zettel-cli/src/structured-writes.ts:155`); `help.ts`'s `revise` prose documents it. What
remains unshipped is a *general* span-addressing surface — a token per projection run, obtainable
without first provoking a refusal. That is not in this slice and is not scheduled by it.

**Mark editing shipped** (CHANGELOG 219–225, `tools/zettel-cli/src/block-marks.ts`), as row 59
already records.

This slice is therefore **structured JSON append (nested)** and **batches**, which are exactly the
two cases the record's settled scoping law admits.

## The law this slice must not break

From row 59, carried forward verbatim because the design is downstream of it:

> JSON is cheap to read and expensive to write. The machine emits it freely; an agent is asked to
> write it **only where the data is irreducibly structured — nested appends, because a tree is a
> tree, and batches, because a list is a list.** The everyday edit stays flags and text.

And the standing prohibition, unchanged: **no apply-to-all flag, ever.** Two edits means two
entries in one batch, never a wildcard.

### Why the CLI does not collapse into one verb

The owner raised, and ruled against, a radical simplification: one write verb taking many ops,
every other write verb retired. Recorded here with the reasoning, so it is not re-proposed as a
fresh idea:

1. **It reverses the law above.** One-verb-many-ops makes every edit JSON, which is the position
   the law rejects.
2. **The verbs are the protocol's front page, and it is load-bearing for guests.** `zettel --help`
   plus one paste-able **Example** per verb is how a summoned agent learns the protocol, and
   `test/help-examples.test.ts` executes all of them against a real record, so the paste-ability is
   true rather than claimed. One verb means one Example and a schema.
3. **It reverses a refusal made in this same design.** `--blocks` refuses JSON on argv; a
   single-verb CLI makes every trivial write a heredoc.

**What is adopted instead is the whole of the useful half:** one op vocabulary underneath, verbs as
thin op constructors. See § The consolidation.

## Public surface

```text
zettel append [--before H | --after H] [--blocks (- | PATH)] [-m MSG] <dir> [markdown]
zettel revise --reading TOKEN --batch (- | PATH) [-m MSG] <dir>
```

Four rules, all refusals, all written before any id is allocated:

- `--blocks` and the markdown positional are **mutually exclusive**; both given refuses and names
  which to drop. Bare `append <dir> <markdown>` is untouched.
- `--blocks` takes `-` (stdin) or a file path. A value beginning `[` or `{` refuses and names both
  spellings, rather than being taken as a filename and failing later as not-found.
- Placement flags **compose** with `--blocks`. `--before`/`--after` set the offset in position
  space; per-block `parent` sets containment; a block with no `parent` inherits the placement
  parent, exactly as today. The two are independent axes because the projector already treats them
  as independent: *a block whose corrected parent is present is that parent's child, else a root;
  doc order from iterating* (`packages/projection/src/projector.ts:669`).
- `revise --batch` carries **one** `--reading` for the whole act. Entries have no `op` field and no
  per-entry reading: one act, one snapshot, one transaction.

### One reader for `- | PATH`, not two

The mechanics of `--blocks` and `--batch` — the stdin dash, path resolution, and the refusal when a
value looks like JSON — are **one shared function** that both flags call, with one refusal text
naming both spellings. The two flags are rightly named differently, because they carry different
data (a tree of content; a list of edits) and distinct questions deserve distinct instruments. But
two flags each hand-rolling "does this look like JSON on argv" would rebuild, at the flag layer,
precisely the duplication this slice exists to end.

## The block format

A block's `kind` is a **record marker type** — the same spelling `read --handles` already prints as
`blockType`. Read and write share a vocabulary without either side inventing one.

```json
[
  {"id": "pt1", "kind": "list-item", "text": "the first point", "spans": []},
  {"kind": "paragraph", "text": "elaboration", "parent": "pt1"},
  {"kind": "paragraph", "text": "a note", "parent": "1204.anVsaWFu"}
]
```

| field | meaning |
|---|---|
| `kind` | record marker type; defaults to `paragraph` |
| `text` | required; may be empty |
| `spans` | `{type, from, to, value?}`, marks drawn from `APPEND_ALLOWED_MARKS` |
| `id` | local label, this write only, **never stored** |
| `parent` | a label defined **earlier** in this array, or a live `BLOCK-HANDLE`, or absent |
| `checked` | `list-item` only |
| `lang` | `code` only |

Two consequences of using the record's own vocabulary, both of which remove a field rather than add
one:

- **Heading level lives in the type** — `heading`, `heading-2`, `heading-3` — so there is no `level`
  field (`markerTypeFor`, `tools/collab-proto/src/client-core.ts:297`).
- **Ordered-ness lives in the parent** — `list` versus `ordered-list` — so there is no
  `ordered-list-item`; the item type is `list-item` under either
  (`CONTAINMENT`, `packages/projection/src/corrections.ts:31`).

### Nothing here is a hand-kept list

The legal `kind` set and every containment check **read** `CONTAINMENT` / `canContain`; the legal
mark set **reads** `APPEND_ALLOWED_MARKS`. A vocabulary table copied into the validator is the drift
this slice would otherwise install, and it would be invisible until the day the two spellings
disagreed.

### Refusals

Each names the block **by label if it has one, else by 1-based index**, and each is a whole-write
refusal — validation completes before the first id is allocated, exactly as `validateReplyBlocks`
already does (`packages/marginalia/src/comments.ts:170`). In an append-only record a half-written
refusal is not a failed write, it is a permanent one.

- unknown `kind`, naming the legal set
- containment violation, in `canContain`'s own terms (`list cannot contain heading-2`)
- `parent` label not defined above this block, naming the label
- `parent` handle not live in the record
- a label shaped like a handle; a duplicate label
- span out of range, unknown mark type, link without a destination
- `checked` on a non-`list-item`; `lang` on a non-`code`

### The founding defect this closes

*"A demo plan rendering as six one-item lists each restarting at 1, because markdown cannot say
this paragraph belongs inside that list item."* Each markdown append minted its own `ordered-list`
container, because markdown-the-text has no way to refer to a list that already exists. The
structured door parents new `list-item`s to the existing `ordered-list` handle and the numbering
continues. This is the first spelling in the system that can say *continue that list*.

## Batches

```text
zettel revise --reading TOKEN --batch (- | PATH) [-m MSG] <dir>
```

```json
[ {"block": "1204.anVsaWFu", "old": "teh", "new": "the"},
  {"at": "span:…", "new": "the", "expect": "teh"} ]
```

An entry mirrors `revise`'s flags one-to-one, so there is nothing new to learn. Exactly one
addressing form per entry (`block` + `old`, or `at`); `new` required; `expect` optional.

**Atomicity.** All entries resolve against the one frozen reading, all ops build, and only then does
one transaction mint. Any entry that refuses refuses the whole act. Refusals inherit v1's text
verbatim per entry — including the span-token list on a duplicate match and the naming of the seat
that touched a span — prefixed with the entry's position.

### Merge stays the default, and the slice's own law decides it

A door does syntax conversion and never sets policy. **A batch is a door.** If arriving through
`--batch` flipped the staleness posture, the door would have changed the policy — violating the law
of this slice inside the slice that establishes it. The same edit behaves identically whether it
travels alone or with four siblings.

So the refusal *conditions* are unchanged from v1: a fully-deleted span always refuses; a touched
but live span refuses only under `--require-fresh`, which applies to the whole act and remains the
dial for the caller whose batch is an interdependent plan computed against one snapshot. What the
batch adds is only that **one refusal stops everything**.

The counter-case — entry 3 rewrites a sentence entry 5 continues, and the ground moves between them
— is equally true of five sequential `revise` calls, and the answer is the same flag in both shapes.

### Already-applied entries are dropped, and the receipt names them

Atomicity protects the **postconditions**: after the act, every entry's intended end-state holds. An
already-applied entry's end-state already holds, so dropping it is not partial application of the
plan — it is recognising the plan is partially complete. Refusing a batch because reality already
agrees with two-fifths of it would be refusing convergence, which this system must never do.

The receipt therefore names dropped entries **by position or label, never by count**. `3 written · 2
already applied` is a blind receipt: true, and silent about which. `3 written · entries 2 and 4
already applied` tells the caller — almost always an agent resuming a plan after an interruption —
exactly which of its intentions an earlier act already satisfied. All-dropped inherits v1 verbatim:
`already applied`, nothing written, no empty transaction minted.

**Boundary note, so the first person to notice does not file it as a bug:** already-applied is
detected by content, so an entry whose target text *someone else* independently wrote is
indistinguishable from one you applied earlier. That is correct. Idempotence here is about the
document's state, not about who achieved it.

## The consolidation

**Corrected 2026-08-16, by Task 9's mutation run.** This section said "one canonical builder".
There are **three** choke points, not one: `refuseTables` + `validateForAppend` (markdown),
`validateBlocks` (blocks), and `quotedTarget` / `tokenTarget` (shared literally by both revise
doors). That is not a defect — the markdown and blocks doors parse genuinely different input
shapes, so one parser could not serve both honestly. **The property this section actually cares
about survived its own instrument: 0 private doors, with all 4 migrated gates reddening under a
planted mutation.** What was wrong was the count, not the claim underneath it. Read "the builder"
below as "the choke point for that door's input shape".

Every write verb becomes a thin op constructor over a canonical builder. That builder owns **all**
vocabulary policy, containment checks, and refusal text; doors do syntax conversion and never
refuse. This is the shape the reply door already proved: `parseMarkdownToParas` "deliberately does
NOT validate or refuse" so that "both doors share vocabulary policy and whole-write refusal"
(`tools/collab-proto/src/client-core.ts:333`).

**The consolidation is only real if the builder is the only place that refuses.** A verb that keeps
one private validation branch is the old shape wearing the new name. See § Gates, gate 2, for the
instrument that decides this — and note that a prose rule does not prevent the thing it names, which
is why the instrument is a mutation and not a review.

### Why it is split across two slices

The two halves are asymmetric in a way that matters more than their size. The **new surface** is
visible change: new behaviour, new receipts, new Examples, failures loud and attributable. The
**consolidation** is thirteen write paths refactored for *zero* visible change — the hardest kind of
change to verify and the easiest to break silently. Bundled, a regression in `retract`'s refusal
text blocks the merge of a feature that never touched `retract`.

**Slice one** (this spec) ships the two new doors, the canonical builder they require, `append` and
`revise` migrated onto it — they are being rebuilt anyway — and the `door` stamp on **all** paths.
Provenance is additive and per-site, needs nothing from the consolidation, and landing it now means
the era boundary starts at slice one rather than slice two.

**Slice two** migrates the remaining eleven paths onto the builder, on its own branch, purely
characterized. Its whole acceptance is: *nothing visible changed, and every row's gate now reds on
the builder mutation.*

The one thing the split must not lose: **the builder ships in slice one with the mutation gate
proven for the paths already on it**, so slice two joins an instrumented thing rather than building
the instrument.

## Door provenance

Transactions gain **`meta.door`** beside `meta.origin`. `origin` keeps its meaning — *which
builder* — and `door` carries *which surface*: `append/markdown`, `append/blocks`, `revise/flags`,
`revise/batch`, one per remaining write verb, and **`editor`** (finer: `editor/commit`,
`editor/dispatch`) stamped by the browser at its commit seam.

An additive field rather than a suffix on `origin`, for three reasons:

- **The era boundary becomes structural.** No `door` field means *pre-instrument*, full stop. A bare
  `origin: "append"` would be genuinely ambiguous between pre-instrument and markdown-door — a
  cohort error the measurement would carry from birth.
- **Nothing existing changes value**, so `commit-scheduler.ts:104`'s `meta.origin !== "edit"` and
  the view-dom pins on `"edit"` / `"undo"` / `"dispatch"` are untouched by construction rather than
  by audit.
- **One fact per field.**

### Granularity: the record stores the finest fact the mechanism knows

`editor/commit` and `editor/dispatch` are two stamps, not one, even though no question has yet been
asked that distinguishes them. **The stamps are permanent and the count is a reading:** a too-fine
stamp aggregates at read time forever — `stat` buckets both as `editor` in one line — while a
too-coarse stamp can never be split retroactively, because the information was never recorded.
Grouping lives in the reading; the record stores the finest fact the mechanism actually knows.

The qualifier that keeps this from becoming invention: **fine grain only where the mechanism itself
distinguishes.** Commit-scheduler batches and dispatched gestures are genuinely two code paths, so
the stamp is derived from which path ran. A distinction the seam does not have must not be
manufactured to make the field look richer.

**The editor stamps too, in this slice.** Newsprint's writes come through the editor's builders and
are the largest single write source in the system. Without an editor stamp, "no door" would mean
*pre-instrument or browser write* forever — rebuilding the exact ambiguity the field exists to
prevent, for the biggest cohort — and the denominator question (*is batch what people reach for?*)
would be unanswerable with the most-used door missing from the count.

### Counting

The counter lives in **`zettel stat`**, which already prints growth statistics as one line of JSON
(`tools/zettel-cli/src/index.ts:915`): a `doors` object beside `txnFiles`. A grep over txn files
works regardless, because the data is in the files; putting it in `stat` is what makes it an
instrument someone runs rather than an incantation someone must remember.

**Derived origins are excluded from the count.** `invert` and `compose` both wrap rather than
replace — `origin: \`invert(${t.meta.origin})\`` and `` `compose(${a},${b})` ``
(`packages/model/src/transaction.ts:173,180`) — while copying `...t.meta`, so a derived transaction
carries the door of the act it derives from, and a composed one can carry two acts' worth in one
field. The rule is stated here rather than discovered later: a transaction whose `origin` begins
`invert(` or `compose(` is not counted as a door write.

### Version skew is the normal case, and `meta` tolerates it

The collaboration with Nik runs over git with no protocol between machines, so an older binary
reading a newer record is ordinary traffic, not an edge case. If any reader validated `meta`'s
shape strictly, a `door`-stamped record would quarantine on the older binary and read as a broken
merge on the first day of collaboration on a current build.

**Verified tolerant, by construction.** `txnFromJson` validates `meta` with exactly one check —
`o["meta"] === null || typeof o["meta"] !== "object"` (`tools/collab-proto/src/txn-io.ts:117`) —
then casts and passes the object through whole; `canonicalJson` serializes `meta: env.meta`
wholesale (`:108`). No key whitelist, no shape check. Gate 8 pins it.

## Gates

Each gate is named in the plan by test name, never by line number: a wrong name is detectable and a
wrong line is not.

1. **Convergence, differential.** For every input both doors can express: apply each to a copy and
   compare **readings after apply** — materialized text, block types, parent structure, marks — plus
   the op lists normalized by id substitution. **Never bytes:** two invocations mint different
   counters by construction, so the transactions always differ in bytes, and a gate written on
   byte-identity fails on day one for the correct reason and gets weakened by hand into whatever
   comparison happens to pass. *Mutation:* make the blocks door emit a different parent for one
   block.

2. **The per-verb table.** One row per write path, each naming its own gate and whether it **stamps
   its door**:

   The enumeration is the spec's to own; the gate **names** are the plan's, because they do not
   exist yet. Derived by walking every `writeTxn` call site — 17 of them across 13 paths — so the
   list is measured rather than remembered:

   | write path | site | its gate | stamps its door |
   |---|---|---|---|
   | `append` (markdown) | `append.ts:86` | | `append/markdown` |
   | `append --blocks` | *new* | | `append/blocks` |
   | `image` | via `cmdAppend` (`image.ts:24`) | | `image` |
   | `init` | `init.ts:52` | | `init` |
   | `comment` | `index.ts:453,454` | | `comment` |
   | `revise` (legacy whole-block) | `index.ts:491` | | `revise/legacy` |
   | `revise` (surgical) | `index.ts:579` | | `revise/flags` |
   | `revise --batch` | *new* | | `revise/batch` |
   | `remove` | `index.ts:632` | | `remove` |
   | `reply` | `index.ts:670` | | `reply` |
   | `answer` | `index.ts:722` | | `answer` |
   | `resolve` | `index.ts:737` | | `resolve` |
   | `react` | `index.ts:773,800` | | `react` |
   | `retract` | `index.ts:825,835,839` | | `retract` |
   | `mark` | `index.ts:1215,1257` | | `mark` |
   | editor (browser) | commit seam | | `editor/commit`, `editor/dispatch` |

   Sites are given as of `b6ae83f` and are a starting map, not an address: line numbers decay
   silently, so the plan re-derives them and names each gate by test name.

   **One trap the table makes visible:** `image` reaches the record *through* `cmdAppend`
   (`image.ts:24`), so a door stamped inside `cmdAppend` would label every image write
   `append/markdown` and the count would silently absorb one door into another. The door is a
   parameter of the call, beside the `placementDoor` that verb already threads — not a constant
   read off the function it passes through.

   Plant one mutation in the canonical builder's refusal path; **every migrated row's** named gate
   must red. A green cell on a migrated row is a private door — the finding, not a nuisance.

   **The table lands in slice one with the unmigrated rows visibly blank**, which is the table
   working as designed: the blanks are slice two's to-do list rather than silence. What a blank
   must never mean is *nobody enumerated this path* — which is why the enumeration below is derived
   by walking call sites, and why the `stamps its door` column is filled for every row in slice one
   even where the gate column is not.

3. **Batch atomicity, on the filesystem.** A batch whose third entry refuses leaves `txns/` with the
   **same directory listing** — same names, not merely the same count. A gate that checks only the
   exit code cannot see a written-then-refused act, and listing equality closes the class rather
   than the instance.

4. **The already-applied receipt** names entries by position or label. *Mutation:* replace the list
   with a count.

5. **The counter's own gate.** A fixture carrying door-stamped, pre-instrument, and
   `invert(`/`compose(`-origin transactions: the counts are right and derived origins are excluded.
   *Mutation:* include inverses. An instrument that miscounts is worse than no instrument, because
   counted-wrong reads as counted.

6. **Liveness at gate granularity.** For each gate above, remove the mechanism it exists for and
   confirm **that gate** reds — not that the suite does. A neighbouring gate absorbing the failure
   has happened in this repository before.

7. **`help-examples.test.ts`.** Both new flags gain Example lines, executed against a real record, so
   the paste-ability the front page promises is true for the new doors on the day they ship.

8. **Meta tolerance.** A `door`-carrying transaction survives `txnFromJson` → `txnToJson` →
   `loadDoc` with the key intact, on the prior reader's validation path. **One fixture in this gate
   carries both `meta.door` and `meta.message`** — a `-m` write through a stamped door — pinning
   that the stamp and the message compose rather than clobber. Two writers extending `meta`
   independently is exactly where a spread in the wrong order eats a field; `withTxnMessage` spreads
   `...env.meta` before adding `message` today (`tools/zettel-cli/src/doc-io.ts:78`), and the
   fixture pins the property rather than that spelling.

## Version and changelog

New flags are new surface a reader of the help text must learn, which is AGENTS.md's novelty test
for a **minor** bump. Version and `CHANGELOG.md` entry land in the same commit as the surface.

## Out of scope, named so it is not assumed

- General span-addressing (a token per projection run, without a refusal first).
- `objects` / mention seats in the document block format; the field stays reply-only.
- Batches containing anything but revises. The day a batch may hold appends it stops being a
  `revise` mode and earns its own verb name.
- Read-side symmetry: `read --handles --json` does not gain `spans` or `parent` in this slice.
  Structured append creates blocks and needs neither.
- Migrating the other eleven write paths onto the canonical builder. That is slice two, on its own
  branch — see § Why it is split across two slices. Slice one still stamps their doors.
- Retiring any write verb. The consolidation makes verbs thin; whether thin verbs should retire is
  a later decision, and § Door provenance exists so that decision is made on a count rather than on
  vibes.
