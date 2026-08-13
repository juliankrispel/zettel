# The changes pane

**Date:** 2026-08-13
**Status:** accepted
**Scope:** `tools/newsprint` only. No model changes, no record bytes, no CLI surface. Reading stays
a read: nothing in this slice writes to the record, ever.
**Net effect:** the app ends this slice with **one dock, two occupants, one lane mark** — and four
shipped surfaces retired.

## Problem

Documents change constantly and there is no good way to follow what changed and when. The app
already spends four separate surfaces on that one question, and none of them answers it:

- **The time machine** (`scrub-*`) shows *states*, not changes. You stand at position N and see the
  whole page as it was; finding what moved means diffing forty positions by eye, with the fade
  evidence disappearing as you go. It also cannot answer "since when?" — you must already know the
  seq you want. Tried in anger, it is the wrong instrument for the question.
- **The attribution avatars** (`attribution-view.tsx`, L1) answer *who wrote this block*, hover-only,
  for the deepest hovered block. Information you can only find if you already suspect it is there,
  and it leads nowhere once found.
- **The attention panel's "Still unread" section** counts what changed — *"1 revision"* — a
  count-shaped row that is true and says nothing about what happened.
- **`read --since`** (CLI) gives a causal diff, but it is a diff and it needs a seq.

Meanwhile the two questions a reader actually has — *what do I owe?* and *what happened to this
document?* — are mixed together in one bell with one badge that sums them.

## Rejected

**Redline on the live page** (prototyped). Insertions washed, kills struck in place, change bars in
the lane. It reads beautifully and it is more app: a second reading mode over the document, its own
entry decision, its own dismissal, deletions appearing inside prose people are trying to edit. The
document should stay the document.

**A separate digest page or strip** (prototyped). A third chrome for a question the docked pane
idiom already fits, and one more place for the unread count to disagree with the bell.

**Keeping the time machine as a drill-down from the pane.** Defensible, and still one whole
surface — a strip, a mode, a render path, a fade — retained "just in case" for a question the
pane's own before/after excerpt already answers. That is exactly the complexity this slice exists
to remove. `Store.docAt`/`logTxnAt`/`logKeys` survive as **model reads** and gain their real
consumer here; the scrub *UI* does not.

**A `lastSeenSeq` watermark as the reader-local anchor.** This was the author's own earlier
proposal and it is **wrong for this system** — `attention-persistence.ts` already refuted it in
prose: the ledger stores *stable transaction filenames*, and *"arrival indices are deliberately
absent: they are reconstructed on every boot and cannot identify a late-merged offline transaction
across reloads."* A seq watermark silently swallows exactly the transaction that arrives late with
a low sequence. The anchor is a **set of read files**, and it already exists.

## Design

### One dock, two occupants

The Margin pane (`#pane`) is not duplicated. The dock — its fixed frame, its
`--pane-effective-width`, its layout reservation at 72rem, its rail displacement rules — is
**one** piece of geometry with **two** possible occupants: the Margin (people talking about the
document) and Changes (the record talking about the document). Opening one closes the other. The
pane header names the occupant.

Rationale, stated because it is the single largest simplification here: that geometry is already
the most incident-prone code in the chrome (the rail/dock breakpoint band and its buried-index bug
are commented in `newsprint.css` at length). A second dock doubles that surface. One body class
governs the reservation; only the pane's *contents* fork.

### The pane is one time-ordered ledger

Newest act first. No tabs, no sort control, no mode selector — a tab strip with one live option is
furniture, and a mode implies a persistence question ("does it stick, per record or globally?")
that not having modes deletes.

An **act** is a transaction rendered as a human act, not as a transaction:

- **who** — the minting seat, from `claimsFromFiles`/`buildAttributionIndex` (`attribution.ts`);
  agents italic via `agentShaped`, humans small-caps, as everywhere else.
- **what** — `classifyTxnActivity` (`activity.ts`), whose kinds are already
  `comment | reply | resolve | revision`, phrased with `activityNoun`.
- **where** — the blocks the transaction touched, via `footprintOf`, named by their nearest heading
  and handle.
- **why** — the `-m` message when the writer claimed one (structured-writes), rendered as the
  writer's claim, never as fact.
- **the ink** — a before/after excerpt built from `Store.docAt` at the act's own position, with
  insertions and kills shown *inside the pane*. This is where redline lives.
- **when** — `formatClaimedTime`, with unclaimed times rendered as unclaimed. Order is arrival;
  time is a claim. The panel already says this on its face and the pane repeats it.

A rule across the list marks **where you were last** — the boundary between unread and read acts,
not a timestamp.

### The anchor already exists, and it is not ours to invent

The pane consumes `AttentionReadLedger` (`attention-persistence.ts`) unchanged: IndexedDB, scoped
by record address and reader seat, storing stable transaction filenames, never written to the
record. Consequences that follow and must be preserved:

- **Unread means "file not in `readFiles`"**, so a late-merged offline transaction is unread when
  it arrives, whatever sequence it carries.
- **Your own writes are never unread** — `markOwnArrivalRead` already holds this, and the pane
  inherits it. Your acts appear in the history; they never appear as unread.
- **Visible-read tracking still applies** (`attention-read.ts`): scrolling a block into readable
  view acknowledges its arrivals. The pane's own excerpts are *not* the block — rendering an act in
  the pane must not acknowledge it. That is a gate, not a note.
- **One ledger, two consumers.** The bell and the pane read the same set. Two watermarks would
  drift, and each would then lie about the other. This is the rule the slice must not break.

### Scope is a state, not a mode

Clicking a block in the page scopes the pane to that block's acts and says so in a dismissible
line ("Showing the epoch-mismatch row — 3 acts · show all"). Clicking the same block again, or the
line's control, unscopes. This is exactly how the Margin already behaves: you do not choose "thread
mode", you click a comment.

Selecting an act in the pane lights its block on the page in the existing passage wash
(`--paper-passage`) and scrolls it into view. The page acquires no other treatment: **no redline
ink on the document.**

### One lane mark, three depths

The left lane currently holds the L1 attribution avatar. It gains states instead of a neighbour:

| Depth | Shows | Meaning |
|---|---|---|
| Resting | a hairline rule | this block has a recorded hand |
| Lit (amber) | the same rule, lit | changed since you last read — reader-local, clears with the ledger |
| Hover | the seat's initials — today's pill, unchanged | who |
| Click | scopes the pane to this block | why |

**The avatar retires as a separate feature, not as a claim.** Its geometry gates travel to the
merged mark rather than lapsing — in particular the blockquote offset rule (a real bug fix about
where a pill sits beside an indented block) and the sub-760px fallback where the lane collapses and
the mark moves above the block. The amber state needs that narrow-viewport answer too, which today's
tick does not have. Rewriting an assertion is fine; letting it go vacuous because its subject was
renamed is the counted-red lesson in reverse.

**The lit state is pane-scoped by default.** A heavily worked record would otherwise open as a
column of amber, which is noise rather than information.

### The attention panel keeps what is owed, and gives up what merely happened

| Section today | After |
|---|---|
| **Needs you** (mentions of your seat) | **stays** — an obligation, not a history. It clears when you *answer*, not when you *read*, and it carries other records' obligations, which this pane must not know about. |
| **Working now** (presence) | **stays** — the present, not the past. Never enters the pane. |
| **Still unread** (activity) | **retires into the pane**, with its per-row unread derivation. |
| Roster context (*Present now* / *Wrote here before*) | **stays.** |

**Two badges, two meanings.** The bell counts obligations; the pane's masthead glyph carries its
own dot for unseen changes. Today's bell label sums two unlike things with a parenthetical
(*"2 unread, including 1 mention of you"*); afterwards each number means exactly one thing.

Note for the implementer: the panel's unread-per-row derivation has already been wrong once by
arithmetic on counts instead of reading the ledger, and `attention-panel.test.ts` carries the
comment explaining why the first two attempts at that gate proved nothing. Moving the derivation
means moving *that* lesson, not just the rows.

### Revert

Out of scope, with its place reserved: the selected act shows a disabled control, labelled as a
later slice. Doctrine already banked and unchanged — **revert is an attributed counter-write, never
history rewriting.**

## Retirements

- `scrub-control.tsx`, `scrub-mode.ts`, `scrub-render.ts`, `scrub-fade.ts`, `scrub-strip.ts`,
  `scrub-strip-model.ts`, `scrub-strip-view.tsx` and their tests; the `#scrub-open` masthead glyph
  and its CSS.
- The standalone attribution avatar mechanism (`data-attribution-avatar` and its hover class),
  absorbed into the lane mark.
- The attention panel's "Still unread" section.

`Store.docAt`, `Store.logTxnAt`, `Store.logKeys`, `footprintOf`, `classifyTxnActivity`,
`attribution.ts`'s index and captions, and the whole `attention-persistence`/`attention-read`
ledger are **kept and reused**. This slice deletes surfaces, not capabilities.

## What this does not fix

- **The CLI has no equivalent reading.** `read --changes` is deliberately not in this slice
  (Newsprint-only delivery). When it comes, it needs a reader-local read-set of its own with the
  same *shape* as the browser ledger — a set of transaction filenames keyed by record and seat,
  outside the record. Named here so nobody reaches for a seq.
- **Cross-record change** stays with the shelf's fresh-ink column; the pane is about this document.
- **Agent-versus-human at a glance** (the roadmap's agent register) is not delivered. The pane names
  every hand in words; the lane still requires a hover. That is an addition, not a subtraction, and
  it is held out on purpose.

## Gates

Red-first on every gate. Mutation checks are measured **at gate granularity** — a neighbouring test
absorbing the failure is how a decorative gate hides.

1. **One ledger.** Marking changes read in the pane clears the bell's matching unread rows, and
   acknowledging in the bell clears the pane's — because both read one set. Negative arm: answering
   a mention does **not** mark the document's other acts read.
2. **Your own acts are never unread**, and still appear in the history.
3. **The pane's excerpt is not the block.** Rendering an act whose block is off-screen does not
   acknowledge it; the visible-read tracker still requires the block itself.
4. **A late-merged transaction is unread on arrival**, whatever sequence it carries. This is the
   gate that fails if anyone reintroduces a seq watermark.
5. **Scope is a state.** Clicking a block filters the ledger and announces it; clicking again
   restores the full list. No persisted mode across opens — assert the pane opens unscoped.
6. **One dock.** Opening Changes closes the Margin and vice versa; the layout reservation is
   applied exactly once; the rail is not buried in the dock/rail breakpoint band.
7. **The lane mark's geometry claims survive the merge** — the blockquote offset case and the
   sub-760px fallback assert against the merged mark, in both resting and lit states.
8. **Times are claims.** An unclaimed time renders as unclaimed, never faked; the pane states that
   order is arrival.
9. **Reading never writes.** Over a full open/scroll/scope/mark-read cycle, the record's transaction
   directory is byte-identical.

Mutation checks: derive unread by count arithmetic instead of the ledger → gate 4 red. Let the pane
render acknowledge arrivals → gate 3 red. Apply the dock reservation for both occupants → gate 6
red.

## Files

- `tools/newsprint/web/changes-pane.tsx` — new: the ledger of acts, the scoped line, selection
- `tools/newsprint/web/changes.ts` — new: acts derived from txn files (`classifyTxnActivity` +
  `footprintOf` + attribution claims + `docAt` excerpts); DOM-free and unit-tested
- `tools/newsprint/web/attribution-view.tsx` — the lane mark gains states; avatar mechanism absorbed
- `tools/newsprint/web/attention-panel.tsx` — "Still unread" removed; badge counts obligations only
- `tools/newsprint/web/main.ts` — dock occupancy (one class, two occupants), pane wiring
- `tools/newsprint/web/newsprint.css` — lane mark states, scoped line, `#scrub-open` removal
- deletions as listed under **Retirements**
