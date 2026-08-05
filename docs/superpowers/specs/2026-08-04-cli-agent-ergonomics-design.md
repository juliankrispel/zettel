# CLI agent ergonomics — named reads and attributed removal

*Written 2026-08-04 from the roadmap's “Agent ergonomics — find and scoped reads”
milestone. Branch: `agent/cli-agent-ergonomics`, cut from local `main` at `8fd4985`.
The roadmap milestone is the mandate; this document resolves its command contracts before
implementation. No implementation is imported from an unmerged branch.*

## 1. What this closes

Three observed incidents, one defect: the CLI makes agents recover stable names through
position-shaped or human-shaped output instead of making the named path the easy path.

1. An agent paged `zettel read --comments` through `sed -n '361,393p'`. The line window was
   already stale as soon as another writer appended. A model built so content keeps its name
   across edits was being addressed by a transient presentation position.
2. A bulk edit hand-parsed the padded columns from `zettel read --handles` with `awk`. The
   human reading became an accidental machine protocol, and the edit became racy when the
   record was read again midway through the batch.
3. A repair pass discovered there was no block-deletion door in the CLI. It had to work around
   the absence while the model already had the correct operation: an attributed tombstone
   transaction.

The doctrine for this slice is:

> **Agents address by name, never by position. Every CLI output makes the named path the path
> of least resistance.**

The user-visible result is `find -> scoped read -> existing verb`, plus a safe `remove` verb.
No new output carries a line number, a byte/character offset, or a JSON field that smuggles one
back under another name.

## 2. Brainstorm decisions

### 2.1 One reading kernel, several doors

Current `main` keeps the body projection walk, block spans, annotated text, comment rendering,
and handle lookup together in `tools/zettel-cli/src/index.ts`. This slice extracts that exact
machinery into one CLI-owned reading module. Full `read`, `find`, scoped reads, handle JSON, and
`remove` all consume it.

There is no second block walker, no second thread fold, and no independent definition of “body
block”. `@zettel/marginalia` remains the owner of `isBodyBlock` and `readThreads`; the CLI reading
module composes those existing readers. The future Reading API may replace this CLI-owned module,
but convergence is a named follow-up, not a dependency and not code imported from its unmerged
branch.

The extraction must preserve ordinary `zettel read` output. The one intentional correction is
that one logical block produces one handle row even when its rendered text contains newlines;
continuation lines are indented under that row rather than consuming the next block's handle.
That is the machine-safety defect the JSON form exists to remove, fixed at its shared source.

### 2.2 Handles remain copyable arguments

Block results carry the existing bare block handle. Thread results carry the existing labeled
`thread=<handle>` spelling. Both are the whole first field and are accepted verbatim by the
appropriate next verb:

```text
17.aW1wb3J0L21k  block   The argument begins here.
thread=44.anVsaWFu  thread  advisor/cli: This gate needs the hostile case.
```

The fields are tab-separated. A snippet is one physical line with internal whitespace folded;
it is centred around the first case-insensitive match and capped at 160 UTF-16 code units with a
visible ellipsis. The cap changes presentation only. No match position is printed.

### 2.3 JSON is JSON Lines

`find --json` and `read --handles --json` emit one JSON object per logical result, one object per
line. This keeps the line-oriented contract, streams without holding an array open, and makes an
empty result the conventional grep-shaped success: exit 0, empty stdout.

No JSON result contains `line`, `lineNumber`, `offset`, `from`, `to`, or an equivalent numeric
presentation coordinate. A body row is:

```json
{"handle":"17.aW1wb3J0L21k","kind":"block","blockType":"paragraph","text":"The argument begins here.","author":"import/md"}
```

A thread search row is:

```json
{"handle":"thread=44.anVsaWFu","kind":"thread","snippet":"advisor/cli: This gate needs the hostile case."}
```

`--json` on `read` requires `--handles`. It is not silently ignored. `--authors` may accompany
it, but the JSON form already includes `author`. `--comments`, `--markdown`, and the scoped-read
flags are refused with JSON rather than producing a mixed-format stream.

### 2.4 Refusal beats guessing

Every new handle lookup resolves only live content. A tombstoned block/thread handle is stale and
refuses. A handle from the other namespace gets the existing diagnostic that says what it really
names and which command prints the needed kind. Malformed handles produce one actionable CLI
error, never a parser stack.

The batch manner is documented beside JSON handles: snapshot the JSON handles once, perform the
batch against that snapshot, and never re-read midway to reconstruct positions. A competing write
may make a handle stale; the next write then refuses instead of moving to a neighbouring block.

## 3. `zettel find <dir> <query>`

`query` is exactly one shell argument. A query containing spaces is quoted normally; options may
appear before or after it because `find` has no free-text tail. An empty or whitespace-only query
refuses rather than matching every block in a large record.

Search is:

- case-insensitive over live body-block text;
- case-insensitive over live comment reply text, including the reply author in the snippet;
- local to the record directory; and
- read-only, requiring no seat and writing no transaction.

Each matching body block yields one `kind=block` result. Each matching thread yields one
`kind=thread` result, using the first matching live reply as its snippet. A thread with several
matching replies still yields one actionable thread handle rather than duplicate rows carrying
the same next action. Anchor prose is already searched as body text and is not duplicated as a
comment hit.

Default text output is `<handle>\t<kind>\t<snippet>`. `--json` uses the schemas in §2.3.
No match is exit 0 with empty stdout. Search never lives in the butler: the relay remains blind,
and a local client can search its synced plaintext copy in the later remote-records slice.

## 4. Scoped reads

Exactly one of `--block`, `--thread`, or `--since` may be present.

### 4.1 `zettel read <dir> --block <handle> [--context N]`

The target is a live body block printed by `read --handles` or `find`. `N` is a non-negative
integer and defaults to zero. Context counts logical body blocks in reading order, never physical
output lines. The output uses the existing annotated body renderer with handles turned on, so
every neighbour in the scope is immediately addressable. `--context` without `--block` refuses.

A marginalia-region marker is not a body block and is never exposed as a removal/read target.
Comments have their own named door, `--thread`.

### 4.2 `zettel read <dir> --thread <handle>`

The target may be a labeled or bare thread handle, or any labeled/bare reply handle inside that
thread—the same resolution rule `zettel reply` already uses. It prints exactly one whole thread
through the existing comment renderer, with its `thread=` and `reply=` handles intact. It does not
print the document body or the `--- comments ---` separator.

### 4.3 `zettel read <dir> --since <seq>`

`seq` is a non-negative transaction-envelope Lamport sequence. It is **not** the butler's
process-local event cursor; a standalone local read cannot honestly consume that namespace.

The command loads the causal snapshot formed by valid transactions with `seq <= N`, loads the
current snapshot, and compares their body/thread readings through the same reading kernel. It
prints:

```text
since=7 through=10
17.aW1wb3J0L21k  <current changed/new block reading>
thread=44.anVsaWFu  <current changed/new whole thread>
removed block 9.aW1wb3J0L21k  <former reading>
removed thread thread=31.anVsaWFu
```

The header is a causal cutoff, not a presentation coordinate. A transaction at exactly `N` is
part of the old snapshot; only higher sequences contribute to the diff. An unchanged record
prints the header only. The `through` value is the highest valid sequence currently integrated.

This is an honest snapshot diff, not a gap-free delivery claim. An independently-created file
with a lower/equal Lamport sequence can arrive later; callers that admit offline/late delivery
must perform a full read. A future Reading API can replace the snapshot comparison with richer
incremental readings while preserving this refusal/wording boundary.

Formatting that ordinary plain `zettel read` does not expose is likewise not invented by
`--since`; the diff is over the CLI's actual body/thread readings.

## 5. `zettel remove <dir> <block-handle>`

`remove` is a write verb and therefore inherits the single identity choke point. It accepts one
live body-block handle, resolves that block through the shared reading kernel, and commits one
root splice tombstoning the marker plus every live atom owned by the block up to the next marker.
It uses `Client.deleteRange`, so the liveness id, Lamport tick, filename, Store integration, and
convergence rules are the existing ones—not a hand-forged transaction.

The command resolves before writing and refuses:

- a dead/stale block handle;
- a malformed handle;
- a thread handle, with the existing wrong-namespace diagnosis; or
- a non-body structural marker such as the marginalia region.

On success stdout is:

```text
removed <handle> as <seat>
removed bytes follow:
<the exact pre-write materialized block content through EOF>
```

The final payload is written with `process.stdout.write`, not `console.log`, so leading,
trailing, and embedded newlines are not normalized. Every removed text byte appears in order;
the command adds nothing after the payload. Non-text inline atoms materialize as the model's
existing U+FFFC sentinel, making their removed position visible rather than silently omitting it.
An empty block has an empty payload but is still removable because its marker is real structure.

The transaction is an attributed counter-write, never history rewriting. No file is edited or
deleted. Revert remains a separate roadmap slice.

## 6. Help register

All new help speaks to the person or agent doing the work: what the command lets them do, what
they can pass to the next command, and what the refusal protects. It does not describe an
implementation from a distance. Examples are copyable commands, not pseudocode, and every new
example is executed against a real record by `help-examples.test.ts`.

The front-page handle paragraph gains the named path:

> Find prose with `zettel find`, then pass its first field straight to `read --block`,
> `read --thread`, or the matching write verb. For a batch, take one `--handles --json` snapshot
> and keep using those names; if another hand removes one, the next command refuses it.

The final front-page sentence changes from “Nothing is ever edited or deleted” to the more
accurate “Every change is a new attributed transaction; remove writes tombstones and never
rewrites history.”

## 7. Gates

### G-1 — find body and comments, case-insensitively

A real record contains mixed-case body prose, two comment replies, and a non-match. Text and JSON
find the expected live block/thread once each; a retracted reply is absent. Empty query refuses.

### G-2 — no positional leakage

Every text result begins with a copyable handle and contains no line-number prefix. Every JSON
object's key set is asserted to exclude line/offset/range coordinates. Mutation: add `offset: 0`
to one result; the gate goes red.

### G-3 — every find result executes

The block result is passed verbatim to `read --block`, then `comment`. The thread result is passed
verbatim to `read --thread`, then `reply`. The reply appears in the scoped thread reading. No
test derives or rewrites a handle.

### G-4 — scoped block context counts blocks

A multiline code block between two paragraphs is targeted with `--context 1`. Exactly the three
logical blocks print, the code block consumes one handle, and the next paragraph keeps its own
handle. Negative/non-integer context refuses.

### G-5 — scoped thread accepts the existing handle vocabulary

The same thread is read by `thread=`, bare thread, `reply=`, and bare reply handles. A block handle
gets the wrong-namespace diagnosis. A retracted thread handle refuses.

### G-6 — JSON handles replace `awk`

Every `read --handles --json` line parses independently and contains a live handle, kind,
blockType, text, and author. Every non-empty body result is accepted verbatim by `comment`.
`--json` without `--handles`, or mixed with comments/markdown/scopes, refuses.

### G-7 — causal snapshot diff

From a real record, remember a sequence, then revise one block, remove another, and reply to a
thread. `read --since` prints the changed block, removed block, and changed whole thread exactly
once, names `through=<current max>`, and prints no unchanged block. Invalid/negative sequence
refuses. Mutation: make the cutoff inclusive on the new side; the fixture's boundary transaction
appears and the gate goes red.

### G-8 — remove is one attributed tombstone and echoes every byte

Remove a block whose text has leading spaces, embedded newlines, non-ASCII text, and no final
newline. Exactly one txn file is added, the marker and content are dead, surrounding block handles
remain live, and stdout after `removed bytes follow:\n` is byte-identical to the pre-write
materialization. Mutation: use `console.log` for the payload; the trailing-byte assertion goes red.

### G-9 — stale handles refuse at every relevant door

After G-8 removes a block, its handle refuses in `read --block`, `comment`, `revise`, and `remove`,
and none writes. It no longer appears in `find` or handle JSON. After retracting a thread, its
handle refuses in `read --thread`, `reply`, `resolve`, `react`, and `retract`. Existing
wrong-namespace diagnostics remain intact.

### G-10 — help examples execute

The examples for `find`, each scoped-read form, handle JSON, and `remove` run verbatim on a real
record with discovered placeholder handles. A destructive example receives its own disposable
block. Help and `CLI_OPTIONS` agree on every spelling.

### G-11 — baseline and full verification

The pre-change `tools/zettel-cli` baseline is 277/277. Focused gates, the full CLI suite,
zettel-cli typecheck, option-boundary tests, and the bundled help examples all pass. No file under
`tools/homepage/` or any live `.zettel/` record changes.

## 8. Named follow-ups and exclusions

- Converge the CLI reading kernel with the future Reading API after that API lands on `main`.
- Remote records keep search client-side over the synced copy; no butler search endpoint.
- No regex/fuzzy/ranked search, cross-record search, backlinks, or index in this slice.
- No `find --show-deleted`; historical readings remain explicit through the existing deletion
  surfaces.
- No persistent delivery cursor or claim that a scalar Lamport sequence is a vector frontier.
- No remove-by-query, range removal, bulk remove, or automatic retry. A batch is repeated named
  single-block operations, each allowed to refuse stale state.
- No CLI revert/undo. `remove` writes the convergent tombstone that a later attributed revert can
  counter-write.

## 9. Success criterion

On one real record, an agent can run a help example that finds prose, copy the returned name into
a scoped read, reply or comment without reconstructing a position, snapshot handles as JSON for a
batch, remove one named block as a single attributed tombstone, and see the exact bytes removed.
Any name made stale during that chain refuses everywhere instead of sliding to neighbouring
content.
