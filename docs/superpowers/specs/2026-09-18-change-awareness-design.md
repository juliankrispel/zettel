# Change awareness — design

Date: 2026-09-18 · Status: approved in conversation, awaiting spec review
Design source: Paper file "Colophon quiet", page "Change awareness — Sep 18" (boards 01–08)
Surface: the Newsprint zoom shell (`tools/newsprint/web/.shell/zoom/`), the page Colophon loads.

## Why

A reader working in one record has no quiet way to learn that other records moved. The zoom shell
today has one per-record state button ("N updates for you") and an owed dot on the shelf; nothing
says "Alex created Release notes" or "two records changed while you wrote". This design adds
cross-record change awareness without adding noise: marks on the shelf, one navbar destination,
one pill notice, one review panel.

**This reverses one earlier decision.** `2026-09-07-zoom-shell.md` retired the changes panel. This
design brings back a *cross-record* "Recent changes" panel (slice 2). The per-record classic changes
card stays retired.

## Decisions (ruled 2026-09-18)

1. One spec, five slices, each with its own plan and its own merge to local main, in order.
2. Seen state is **per device** (localStorage), like the reply review queue.
3. The navbar entry reads **"Changed records · N"**; a new record counts as changed. The pill and
   the panel keep "new" and "changed" apart where it matters.
4. **Opening a record clears its mark.** Unseen passages stay reachable through the stepper.
5. **"Changed" = text or title edits by any seat except the reader, agents included.** Replies and
   threads never count; they are "unread replies". Your own edits never mark a record.
6. **Close vocabulary:** × for notices; words ("Close review", "Close changes") for reviews. The
   existing save-failure line keeps its Dismiss.
7. **A paused review resumes when the failure line clears.** The failure line gains no action.
8. **Shelf grouping is sections** (one level), collapsible per device. Nesting waits for real use.
9. **Marks:** ○ new, ● changed (ink), ● waiting on you (orange). Titles stay plain ink. No carets at
   rest, no raised selected row.
10. **Staff leaves the sidebar footer.** It stays reachable via ⌘P and `#staff`.
11. **Record mentions render inline in reply bodies;** no separate "Open <record> →" action.

## Slice order

| # | Slice | Depends on |
|---|-------|------------|
| 1 | Seen model + shelf | — |
| 2 | Recent changes panel + change stepper | 1 |
| 3 | Navbar | 1, 2 |
| 4 | Pill | 1, 2, 3 |
| 5 | Record mentions in replies | — |

---

## Slice 1 — Seen model and shelf

### Server: the activity summary

`/.shelf/state` gains, per record, an `activity` field:

```ts
interface RecordActivity {
  /** Highest counter per seat among TEXT/TITLE transactions. Replies and threads excluded. */
  readonly edits: Readonly<Record<string, number>>;
  /** Seat and counter of the latest title change, or null if the title never changed after birth. */
  readonly retitled: { readonly seat: string; readonly counter: number } | null;
  /** The seat that created the record (author of its first transaction). */
  readonly createdBy: string;
}
```

- Computed by the state sweeper in the same pass that already loads each record for
  `RecordConversation`. No new loading.
- A transaction counts as a text/title edit when it touches body or title positions. A transaction
  that only writes reply/thread content is excluded. The exact classification reuses the
  projection's body/margin split (`bodyReadings` vs `readThreads`); the plan names the function.
- A record the sweep cannot read yields `UnreadableRecord` (a reason), never a zeroed summary.
- The field is pure data in `shelf-state-kernel.ts`'s types, so the butler's zero-dependency gate
  holds (`tools/butler/test/zero-dependency.test.ts`).

### Device: the seen ledger

New module `zoom/seen-ledger.ts`, localStorage key `colophon:seen:v1`.

- Stores, per record name, a copy of the `edits` map as last seen, plus `retitled` as last seen.
- **new** = the record has no ledger entry.
- **changed** = some seat other than the reader has a counter greater than the ledger's for that
  seat, or `retitled` differs.
- **Opening a record** writes its current summary into the ledger (clears the mark).
- **First run** (no ledger at all): the current server answer is written wholesale as seen, so a
  fresh device does not light up the whole shelf.
- **Unavailable storage** (throws, private window): the ledger reports `unknown`; marks and counts
  are not shown. It never degrades to "everything is new".
- Older server with no `activity`: no marks for any record. Never falls back to `active`.

### Shelf rendering (`documents-view.ts`, `sidebar.ts`)

- Sections come from the arrangement the server already serves (`shelf.zettel` headings + links,
  via `fetchArrangement`). Resolved members render under their section's label (small caps,
  `--ink-muted`). Ambiguous or dangling members do not render under a section. Records in no
  section render below a hairline, in the existing activity order.
- Within a section, records keep activity order.
- **Collapse:** per device (`colophon:sections:v1`). A caret appears beside the label on hover and
  keyboard focus only. A collapsed section shows its member count and rolls up its members' marks
  (○ and ● in the first column if any member has one; orange ● if any member is owed).
- **Rows:** title, then two fixed 16px columns: activity (○ new, ● changed) and waiting (orange ●).
  No carets on record rows, no raised background on the selected record; selected = semibold.
  Each mark carries an `aria-label` ("New", "Changed", "Waiting on you").
- **Prefix stripping:** a title that starts with its section's name followed by a space drops that
  prefix in the shelf only (`Rafyo staff identity` → `Staff identity` under "Rafyo").
- **Outline** under the selected record is unchanged (headings); the current heading gets a 2px ink
  tick instead of colour.
- **Staff:** `a.zoom-staff` leaves `footer.zoom-sidebar-foot`. ⌘P "Staff" and `#staff` remain.
  `shell-zoom-staff.e2e.ts`'s entry step moves to ⌘P.

Out of scope: creating/renaming groups or moving records between them from the UI.

---

## Slice 2 — Recent changes panel and change stepper

### Panel

- Replaces the shelf in the sidebar: "← All records" returns to the shelf, × closes the sidebar.
- Lists records that are new or changed per the seen ledger, newest first by the server's `active`
  (an observation, never a claimed time).
- Entry: title; one line of what happened; an action; **Dismiss**.
  - Created: "Alex created this record · 2m ago" · **Open record →**
  - Retitled only: "Nik renamed this record · 1h ago" · **Open record →**
  - Edited: "Alex changed this record · 8m ago" (one seat) or "Alex and Nik changed this record"
    · **Show changes →**. No passage count: the server cannot know what this device has seen, and
    counting passages would mean loading the record. The count appears in the stepper ("1 of N")
    once the record is open.
- **Dismiss** writes the record's current summary into the seen ledger. It never marks replies read
  and never clears owed. Footnote: "Dismiss clears the notice on this device. It doesn't mark
  replies read."
- No "Earlier changes" link: the ledger holds no history.

### Stepper

- **Show changes →** opens the record and starts a change review in the pill:
  "Alex changed this passage · 1 of N · Next change ↓ · Close changes".
- Changed passages get a 2px rule in the left gutter. Passages come from `buildChangeActs` fed by
  the existing in-record attention read ledger (`openAttentionReadLedger`).
- Only the active review owns Next. Starting a reply review ends the change review deliberately
  and keeps the reader's place in the document.
- Opening clears the shelf mark (decision 4); the stepper still walks the passages until closed or
  exhausted.

---

## Slice 3 — Navbar (`topbar.ts`)

- The single state button is replaced by two items after a 1px divider:
  - **"Changed records · N"**: records other than the current one that are new or changed.
    Click opens Recent changes. At 0: "No changed records", plain text.
  - **"N unread replies →"**: the existing review-queue count for this record. Click starts reply
    review. At 0: "No unread replies", plain text. Scope is this record only.
- "Waiting on you" leaves the navbar; it lives in the conversation foot and the shelf's orange dot.
- **Search (⌘P)** and **New record** icon buttons (44px targets) move into the navbar before the
  divider. The sidebar's "Search…" button and "+ New record" row are removed; the empty-shelf state
  keeps a text action to create a record.
- Presence discs and People unchanged.
- At 768px the crumb truncates with an ellipsis and yields to the icons and the two destinations.

---

## Slice 4 — Pill

The floating slot under the navbar shows one thing at a time. Priority:

1. Save failure line (`#zoom-line`, existing).
2. An active review (reply or change).
3. "↓ N new replies" for the current record (existing).
4. Record activity in other records.

Lower items wait and return when the slot frees; a review paused by a failure resumes in place.
The priority is a pure function (`pillFor(state)`), unit-tested.

- **Record activity notice:** one record → names it: "Alex created Release notes · Open →" or
  "Alex changed Rafyo staff messaging · Show changes →". Several → "1 new record · 2 changed ·
  Review →" (opens Recent changes). Driven by the existing shelf-state poll; shown on load if
  anything is unseen and again on each new arrival. **×** hides it until the next arrival; it does
  not mark anything seen.
- **Reply review:** stepper reads "Reply n of m · Next reply → · Close review". Close review is
  new and keeps the reader's place. The sequence is fixed at start; replies that arrive during
  review raise the unread count but do not join the sequence.

---

## Slice 5 — Record mentions in replies

- Reply bodies (`zoom/conversation/view.ts`, `blocksToHtml`) scan `[[name]]` with the editor's
  scanner and resolver (`linksInBlock`, `outcomeFor`, the served shelf).
- **Resolved:** the bracketed text renders as an underlined mention (1px `--ink-muted` underline,
  body ink) without brackets; click opens the record via navigation-without-reload.
- **Dangling or ambiguous:** the literal text, brackets included, with the editor's existing hover
  explanation. Never silently linked.
- No alias syntax. No "Open <record> →" action under replies.

---

## Testing

- **Unit (vitest):** seen-ledger comparison (new, changed, first-run baseline, own seat ignored,
  unavailable storage → unknown); activity summary excludes reply/thread transactions (sweeper
  side); section roll-up; prefix stripping; `pillFor` priority; mention rendering for resolved,
  dangling, ambiguous.
- **E2E (Playwright, Chromium; WebKit project for shelf and pill):** one scene per Paper state
  01–07, marks asserted by `aria-label`, never by colour. Staff entry via ⌘P.
- **Every slice:** shell typecheck ratchet (`node scripts/typecheck-all.mjs`) may only shrink;
  CLI version bump + CHANGELOG entry per the repo rule; a real-width browser check at 1440 and 768
  before claiming done.
