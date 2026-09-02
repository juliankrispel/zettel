# The shelf is a record — design

**Date:** 2026-09-01
**Status:** design, approved in conversation; implementation plan not yet written
**Supersedes:** §2 ("no tree") and §5 ("project as an attribute") of
`2026-08-31-shelf-state-design.md`. The rest of that spec — the band, the state line, the
sweeper — is orthogonal to this one and stands unchanged.
**Surface:** `tools/newsprint/web/documents-pane.tsx`, `tools/newsprint/web/documents.ts`,
`tools/zettel-cli/src/shelf.ts`, `tools/butler/src/serve.ts`

---

## 1. The problem, and the measurement that overturned the last design

The owner's account, in his words: *"there is no sense of space currently and as a user I need to
be able to look at records that belong together and easily switch between them."*

The previous design answered a different question. It gave the shelf a **feed** — what do I owe,
newest first — and offered the project only as an attribute printed on a row. Measured against
this corpus, that supplies no space at all:

| grouping | largest group | of 41 |
|---|---|---|
| by configured root | `zettel` — **30** | 73% |
| by directory | `docs/` — **25** | 61% |
| by lineage (`[[links]]`) | — | no graph exists |

Every derivable grouping collapses the mass into one heap. **The structure the owner wants is not
in the data. It is in his head**, which is precisely what the previous spec's §2 said a tree would
require — and then treated as a reason not to build one. That was a category error: *"is a tree
derivable?"* (no) is not *"does the user need one?"* (yes). This design answers the second.

### The blocker, and why it was not one

§2 also refused a tree because "a record has no identity beyond its path, so there is nowhere to
put a parent". The thing that moves under `shelve()` is the **name**, not the **path** — and the
same §1 states that a record's identity *is* its absolute path. A stable key existed the whole
time.

### A claim corrected

An earlier reading of "zero backlinks across 41 records" was reported as *link resolution is
broken*. Measured properly, of five distinct link targets exactly **one** is ambiguous
(`terradon-game-thesis`, which genuinely names two records after a collision rename); the other
four dangle because those records are not on this server, and one of them (`name`) is a literal
placeholder in prose. **The resolver works. The corpus is empty.** This design therefore is not
sequenced behind a link repair; ambiguity is a state it must render, not a defect it must wait on.

## 2. The decision

**The shelf's structure is itself a Zettel record.** A group is a heading; a subgroup is a deeper
heading; a member is a `[[link]]` beneath one.

Three candidates were drawn and compared (Paper: *"Colophon — where the grouping lives"*):

- **In the record** — a `group` key in `base.json`. Rejected: it changes an on-disk format that is
  now a contract (signed records, sync, *"export is nearly the identity function"*), and it stores
  a fact about a **collection** once per member — renaming a group rewrites every record in it.
- **Beside the records** — a host-owned `groups.json` keyed by path. Rejected as the primary, kept
  as the fallback: it touches nothing and is the cheapest to build, but it lives on one machine.
  Clone the repo elsewhere and the structure does not come with it, which is a strange property
  for a product whose pitch is *a document, and your collaborators, in your codebase*.
- **As a record** — chosen.

### Why a record wins on the question that was actually asked

The owner's follow-up was *"will we be able to do tree structures with these groupings later?"*
For the first two, yes-with-work: a delimiter convention in a string, or a migration of a private
file's shape. For this one the question does not arise, because **a document is already a tree**,
and this app already derives it: `HEADING_SELECTOR` is `h1, h2, h3` and `contentsEntries` already
rolls each heading's counts up into every shallower heading above it. That is the code driving the
outline rail's numbering and its activity dots. Nesting is not a feature to add here; it is the
medium's existing shape, with a projection already written and already gated.

Two consequences fall out for free:

- **A record can be in two groups.** Link it under two headings. So this is a tree *and* tags,
  without anyone having to choose between them — a fork the previous design was about to force.
- **A group can say why.** Prose under a heading is prose; no other option can carry a sentence
  explaining what binds these records together.

And the property that decides it over the long run: **the structure is visible.** It is a page you
read, edit and argue with. A hierarchy nobody can see is one nobody notices going stale.

## 3. What this design refuses

**No second store.** The shelf record is the only home for grouping. No sidecar, no `groups.json`,
no key in `base.json`. Two homes for one fact is how they come to disagree.

**No automatic filing.** Nothing infers a group. A record is unfiled until a person or an agent
puts it somewhere, and the shelf says how many are unfiled rather than hiding it (§5).

**No new link syntax.** Members are `[[name]]` links, the ones that already exist, resolved by the
resolver that already exists (`outcomeFor`). A member that is ambiguous or dangling is *rendered
as such* (§6), never silently dropped.

**Depth is three.** `h1`/`h2`/`h3`, matching `HEADING_SELECTOR`. Deeper nesting is a change to the
outline, not to the shelf, and is out of scope here.

## 4. The record

One shelf record per **root**, at a conventional path: `<root>/shelf.zettel`.

```
# Margins & threads                  ← a group
Everything about the panel beside the text.
· [[margin]] · [[question-cards]] · [[replying-to-alex]]

## Anchors                           ← a subgroup
· [[comment-anchor-resolution]]

# The shelf
· [[record-links]] · [[trees-get-in-the-way]]
```

**Why per-root and not one global file.** A root is a repository. Its shelf record is committed
alongside the records it organises, travels with a clone, and is signed and synced like any other
— which is the whole reason for choosing a record over a host file. A global shelf would
re-introduce the machine-local problem that ruled out option B.

**Held records have no root**, so host custody gets its own shelf record under the held directory.
It is not special-cased anywhere else: the reader unions the shelf records it can find, exactly as
`serveRoots` already unions `roots.json` directories with the held directory.

## 5. What the pane shows: three views, one ordering each

> **AMENDED 2026-09-02 (`2026-09-02-shelf-says-less-design.md` §2.6–2.7).** Unfiled still says how
> many, always; its ROWS now fold behind that count. And one deliberate exception to "never
> hiding": a record whose path has a `fixtures` segment is kept out of the three browse views and
> the unfiled count, reachable by Quick Find, and counted at the foot.

**A view owns its ordering entirely.** The first draft of this section had groups in document
order with records inside them in *activity* order — two orderings in one view, which makes
neither trustworthy: a reader cannot tell whether a row is where it is because somebody put it
there or because it moved this morning.

The shelf already has views. Today it is a boolean — activity, or grouped by folder. It becomes
three, and the arrangement is one of them:

| view | ordered by | comes from |
|---|---|---|
| **Arrangement** | the shelf record, top to bottom | a person arranged it |
| **Activity** | newest first | the server's observation of the files |
| **Folder** | configured root, then path | the filesystem |

Ordering is not mixed *within* a view at any depth. In Arrangement, groups appear in the order the
record lists them and members in the order they are linked — all the way down. In Activity, the
feed is flat and groups are not drawn at all.

**Default:** Arrangement when the root has a shelf record, Activity when it does not. A reader who
has arranged nothing gets the feed that shipped in 0.55.0, unchanged.

> **What shipped (0.57.0) keys on the arrangement, not on the record.** The default is Arrangement
> when there is something to show — a group, or a shelf record that would not load — and Activity
> otherwise. A `shelf.zettel` that exists, loads, and carries no heading yet therefore opens on
> Activity, because the `{groups, unreadable}` envelope §5 chose gives the client no way to know a
> readable-but-empty shelf record is there. Closing that gap means adding a third fact to the wire,
> which was judged more than the difference is worth: a shelf record with no headings in it has
> nothing to arrange, and the feed is the honest answer until someone writes one.

**The `byFolder` boolean becomes a three-valued view.** Named here because a two-state toggle
growing a third state is where an off-by-one hides, and because `aria-pressed` on a boolean button
is the wrong control for three choices.

### What belongs to which view

- **Unfiled** belongs to Arrangement alone. It is the set no group names — a fact about the
  arrangement, meaningless in a view that lists everything anyway. Drawn with its count: **23 of
  41** on this corpus on day one. That number is the honest measure of what filing costs, and
  hiding it would make every later judgement about this feature dishonest.
- **The state line** (`2026-08-31-shelf-state-design.md` §4) belongs to every view. It describes a
  record, not an ordering.
- **Waiting on you** is the open question below.

### The one that does not resolve cleanly

The previous design puts owed records in a band at the top. In Activity that is natural — the view
already reorders. In Arrangement it is a contradiction: pulling a record out of its group is
exactly the "two orderings in one view" this section rejects.

**Proposed:** in Arrangement, do not reorder. Mark the owed rows where they sit, and let the count
live in the view switcher (*"Arrangement · 2 waiting"*), which both names the fact and offers the
view that collects them. In Activity, the band behaves exactly as the previous design specifies.

The cost is stated rather than hidden: an owed record in a collapsed group is one interaction away
instead of zero. The alternative — an exception band that breaks the arrangement — buys that one
interaction at the price of the ordering guarantee the whole view rests on. **This is the least
settled decision in this document.**

## 6. When a member does not resolve

The three outcomes `outcomeFor` already returns, each rendered rather than swallowed:

| outcome | shown as |
|---|---|
| resolved | the record's row, with its age and state line |
| ambiguous | the name, marked, naming both candidates — *"two records answer to this"* |
| dangling | the name, marked, offering the command that would create it |

**Absence refuses; it never substitutes.** A member that cannot be resolved is a member the reader
must be able to see and repair. Dropping it would make the shelf quietly disagree with its own
source, which is the failure mode every option here was chosen to avoid.

## 7. Bootstrap

Something must know which record is the shelf. Two candidates, and the first is chosen:

- **By convention** — `<root>/shelf.zettel`. No registry, nothing to configure, nothing that can
  disagree with the disk. A root without one simply has no groups, and every record in it is
  unfiled. Consistent with `shelf-names.ts`'s existing stance: derive, never store.
- **By declaration** — a key in `roots.json`. Rejected: it is a registry, and it buys only the
  freedom to name the file something else.

Creating one is an ordinary `zettel init` at that path; no new verb is required for the record to
exist. Whether the pane offers a one-click "start a shelf" is a UI question for the plan.

## 8. Relationship to the previous spec

| previous §                     | status |
|--------------------------------|--------|
| §2 no tree                     | **overturned** — see §1 |
| §5 project as an attribute     | **superseded** — groups replace it; `root` may still print on a row, but it is no longer the organising idea |
| §3 the band                    | stands |
| §4 the state line              | stands |
| §6 the sweeper and two phases  | stands, and this design depends on it |

`2026-08-31-shelf-state-design.md` should carry a note pointing here rather than being rewritten:
the reasoning it records — including the reasoning that turned out to be wrong — is worth keeping
legible.

## 9. Testing

- **The projection is not re-implemented.** The shelf's groups are derived with the same
  heading-walk the outline uses. A gate asserting the two agree on one fixture; a second parser
  drifting from the first is the defect.
- **Every unresolved member is rendered.** One case per row of §6's table, and an assertion that
  the count of rendered members equals the count of links in the record — a member may change
  appearance, never vanish.
- **Unfiled is complete.** Every record on the shelf appears exactly once: in a group, or in
  Unfiled, never both and never neither. Asserted as a partition over a fixture corpus, because
  "looks right" cannot see a record that fell out of both.
- **A record in two groups appears in both**, with one row per appearance and no deduplication.
- **No view mixes two orderings.** For Arrangement, a fixture whose link order and activity order
  disagree, asserting the rendered order is the link order at every depth — the defect is a nested
  list quietly re-sorting itself.
- **The view is three-valued, and every view renders.** One case per view, plus the default:
  Arrangement when a shelf record exists, Activity when it does not.
- **A missing shelf record is not an error.** A root without one renders every record unfiled and
  says so; it must not report a failure.
- **Reading the shelf record never writes.** The GATE 6 discipline the pane shells already carry:
  a full open/expand/navigate cycle leaves every `txns/` directory byte-identical.

## 10. Out of scope

- **Deeper than three levels**, which is an outline change.
- **Moving a record between groups from the pane.** Editing the shelf record edits the shelf; a
  drag-and-drop affordance is a later slice and needs its own design.
- **A per-reply timestamp in the margin**, still owed from the previous spec.
- **Durable links.** A `[[name]]` link is by name, and names move under collision. Rendering
  ambiguity (§6) is this design's answer; making a link survive a rename is a separate question
  about record identity that this design deliberately does not open.
