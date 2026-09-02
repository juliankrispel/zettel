# The shelf says what is owed — design

**Date:** 2026-08-31
**Status:** PARTLY SUPERSEDED by `2026-09-01-shelf-as-a-record-design.md`.

> **§2's refusal of a tree was overturned, and §5 with it.** The measurement that did it: every
> derivable grouping collapses this corpus into one heap — 30 of 41 records share a root, 25 share
> a directory, and there is no link graph. So the structure the owner wants is not in the data,
> which is exactly what §2 said a tree would require and then treated as a reason not to build
> one. *"Is a tree derivable?"* and *"does the user need one?"* are different questions, and this
> document answered the first while the second was being asked.
>
> §2's other blocker — "nowhere to put a parent" — was also wrong: the thing that moves under
> `shelve()` is the NAME, and §1 of this very document says a record's identity is its PATH.
>
> Also corrected there: this document reports the link graph as broken. It is empty. Of five
> distinct targets exactly one is genuinely ambiguous; the rest name records that are not on this
> server. The resolver works.
>
> **§3 (the band), §4 (the state line) and §6 (the sweeper) stand unchanged** and the new design
> depends on them. This file is kept rather than rewritten: the reasoning it records, including
> the reasoning that turned out to be wrong, is worth keeping legible.
**Surface:** `tools/newsprint/web/documents-pane.tsx`, `tools/newsprint/web/documents.ts`,
`tools/butler/src/serve.ts`, one new sweeper in `tools/zettel-cli/src/`

---

## 1. The problem, as measured

The shelf lists 40 records as 40 names and an age. The owner's account of what is wrong with
that: *"I can't see the shape of my work."*

Four measurements taken before designing anything, because three of them changed the design:

- **A record has no identity beyond its path.** `base.json` is `{markOps, runs, v}` — the
  sequence and nothing else. No id, no title, no parent, no tags. `shelf-names.ts` states the
  rule in capitals: names are *computed from the roots, never stored*, and there is no registry.
  **So there is nowhere to put a parent**, and a tree needs one.
- **The link graph is empty, but not absent.** Zero backlinks across all 40 records. Three
  records do contain `[[links]]` — `record-links`, and both copies of `weird-machines-thesis` —
  naming about ten targets. None resolve: some dangle, and the rest are **ambiguous** because
  `shelve()` lengthened `terradon-game-thesis` into two names after a collision. Lineage is
  therefore not available as a source of shape today. (This is a defect in its own right; see
  §8.)
- **Two custody models already share one shelf.** 36 records live in repositories, 4 under host
  custody in `~/.local/share/zettel/held/` (`What's next`, `meki`, `scratch`,
  `testing-colophon`). The shelf draws both identically, which is a lie about what they are.
- **Reading every thread in every record costs 3.07s cold**, median 12ms, worst 680ms
  (`newsprint-lifetime`: 24 threads, 599 txns). 4,377 txn files, 20MB. Affordable behind a
  cache; not affordable on the shelf's render path.

## 2. What this design refuses to do

Stated first, because each was considered and rejected for a reason that must survive.

**No tree.** The records are episodes of work on one product — `margin`, `the-fold`,
`redaction`, `question-cards`, `threads-leave-the-sequence`. Nothing here *belongs inside*
anything else. A hierarchy would have to be invented and then kept true, and the first thing a
hierarchy needs is the record identity §1 says does not exist.

**Nothing new is stored in a record.** No parent field, no tags, no header beside the sequence.
Every value this design shows is derived from what the record already holds or from the reader's
own local read-set. The moment a shelf stores an arrangement it becomes a registry that can
disagree with the disk, which `shelf-names.ts` was written to avoid.

**No "frozen" state.** `site/homepage` is frozen by a rule in `CLAUDE.md`, not by anything the
record says. Deriving it is impossible and authoring it breaks the rule above.

**No "active" band.** The row already carries an age (`20m`, `5h`, `2d`). A band meaning
"recent" says the same thing twice.

## 3. One band

> **SUPERSEDED IN FORM (2026-09-02, `2026-09-02-shelf-says-less-design.md` §2.3).** The predicate
> stands; the band is now ONE LINE, "N waiting on you", folded by default and opened for the rows.

> **SUPERSEDED (Ruling 1, 2026-09-01).** The paragraph below says the band's predicate is
> *exactly* `summariseThread(thread, viewer).yourTurn`. It is not, and the owner overturned that
> deliberately: the predicate additionally requires `unansweredFor`'s *involved* clause — this
> reader must have replied in the thread, or been mentioned in it — the same clause
> `unanswered.ts` already required for `read --unanswered`, for the same reason its own comment
> gives: *"without it every thread in a busy document is owed by everyone, the list stops being
> actionable."* Measured over the real corpus (38 records, viewer `julian`, 2026-09-01): §3 as
> written bands **14 of 38** records; with the involved clause, **9 of 38**. `roadmap` is the
> record the clause turns on — it enters the band under the paragraph below on the strength of 14
> open threads the reader never touched and was never mentioned in, and drops back out with the
> clause applied. Full measurement and reasoning:
> `docs/superpowers/plans/2026-09-01-shelf-says-what-is-owed.md`, "Ruling 1". The paragraph is
> kept as written rather than rewritten, same policy as this file's own top banner.

> **WAITING ON YOU**
> *(the records that owe you a turn)*
>
> *(then every other record, in activity order, unbanded)*

A record is in the band when at least one of its open threads has a last live turn that is not
this reader's. That is exactly `summariseThread(thread, viewer).yourTurn`, which already exists
and already drives the prose anchor chips and the outline's dots — **one derivation, three
surfaces**, so the shelf cannot disagree with the page it opens.

The band is drawn **only when it is non-empty**, and it retires the moment nothing is owed. Same
rule the masthead's arrival line already follows: a permanent "0 waiting on you" is furniture,
and furniture is what people stop reading.

Records below the band keep the ordering that shipped in 0.55.0 — newest activity first, records
the server can date sinking to the bottom.

## 4. The state line

> **SUPERSEDED (2026-09-02, `2026-09-02-shelf-says-less-design.md` §2.2).** The table below is no
> longer rendered as a line on the row. What survives on the row is a dot when rule 2 applies; the
> sentence is kept on the row's `title`. Rules 1, 3, 4 and 5 are silent on the row.

Each row gains a second line saying *why* it is where it is. One sentence, never two.

**Precedence, most urgent first.** The first rule that applies wins; the rest are not shown.

| # | Condition | Sentence |
|---|-----------|----------|
| 1 | Seats are connected to this record now | `you, atlas and rachel are here` |
| 2 | Open threads whose last turn is not yours | `1 thread waiting on you — advisor/claude` |
| 3 | Acts arrived since this reader last read this record | `cc/codex wrote 4 passages` |
| 4 | Open threads, none of them owed by this reader | `3 threads open, none yours` |
| 5 | No open threads, last activity older than 7 days | `quiet since 12 August` |
| 6 | None of the above | *(no line)* |

Rules the table does not show:

- **Rule 2 names the counterpart** — the seat whose turn was last — because "1 thread waiting on
  you" tells you that you owe something and not who to. With more than one counterpart, name the
  most recent and count the rest: `2 threads waiting on you — advisor/claude +1`.
- **Rule 3 requires a read-set.** A record this reader has *never opened* has no read-set, and
  "since you were last here" is meaningless when you were never here. Such a record falls through
  to rule 4 or 5. It must never render as "everything is new", which is the shape this failure
  takes if unread is derived by subtraction.
- **Rule 5's date is the server's observation** of the record's own files, not a writer's claim —
  the same distinction `shelfAge` already carries. Seven days is chosen to sit past the age
  column's useful range (`6d` is legible; `28d` is not).
- **Rule 6 is silence, not a shrug.** A young record with nothing open has nothing to say and
  says nothing.

## 5. Project and custody, as attributes

`root` — the configured root that owns a record — is **already on the wire** and the client
throws it away everywhere except the folder view. It is the context the 36 in-repo records
already have and the shelf currently discards.

Shown as a quiet attribute on the row, not as a grouping: `margin · zettel`,
`probe-23-… · Terradon`. Activity order survives, no tree is built, and no one files anything.

**Custody falls out of this for free.** A held record shows no project *because it has none* —
that is not a missing value, it is the honest statement that `scratch` and `What's next` belong
to Colophon rather than to a codebase. It is also the likeliest reason the held records feel most
shapeless: they are the ones with no context to show.

The attribute is the root's **last path segment** (`/Users/j/projects/zettel` → `zettel`), which
is what a person calls that project. The full path stays on the row's `title`, where it already
is.

## 6. Where the state comes from

**Two phases, because the shelf must never be slower to appear than it is today.**

1. `GET /` is unchanged and still answers immediately: names, paths, roots, seats, activity.
   The pane renders the whole list from this, exactly as now.
2. `GET /.shelf/state` answers the derived state for every record. The pane fetches it after the
   list is painted and fills the band and the state lines in. A slow or failed second phase
   leaves a working shelf with no state lines — never a blank pane, never a spinner in place of
   a list.

**The sweep runs off the server's thread**, mirroring `links-sweeper.ts` exactly: a child process
spawned lazily on the first question, stderr inherited, the IPC channel unreferenced while idle
so an answered butler can still exit. That module's contract is copied deliberately, including
its refusal discipline — *"nobody cites this" and "I could not look" are different answers* — so
a record whose read failed reports **unknown**, never "quiet".

**Cached, keyed by txn count**, which is the key the existing sweep already uses and the only
cheap thing that changes when a record changes. 3.07s cold for the whole shelf; a re-poll pays
only for records whose count moved.

**Presence (rule 1) does not go through the sweeper.** The butler already knows its live seats
in-process; that half is free and always current.

## 7. Naming — one ruling needed

The pane is titled **DOCUMENTS**, the masthead button says **New document**, and the type is
`ShelfDocument`. All three describe `*.zettel` directories, which the CLI, the covenant, and
`HANDOVER.md` call **records**. `HANDOVER.md`'s glossary reserves *document* for the **sequence**
— the content a record projects to.

This design makes the distinction load-bearing for the first time: a state line is about a
record's **conversation**, not about its text. A shelf of documents lists texts; a shelf of
records lists work.

**Proposed:** rename the surface to *Records*. **Not implemented in this slice** — flagged for
the owner's ruling, because it touches strings a reader has learned.

## 8. Out of scope, and owed elsewhere

- **Link resolution is broken.** `shelve()` lengthening a name on collision silently invalidates
  every `[[link]]` written against the short name. Measured on this corpus: three linking
  records, ten targets, zero resolving. Its own defect, its own fix.
  *Fixed 2026-09-02 (CLI 0.66.4), and the diagnosis moved: the resolver was right. The three
  linking records were the two frozen fixture copies under `tools/zettel-cli/test/fixtures/` plus
  `record-links`; the live Terradon record carries no links any more. The fixtures collided with
  the originals they were cut from, which lengthened the originals. `scan()` now prunes
  `fixtures/` below a root — the path rule `docs/the-shelf.zettel` ruled.*
- **A per-reply timestamp in the margin.** A `Reply` carries no time; times live on the
  transaction envelope and the pane renders from the doc. Separate work.
- **An authored tree.** Deliberately deferred, not refused. If the bands and the project
  attribute leave the shape still unreadable, §2's reasoning is what a tree design has to answer.

## 9. Testing

- **The band's predicate is not re-derived.** A gate asserting that the shelf's "waiting" set and
  `summariseThread`'s `yourTurn` agree on the same fixture — the defect this prevents is a second
  implementation drifting from the chips and the outline.
- **Precedence is exhaustive.** One case per row of §4's table, plus the never-opened record,
  which must land on rule 4 or 5 and never on rule 3.
- **A failed read reports unknown.** Injected failure; the row must not say "quiet". This is the
  `absence refuses, never substitutes` house law, and the sweeper it mirrors already carries it.
- **Phase two cannot break phase one.** With `/.shelf/state` erroring or hanging, the list still
  renders complete and navigable.
- **The sweep is off-thread**, asserted by pid the way `LinkSweeper.pid()` is — an answer alone
  would pass just as well if it ran in the server's own loop, which is the whole defect.
- **Cost has a ceiling.** A gate on the cold sweep against a fixture corpus, so the 3.07s
  measurement becomes a number that fails when it doubles rather than a note in a spec.
