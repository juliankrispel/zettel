# The installed `zettel` is stale and says so nowhere — and `remove` has no grain above a block

**Found:** 2026-08-12, while cutting 77 blocks of superseded deliberation out of
`docs/newsprint-lifetime.zettel`.
**Status:** FIXED 2026-08-12 (both parts). Originally measured against `main` at `a03de9e`.
**Correction:** § 2b's first diagnosis — "each invocation loads the whole record" — was WRONG.
Loading is 67ms. See § 2b below for the measured cause, which is worse.
**Files:** `tools/zettel-cli/src/help.ts:213-244`, `tools/zettel-cli/src/index.ts:1172`,
`tools/zettel-cli/src/index.ts:541`

Two findings. The second is the one the work was about; the first is the one that nearly
made this document wrong, and is the more dangerous of the two.

## 1. The installed binary predates `main`, and nothing distinguishes them

The globally installed CLI — `~/.nvm/versions/node/v22.22.2/lib/node_modules/zettel/dist/zettel.js`,
which is what every `zettel` invocation in this repository actually runs — **does not contain
the help text that `main` has carried since `f59ed53`** (task-board row 40, the comment-anchor
work).

Measured:

```
$ zettel revise --help | grep -i "anchor\|thread\|comment"
(no output)

$ grep -n "Comment anchors never make prose immutable" tools/zettel-cli/src/help.ts
230:      "immutable: when either form removes anchored positions, its success receipt names"

$ grep -c "Comment anchors never make prose immutable" <installed>/dist/*.js
NOT in installed dist
```

**Both report version `0.1.0`.** The tree and the install are indistinguishable by the one
thing built to distinguish them, so there is no cheap check that catches this.

### Why this is worse than a stale binary usually is

An agent working in this repository runs the installed binary — running from source fails
with `ERR_MODULE_NOT_FOUND`, so there is no second path. That means:

- **Agents read a `--help` that predates the fixes on `main`.** The help text is the
  protocol's front page; here it is a snapshot of an older protocol.
- **An agent verifying a fix gets the wrong answer, confidently.** This document's first
  draft was going to report "`revise --help` says nothing about comment anchors" as a
  defect. That is false on `main` — row 40 fixed exactly that — and it read as true because
  the binary answering the question was older than the fix.
- **The row 40 receipt is not in the binary either.** A `revise` run through the installed
  CLI would remove anchored positions and *not* name the affected threads, because the
  code that names them is not there. The safety mechanism this repository believes it
  shipped is absent at the only place anyone types.

This is the failure class already recorded as "audit findings against shipping code" —
receipts decay silently — mechanized into every command in the repository.

### What would close it

Not a policy. Something that makes the two distinguishable without anyone remembering to
look: a build stamp (commit sha, not a hand-bumped semver) that `zettel --version` prints,
and a check that says so when the installed stamp is behind the checkout it is being run
inside.

## 2. `remove` is a one-block verb, and a document is not made of blocks

`remove` takes exactly one handle and refuses two:

```ts
// tools/zettel-cli/src/index.ts:1172
else if (verb === "remove") { … if (!rest[0] || rest.length !== 1) usage(); else cmdRemove(dir, rest[0], message); }
```

Three consequences, all measured on the record above (233 transactions at the time):

### 2a. There is no grain between "one block" and "the document"

`read --handles` already reports container grains — a `list` is a handle, and removing it
takes its items with it. **A section is not.** A document that reads as `## Heading` plus
everything under it until the next heading of that level has no handle that addresses it,
so "remove this section" is not expressible. This is the grain doctrine's own words turned
around: *a verb that cannot take the grain you have refuses by naming the verb that can* —
here there is no grain to have, and nothing refuses, because nothing was asked.

### 2b. It costs seconds per block — and NOT for the reason first filed

The first draft of this section said each invocation loads the whole record. That is wrong,
and the truth is worse. Measured on this record (110 blocks, 30k atoms):

```
bodyReadings(doc)        8499ms   <- the reading for all 110 blocks
bodyReadings(doc) again  7659ms   <- NOT memoized; the second call pays again
blockReading(doc, one)   7627ms   <- ONE block costs the same as all of them
materialize(doc)          828ms   (and memoizes to 0)
readDir + new Client       67ms
```

Loading is 67ms. **The cost is reading construction**, it is paid in full to resolve a
single handle, and nothing memoizes it across calls. So `zettel read --block X` costs the
same as `zettel read`, and removing a 77-block section was 77 whole-document readings.

Measured end to end, against identical copies of the same record:

| | invocations | elapsed |
|---|---|---|
| one handle per call | 77 | **508s** (8m28s) |
| one call, 77 handles | 1 | **9s** |

Both arrive at a byte-identical document. **FIXED** by having `remove` build one reading for
the whole call and delete in descending offset order — see § Fixed below. The underlying
defect that `blockReading` costs a full reading is NOT fixed; this routes around it.

### 2c. `remove --help` says nothing about comment threads

Verified against `main`'s source, not the stale binary — `help.ts:236-243`, four lines:

> Removes one live body block as a new attributed tombstone transaction. It prints the exact
> text it removed through the end of stdout, so you can see what happened. A stale handle
> refuses instead of sliding to a neighbour; the record history is never rewritten.

`revise` on `main` tells you what a write costs an anchored thread. `remove` does not, and
`remove` is the verb with the **unfixed** defect: a removal destroys a thread whose *island
body* it hosts, even when that thread is anchored to a different block at the other end of
the document, and `read --block --marks` reports `anchors: none` immediately beforehand.
That is recorded in `docs/newsprint-lifetime.zettel` (thread `4576.YWdlbnQvc2Vzc2lvbi1ubC0zYzlm`,
with a bisect transcript) and is still open.

### FIXED

`remove` now takes any number of handles: one reading for the call, every handle resolved
before anything is written (a bad one among good ones removes nothing), a repeated handle
refused rather than silently taking whatever moved into its place, and deletion in
**descending offset order** so one reading stays valid throughout — deleting in the order
given would not fail to find the next handle, it would delete a WRONG RANGE.

Gated by `test/remove-many.test.ts`, which asserts the SURVIVORS byte-for-byte. Both claims
were mutation-checked: reversing the sort turns three gates red, and dropping the duplicate
guard turns a fourth red — that fourth had passed vacuously before the feature existed,
because every multi-handle call refused with usage.

§ 2c is fixed too: `remove --help` now states what a removal can cost a thread, including
the part `--marks` cannot tell you.

### The workaround every author has to invent

There is no `--dry-run`. To learn what a removal costs before making it, the author has to
copy the record to a scratch directory, replay the removals there, and compare thread and
reply counts — which is what was done here (77 blocks, 10/10 threads and 65/65 replies
survived) and what `agent/session-nl-3c9f` did after the damage rather than before it. A
safety check the record's own damage report prescribes should not be something each person
reinvents.

## Not a finding: the verb was never ambiguous

Worth saying, because this document was opened on the suspicion that it would be. For
cutting a section, `remove` is right; for rewriting a sentence in place, `revise` is right;
`revise` preserves block identity and so preserves anchors, and that difference is stated in
`revise --help` **on `main`**. What actually blocked the work was a harness permission
classifier refusing the Bash call, which is not a property of the CLI at all.
