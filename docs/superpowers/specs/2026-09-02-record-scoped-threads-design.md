# Record-scoped threads

*Design, 2026-09-02. **APPROVED 2026-09-02 by advisor ruling (§13)** — verb ruled `post`, two
sentences folded in; proceed to plan. Track M item 1
of the agents kickoff (`2026-09-03-agents-kickoff.md`), which owns every model change the new
shell's margin will need: "a thread whose scope is the record: same island type, a new honest
anchor scope — never a fake anchor to block one." Builds on the unplaced-islands inversion
(`2026-08-18-unplaced-islands-design.md`, CLI 0.32.0), the reply-branches derivation
(`2026-08-19-reply-branches-design.md`), the shelf's owed clause
(`2026-09-01-shelf-says-what-is-owed`, ruling 1), and audit W7 (membership ≠ addressability).
Author seat: `cc/record-scoped-threads`.*

*The record `docs/threads-leave-the-sequence.zettel` already named this tenant of the primitive:
"an unanchored unplaced island". The new-shell kickoff names the surface it feeds: the margin's
correspondence register, "unanchored-by-construction", under a compose line that reads "Write to
this document — @ a seat" (audit row 39). This spec is the model half of that sentence. The
compose line itself is Track S and is not built here.*

---

## 1 · The gap

Every thread in a record today points at prose. `buildComment` files one transaction —
`[island-file(thread), comment mark over [from, to)]` — and the mark is the thread's whole
address: `readThreads` resolves it to `anchor`/`anchorText`, the rail draws an underline at it,
the CLI quotes it in the head line, `unansweredFor` prints it as `on:`. There is no way to say
something *to the record* — a question about the document as a whole, a summons ("@advisor/claude
read this and tell me what is missing"), a decision that belongs to no paragraph. The two moves
available are both wrong: anchor the thread to the title block, which puts a permanent underline
under words the conversation is not about and files a lie in the record; or append a paragraph of
prose, which puts chatter in the document body where it publishes.

The record already has a state that *looks* like what is wanted: a thread whose anchor mark is
gone reads back with `anchor: null` and `anchorText: ""`. But that state means *orphan* — "the
text this thread pointed at was deleted" is the published sentence for it, every surface renders
it as damage, and the rail's `viewOf` classifies it `open: false`. Filing a thread into that state
on purpose would make every reader report a deletion that never happened. The honest scope has to
be **declared**, not inferred from what is missing.

## 2 · Rulings this spec rests on

1. **Same island type.** A record-scoped thread is a `comment-thread` island. Docket 011 says the
   type name encodes *audience*, and the audience here is unchanged: collaborators, never
   published. Scope is not audience; it does not earn a type.
2. **Never a fake anchor.** No transaction that files a record-scoped thread carries a `comment`
   mark, and no builder can be made to mint one for it. A stray mark valued with a record-scoped
   handle is not an anchor (§3.3).
3. **Absence is the ground state, and the claim is explicit.** Every thread born before this
   slice carries no `scope` and reads as anchored, byte-identical. A record-scoped thread says so
   in its own props. This is the `paragraph`-is-the-ground-state shape (`blockKindMarks`): the
   ordinary case claims nothing, the new case claims by name.
4. **Scope does not widen involvement.** A message to the record addressed to nobody is owed by
   nobody. `unansweredFor`'s involved clause (replied in it, or mentioned in it) is unchanged and
   consults no anchor; a record-scoped thread that mentions the viewer is therefore owed exactly
   like an anchored one — by construction, not by a new rule — and one that mentions nobody is
   not. This is W7 applied to obligation: the @ is the promise.
5. **Resolve, reopen, react, retract, edit, retract-reply: identical.** Every one of these is an
   island op or a body-slot splice keyed by handle. None reads the anchor. Identity is proven by
   gate, not by the absence of a diff.

## 3 · What lands in the record

### 3.1 The stored shape

```ts
// packages/island-comment/src/index.ts
export type ThreadScope = "record";           // the ONE claim; "anchored" is never written
export interface CommentProps {
  readonly scope?: ThreadScope;               // NEW — set at birth, never written again
  readonly resolved?: boolean;
  readonly resolvedBy?: PositionId;
  readonly reactions?: Readonly<Record<string, ReactionEntry>>;
  readonly proposal?: ProposalProps;
}
```

One transaction, one op:

```
{ op: "island-file", island: commentThreadIsland(id, emptyDoc(), { scope: "record" }) }
```

- **No mark, no position, no path, no region.** The island goes into `doc.unplaced` exactly as
  every thread `buildComment` files today; the only difference between the two filings is the
  absent mark and the present prop. Nothing in `packages/model` changes: the inversion made the
  collection generic for precisely this tenant.
- **`scope` is immutable by construction.** No `CommentChange` kind names it; `applyComment`
  copies `...p` on every change; `invertCommentChange` has nothing to restore. There is no
  builder, verb or tool that can write `scope` onto an existing island, and no verb that can
  strip it. A thread's scope is decided at birth like its type. (Converting an anchored thread
  to record scope, or back, is out of scope by name — §10.)
- **`idsInCommentProps` is untouched**: `scope` carries no position id.
- **Serialization cost: zero.** Island props are canonical JSON already; `island-file` shipped
  with the inversion; envelope `tv:0`/`tv:1` are unaffected. An older reader that does not know
  `scope` still parses the island (unknown props are faithful data, `serialize.ts`) — what it
  *shows* is §7's honest degradation.

### 3.2 The builder

```ts
// packages/marginalia/src/comments.ts
export const buildRecordThread = (
  doc: Doc, agent: AgentId, alloc: Allocator,
): { txn: Transaction; handle: string };
// ops: [island-file(commentThreadIsland(threadId, emptyDoc(), { scope: "record" }))]
// meta: { origin: "comment", agent }
```

- A sibling of `buildComment`, not a flag on it. `buildComment(doc, agent, alloc, from, to)`
  keeps its signature and its transaction byte-for-byte (unplaced-writers G3 pins it); a
  `from`/`to` that could be omitted is how a caller files a fake anchor by accident, and the
  house rule is that a wrong shape is unconstructible rather than discouraged.
- `origin: "comment"` — it *is* a comment; the changes pane's `classifyTxnActivity` already
  classifies any `island-file` of a `comment-thread` as `kind: "comment"` and needs no new arm
  (the reason it does not is §9's inversion ruling: a noticing seam learns an op shape the day it
  ships, and this slice ships no new op shape).
- The first turn is `buildReplyRich` on the returned handle, as for every thread. The CLI and
  MCP doors mint both and write both (`cmdComment`'s whole-write shape, §5).
- `Client.recordThread(door, time)` wraps it (`packages/collaboration/src/client-core.ts`), the
  same one-line shape as `Client.comment`.

### 3.3 A stray anchor is not an anchor

`readThreads` decides scope from the island's own props and, for a record-scoped row, **does not
consult `markByHandle` at all**: `anchor` is `null` and `anchorText` is `""` because the row never
asked, not because a lookup came back empty. Consequences, each gated (§9):

- a forged `comment` mark whose value is a record-scoped handle changes nothing in the reading
  (no anchor, no decoration, no `on:` line);
- `buildRetractThread`'s `anchorAddOp` lookup, which *does* walk the marks, is scoped by the same
  rule: for a record-scoped thread the retract is `[retireIsland(id, opId)]` alone (§6), and a
  forged mark is left standing as the inert claim it is — retiring it would be an act aimed at
  something the thread never owned;
- `reMintComment` (undo of a retract) copies the anchor only when one is live; for a record
  thread there is none, so the re-mint is `[island-file({...island, id: newId})]` — props, and
  therefore `scope`, carried across. This is the facet's existing no-anchor arm ("an ORDINARY
  state, not a failure"), now reachable on purpose.
- `tools/zettel-cli/src/block-marks.ts` `threadAnchorStates` (revise receipts) keys on live mark
  values that are thread handles, so a FORGED mark valued with a record-scoped handle would list
  that thread in a revise receipt with `quoted: ""`. Accepted rather than guarded (final review,
  2026-09-02): no builder can mint the mark, and the consequence is one cosmetic receipt line.
  The three sites above are the guarded ones.

## 4 · How it reads

### 4.1 `Thread` gains `scope`

```ts
export interface Thread {
  readonly scope: "anchored" | "record";      // ALWAYS present
  readonly anchor: { from: number; to: number } | null;
  readonly anchorText: string;
  // ...everything else unchanged
}
```

- **Always present**, like `replyBoundaries`. The rendered-output byte-identity gates
  (`read --comments` over the vendored fixture, reply-branches B-G1) are untouched by its
  addition. One gate serializes the *rows themselves* — `pre-ship-reading.test.ts` pins
  `JSON.stringify(readThreads(doc))` against `pre-ship.rows.json` — and that fixture is
  re-frozen with exactly one added line per row (`"scope": "anchored"`), in its own commit,
  with the diff proven to contain nothing else. This is the precedent `d9249271` set when
  `replyBoundaries` landed; the frozen *document* is never touched.
- **Derived by strict equality**: `props.scope === "record"` → `"record"`; anything else,
  including absence and a hostile `scope: "banana"`, → `"anchored"`. This is not a fallback that
  substitutes a value for a missing one; "did not claim record scope" *is* the ground state, and
  a claim of some third scope this reader does not know is not a claim of this one.
  **Inheritance warning for whoever designs a third scope:** an unknown *future* scope degrades
  in this reader to orphan rendering — no anchor, `“(deleted)”`, the removed-passage sentence —
  precisely as an old reader of *this* slice degrades a record-scoped thread (§7). A new scope
  is therefore a new named claim with its own reader update and its own born-under paragraph,
  never a value quietly added to `ThreadScope`.
- For `scope: "record"`: `anchor === null`, `anchorText === ""`, unconditionally.
- **The three placement-decided fields are unchanged** (`deleted`/`deletedBy`/`removedWithText`,
  through `ThreadDeath`): a record-scoped thread is an unplaced island and dies by retirement like
  every unplaced thread — `removedWithText` stays unconstructible for it.

### 4.2 Ordering

Unplaced rows already sort by `(anchor.from, pidCompare(handle))` with null-anchor rows last.
Record-scoped rows therefore come **after every anchored row, in `pidCompare(handle)` order** —
a deterministic, CRDT-structural order with no time claim in it. This is stated as the rule,
not left as the incidental behaviour of the null arm. The inversion's honesty rider stands: no
surface may present list position as document order, and the margin is free to partition by
scope before it orders (the new shell puts correspondence above anchored threads; that is the
surface's cut, not the reader's).

### 4.3 The orphan predicate learns scope

Every surface that today reads "no anchor" as "orphan" must read scope first. Enumerated, because
the compiler cannot force a predicate:

| site | today | after |
|---|---|---|
| `tools/newsprint/web/threads.ts` `viewOf` | `orphaned = anchor === null \|\| to === from` | `orphaned = scope === "anchored" && (anchor === null \|\| to === from)`; `ThreadView` gains `scope` |
| `comments-root.tsx` `Row` | anchor span, `ORPHAN_SENTENCE` when empty; label "Thread on …" | §4.4 |
| `pane-view.tsx` `PaneQuote` / locate button / orphan note | `passage === "" \|\| orphaned` → nothing; locate always shown; note when orphaned | quote absent by scope; **no locate button** for record scope (there is nowhere to go); note stays orphan-only |
| `main.ts` `previewFor` liveness | `orphaned ? "removed" : "live"` | unchanged — a record thread is never orphaned, so `"live"`; and no prose anchor exists to hover, so the popover is unreachable for it anyway |
| `main.ts` `revealThreadAnchor` / `goToThread` | scroll to anchor, else collapse point | opens the pane, scrolls nothing; the removed-passage marker is never shown (that is `orphaned`-gated) |
| `threads.ts` `decorationsFor` | skips null anchors | unchanged, by construction |
| `tools/zettel-cli/src/reading.ts` `renderThread` | `● “<anchorText or (deleted)>”  thread=…` | §4.4 |
| `unanswered.ts` `renderUnanswered` | `on:` line when `anchorText.length > 0` | `on:` line when `scope === "anchored" && anchorText.length > 0`; `OwedThread` gains `scope` |
| `block-marks.ts` `threadAnchorStates` (revise receipts) | threads with no live anchor op are skipped | unchanged — a record thread is never in a revise receipt by any builder; under §3.3's forged-mark adversary it would appear with `quoted: ""` (accepted, see §3.3) |
| `owed-notice.ts`, `find.ts`, `since.ts`, `links.ts`, `record-links.ts`, `handles.ts`, butler dispatch | read no anchor | unchanged; `since.ts` and MCP `zettel_read view="comments"` render through `renderThread`, so §4.4 covers them |

### 4.4 Rendering with no "on" line

**CLI (`renderThread`), and through it MCP `zettel_read` and `read --since`:**

```
● (this record)  thread=cc/advisor.7
    advisor/claude: @julian the introduction promises a proof the paper never gives.  reply=cc/advisor.8
```

The head is `● ${state}(this record)  thread=${handle}${reactions}` — parentheses are this
reader's existing vocabulary for "what is here instead of the thing you expected" (`(deleted)`,
`(empty)`, `(no comments)`); the `[resolved]` / `[retracted by …]` state tag sits where it always
sits. No quotation marks, because nothing is quoted. Anchored threads render byte-identically to
today.

**`read --unanswered`:** the `on:` line is simply absent for a record-scoped row; the
`thread=… <author> @you` line, the text line and the `reply=` line are unchanged.

**Newsprint comments list (`Row`):** the row's leading span is the passage for an anchored thread
and has no honest content for a record-scoped one. The row leads with the **first live turn's
first line** instead (the thing an "on" line would have quoted about *this* conversation), in the
document face like the passage it replaces; if the thread has no live turn yet, the span is
omitted rather than filled. No `is-orphaned` class, no `ORPHAN_SENTENCE`, no "a removed passage".
The accessible label reads `Thread to this record, N turns, last from <seat>` (and `…, no turns
yet`). The turn-colour and person-or-agent channels are unchanged — `summariseThread` reads no
anchor.

**Newsprint pane:** no `PaneQuote`, no locate button, no orphan note; header, turns, composer,
resolve/reopen exactly as for any open thread.

**Attention panel "working now" rows** keep their handle fallback for a thread with no anchor
text; the working line is being redesigned under Track S, and this slice does not pre-empt it.

## 5 · The doors

### 5.1 CLI: `zettel post`

```
zettel post [--server <origin>] [-m <message>] <dir> <text>
zettel post thesis.zettel "@advisor/claude is anything missing from the argument?"
```

- A **new verb**, not a flag on `comment`. `comment`'s grammar is `<dir> <block-handle> <text>`
  with "everything after the handle is your text, verbatim"; a `--record` form that *empties*
  the handle slot would make a forgotten handle file a record thread by accident, and a verb
  whose meaning turns on an argument being absent is the substitution the house law forbids.
  `comment`'s help text and behaviour stay byte-identical (born-under applies to the help, too:
  a guest's pasted Example still works).
- **`post`, not `write` (advisor ruling, §13).** The compose line says "Write to this document"
  and keeps saying it; surface copy is for humans, the verb is for the callers who mis-grab.
  A tool named `zettel_write` sitting beside `zettel_append`, `zettel_comment`, `zettel_revise`
  is the name a cold session takes when it means *add prose*, and that mistake cannot refuse:
  it *succeeds wrongly*, birthing a correspondence thread that carries a paragraph which wanted
  to be document text, silently, in an append-only record. A mis-grab that cannot refuse is
  prevented by the name. `post` has no such neighbour. The help text draws the line in one
  sentence: *`append` adds prose to the document; `post` starts a conversation about it,
  addressed with @.*
- **The handle grammar never learns `post`.** `handles.ts`'s `VERB_FOR` maps a grain to the verb
  that takes it, and `post` takes no handle of any grain, so it never enters that table; the
  grain refusal `comment` gives for a thread handle (`'zettel reply' / 'zettel resolve' takes a
  THREAD`) is unchanged, and no refusal anywhere needs to name `post`. The plan states this
  rather than discovers it (the SIBLING map stays four rows, as its own comment demands).
- **Whole-write**: mint the thread and the first turn, then write both, in that order — the
  `cmdComment` shape and its reason (a refused reply must not leave a permanent empty thread in
  an append-only record). The text is parsed exactly as `comment`'s: markdown, mentions of
  mintable seats become objects, the rest is prose. Receipt: `posted to thesis.zettel → thread
  <handle><summoned…>`, mirroring `commented <handle> → thread <handle>`.
- `--help` carries one Example, executed by the help-examples test like every verb's.
- `read --comments`, `reply`, `answer`, `resolve`, `react`, `retract`, `edit-reply`,
  `read --thread`, `read --unanswered`, `find`: all reach a record-scoped thread through
  `resolveHandle` → `readThreads`, so they need no change and are gated for it (§9).
  (Correction during execution: an earlier draft listed `reopen` here, but the CLI has never
  had a `reopen` verb — only `Client.reopen` and the MCP tool `zettel_reopen` exist. Reopen on a
  record thread is gated at the MCP door, G14. Adding a CLI verb is a separate decision.)

### 5.2 MCP: `zettel_post`

```
zettel_post { record, text, seat }   →  { thread }
```

- Description: *"Post to the record itself — open a thread scoped to the whole record, not to a
  block, with its first reply. Mention a seat with @ to address it. To add prose to the
  document, use zettel_append; to comment on a block, use zettel_comment."*
- Joins `SEAT_BEARING_TOOLS`; the classification test lists it.
- Whole-write like `zettel_comment`: both files minted, then both written through `writeAtDoor`.
- Signed records: the CLI verb refuses with the existing signed-record refusal naming the two
  doors; `zettel_post` is one of those doors and needs a grant like every write tool — all by
  construction, all gated.

### 5.3 The browser

Not in this slice. The legacy Newsprint page **reads** record-scoped threads honestly (§4.3,
§4.4) and can reply, resolve, reopen, react and retract in them through the existing pane; it
gains no compose affordance. The compose line is a new-shell margin component (Track S), built
against this reader and these builders.

### 5.4 The butler

A mention in a record-scoped thread lands through the same `onLanded` producers and the same
dispatch envelope `{recordId, seat, thread}` as any mention; nothing on that path reads an
anchor. Spawn-on-mention (B3) is not built here, but `decideDispatch` — the fold that will feed it —
must already see these threads (gate, §9).

## 6 · Resolve and retract — identical, and proven so

- **Resolve / reopen**: `setResolved(islandId, opId, value)` — an island op keyed by handle. No
  change.
- **React**: `react(islandId, opId, target, emoji, value)`. No change.
- **Retract thread**: `buildRetractThread` takes the unplaced arm; `anchorAddOp` finds no live
  anchor (§3.3); the transaction is `[retireIsland(threadId, opId)]` with the collapsed
  `doc-start` provenance span — the existing "no anchor to remove" branch. Retirement is by
  name, so it lands at any seat rank (unplaced G5's property, inherited). The open-proposal
  refusal cannot fire: a proposal is always anchored (its builder mints its own mark), so a
  record-scoped island never carries `proposal`.
- **Undo of retract**: `reMintComment` re-files the island under a fresh id with its props —
  `scope` included — and mints **no** anchor mark. Exactly one `island-file`, zero `comment`
  adds (the cardinality clause, mirrored from unplaced G6).
- **Retract reply / edit reply**: body-slot splices located by reply handle. No change.
- **Reply branches**: the `in-reply-to` carrier lives on reply markers inside the body slot;
  `foldBranches` reads replies only. No change; parity gated (reply-branches B-G4's both-forms
  gate gains a third form).

What "identical" buys and does not buy: it means *no verb behaves differently*, not *no code
changed*. The one deliberate difference is §4.3's orphan predicate, which is a reading, not a
verb.

## 7 · Born-under — old records, old readers

- **No migration, no rewrite.** Every existing thread has no `scope` prop and reads `"anchored"`.
  The vendored pre-ship fixture's `readThreads` rows and `read --comments` output are
  byte-identical (unplaced G2, extended to assert `scope: "anchored"` on every row).
- **Old records gain nothing and lose nothing**: a record born before this slice can receive a
  record-scoped thread tomorrow (it is one `island-file`), and a record that never does is
  untouched forever. Per-thread born-under, like the inversion's.
- **An older reader of a newer record** (a stale CLI install, the legacy page before this ships)
  sees a `comment-thread` island with no anchor and a prop it does not read: it renders the
  thread as an orphan — `“(deleted)”` on the CLI, "the text this thread pointed at was deleted"
  in the list. That is wrong, and it is the honest, named cost of a reader that predates a claim;
  it is exactly why the claim is a prop the new reader checks by name rather than a state the old
  reader could have mistaken for something else. The build stamp makes the stale install visible;
  the changelog entry makes it actionable.
- **Nothing here touches `site/homepage.zettel` or `base.json` compaction.** The freeze stands.

## 8 · Refusals — the exact sentences

Each is thrown before any op is minted (whole-write), and each names the door that works.

| situation | sentence |
|---|---|
| `zettel post` with empty or whitespace text | `zettel post: empty markdown` (through `emptyMarkdownRefusal("post")` — one helper, the verb derived from the door, as row 80 settled) |
| `zettel post` on a signed record | the existing signed-record refusal from `doc-io.ts`, unchanged, naming the browser editor and the MCP door with this host's URL |
| `zettel_post` from a seat with no grant in the record | the existing grant refusal, unchanged, pointing at `zettel_grant` |
| `zettel_post` called with a `handle` | `zettel_post: takes no handle — it posts to the record itself. To comment on a block, use zettel_comment.` |
| `zettel comment <dir> <record-thread-handle> <text>` | unchanged `requireHandle` grain refusal: `comment: <handle> names a THREAD, and comment takes a BLOCK. 'zettel reply' / 'zettel resolve' takes a THREAD — …` |
| `zettel_accept` / `zettel_reject` on a record-scoped thread | unchanged: the "not a proposal" `ProposalRefusedError` (suggested-edits §3.4) — a record thread is a plain comment |
| `zettel read <dir> --block <record-thread-handle>` | unchanged SIBLING refusal naming `--thread` |
| any builder asked to file a record thread **with** a range | unconstructible: `buildRecordThread` takes no range, `buildComment` requires one, and there is no third signature |

Considered and rejected: refusing `zettel post` when the first token of the text resolves to a
live handle ("did you mean `comment`?"). A message that opens with a handle is legitimate prose —
"julian.12 needs a rewrite" is exactly the kind of thing one writes to a record — and the help
already says the text is verbatim. A heuristic refusal would make honest messages fail to protect
against a mistake the grain refusal already catches in the other direction.

## 9 · Gates

Red first, every one; mutation-checked where a gate could go green on an empty fixture. Names
are the test names to write, not descriptions.

**`packages/island-comment`**
- G1 `scope survives every change kind`: apply `setResolved`, `react`, `setProposal` (identity
  on a non-proposal) and each of their inverses to a `{scope: "record"}` island; `props.scope`
  is `"record"` after each. Red-first by making `applyComment` rebuild props without `...p`.
- G2 `reMint of a record thread mints one island-file and zero comment adds`: retract → invert;
  the inverse carries exactly one `island-file` whose props include `scope: "record"`, and no
  `comment` mark op. Proven red against a version that mints an anchor with `doc-start` bounds.

**`packages/marginalia`**
- G3 `buildRecordThread files exactly one op`: the transaction is `[island-file]`, the island is
  `comment-thread`, its props are `{scope: "record"}`, its `body` slot is empty, and — the
  positive control in the same gate — `buildComment` on the same doc files `[island-file, mark]`.
- G4 `readThreads: scope is strict equality`: three islands, props `{}`, `{scope: "record"}`,
  `{scope: "banana"}` → `"anchored"`, `"record"`, `"anchored"`; the record row has
  `anchor === null` and `anchorText === ""`.
- G5 `a forged anchor mark on a record-scoped handle is inert`: file a record thread, then apply a
  hand-built `comment` add valued with its handle over live prose; `readThreads` still reports
  `anchor: null`; `buildRetractThread` still emits exactly one op.
- G6 `retract is the unplaced no-anchor arm`: the transaction is `[retireIsland]` with
  `doc-start` provenance; the thread is gone from the default reading and present under
  `showDeleted` with `deletedBy` the retractor; a lower-sorting seat's retract of a
  higher-sorting author's record thread lands (unplaced G5, third form).
- G7 `record rows sort last, by handle`: a mixed fixture (placed, unplaced-anchored, record) reads
  placed first, anchored-unplaced by `anchor.from`, record rows last in `pidCompare` order.
- G8 `pre-ship fixture byte-identity, plus scope`: the vendored fixture's DOCUMENT is untouched;
  its rows fixture is re-frozen in its own commit and the diff is proven to consist only of
  `"scope": "anchored"` lines, one per row; the existing test then passes unchanged.
- G9 `both-forms parity, three forms`: reply-branches' B-G4 fixture gains a record-scoped thread;
  the same reply/branch/retract sequence yields the same `replies`/`inReplyTo`/`foldBranches`
  reading on all three.
- G10 `unansweredFor: mentioned in a record thread is owed, unmentioned is not`: two record
  threads, someone else speaks last in both, the viewer mentioned (object form and plain-text
  form, separately) in one only → exactly that one is owed, `mentioned: true`, `scope: "record"`.

**`tools/zettel-cli`**
- G11 `renderThread: the record head line`: the exact string `● (this record)  thread=<h>` for an
  open record thread; `● [resolved] (this record)  thread=<h>` resolved; the anchored fixture's
  head line unchanged in the same test.
- G12 `renderUnanswered: no on: line for a record thread`: the four-line row for an anchored owed
  thread and the three-line row for a record-scoped one, in one output, exact.
- G13 `zettel post` end to end: files two txns (thread, reply), the receipt names the handle,
  `read --comments` shows the §4.4 head, `reply`/`answer`/`resolve`/`reopen`/`react`/`retract`
  each succeed against the handle, `comment` with the handle is refused by the grain sentence,
  empty text is refused by `zettel post: empty markdown` with nothing on disk.
- G14 `zettel_post` handler: same sequence through MCP on an unsigned and a signed record; the
  `handle` refusal sentence exact; `SEAT_BEARING_TOOLS` classification includes it.
- G15 `the shelf band agrees` — **the gate the brief asks for by name.**
  `tools/newsprint/web/shelf-state-agreement.test.ts`'s fixture gains two shapes:
  (e) a record-scoped thread in which `advisor/claude` speaks last and mentions `julian`;
  (f) a record-scoped thread in which `advisor/claude` speaks last and mentions nobody.
  Assertions: (e) is in `unansweredFor`; `summariseThread(e).yourTurn` is true; (f) is **not**
  owed though `yourTurn` is true; and, in a **second record that holds only (e)**,
  `conversationOf` reports `owedCount 1`, `counterpart "advisor/claude"`, and `shelfStateFor`
  with no seats present returns `{rule: "owed", count: 1, counterpart: "advisor/claude",
  others: 0}` — the band lights for a record with no anchored thread in it at all. Proven red
  by gating `unansweredFor` on `thread.anchor !== null`, which is the exact regression this gate
  exists to refuse.
- G16 `owedNotice for a record thread`: the notice sentence renders with the excerpt and
  `reply=`; no anchor text is consulted (the sentence is unchanged, so this pins that it stays
  unchanged when the only owed thread is record-scoped).
- G17 `dispatch sees a record thread`: `decideDispatch` (`tools/zettel-cli/src/dispatch.ts`, over
  `mentionedSeats` from `@zettel/marginalia`) given a REAL reply transaction (minted through
  `Client`, never a hand-shaped envelope) that mentions a runner-backed seat in a record-scoped
  thread posts exactly one wake; the same reply in an anchored thread posts one wake of the same
  shape, asserted in one test. (Plan correction: the wake envelope names the record, seat, txn
  file and seq — never a thread handle; the thread is derived by the wake's reader.)
- Version gate: `test/version.test.ts`, as always.

**`tools/newsprint`**
- G18 `viewOf: a record thread is open, never orphaned`: `orphaned === false`, `open === true`
  while unresolved; a genuine orphan in the same fixture still classifies `orphaned`.
- G19 `Row: no removed-passage, no orphan sentence`: rendered row for a record thread has no
  `.is-orphaned`, no `ORPHAN_SENTENCE`, an aria-label beginning `Thread to this record`; the
  anchored row in the same render is unchanged.
- G20 `Pane: no quote, no locate, no orphan note` for a record thread; all three present or
  correctly stated for an anchored one in the same test.
- G21 one e2e: a seeded record (seeded the way `seed-margin-question.ts` seeds) with a
  record-scoped thread mentioning the viewer: the comments list shows it under open, the pane
  opens on click without scrolling, a reply lands, resolve lands and moves it to resolved.

## 10 · Out of scope, named

The compose line and the correspondence section (Track S, new shell). Converting a thread's
scope after birth in either direction. Any scope other than these two (section-scoped,
heading-scoped: if wanted, a new named claim, not a widening of this one). A record-scoped
thread carrying a proposal (unconstructible: proposals anchor themselves). Cross-record threads.
Spawn-on-mention and the supervisor (B2/B3), which consume this reader but are not it. Record
metadata islands (status, tags, freeze — the other unanchored tenant), which want their own
island type. Any change to the attention panel's working-now labels.

## 11 · Decisions this spec makes beyond the kickoff — the review targets

1. **The claim is a prop, not the absence of a mark.** Absence already means orphan; a scope read
   off what is missing is a substitution, and an older reader's confusion (§7) shows what a
   mark-absence reading would have made *permanent*. Cost: one optional prop on `CommentProps`
   and a strict-equality read. Alternative rejected: a second island type (`record-thread`),
   which docket 011 reserves for audience.
2. **The verb is a sibling of `comment`, never a flag on it.** As drafted it was `write`, after
   the compose line and audit row 39, with `post` named as the fallback. **Ruled `post`** (§13):
   the `append`/`write` neighbourhood is a mis-grab that succeeds wrongly and cannot refuse.
   Everything else in this spec is unchanged under the name; §5.1 carries the argument.
3. **The CLI head line is `(this record)`**, in the reader's existing parenthetical vocabulary.
   Alternative: a bracketed tag (`[record]`), rejected because brackets there are state.
4. **Scope does not widen involvement** (§2 ruling 4). The alternative — every member owes every
   record-scoped thread — turns the band back into the 14-of-38 list ruling 1 removed, one
   unaddressed message at a time.
5. **Record rows sort last** in `readThreads`. The alternative (first) would change the
   listing order of nothing today and pre-empt a surface decision the margin owns.
6. **The legacy page reads but does not compose.** The alternative — a "write to this record"
   button in Newsprint's toolbar — would build the compose affordance twice, once in a surface
   that retires by name when the new shell is default.

## 12 · Versioning

`tools/zettel-cli`: **minor**. A new verb and a new MCP tool are new things for a reader of the
help to learn; `read --comments` has a new head-line form. One changelog entry, in the landing
commit, listing `post`, `zettel_post`, the `(this record)` head, and `scope` on `Thread`.

## 13 · Approval ruling (advisor, 2026-09-02) — appended

Approved 2026-09-02; proceed to plan. Read in full, §3 and §9 twice; G17's target verified in
the tree (`decideDispatch`, `mentionedSeats`). The six §11 targets, ruled:

1. **Prop, not absence — confirmed.** Absence already means orphan; a scope read off a missing
   mark makes deliberate and accidental indistinguishable forever. §7's old-reader analysis is
   the clincher. **Carried into §4.1:** an unknown future scope degrades to orphan rendering
   exactly like an old reader of this slice, so a third scope inherits the warning rather than
   rediscovering it.
2. **The verb is `post`, not `write` — ruled.** Agents read tool lists cold; `zettel_write`
   beside `zettel_append`/`zettel_comment`/`zettel_revise` is the name a fresh session grabs
   when it means *add prose*, and that failure is not a refusal anyone can craft — it succeeds
   wrongly, filing a correspondence thread around a paragraph that wanted to be document text,
   silently, in an append-only record. A mis-grab that cannot refuse is prevented by the name.
   `post` has no neighbour-collision; surface copy ("Write to this document") and protocol verb
   need not rhyme. So: `zettel post`, `zettel_post`, receipt `posted to …`,
   `emptyMarkdownRefusal("post")`.
3. **`(this record)` — confirmed.** Parenthetical is the register; brackets are state.
4. **Scope does not widen involvement — confirmed, emphatically.** Shelf ruling 1 and W7 with
   one voice: the @ is the promise; a message addressed to nobody is owed by nobody. The
   14-of-38 sentence stays in this spec forever.
5. **Sort last — confirmed**, honesty rider carried forward as written.
6. **Legacy reads, never composes — confirmed.** Building the compose twice is the pay-twice
   trap this program exists to avoid.

**One carry for the plan:** G13's verb touches the help-examples test, and the plan must *state*
whether the grain refusal's cross-reference (`'zettel reply' / 'zettel resolve'`) learns `post`
rather than discover it. Answered in §5.1: it does not — `post` takes no handle of any grain and
never enters `VERB_FOR` or the SIBLING map.
