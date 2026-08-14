# Amendment 2 to "The changes pane" — what an act card says

**Date:** 2026-08-13
**Amends:** `docs/superpowers/specs/2026-08-13-changes-pane-design.md`, § "The pane is one
time-ordered ledger"
**Scope:** `tools/newsprint`. Rendering only — no change to the derivation, the ledger, or the
anchor.

## Why

Observed on `hosted-workspace.zettel`: one act card rendered the section title *"Architecture: the
easiest thing that is also the right t…"* **eight times** in a single comma-joined paragraph, each
copy truncated at the same character count, interleaved with truncated block previews. Roughly four
hundred characters spent to say *four revisions, mostly in the Architecture section*.

The original spec said an act names "the blocks the transaction touched … named by their nearest
heading and handle." Taken literally, that produces one breadcrumb per block, joined into prose.
This amendment replaces that instruction.

## The collapsed card

Three lines, never more:

```
Ⓒ advisor/claude                                  5h ago
4 revisions
Architecture 8 · Presence 1
```

**Group the where-list by section, with a count.** Never enumerate block paths in the collapsed
state. If more than three sections are touched, show the top three by count and append `+2 more`.

**Order sections by count, descending.** Where the work happened is the signal; document order is
not.

**Truncate a section label at the first colon or dash, then at a word boundary.** Headings in these
records are overwhelmingly `Topic: elaboration` — *"Architecture: the easiest thing that is also
the right thing"* is labelled **Architecture**. Never cut mid-word: `the right t…` is worse than
omitting the item.

**Keep the units consistent between the header and the cards.** The pane header currently reads
*"Nothing new since you were last here — 1 act in all"* directly above a card reading *"4
revisions"*, and the two numbers look like a contradiction. The header counts act groups; the card
counts the acts inside one. Either count the same unit in both, or name the unit in both ("1
session" / "4 revisions").

**Times are precision-proportional to age**, exact on hover: minutes under an hour, whole hours
under a day, weekday beyond that. `5h 13m ago` is false precision — nothing five hours old is
improved by a minute — and it is the overcorrection from six rows all reading `5h ago`.

## The expanded card

Unchanged from the original spec, restated because it has not landed yet: **one row per changed
block, each on its own line, each with its own before-and-after excerpt** derived via `docAt`.
Never comma-joined. The `-m` message, when the writer claimed one, is a quoted line beside the
diff — never in place of it.

## Gates

1. **No section label appears twice in one card.** This is the gate that fails against today's
   rendering; it is the whole amendment in one assertion.
2. **A card is at most three lines collapsed**, whatever the number of blocks touched.
3. **Truncation never splits a word**, and a label containing a colon renders only the part before
   it.
4. **Header and card agree on units** — asserted on the rendered strings, not on the data.
5. **Time precision follows age**: fixtures at 4 minutes, 5 hours and 5 days produce three
   different shapes.

Mutation: restore the per-block breadcrumb join and gate 1 reddens alone.
