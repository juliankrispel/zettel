# Change awareness — design

Date: 2026-09-18 · Revised 2026-09-21 after spec review · Status: awaiting re-review
Design source: Paper file "Colophon quiet", page "Change awareness — Sep 18" (boards 01–08)
Surface: the Newsprint zoom shell (`tools/newsprint/web/.shell/zoom/`), the page Colophon loads.
Touches: `2026-09-07-zoom-shell.md` §2 (levels), §3 (Level 0), §7 (news versus debt);
task-board rows 135, 149, 159, 164.

## The quiet contract

1. **One ledger.** Every mark is a projection of the attention ledger; reading writes nothing.
2. **Nothing in the top bar counts in print.** The state dot's sentence carries the number.
3. **The pill speaks for this page only.** No other record may take that slot.
4. **The shelf states, never announces.** Marks and one short meta at rest; the sentence on hover.
5. **No list page.** A sequence is a line; the library is the list.

## Why

A reader working in one record has no quiet way to learn that other records moved. The shelf shows
an owed dot and nothing else; the state dot speaks only for the record you are on. This design
makes the shelf say what moved, and lets a reader walk another record's changes when they choose
to — without a second ledger, a second list, or a notice that interrupts.

**Nothing retired by the zoom shell comes back.** There is no changes panel and no cross-record
notice. The library (the sidebar, per the 2026-09-10 amendment) says more; §2's level −1 already
promises "records: title, when it last moved, a dot".

## The law this design obeys

**ONE LEDGER.** The device already records what this reader has seen, per record and seat, in
IndexedDB (`attention-persistence.ts`: `initialized` meta plus read transaction filenames; scope
is `[record, reader]`). Every mark in this design is a **projection of that ledger** against what
the server reports. No second store of "what I have seen" is created, because two watermarks
drift (`main.ts` "ONE LEDGER", row 149, row 164).

Collapse state for sections is a **preference**, not a ledger, and may live in localStorage.

## Decisions

1. One spec, five slices, each with its own plan and merge, in order.
2. Marks are a projection of the attention ledger (see above). Reading writes nothing to the record.
3. **Reaching the changed passages clears the mark**, exactly as it clears the in-record dot.
   **Dismiss** clears it deliberately. **Opening writes nothing**, so the shelf and the stepper can
   never disagree. (Supersedes the 2026-09-18 "opening clears" ruling, which assumed two ledgers.)
4. **"Changed" = text or title transactions by seats other than the reader that the ledger has not
   marked read.** Replies and threads never count; they are the state dot's news. Your own
   transactions never mark a record.
5. **"New" = this device has never opened the record** (no `initialized` meta for its scope). On a
   device with no ledger at all, every record the server lists is written as seen, so a fresh
   install starts quiet.
6. **Marks:** ○ new, ● changed (ink), ● waiting on you (obligation). Identity hues are never used
   for state. Titles stay plain ink.
7. **The shelf stays quiet:** no carets at rest, no raised selected row, one line per record. What
   moved, and when, appears on hover and keyboard focus, and to screen readers.
8. **Sections** (one level) come from `shelf.zettel`, collapsible per device. Nesting waits for
   real use. Titles are **not** rewritten to drop a section's name: the shelf shows the record's
   title, so searching by what you see finds it.
9. **Nothing in the top bar counts anything in print.** The single state dot stays (§3); its
   sentence gains the cross-record fact and remains its accessible name and tooltip.
10. **No cross-record notice in the pill.** The pill speaks for this page only (§7). Other records'
    news lives on the shelf and in the dot's sentence.
11. **Search and New record stay in the sidebar** (row 135); no persistent toolbar (§3).
12. **Staff leaves the sidebar footer.** This spec does not keep the `#staff` route alive; row 159
    retires the staff view in favour of the discs popover, which exists (`zoom/people.ts`).
13. **Record mentions render inline in reply bodies**; no "Open <record> →" action.

## Slice order

| # | Slice | Depends on |
|---|-------|------------|
| 1 | Server activity summary + shelf marks and sections | — |
| 2 | Change stepper, started from a shelf row | 1 |
| 3 | The state dot's sentence | 1 |
| 4 | Pill: reply review wording and priority | — |
| 5 | Record mentions in replies | — |

---

## Slice 1 — Activity summary, shelf marks, sections

### Server

`/.shelf/state` gains, per record:

```ts
interface RecordActivity {
  /** Text/title transactions, newest last, capped at 50: the files the ledger is compared with. */
  readonly edits: readonly { readonly file: string; readonly seat: string }[];
  /** True when the cap hid older ones, so the client never reads "50" as "all". */
  readonly truncated: boolean;
  /** Seat of the latest title change, or null. Drives "renamed this record". */
  readonly retitledBy: string | null;
  /** Seat that wrote the record's first transaction. */
  readonly createdBy: string;
}
```

- Computed by the state sweeper in the pass that already loads each record for
  `RecordConversation`. No new loading, no new process.
- **Filenames, not counters**, because the ledger stores filenames (`attention-persistence.ts`).
- A transaction counts when it touches body or title positions; one that writes only reply or
  thread content is excluded.
- **One function with `zettel_read {since}` (row 170).** The scan that walks a record's
  transactions after a point, classifies each as body/title or margin, and stops at a cap is
  written once, in the CLI, and both callers use it:
  - this summary maps its result to `{file, seat}` pairs;
  - row 170's read maps the same result to changed blocks and turns.
  - **The cap and `truncated` are the same constant and the same meaning in both.** A caller that
    sees `truncated` knows older changes exist and must not read the list as complete.
  - Row 170 is unbuilt, so slice 1 writes this function and row 170 consumes it. Its tests cover
    both mappings, so the second caller cannot drift.
- An unreadable record yields `UnreadableRecord` (a reason), never a zeroed summary.
- Types live in `shelf-state-kernel.ts`, so the butler's zero-dependency gate holds.

### Device: the projection

New module `zoom/record-marks.ts`. Pure functions over (activity, ledger state):

- `isNew(record, ledger)`: no `initialized` meta for `[record, reader]`.
- `isChanged(record, ledger, reader)`: some `edits` entry whose `seat !== reader` is not in that
  record's read files.
- The shelf reads every scope's read files once per paint from IndexedDB, not per row.
- **Storage unavailable** (private window, refusal): the projection reports `unknown`; no marks
  are drawn and the dot's sentence omits the cross-record clause. It never degrades to "all new".
- **Server without `activity`:** no marks. It never falls back to `active` times.

### Shelf (`documents-view.ts`, `sidebar.ts`)

- **Sections** from the arrangement the server already serves. Resolved members sit under their
  section's small-caps label; ambiguous and dangling members do not. Ungrouped records sit below a
  hairline, in the existing activity order. Titles are shown in full.
- **Collapse** per device (`colophon:sections:v1`), caret on hover and keyboard focus only. A
  collapsed section shows its count and rolls up its members' marks.
- **Rows:** title, then two fixed 16px columns — activity (○ new, ● changed) and waiting
  (obligation ●). No carets on rows; the selected record is semibold, not raised. Each mark has an
  `aria-label` ("New", "Changed", "Waiting on you").
- **A changed row prints, at rest, the changer's 16px disc followed by the short time** it last
  moved ("8m"), using the server's observed `active` — the disc vocabulary of §3, at the size the
  shelf can carry. The row prints no time today (`documents-view.ts` renders the title alone), so
  this slice adds it and delivers §2's level −1 promise ("title, when it last moved, a dot").
  - The disc says *who*; its presence says *changed*. The ink ● is therefore not drawn beside a
    disc — it would say the same thing twice — and remains for the case with no single changer: a
    collapsed section's roll-up, and a record changed by seats the shelf cannot name.
  - Several changers: the most recent seat's disc, and the sentence names the rest.
  - ○ (new) and the obligation ● (waiting on you) keep their own columns and are never replaced.
- **On hover and keyboard focus**, the row states what moved and when in words: "Alex changed this
  · 8m ago", "nik created this · 2m ago", "Nik renamed this · 1h ago", "Alex and Nik changed this
  · 8m ago". That sentence is also the row's accessible description, so the disc is never the only
  carrier of who.
- **Staff** leaves `footer.zoom-sidebar-foot`. `shell-zoom-staff.e2e.ts`'s entry step is rewritten
  or retired with row 159; this slice does not add a replacement door.

Out of scope: creating, renaming or filling sections from the UI. You arrange `shelf.zettel` as a
record.

---

## Slice 2 — The change stepper

- A shelf row with a changed mark offers **Show changes →** on hover and keyboard focus (the same
  affordance that reveals the sentence). There is no list page: row 164 ruled that a sequence is a
  line, not a place, and the shelf is already the list.
- Choosing it opens the record and puts one line in the pill's slot:
  "Alex changed this passage · 1 of N · Next change ↓ · Close changes".
- Changed passages carry a rule in the left gutter. The set is built from the record's own
  transactions against the in-record attention ledger — the same ledger the shelf projected, so
  the counts agree by construction.
  - **Correction, 2026-09-22 (built).** This section first said "from `buildChangeActs`". It
    cannot: `web/changes.ts` is on the zoom entry's FORBIDDEN list
    (`.shell/zoom/fence.test.ts`), because importing it pulls the classic surface's chrome graph
    in beside the reading page. The shared primitive underneath it is what this uses instead —
    `footprintOf` from `@zettel/marginalia`, which `changes.ts` is itself built on — so there is
    still one derivation of "which blocks did this transaction touch", and no fence is broken.
- **Next change** moves through the record in document order. Reaching a passage marks its files
  read, which clears the shelf mark when the last one is reached; nothing else writes.
- **Close changes** ends the line and writes nothing.
- A **Dismiss** action on the row (second level, beside Show changes) marks the record's current
  edit files read without opening it. It never marks replies read and never clears owed.
- Only one review owns Next: starting reply review ends a change review, keeping the reader's place.

---

## Slice 3 — The state dot's sentence

§3's single dot stays, and stays unprinted. Its accessible name and tooltip gain the cross-record
clause when there is one:

- "1 answer since you last read · 1 waiting on you" (unchanged, this record)
- "… · 2 records changed" appended when the projection counts records other than this one.

Activating the dot still zooms to the first thing it counts, which remains this record's news; the
cross-record clause is a statement, not a destination, because the shelf is one keystroke away.
No counts are printed, no button is added, and the top bar gains nothing.

---

## Slice 4 — Pill: reply review wording and priority

The floating slot shows one thing at a time, for **this page only**:

1. The save-failure line (`#zoom-line`, existing).
2. An active review (replies or changes).
3. "↓ N new replies" for this record (existing).

A lower item waits and returns when the slot frees, so a review paused by a failure resumes where
it was. The order is a pure function (`pillFor(state)`), unit-tested. There is no fourth level:
other records never take this slot.

Reply review's line becomes **"Reply n of m · Next reply → · Close review"**. Close review is new
and keeps the reader's place. The sequence is fixed when review starts; replies arriving during it
raise the count but do not join the sequence (row 164's derivation is unchanged).

---

## Slice 5 — Record mentions in replies

- Reply bodies (`zoom/conversation/view.ts`, `blocksToHtml`) scan `[[name]]` with the editor's own
  scanner and resolver (`linksInBlock`, `outcomeFor`, the served shelf).
- **Resolved:** the bracketed text renders as an underlined mention (1px `--ink-muted`, body ink),
  opening the record through navigation-without-reload. Brackets are not shown.
- **Dangling or ambiguous:** the literal text with brackets, with the editor's existing hover
  explanation. Never silently linked.
- No alias syntax. No "Open <record> →" action.

---

## Testing

- **Unit:** the projection (new, changed, own seat ignored, fresh-device baseline, unavailable
  storage → unknown, `truncated` honoured); the sweeper's classifier excluding reply and thread
  transactions; section roll-up; `pillFor` priority; mention rendering for resolved, dangling and
  ambiguous names.
- **E2E (Chromium; WebKit for shelf and pill):** shelf marks asserted by `aria-label`, never by
  colour; hover sentence; collapse; stepper from a shelf row through to the mark clearing; reply
  review's Close; a save failure pausing and resuming a review.
- **Every slice:** the shell typecheck ratchet may only shrink; CLI version bump plus CHANGELOG
  entry; a browser check at 1440 and 768 before claiming done.

## Known gaps, named rather than forgotten

- **The shelf learns nothing without a navigation.** State is fetched on mount, on a record swap,
  and when a record is created or archived — there is no poll and no subscription, so a record
  that changes while the reader sits on one page stays unmarked until they move or reload. Found
  on screen 2026-09-22. (Slice 4's text once said the pill was "driven by the existing shelf-state
  poll"; no such poll exists, and that clause was wrong when written.) The cheapest honest fix is
  to re-ask when the window regains focus.
- **The row's float is desktop-only.** It opens on hover and on keyboard focus; a touch reader
  never sees it, so "Show changes" and "Dismiss" have no touch path. The marks themselves still
  paint at rest, so touch informs but cannot act. Deferred by the owner, 2026-09-22 — desktop
  first. The shell's existing answer to this shape of problem is
  `@media (hover: none) { … opacity: 1 }` (zoom.css, the reply control), and the likely fix is to
  make the mark column itself a target on coarse pointers.

## Ruled: reviewing is not accepting

Owner's ruling, 2026-09-24. The walk used to mark each passage read AS IT ARRIVED -- "reached is
read". That made two things true that should not have been: stepping BACK over a passage consumed
it, and leaving a walk halfway was a silent decision, clearing whatever had scrolled past.

Now walking marks nothing. One deliberate act -- accept -- clears the whole walk, INCLUDING the
passages the reader chose not to visit: "I have reviewed these" is a statement about the record's
changes, not a log of which ones were scrolled to. Leaving without accepting leaves every mark
exactly as it was, so an interrupted review starts again rather than half-vanishing.

The walk therefore offers four gestures, all of them glyphs with named accessible labels: back,
next, accept, and leave. Only accept writes.

## Ruled: the walk shows what you have not read, never history

Owner's ruling, 2026-09-24, on a question that had been opened more than once. Re-opened
deliberately, because the ground had moved: the diff reading now exists as a general capability
(`read --changes`, `zettel_read {changes}`), so "show me what alex changed last week" costs a UI
rather than an engine.

**It stays out of the walk anyway.** There are two questions, and they are not the same one:

| | scope | what reading it does |
|---|---|---|
| "What is new for me?" | the attention ledger's unseen files | CONSUMES it — reaching a passage marks it read and it stops asking |
| "What happened to this passage?" | a person, a time, a named write | consumes nothing — ask again tomorrow, same answer |

Conflating them is what makes a version-history surface feel like an inbox and an inbox feel like
an audit — the inbox this shell refused (row 164). The walk reads as well as it does *because* it
shows only what this reader has not seen, and empties as they read.

**History is already answered**, by the CLI and the MCP door, which take a named set of writes and
render the same reading. That is the door for it; the browser does not need a second one.

**If it is ever wanted in the browser**, the entry point is the PASSAGE ("what happened here"), not
the shelf and not the walk, and three things must hold: it marks nothing read (borrowing the walk's
"reached is read" would let browsing the past clear your unread marks); it lists writes, bounded by
the scan cap, rather than growing into a timeline of the document; and it renders through
`diffReading`, or the doors drift.

## What this design does not do

- No cross-record list page, panel or inbox (§3, row 164).
- No printed counts or added buttons in the top bar (§3, decision 9).
- No notice about another record while you write (§7, decision 10).
- No second ledger (the law above).
- No title rewriting on the shelf (decision 8).
