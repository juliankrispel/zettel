# Question cards

Spec source: `docs/question-cards.zettel` (design record, 2026-08-15, Julian with the advisor).
This document is the spec for that record. It is written in the record's register — short blocks,
one claim each — because a dense spec for a slice about not making people excavate prose would
refute itself.

Goal: deciding inside the record becomes one tap.

## What is settled before this spec starts

These are inherited, not reopened. They are restated so that a reader knows which arguments are
closed.

- **No new op kind.** A question is `kind=question` on a body block, its options are child list
  items, `recommended` and `chosen` are marks.
- **No new island.** `threads-leave-the-sequence` is decided and pending. This slice must not add
  another body-resident object for that inversion to have to move.
- **The tap is one transaction carrying three acts.** Not three transactions, not two.
- **The mention is the doorbell.** The ruling reaches the asking agent through the wake machinery
  that already exists. No new notification path.
- **The card is a reading, never a second truth.** What it renders equals what the CLI reports.

## The shape

A question is ordinary record structure plus marks.

- The question is a **list-item** carrying `kind=question`.
- Its options are a **nested list** under it, one list-item each.
- A recommendation is `recommended` on one option, set by the asker.
- A ruling is `chosen` on one option.
- The question's own state is `status=open`, flipped to `status=decided` by the ruling.

### Why a list-item, and not a paragraph

The design record said "child list items parented to it" with the question as an ordinary body
block. **That shape is not constructible, and this was found by executing it, not by reading it.**

`CONTAINMENT` (`packages/projection/src/corrections.ts:31-37`) has no `paragraph` row, so
`canContain("paragraph", anything)` is `false` — a paragraph question can have no children at all.
`list-item`, by contrast, may contain `list` and `ordered-list`. Verified against a real record:
appending a list after a question paragraph puts the `list` at **root**, as a sibling.

> **CORRECTION, 2026-08-17.** An earlier version of this paragraph also claimed that "the markdown
> door flattens one level of nesting, so a list-item question written with nested options came out
> as three siblings", and used that to argue the structured door was the only way to pose a
> question. **That claim was false.** Checked structurally rather than visually, plain
> `zettel append "- Q\n  - A\n  - B"` produces exactly the ruled shape: an outer `list`, the
> question `list-item`, a genuinely nested `list`, and two option `list-item`s.
> `APPEND_MAX_LIST_NESTING = 1` has governed both doors identically since `b13ac977`, and neither
> door can set `kind=question` at creation time — so for this purpose the doors are equivalent.
>
> The error came from reading the *rendered* `zettel read` output, where the question and its
> options appear at the same visual indent, and inferring structure from it. **A rendering is not a
> structure.** The ruled shape is unaffected — it is still a list-item with a nested option list,
> for the containment reason above, which was checked against `CONTAINMENT` directly. Only the
> claim about which door can produce it was wrong.

Either door can pose the shape. The structured door (`append --blocks`) additionally takes an
explicit `parent` and enforces containment, refusing with "root cannot contain list-item", which is
useful when a fixture wants to be precise about parentage; the markdown door is what a person would
type.

Three shapes were possible. Two were rejected for the same reason: they spend policy to buy
structure. Changing `CONTAINMENT` to let a paragraph host a list is a core model edit with
editor-wide gesture consequences, made to serve a rendering feature, and it sits next to the still
open one-containment-policy question. Binding options to a question by a mark instead of by
parentage means the card hunts for its options by mark value, ordering needs its own answer, and
every asking agent mints one more mark per option — more policy, less structure.

**The list-item shape costs nothing new: no mark, no op kind, no island, no policy change.** And it
has a property worth claiming out loud, because it is the strongest available form of this slice's
central claim:

> **It degrades into exactly what a person would write by hand.** A bullet with sub-bullets is
> already how a question with options is spelled in plain text. So the shape reads correctly in
> `read --markdown`, in a git diff, and on any surface with no card rendering at all. The card is
> then purely additive rendering over a structure that is legible everywhere — which is what "the
> card is a reading, never a second truth" means when taken seriously.

That is measured, not asserted. Posing the shape through the structured door and reading it back
gives:

```
$ zettel append --blocks - <rec>   # list > list-item(question) > list > list-item × 2
$ zettel read <rec> --markdown
- Ship it now, or wait?
  - Ship now
  - Wait a week
```

Nothing in that output says "question". A reader with no cards loses the affordance and keeps the
content, which is the whole bargain.

The cost is two hops of parentage: an option's effective parent is the nested `list`, whose parent
is the question `list-item`. Every reader that resolves "which question is this an option of" walks
both, through the effective parent (a `parent` mark overrides the run's own field), never the run's
birth-time `parent`.

**A question with no `status` mark at all is open.** The asker is asked to set `status=open`,
but nothing enforces it and eventually an agent will pose `kind=question` without it. Every
reader treats *absent, or anything other than `decided`*, as open. There is no third state and
no repair pass: an unmarked question is a question nobody has answered, which is exactly what
open means.

All five are writable today: `zettel append --blocks` poses the structure, `zettel mark --set
<name>=<value>` sets each mark (`tools/zettel-cli/src/index.ts`'s `cmdMark`), and
`zettel read <dir> --block <handle> --marks` reads them back with a handle per mark.

The slice is a rendering and a tap. It adds no capability to the record.

### Marks the readers must learn to fold

`FOLDED_BY` (`tools/zettel-cli/src/index.ts:1523`) is the echo table that tells a writer whether
anything in this repo folds the name they just wrote. Today `--set kind=question` earns "no known
reader folds this mark", which after this slice would be a lie of omission.

Four entries land: `kind`, `recommended`, `chosen`, `status`.

`STRUCTURAL_MARKS` (same file, line 1518) is `blockType` and `parent` only. None of the four is
structural, so none needs an exemption and none may acquire one.

## The card

When a block carries `kind=question`, newsprint renders that block and its option children as a
card: the question text, the options in authored order with the recommended one labeled, the
asker's hand and the time they asked.

A decided card stays visible and honest: the chosen option marked, the hand that chose it, when.

Tapping a different option later is a new attributed act. Re-ruling is allowed and never silent.
The card always shows the current ruling and its hand.

### Singular is a property of the READING, not of the record

This sentence is load-bearing, and the question card is the first thing in this system to need it
spelled out.

**The record may lawfully hold more than one live `chosen` among an option set.** A ruling retires
every live `chosen` it can see across the sibling options — that is the writer being polite, and it
closes the sequential case: tap A, then tap B, and B is the sole winner.

**Write-time enforcement cannot close the concurrent case, and no amount of care makes it.** Two
seats on two replicas tap different options against the same base. Each retires every incumbent it
can see — which is none — and adds its own claim. Union merge delivers both, both are live, at
different offsets, and neither writer did anything wrong. That is not a defect in the builder; it is
the definition of the situation.

Retire-then-add (ADR 019) resolves competition over ONE span, because a retirement names an op id.
**Uniqueness across a SET of spans is not a register property.** No writer can enforce an invariant
over claims it has not seen.

So the resolution is read-time, and it is the same fold the model already uses one level up:

> **When more than one live `chosen` exists among a question's options, the ruling is the
> `pidCompare`-max across those sibling claims.** Deterministic, convergent, and identical on every
> replica — the same LWW ordering that decides a single span's winner, applied one level up to the
> set.

Two obligations follow, and both are gates:

- **The card and `read --marks` must resolve identically.** If they disagree, gate 6's parity is
  broken and the browser and the CLI hold two opinions about what was decided — which is the exact
  failure this slice exists to prevent.
- **The card renders the situation honestly rather than hiding it.** It shows the resolved winner as
  the ruling, and says that two hands ruled concurrently. What it must never do is show both options
  as equally chosen, or let a DOM query like `querySelector("[data-z-chosen]")` pick whichever node
  happens to come first — that is arrival order wearing a truth costume.

A concurrent ruling is not a corruption to repair. It is two people deciding at once, which the
record is entitled to remember and the reading is obliged to resolve.

"Other" stays in the card. It expands a small Preact-owned free-text form in a presentation-only
slot that the document renderer ignores. Opening the form writes nothing. Submitting appends the
entered text as a new ordinary option, chooses that option, marks the question decided, and files
the same attributed ruling thread and reply as an authored-option tap, all in one transaction and
without navigating to the comments pane. Cancelling leaves no record.

That is its distinction from editing. Editing changes the asker's shared option wording; Other
preserves every authored choice and adds the respondent's unlisted choice before selecting it.

### Where the card renders, and how it reads its marks

`#editor` is an opaque editor host (`tools/newsprint/ARCHITECTURE.md`, "The seam"): Preact may
create the host but never reconciles children after `@zettel/editor` mounts there. A card lives
inside the document, so it is rendered by `packages/view-dom/src/render.ts`, not by a `*-view.tsx`
chrome module.

There are two precedents in that file for a mark reaching the rendered element, and they are not
equally priced:

- `checked` is a **projected field** on `BlockNode` (`packages/projection/src/tree.ts:12`), threaded
  through the projector at roughly ten sites (`projector.ts:234,241,569,637,760,1064,1106`,
  `segment.ts:128,135,196,214,231,321,333,346`).
- `start` on an ordered list is read **at render time** from the doc:
  `attributesAt(doc, off)["start"]` in `syncOrderedListStart` (`render.ts:29-32`). `renderBlock`
  already takes the `doc` (`render.ts:325`).

Follow `start`. Four more optional `BlockNode` fields would mean four more ten-site threadings
through the projector, and the card needs the marks only to decide its own appearance — nothing
downstream of the projection needs to know a question is a question.

This is also what makes gate 6 cheap: the card and `read --marks` are then reading the same
`attributesAt` fold, not two derivations that agree by hand.

### How a button lives inside an editable page

The card renders inside `#editor`, which is a live contenteditable host (`mount.ts:721`). Anything
interactive in there has to answer two questions the rest of the page never asks: can the reader
still edit the words, and does clicking the control type into the document.

The answer is not invented here. The `checked` checkbox is already exactly this control — a
click-handled affordance inside the editable host — and its three pieces are the pattern:

- **The control is rendered non-editable, and carries its own hook.** `appendTaskCheckbox`
  (`render.ts:94-103`) sets `contenteditable="false"` and a `data-z-task-checkbox` attribute.
- **The click is claimed before the browser can place a caret in it.** `onClick`
  (`mount.ts:3398-3404`) identifies the control by that attribute, calls `e.preventDefault()`
  immediately, then runs the handler under `loop.runExclusive`.
- **The caret is put back by NAME, not by luck.** `toggleTaskCheckbox` (`mount.ts:1769-1782`)
  captures `before = resolveRange() ?? caretFallback(doc)` and passes `{ select: before }` into
  `dispatch`. The comment above `selAfter` (`mount.ts:1751-1758`) is explicit that the
  preserve-or-clamp fallback "is only right by luck" once an op changes how many positions precede
  the caret — a caller composing a structural op must say where the caret belongs.

So, for the card:

- **Question and option text stay ordinarily editable.** They are body blocks. Nothing about
  `kind=question` makes them read-only, and nothing may.
- **The tap affordance is a separate non-editable control beside the option text**, not the option
  text made clickable. An option's words are prose the asker can still fix after posing.
- **Tapping neither moves the caret nor types.** The tap dispatches three acts and names the
  caret's post-commit home, exactly as the checkbox does.

This is stated because the failure is invisible until it is in a browser: the first implementation
that does not have this written down will either make the options uneditable — losing the ability
to correct a badly-worded option — or make the buttons typable, and both get discovered after
merge. Gate 8 is the arm.

### Whose hand, and when

**The hand and the time come from different layers, because they are different kinds of fact.**
The earlier draft of this section assigned both to `blockCaptions` and separately assigned
rendering to `render.ts`, without saying how those two sentences meet. They meet like this:

- **The hand is record-derived.** The asker is the question marker id's `agent`; the choosing hand
  is the `chosen` mark op's own id `agent`. Both ids live in the `Doc`, so `packages/view-dom`
  renders the hand directly, with no extra input.
- **The time is a claim, and it lives outside the `Doc` on purpose.** `Doc` is `{ store, markOps }`
  — no timestamps — and `MarkOp` carries none either, so even "ruled at" is underivable there.
  Claimed times live in txn envelope `meta.time`. CLAUDE.md's rule that wall-clock time never goes
  inside Doc content is why this is design rather than oversight.

So the time is decorated by **newsprint**, from the `AttributionIndex` that
`blockCaptions(doc, index)` (`tools/newsprint/web/attribution.ts:115`) already builds from the
envelopes for every block on this surface. The card's time is one more consumer of that index — the
same way every block gets its caption — and emphatically not a second attribution path.

Threading a time map into `render(doc, tree)` would be the wrong fix, not merely an expensive one:
it smuggles envelope data into a function that is otherwise a pure projection of the document, and
it manufactures exactly the second attribution path this section forbids.

The choosing hand is read from the mark's own id and never from session state. Session state
answers "who is at this keyboard", which is a different question from "who made this record say
what it says", and the two diverge the moment anyone reads the record anywhere else.

## The tap

One transaction. Three acts.

1. `chosen` on the tapped option — **retire-then-add**, not a bare add.
2. `status=decided` on the question block — likewise.
3. A reply, in a thread anchored to the question block, carrying the chosen option's text and a
   mention of the asker's seat.

### Retire-then-add is not optional, and the browser does not do it today

Board row 47's ruling (2026-08-13). The `(type, span)` register takes the `pidCompare`-max, and
`pidCompare` compares agent **name** first. A bare `add` from a lower-sorting seat can never
displace an incumbent's claim — not "until they act again", ever — while the writing surface
reports success. ADR 019 is the way through: a `remove` that names an op id retires it
unconditionally, so it never has to outrank anything.

`Client.replaceMarkerMark` (`tools/collab-proto/src/client-core.ts:1002`) already implements
exactly this, in one transaction: retire every live claim of the name over the marker, then add
yours.

The browser's existing mark-writing path does **not** use it. `packages/view-dom/src/mount.ts:1777-1780`
toggles `checked` with a bare `addMark`, and `mount.ts:2463-2464` does the same. That is a live
instance of the row 47 class in the surface this slice writes in. The tap must not copy it. (The
`checked` toggle is a sibling defect, named here so that omission reads as scope, not as
ignorance — see Out of scope.)

### A tap on a dead option refuses

Two people, one record. Someone removes an option while the card sits on someone else's screen, and
the tap lands on a tombstoned block.

`buildQuestionRuling` refuses. It does not mark a dead option, and it does not fall back to some
other option. Absence refuses; it never substitutes. Gate 2's instrument already covers the other
half — a refused tap mints nothing, so the transaction directory is byte-identical — and the card
re-renders from the doc it already has.

**The liveness test is `isDeleted(doc, id)`, never `offsetOf(doc, id) === null`.** These are
different questions and the difference fails open here. `offsetOf` returns `null` for an id the doc
has *never seen*; a tombstoned id still resolves, to an exact collapse point
(`packages/model/src/anchor.ts:21` — "dead ref: exact collapse point"). So an `offsetOf(...) === null`
guard passes a removed option straight through and marks a collapse point.

`toggleTaskCheckbox` (`mount.ts:1774`) guards with exactly that `off === null` check. It is safe
*there* only because the line after it reads `attributesAt(doc, off)["checked"]` and bails unless
the result is a boolean — a second guard doing the real work. The tap has no such accidental second
guard, so it needs the correct first one. Do not copy the checkbox's liveness check; copy its
event wiring.

The refusal idiom exists on the CLI side to model the message on: `requireBodyBlock` /
`requireHandle` (`tools/zettel-cli/src/index.ts:90`, `tools/zettel-cli/src/handles.ts:78`) resolve a
handle through one shared refusal that throws **before** any durable id is minted, and name what
the caller should read to get a live handle.

### The mention is minted, not parsed

A mention is a void inline object with `props.seat` (`packages/marginalia/src/mentions.ts:7`, `MENTION_OBJECT`), and
`ReplyInputBlock` accepts `objects: [{offset, seat}]` directly (`comments.ts:147`).

So the tap constructs the mention structurally, from the question block's author. It does not
write `@seat` into text and hope `parseMentions` recognises it.

This matters because `parseMentions` only mints a mention for a seat in the caller's mentionable
set — the butler roster unioned with the seats in the doc. An asker who is offline and whose seat
the roster does not carry would silently get plain text instead of a summons. Minting from
authorship cannot fail that way.

`decideWake` reads the **envelope alone** (`tools/zettel-cli/src/watch/decide.ts:36-50`): parse the
JSON, take `mentionedSeats(env)`, no document loaded. `mentionedSeats` walks each op's
`insert.content` and recurses into slot runs (`mentions.ts:182-197`), so a reply splice into a
thread's `body` slot is visible to it. The tap's txn is therefore a wake by construction.

`decideWake` also skips any txn whose `agent` equals the watching seat. A seat cannot ring its own
doorbell — which is correct here and worth stating: an agent tapping its own question wakes nobody,
and should not.

## FINDING — can the browser mint all three acts in one transaction?

**Yes, and it needs a new composed builder to do it. No existing verb — in the browser or the CLI —
puts a thread and its first reply in one transaction.**

The premise this slice inherited was half right. `buildComment` mints the thread island and its
anchoring mark atomically (`packages/marginalia/src/comments.ts:78-92` — one `tx()`, an insert and
a mark). But thread-plus-**reply** is a different claim, and it is false today:

```
tools/zettel-cli/src/index.ts:473-481  (cmdComment)
    // MINT BOTH, THEN WRITE BOTH.
    const { file: rawFile, handle: thread } = c.comment(...)
    const rawReply = textArg ? c.replyMarkdown(thread, textArg, ...) : null
    writeTxn(dir, file);
    if (reply) writeTxn(dir, reply);
```

Two transactions, two files. The verb buys its whole-write property by minting both before writing
either — which is a real and deliberate property (a refused reply must not leave a permanent empty
orphan thread in an append-only record) but it is **not** what gate 2 asks for.

### The seam that does exist

`Client.edit(build, door, time)` (`client-core.ts:805`) — "General escape hatch: build any
Transaction against the current doc with a fresh allocator... One transaction, one claimed time."
Already used for edits the convenience verbs do not cover.

Every builder in `marginalia/comments.ts` is a pure `(doc, agent, alloc, ...) => Transaction`, and
`tx()` takes ops variadically. So composition is a matter of concatenating ops into one `tx()`.

### The one real obstacle, and its precedent

`buildReplyRich` resolves the thread through `bodyDocOf(doc, threadId)` (`comments.ts:248`). Inside
a single build callback, `doc` is the **pre**-transaction doc, which does not yet contain a thread
island the same transaction is about to create.

The repo already has the idiom for exactly this — apply the earlier op locally, build the rest
against the resulting doc, ship every op in one transaction:

- `buildAppendOps`: `const postDoc = apply(doc, tx({...}, splice))`, then marks and adoptions
  against `postDoc`, then `return { ops: [splice, ...markOps, ...adoptOps] }`
  (`client-core.ts:343-363`). Its own comment names the technique as "the same two-step
  buildReplyRich uses".
- `buildReplyRich` itself: `const postSlot = applyToSlot(doc, threadId, splice)` before its marks
  (`comments.ts:265`).

So the work is a named technique applied once more, not an invention.

### What this slice therefore builds

- `buildQuestionRuling(doc, agent, alloc, question, option, threadText)` in
  `packages/marginalia/src/comments.ts` — the two mark changes, the thread island, and the
  mention-carrying reply against the post-island doc, returned as one `Transaction`.
  Each mark change handles **both** cases: retire-then-add when a live claim of that name exists,
  and a bare add when none does. That is what `Client.replaceMarkerMark` already does — it filters
  live incumbents, retires each by name, and adds, so zero incumbents is a bare add and needs no
  separate branch (`client-core.ts:1002-1020`). Spelled out because `status` is the one that will
  routinely have no incumbent (see "A question with no `status` mark at all is open"), and two
  implementations left to guess will guess differently — one of them by refusing.
- `Client.rule(...)` in `client-core.ts`, a thin `commit()` wrapper, carrying its own door name.
- `Writer.rule(...)` in `tools/newsprint/web/writes.ts`, following that file's six-step shape
  exactly: `ensureFlushed()`, then `client.rule(...)`, then `postAndApply(file)`. Nothing about the
  tap earns an exemption from the write door — in particular `editor.observeIds` on the same txn,
  which is what keeps one seat from running two allocators.

The CLI gets the same builder behind a verb, because gate 6 compares the two surfaces and a
differential is only worth running when both sides can produce the state.

### The thread: a new one per ruling

The tap opens a **new** thread each time. It does not hunt for an existing one.

The alternative — reuse "the" thread anchored to the question — has no answer when a question
carries several, which it will as soon as anyone uses the "Other" affordance. Distinguishing the
ruling thread would need a fourth mark holding its handle. Threads are cheap; a fourth mark and a
disambiguation rule are not.

Consequence, stated so it is a decision and not a surprise: re-ruling a question produces a second
ruling thread. Each ruling is its own attributed act with its own doorbell, which is what the
record asked for. If thread clutter bites in use, the reconsideration is the `ruling=<handle>` mark,
and it can be added later without changing anything above it.

## FINDING — where the AGENTS.md convention lands

**In `bootstrap.ts`'s template, and in this repo's own `AGENTS.md`, byte-identically. Both, or
neither.**

`tools/zettel-cli/src/bootstrap.ts:42-70` holds `block()`, the template `zettel bootstrap` installs
between `<!-- zettel:agent-instructions:start -->` and `<!-- zettel:agent-instructions:end -->`
(constants at lines 12-13). This repo's `AGENTS.md` carries those same markers at lines 7 and 32.

The file's own comment (lines 31-41) is unambiguous about why hand-editing one is not an option:

> `upsertBlock` SPLICES between those markers, and AGENTS.md carries them, so a template that has
> drifted does not merely ship stale advice to consumers — the next `bootstrap --repo` run inside
> Zettel overwrites the canonical text with the stale text.

Editing `AGENTS.md` alone would be reverted by the next bootstrap run in this repo. Editing the
template alone would leave this repo teaching the old convention.

`test/bootstrap.test.ts` — "bootstrap does not rewrite the canonical instructions this repository
carries" — reds while the two disagree, so this is gated, not merely documented.

There is a second consequence worth naming: `agentInstructionsState` compares by **content**
(`bootstrap.ts:103`, `agentInstructionsState`). The moment the template changes, every already-bootstrapped repo reports
`stale` and its `zettel` invocations print the update nag. That is the mechanism working as
designed — it is how the convention propagates — but it means this change is visible in every
consumer repo on the next command, not only in ones that opt in.

### The paragraph

Added inside the markers, in both places:

> When you need a human decision, pose it as a question: one list-item saying the question in a
> single sentence, with a nested list of two to four options under it, and your recommendation
> marked. Do not bury a question in a paragraph. One question per list-item. The asker is the
> block's author — the ruling will mention you.

## Gates

Red-first throughout: each gate must be shown failing before its mechanism exists, and each must be
shown failing again for the **right** reason by deleting the line it guards. Liveness is measured at
gate granularity, not suite granularity — a neighbouring test absorbing the failure is a gate that
does not hold.

**1 — the mark is what makes a card. Two arms.**
A list-item with `kind=question` and a nested list of options renders as a card. The *identical*
structure without the mark renders as ordinary blocks.

**The negative arm is the whole gate, and the corrected shape makes it do real work.** Under the
list-item spelling, "identical structure without the mark" is *any nested list* — so this arm is
what stands between every bulleted list in every record and becoming a card. Build its fixture from
an **ordinary nested list taken from a real record**, not a synthetic near-miss constructed to fail:
a fixture built to be a non-question tests the fixture, while a list that was never about questions
at all tests the rule.

**2 — atomicity: one transaction, or none.**
The tap mints one txn file carrying all three acts. A tap that fails leaves the transaction
directory byte-identical. Shape as in `tools/zettel-cli/test/append-blocks.test.ts`, "a refused write leaves the txns
directory byte-for-byte as it was" — snapshot `readdirSync(join(dir, "txns")).sort()`, run the
failing tap, `assert.deepEqual` after.
Assert the count too: "one more file" is the claim, and a listing comparison alone cannot see two.

Second fixture, same instrument: **a tap on a removed option.** Remove an option, tap it from a card
rendered before the removal, assert the refusal and the byte-identical directory. Prove it reds by
swapping the `isDeleted` guard for `offsetOf(...) === null` — which must let the tap through and
write a transaction. A dead-option gate that stays green under that swap is testing nothing.

**3 — attribution comes from the record.**
The card shows the choosing hand, read from the `chosen` mark's own id. Reds when the render is fed
a session seat that differs from the mark's seat — which means the fixture has to make those two
differ, or the gate is decorative.

**4 — re-ruling retires by name. Two halves, and the second cannot be reached by clicking.**

*Sequential:* after two different hands choose in sequence, `attributesAt` shows the later act's
value regardless of seat-name ordering, and exactly ONE option carries `chosen`. Row 47's gate
inherited: the fixture needs a low-sorting seat acting last, or it proves nothing. Model it on
`tools/zettel-cli/test/mark-set-retires.test.ts` gates A and A2 — and assert on the **reading**,
never on the receipt. A receipt was what lied.

*Concurrent:* **construct** two ruling transactions against the **same base doc** — two allocators,
two seats — and apply both in **both orders**. Assert the card and the CLI agree on one winner: the
same winner, in both orders, on both surfaces.

This arm cannot be built by clicking, which is precisely why it is the one that matters. A test
driven through the UI can only produce the sequential case, and the sequential case is what a
write-time fix already satisfies. **Only the constructed concurrent case tests the merge** —
convergence being necessary but not sufficient.

**5 — the wake fires, end to end.**
A real `zettel serve` (the newsprint e2e harness already spawns one — `tools/newsprint/e2e/harness.ts`)
and a real `zettel watch` on the asker's seat. The tap happens in the browser; the watcher receives
the mention. Not a unit test of `decideWake` — that would prove the envelope is well-formed, which
is gate 5's premise rather than its claim.

**6 — CLI parity, differential.**
What the card shows equals what `zettel read <dir> --block <handle> --marks` reports for the same
record: question status, chosen option, choosing seat. Run against the same record, both directions
(a state the CLI produced, and a state the tap produced). This is the gate that stops the browser
and the CLI from developing two opinions about what was decided.

**7 — reading never writes.**
Rendering cards over a record leaves `txns/` byte-identical. Only the tap writes. Same instrument
as gate 2, opposite claim.

**Every gate below that renders into `#editor` carries a reconcile pass.** A rendering gate that
never reconciles tests the birth, not the life. This is a fixture axis, not an optional extra: at
least one reconcile over an **unchanged tree** in every such gate, because a decoration that is
built correctly and then swept away by the next keystroke passes every construction-only test ever
written. It costs one line per gate. It is the same lesson as the composition window and the stale
range — the suite exercised construction and never occupancy.

**8 — the tap is a control, not text. Two arms.**
Tap an option button inside the live editor and assert both: the caret did not enter the option
block, and the block's text is unchanged. Then the arm that proves it is a real constraint — place
the caret in an option, type, and assert the text *does* change. Without that second arm the gate
passes just as well against options rendered read-only, which is the other half of the failure this
gate exists to catch.

Browser-level, not a unit test of the click handler: `preventDefault` and caret restoration are
claims about what the browser does with a contenteditable host, and only the browser can refute
them.

## Out of scope, named

Stated so that omission reads as decision.

- **Multi-select.** A ruling still chooses exactly one option. An Other response first becomes an
  ordinary option and then becomes that single chosen value; it is not a second parallel choice.
- **Register rendering for other kinds** (`kind=ruling`, `evidence`, `caveat`). Siblings, own
  slices. This slice ships one kind because the tap is what buys the fatigue back.
- **The fold / skim mode.** Sibling.
- **Any change to how threads are stored.** The ruling reply uses today's comment mechanism and
  migrates with it when threads leave the sequence.
- **Agent-side auto-posing conventions** beyond the AGENTS.md paragraph above.
- **A question posed inside a thread reply does not render as a card.** `islandRenderCtx.renderBlock`
  (`packages/view-dom/src/render.ts:124`) hands island view facets a renderer with no `doc`, so
  nothing inside an island slot can read marks at render time. This is a decision, not an
  oversight, and it is correctly shaped: a question in the margin is conversation, and the card is
  a document affordance. Recorded here so the first person to try it reads a ruling instead of
  filing a bug.
- **Fixing `checked`'s bare `addMark`** (`mount.ts:1777-1780`, `2463-2464`) and its
  `offsetOf(...) === null` liveness guard (`mount.ts:1774`). Both are real, and the first is the
  same row 47 class this slice's gate 4 is about — but they are a different mark on a different
  gesture, and folding them in would make gate 4 ambiguous about which defect it closed. Filed,
  not fixed.

  Note the checkbox therefore appears in this spec wearing two hats, and they must not be
  confused: its **event wiring** is the pattern to copy (see "How a button lives inside an editable
  page"), its **mark write and liveness guard** are the patterns not to.

## Sequencing

After the three-pane chrome (shipped), on the current comment mechanism. Independent of
record-links and of structured-writes slice two.

Does not wait for `threads-leave-the-sequence`, and must not make it harder: the card renders from
marks on body blocks, which the inversion does not touch. The one thing this slice adds to the body
is nothing — no island, no op kind — which is the property that keeps that promise.

## Version

**Minor. 0.20.0 → 0.21.0.**

The AGENTS.md test is novelty, not visibility: minor when a reader of the help text has something
new to learn or unlearn, patch when the tool now does what its help already said.

Two things here are new to learn, and neither is a bug fix:

- `zettel mark --set kind=question` changes meaning. Today its receipt says "no known reader folds
  this mark"; after this slice it names a reader. The invocation is the same and the outcome is
  different — `FOLDED_BY`'s whole purpose is that a mark nobody folds must not wear a clean
  receipt, and four names cross that line.
- `zettel bootstrap` installs a template that teaches a convention it did not teach before, and
  every already-bootstrapped repo reports `stale` on its next command as a result.

The new ruling verb is additional surface on top of that, and would carry the minor on its own.

Nothing here is a patch masquerading as a minor: no part of this slice makes an existing verb
finally do what its help text already claimed. The changelog entry lands in the same commit as the
bump, per `tools/zettel-cli/CHANGELOG.md`'s own rule.
