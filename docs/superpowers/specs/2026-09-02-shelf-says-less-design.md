# The shelf says less

*Design, 2026-09-02. Supersedes §3 (the band's form) and §4 (the state line) of
`2026-08-31-shelf-state-design.md`, and amends §5 (Unfiled) of
`2026-09-01-shelf-as-a-record-design.md`. Everything else in both stands.*

Mockups: Paper file "Colophon shelf", artboards A (today), B, C, D. **D is the ruling.**

## 1. The complaint, lived

The live shelf on the morning of 2026-09-02, 42 records: every row carried a second line
("28 threads open, none yours", "quiet since 13 August"), the six arranged groups sat at two
indents because the shelf record mixes `#` and `##`, Unfiled held 22 records including four test
fixtures, and above all of it a six-row band. Roughly 80 lines for a 42-row list. Owner's verdict:
"extremely busy, there is just too much going on."

The cause is not any one feature. The pane became three things — an inbox (the band), a table of
contents (the arrangement), and a file browser (Unfiled) — and each brought its own furniture:
uppercase labels, group notes in the talk face, mono names, an age column, and state sentences.
Five type voices in a 260px column. The fix is subtraction, not restyling: mockups B and C
restyled and were still busy.

## 2. Rulings

1. **A row is a name.** In Arrangement and Folder a row shows the record's name and nothing else.
   The age column is drawn in **Activity only**, where recency is the ordering and therefore the
   point. The current record is bold with an accent underline; the word "reading" is gone.
2. **The state line is gone.** §4's table is no longer rendered as text on the row. What survives
   of it is one **dot in a fixed lane** beside the name, drawn only when the record is **owed to
   this reader** (§3's `waiting`). Every other reason is silent on the row. The sentence is kept
   as the row's `title` (after the path), so the information is reachable, not lost.
3. **The band is one line.** "N waiting on you ›" — a disclosure, collapsed by default, drawn only
   when N > 0 and retired when N = 0 (unchanged). Expanded, it lists the owed records as rows:
   dot, name, and the counterpart's seat in the trailing lane. Band rows keep every property the
   2026-09-01 fix rounds gave them (sibling of the listbox, `listed=false`, no id, no pointing).
   Its open/closed state is held in the pane and does not persist.
4. **Group notes are not drawn.** The note belongs to the shelf record; the pane shows the title.
5. **Groups are flush.** `data-level` and the `h3/h4/h5` progression stay for assistive
   technology; the CSS indent by level is removed. A group is a group.
6. **Unfiled is one line.** "N unfiled ›" at the foot of the arrangement — a disclosure, collapsed
   by default, expanded in place to the `byActivity` list exactly as today. The count stays
   visible at all times, which is the whole of §5's argument.
7. **Fixtures are kept out of the way.** A record whose path has a `fixtures` segment is a test
   fixture by convention (the-shelf record: "a path rule, no mark, no config"). Fixtures are
   omitted from all three browse views and from the Unfiled count; **Quick Find still reaches
   them** (typing ranks the whole shelf). Because hidden must be sayable, the foot reads
   "N documents on this server, M fixtures kept out of the way" when M > 0, and stays as it is
   when M = 0. This is a deliberate exception to §5's "never hiding", made because a fixture is
   not a document anyone filed or will file.
8. **The view switcher speaks in the address face**, uppercase, small — the same voice as the
   group labels, so the pane has two voices (address for names and labels, talk for sentences)
   instead of five. The search row stays exactly as it is: it is the filter's input.
9. **One paint per open.** See §3.

## 3. Loading: no stages

Today each of the three fetches (`GET /`, `GET /.shelf/arrangement`, `GET /.shelf/state`)
paints on arrival. 0.66.2 stopped the pane *blanking* between them, so a warm re-open no longer
flashes — but a **cold** open still shows the list, then reorders it under the arrangement, then
grows the band. Owner's requirement: "when the shelf is open there is no staggered loading."

Ruling: **the pane paints once from a complete answer, never per fetch.**

- The three fetches still start in the same tick and stay independent as *requests*; they are
  awaited **together** and their results assigned in one step, followed by one paint.
- **Warm open** (every cache populated from an earlier open or from boot): paint immediately from
  cache, dimmed as re-reading, then one more paint when the combined read settles. Two paints of
  the same structure, the second replacing values in place; nothing reflows between them unless
  the server's answer changed.
- **Cold open**: paint the header, the query field and "reading the document list…" once; paint
  the list once when all three have settled. A brief empty list is preferable to three flashes.
- **Boot prefetch.** The page already reuses `GET /?cached=1` at boot for record links. Boot also
  starts the arrangement and state reads, so the first open of a session is warm. Failures at
  boot are held as their refusals and reported on open like any other refusal.
- The late-answer guard (`documentsRead`) is unchanged: an open superseded by a later open
  assigns nothing.
- A refusal from any one fetch is still carried into the pane as its own sentence; a refusal
  does not delay the paint (it arrives with the others, being one of the three settlements).
- The two dimming classes collapse to one, `is-rereading`, on the pane root.

## 4. What is not in scope

- Rule 3 of §4 ("new since you read") — still row 94; the dot lane is where it will land.
- Presence ("you, atlas are here") on the row — dropped from the row with the rest of §4; the
  record's own masthead already shows presence.
- Arrow-key navigation into band rows — unchanged, deliberately (fix round 1's boundary).
- Levelling the headings in the live `shelf.zettel` — that is an edit to a record, and the pane
  no longer draws the difference.
- The bell as the home of "waiting on you" — the-shelf record's open question. This slice keeps
  the band in the pane, as one line; moving it to the bell is a later ruling.

## 5. Gates

Each is a named test; existing gates on properties that survive (one id per record, band rows
unlisted, band does not point, refusals are sentences, the arrangement's order) are kept and
amended where the DOM they assert changed.

- **A row is a name.** In Arrangement, a row's text content is the name alone; in Activity it
  is the name and the age.
- **No state line anywhere.** `.documents-row-state` is not in the rendered DOM for any reason,
  and the sentence is in the row's `title`.
- **The dot is the band's predicate.** The set of rows carrying a dot equals the set the band
  lists (amends `shelf-state-agreement`).
- **The band is a disclosure.** Collapsed: one button with `aria-expanded="false"` and the
  count; expanded: the owed rows, each with the counterpart in the trailing lane.
- **Notes are not drawn; groups are flush.** No `.documents-arranged-note`; the stylesheet has
  no `[data-level]` padding rule for `.documents-arranged`.
- **Unfiled is a disclosure** with the count always visible, and the expanded list is
  `byActivity`.
- **Fixtures.** A `fixtures` path segment excludes a record from the three views and from the
  Unfiled count; the same record is found by Quick Find; the foot says how many were kept out.
  A record whose *name* contains "fixtures" but whose path does not is NOT a fixture.
- **One paint per open.** With three deferred fetches, the number of `renderDocumentsPane`
  calls after the open's first paint is exactly one, however the three settle, and zero before
  all three have settled (replaces `shelf-open-does-not-blank`'s per-settle assertions and
  `shelf-state-wiring`'s "independent, not chained" gate, which asserted the old per-fetch
  shape — independence of the *requests* is still asserted: all three start before any settles).
- **Boot prefetch.** Boot issues the arrangement and state reads; a cold open finds them.

## 6. Version

Newsprint ships inside the CLI. Visible new shape (a disclosure where a list was, fixtures kept
out, one paint) — **minor**: 0.67.0.

## 7. Amendment, same day: no header, no search row, no scroll on navigation

Seen on the live host after 0.67.0: "I thought we are getting rid of the find a document thing as
well as the ← documents, because we are reducing noise. Also the shelf scrolls when I navigate."

10. **No header, no search row at rest.** "← DOCUMENTS" named a pane the masthead's button already
    names and opens; the arrow duplicated Escape and that button. The title survives visually
    hidden so the group headings keep an `h2` above them. **Quick Find is asked for, not
    offered**: ⌘P opens the pane with the field focused, or reveals the field on an open pane;
    the masthead's button opens the pane without it. The field (glyph, input; no chord) lives
    until the pane closes. Arrow-key walking, being the combobox's, lives with the field.
11. **Only a caret the reader moved is followed — and only while it stays where they put it.**
    Clicking a row navigates in place; the row becomes current, leaves the navigable set, and the
    active row falls back to an arbitrary first row. Following that fallback scrolled the pane on
    every navigation. The scroll effect runs only when the pointed row IS the active row.

Gates: no `.documents-header`/`.documents-back` in the DOM or stylesheet; `.documents-query` is
absent at rest and present with `find`; a pointed row that becomes current causes no
`scrollIntoView`. Version 0.68.0 (new shape: the field is summoned).
