# Navigating by record — design

**Date:** 2026-09-01
**Status:** design, from a working session against the shipped 0.58.0 shelf
**Builds on:** `2026-09-01-shelf-as-a-record-design.md` (shipped as CLI 0.58.0, merge `e3dd19bc`).
That design stands. This one moves its store, makes its links durable, and fixes the surface it
is read through.
**Surface:** `tools/newsprint/web/documents-pane.tsx`, `main.ts`, `record-links.ts`,
`newsprint.css`, `tools/zettel-cli/src/arrangement-io.ts`, `tools/butler/src/serve.ts`

---

## 1. What we learned by using it

The shelf-as-a-record slice shipped and was then used for the first time. Everything below comes
from that hour, not from speculation. The owner's verdict: *"I do generally like the idea of using
a zettel doc for the navigation"* — and *"the UX is a bit confusing though I have to say."*

Both halves are load-bearing. The medium is right; the surface is not.

**The evidence that mattered most was an accident.** Asked to demonstrate the feature, the author
of the shipped design put the shelf record at `docs/shelf.zettel` — beside the 25 records it
organises — and the endpoint returned zero groups, because the convention is
`<configured-root>/shelf.zettel` and the configured root is the repository root. Someone who had
written that convention the same day still put the file in the wrong place on the first attempt.
That is not a discoverability wrinkle; it is the design telling us the per-root store is wrong.

**A second finding, from the same minute:** once created, the shelf record appears in its own
shelf. The list went from 41 records to 42 and `shelf` sits in Unfiled — the map is a pin on
itself.

## 2. What is already right, and must not be rebuilt

Stated first, because the temptation after a "the UX is confusing" is to start over, and most of
this is sound.

- **Presence maintains itself and stores nothing.** Unfiled is derived on every render as *every
  record no group names*, from the live `GET /` answer. A new record appears by itself; a deleted
  one leaves by itself. There is a partition gate: every record is in a group or in Unfiled,
  never both and never neither. The owner asked for a tree that "tracks files" and offered to
  scope it down to "only items created within the app" — that concession is refused here, because
  tracking *everything* is free and tracking a subset would require storage.
- **Three states stay apart** — arranged, not arranged, arrangement broken — from disk to screen.
- **A view owns its ordering.** Nothing re-sorts inside a group.
- **The arrangement is a document.** Groups, their order, their nesting, their prose. That is what
  the owner said he liked, and it is what everything below preserves.

## 3. The store moves: one global shelf, born automatically

**Decided in conversation, and the accident in §1 is the argument.**

One shelf record for the whole host, at `<held>/shelf.zettel` — beside the records under host
custody, in the directory the server already scans and unions into its roots.

**Why there and not `~/.local/share/zettel/shelf.zettel`.** The shelf must be *openable*: its
whole claim is that you can read and edit your own navigation in the ordinary editor. That
requires the server to serve it, which requires it to sit somewhere the scan reaches. `held/` is
already scanned and already host-local. A sibling directory would need a bespoke route to reach a
record — machinery bought for nothing.

**What this costs, stated plainly — and the cost is backup, not clone-travel.** A global shelf is
machine-local. The first draft of this section framed that as losing the clone, which undersells
it: records live in git, and `<held>/` is precisely the directory nothing backs up. §3's own
re-earned justification sharpens the knife — *the only thing stored is the part you authored*,
which is to say the only part that cannot be recomputed. Everything derived returns by itself;
the prose does not.

**The escape hatch exists and is not built here.** The shelf is an ordinary record at a fixed
known path, so carrying it between machines is `cp -r` and backing it up is whatever backs up a
directory. Syncing it properly is deferred (§9) rather than refused, and it is a cheap deferral
for the same reason the record won on: a record is exactly the thing that gains sync for nothing
once the hosted relay carries it.

### One shelf is one blast radius

`Arrangement` today carries `unreadable` **keyed by root**: a malformed shelf in one repository
leaves the other three arranged. A single global shelf collapses that — one unloadable
`base.json` and the whole navigation is gone. Three consequences, all cheap now and expensive to
retrofit:

- **Unfiled derives independently of the shelf's readability.** Unfiled is *every record no group
  names*; when there are no readable groups it must subtract **nothing** rather than render
  nothing. A broken shelf leaves you looking at a complete flat list of every record you have —
  never an empty pane.
- **"The arrangement could not be read" is a first-class rendered state**, carrying `detail`
  verbatim. Same loud-never-silent rule §6 applies to unresolved members.
- **`ArrangedGroup.root` and `UnreadableShelf.root` retire with the plural.** They exist only
  because there were many shelves. A vestigial `root` on every group is how a future session
  concludes there are still several.

**Why the trade is right anyway.** Two reasons, and the second is the real one:

- A per-root shelf **cannot express a group that crosses repositories**. The corpus spans four
  roots; the grouping lives in the owner's head, which was the founding premise, and heads do not
  respect repository boundaries. Per-root is not merely inconvenient here, it is structurally
  incapable of holding the arrangement being asked for.
- The creation friction disappears: one file, one known place, nothing to guess, and the app can
  make it without writing an uninvited record into anybody's repository.

**"Why a record, then?"** — re-earned rather than inherited, because the clone argument is gone.
The answer is better than the old one: **the only thing stored is the part you authored.** Groups,
their order, their nesting, their prose. Everything mechanical is derived (§2). That is a
low-churn document a person reads and edits, which is what a record is good at — and low-churn
matters, because on 2026-09-01 a defect was fixed in which reading cost scaled with a record's
transaction history. An index that rewrote itself on every file change would have walked straight
back into it.

**Born automatically — on the first WRITE, never on a read.** The earlier draft of this section
had the server birth the shelf when a `GET /.shelf/arrangement` found none, and §8 carved an
exception into *reading never writes* to allow it. The exception is unnecessary, and a law with
one exception is not a law.

**An absent shelf and an empty shelf produce the same answer**: no groups, everything Unfiled. So
the read answers honestly from nothing, and birth moves to the first act that is already a write —
§7's door. Someone opens the arrangement to edit it; that is an act; the record is born under it.
A fresh machine looks identical either way, `reading never writes` stays absolute, and §8's test
gets stronger rather than weaker: **two arrangement reads against a host with no shelf create no
record at all.**

This couples §3 to §7: the door *is* the birth, and they ship together. Birth-on-read would
otherwise arrive by default because the door was scheduled in some later plan.

**Which seat.** The record is born under the **host** seat, the same one custody births held
records under — nobody authored an empty shelf. Groups written afterwards are the reader's, under
their `?as=` seat. Two seats in one record is ordinary here; leaving it unstated is how it becomes
a bug report.

**Birth goes through custody, not through the router.** `tools/butler` is a zero-dependency relay
and birthing a record needs `@zettel/model` and the `Client` — the exact wall the 0.58.0 slice hit
when it tried to reach `loadDoc` from `serve.ts`. `custodyHandlers` already births held records
and is already injected through `ServeOptions`; the shelf's birth is one more handler on that
seam, computed in `serve-verb.ts`. An implementer who reaches for `Client` inside `serve.ts` will
get `ERR_MODULE_NOT_FOUND`, and the import-graph gate added in 0.58.0 will fail them first.

**Per-root shelf records are retired, not deprecated.** `<root>/shelf.zettel` stops being read.
Two homes for one fact is what the previous design's §3 forbids, and keeping the old path "just in
case" is exactly how they come to disagree. Nothing on this machine has one, so nothing migrates;
if a record exists at an old path it is an ordinary record and stays one.

**The shelf hides from its own listing.** A map is not a pin on itself. It remains reachable —
§7 gives it a door — and it remains an ordinary record to every other surface.

## 4. Links stop being names

**The defect.** A member is the text `[[name]]`, resolved by name at render. `shelve()` lengthens
a name when two records collide, so a link written before a collision resolves to nothing or to
two things afterwards. There is also no autocomplete, because at typing time there is nothing to
complete against.

**The key that was always there.** The previous design's §1 says a record's identity *is* its
absolute path, and the collision rename is a **display** rename — `shelve()` changes the name it
computes, not the directory. The path is untouched. A member stored by path is therefore already
durable against the thing that actually breaks it, with no signing and no identity work.

Measured, so the alternative is closed honestly: **3 of 30 records on this machine are signed**,
so `recordIdOf` — the content-hash identity that would otherwise be the obvious durable key —
exists for one record in ten. Path is available for all of them.

### The form: text, plus a mark carrying the path

Three options were weighed.

| | keeps the document writable | durable under rename | risk |
|---|---|---|---|
| autocomplete only, still by name | yes | **no** | treats the symptom |
| an inline void carrying the path | **no** | yes | an unregistered island type has its ops **skipped** on load — observed today, `34 op(s) skipped: unregistered-island-type` |
| **text + a mark carrying the path** | yes | yes | chosen |

`[[margin]]` stays literal text: typed by hand, read in `zettel read`, greppable. A `record` mark
over that text carries the absolute path. The renderer resolves the **path** and displays whatever
that record is called **now**.

- **The mark covers the whole `[[name]]`, brackets included.** Stated because it is exactly the
  kind of ambiguity that ships as a bug: the brackets are the link's syntax, a mark over the inner
  name alone would leave two characters at each end that belong to nothing, and `linksInBlock`
  already reports the occurrence's range including them. One range, one owner.
- **Non-expanding bias**, joining `link`, `parent`, `in-reply-to` in `markConfig`. A reference
  whose anchor drifts onto a neighbour is not a weaker reference, it is a wrong one.
- **It degrades.** Strip the mark and a by-name link remains, behaving exactly as it does today.
  That is the difference between adding a channel and replacing one.
- **Collisions stop mattering**, because the name was never the key.
- **A genuine move still dangles.** Someone `mv`s a record and the path is wrong. That is a real
  move, it should say so, and §6 renders it.

### Where the resolution lives — one resolver, still

§4 said "the renderer resolves the path", and taken literally that grows a second resolver.
`links.ts` exists to make that impossible: `outcomeFor` is a pure re-shaping of `resolve()`, and
its own comment says *if you find yourself adding a condition here that inspects a name, stop.*

So: **path resolution goes into `resolve()`**, `outcomeFor` gains the fourth arm, and every
consumer above it — the decoration provider, `arrangementOf`, the pane — keeps reading one answer.
Three consequences the plan carries rather than discovers:

- **`linksInBlock` must see marks.** It takes a `BlockReading` today and cannot read them, but it
  needs the mark's value at the occurrence's range. That is a signature change to *the* scanner,
  shared by the CLI's link sweep and by the per-keystroke decoration provider. `record-links.ts`'s
  own header documents time being hunted out of exactly this path on 2026-09-01, and this slice
  puts work back into it. **The plan states the new per-keystroke cost and where it was measured**,
  or the next person re-runs that hunt from scratch.
- **`groupsIn` dedupes by name within a group** (`arrangement.ts:50`, `members.includes(name)`).
  Path-keyed, two `[[margin]]` links pointing at different records are two members, not one. The
  plan names the new dedupe key.
- **`hrefFor` stays name-keyed.** A path-resolved member's URL comes from the resolved record's
  *current* name. That is correct and it is worth writing down, because "membership is path-keyed"
  sitting beside "URLs are name-keyed" invites a later session to unify them.

### Autocomplete

Typing `[[` offers the records the server already lists, ranked the way Quick Find ranks them —
the same `matchingDocuments` the shelf's own search uses, so a picked row and a typed row cannot
drift. Accepting inserts the name **and** the mark. Declining leaves you with plain text, which
still works.

### The asymmetry, stated rather than implied

§4 says the mark degrades, and that is true in the direction it means: strip the mark and a
by-name link still works. It hides the other direction. **The mark is only ever inserted by
autocomplete**, so a link typed by hand — in the very editor this design chose the mark to
protect, or through `zettel read`, or with `sed` — carries no path and is exactly as fragile as
today's.

That is acceptable for this slice and it must not be read as "the two forms are equivalent". The
repair is a deferral, not a denial: a gesture that pins an already-name-resolved link to its
record's path, so a hand-written document can be upgraded in place. §9.

## 5. Navigation stops reloading the page

**One defect, three complaints.** Clicking a record is `location.href = …` — a full page load that
re-runs the bundle, re-fetches the shelf, and re-mounts the editor. The owner reported it three
ways: *"there is a lag when its loading"*, *"navigating itself seems to automatically reload the
entire page… it should be extremely fast"*, and *"when I click on a graph link in a doc I can't
easily go back to where I came from"*. The window is chrome-less, so there is no browser Back to
fall back on either.

**The rule that must survive.** `documents-pane.tsx` argues, correctly, that every row that
navigates is an anchor with a real `href`: a button throws away middle-click, cmd-click, "open in
new tab", the status-bar preview, and the browser's own history — *"features you get for free by
choosing the right element, and lose invisibly by choosing wrong."*

**That rule is about the element, not about the reload.** Keep the anchor and its `href`;
intercept only a **plain** left-click (no modifier, no middle button, not a new-tab gesture);
swap the document in place and `history.pushState`. Every modified click falls through to the
browser untouched, and every benefit the rule names survives.

**What gets re-run, and what does not.** `main.ts` already separates page boot from document
mount. Navigation re-runs the document half — fetch the record, mount the editor — and leaves the
shelf list, the arrangement, the seat and the connection alone.

**Back becomes a control.** `history.back()` now has somewhere to go, but a chrome-less window
offers no way to press it. The masthead gains one, shown when there is history to return to.
`popstate` navigates the same way a click does.

**The seat survives the swap.** Every href already carries `?as=<seat>` and the pushed URL must
too — a navigation that dropped it would silently re-seat the reader, which is worse than a
reload.

### There is already an owner of the history stack

**`passage-hash.ts` owns `popstate`** — page-level, registered once at boot (`passage-hash.ts:50`,
started from `main.ts`), never torn down per mount. §5 adds a second owner of one stack, and the
failure is concrete rather than theoretical:

`onPopState` reads `location.hash` and restores that passage. Passage handles are
`offset.agent-b64`, and **the same handle string can be live in two different records.** So going
Back out of a record you reached from a passage link can scroll the newly-mounted record to a
block that resolves perfectly and is the wrong paragraph. Silent, plausible, and exactly the class
of defect that survives a demo.

**One history owner, or an explicit protocol between two.** Either the navigation coordinator owns
`popstate` and hands passages to `passage-hash`, or a pushed navigation state names the record it
belongs to and the passage coordinator restores only when the popped state names the record
currently mounted. The plan picks one; what it may not do is add a listener and leave the two to
find out about each other at runtime.

### Two smaller seams in the same neighbourhood

- **`main.ts:2483` carries a comment that §5 makes false**: *"A full navigation, not a client-side
  route change — this page has none, and `/<name>/` is a real page load."* That is load-bearing
  documentation of a deliberate choice. The slice that falsifies it rewrites it; a confident lie
  beside new code is worse than no comment.
- **The shelf list goes stale across a navigation.** `installRecordLinks` reads `shelf: () =>
  shelf` from module scope, resolved once before the first mount. A navigation that deliberately
  leaves the shelf fetch alone — which is the point — means link decorations, and later §4's
  autocomplete, rank against a list captured at boot. That is acceptable and it is a **choice**:
  the plan states when the list does refresh (a new record arriving over the stream is the
  obvious moment) rather than letting staleness be an accident.

**This section is separable.** §5 shares no mechanism with §3, §4 or §7 — the `popstate` seam
above is internal to it. It ships first: it is what the owner felt most (*"it should be extremely
fast"*), it is independently testable, and it proves the boot/mount split holds before anything
else leans on it.

## 6. What a broken member looks like

The three outcomes stay rendered rather than swallowed, and gain a fourth:

| outcome | shown as |
|---|---|
| resolved | the record's row, named as it is called now |
| ambiguous | the name, marked, naming both candidates |
| dangling | the name, marked, offering to create it |
| **`unresolved-path`** | the name, marked, saying the path holds no record — and the copy names the likely cause when it can |

**The fourth outcome is new** and is the honest consequence of §4: a path-keyed member whose path
is empty is a different fact from a name that never resolved, and the two want different repairs.

**It is named for what was observed, not for a cause.** An earlier draft called it `moved`, which
asserts something the system never saw. What was actually observed is that the path holds no
record; the causes are a genuine `mv`, a deletion, a root that is not currently scanned, or an
unmounted disk. Under §3 that third case stops being exotic — a global shelf spans four roots by
design, so **a group crossing repositories shows every member of a closed root as unresolved.** A
whole group going red under a word meaning "someone moved these" is a false alarm the design walks
into deliberately.

**The copy earns its keep by splitting the useful case:**

- path empty, **and the name resolves elsewhere** → very likely a genuine move. Show the
  candidate and offer it as a one-click repair.
- path empty, name resolves nowhere → gone. Say so.

**With one hard rule: no silent fallback to name resolution.** Auto-following the name would
resurrect exactly the collision bug §4 exists to kill. Offer the repair; never take it.

## 7. The surface

Four faults, observed on screen, each small:

- **Prose dominates.** A group's note renders at nearly body size between the heading and the
  records, pushing the first group's members toward the fold. It becomes quiet and single-line,
  expandable in place. A group may still say why; it may not shout it.
- **The tree does not read as a tree.** A group and a subgroup are nearly the same object — the
  nesting is real to a screen reader (`h3`/`h4`/`h5`, `role="group"`, shipped last week) and
  visually is only indentation. It gains a visual grammar that does not rely on left padding
  alone.
- **Groups do not end.** Nothing closes one group before the next begins.
- **There is no way in.** Nothing says the arrangement is a document, or offers to open it. The
  Arrangement view gains a quiet door to the shelf record — which is also how a hidden shelf (§3)
  stays reachable.

**Dragging records between groups remains out of scope** (see §9). The door in is the gesture this
slice ships; direct manipulation is a later design that this one does not foreclose.

## 8. Testing

- **Reading creates nothing.** Two arrangement reads against a host with no shelf record create
  **no record at all**, and both answer "no groups, everything Unfiled". This replaces the
  earlier draft's carve-out; there is no exception to gate around any more.
- **The door births it, once.** Opening the arrangement twice creates one record, not two, and
  the second opens the first.
- **A born shelf is a well-formed record** — it loads, it is editable, and it carries a birth
  transaction under the **host** seat, with a reader's later groups under the reader's own.
- **A broken shelf still shows every record.** With the shelf's `base.json` unloadable, the pane
  renders a complete flat list plus the could-not-be-read sentence carrying `detail` — never an
  empty pane. This is the single-blast-radius guard and it is the one worth proving red.
- **No `root` survives on a group.** Asserted on the served shape, because a vestigial field is
  how a later session concludes there are several shelves.
- **The shelf does not list itself**, and is still reachable through §7's door.
- **A collision does not break a member.** Two records collide, `shelve()` lengthens both names,
  and a path-marked member still resolves to its own record — the case that is broken today.
- **A path that holds nothing reads as `unresolved-path`**, not as dangling: one case per row of
  §6's table, including the new one — and separately, that a member whose root is merely **not
  currently scanned** takes that same arm rather than being reported as gone.
- **The name is never silently followed.** A member whose path is empty and whose name resolves
  elsewhere offers the candidate and does **not** navigate to it. Proven by driving the repair
  and asserting it took an act.
- **One `popstate` owner.** Arriving at a record through a passage link, navigating away, and
  going Back does not scroll the newly-mounted record to a same-handle block of its own. This is
  §5's silent-wrong-paragraph case and it needs a fixture where the handle genuinely collides
  across two records.
- **The mark degrades.** Text with no `record` mark resolves by name exactly as today, so an
  older shelf record keeps working.
- **Autocomplete inserts both** the name and the mark, and ranks by the same `matchingDocuments`
  the shelf search uses.
- **A plain click does not reload.** Asserted by identity: the editor instance and the shelf
  fetch survive a navigation. A cmd/middle/modified click is **not** intercepted — asserted
  separately, because that is the half a naive interception silently breaks.
- **Back returns to the previous record**, and the control is absent when there is nowhere to go.
- **Reading never writes**, with no exception left to phrase: a full open/expand/navigate cycle
  leaves every `txns/` byte-identical, the shelf's included. Birth is a write, reached only
  through §7's door.

## 9. Out of scope

- **Dragging records between groups**, and any direct manipulation of the arrangement in the pane.
- **Syncing the shelf between machines.** A named deferral, not a refusal: the shelf is an
  ordinary record at a fixed path, so `cp -r` carries it today and the hosted relay makes it
  nearly free later — a record is precisely the thing that gains sync for nothing. §3.
- **Pinning a hand-written link to a path.** The mark is only ever inserted by autocomplete (§4),
  so a link typed by hand stays name-fragile. The repair is a gesture that upgrades an existing
  name-resolved link in place, and it is owed.
- **Making a link survive a genuine `mv`.** Path-keyed membership fixes collisions, which is the
  rot that exists. Surviving a real move needs record identity for unsigned records — 27 of 30
  here. **This now has two customers, this slice and the identity work, so it belongs on the
  board rather than only in an out-of-scope list.** Boarded, never absorbed.
- **Signing records** to obtain `recordIdOf` as a key.
- **Migrating per-root shelf records.** None exist; §3 retires the path rather than converting it.
- **A per-reply timestamp in the margin**, still owed from two specs ago.

## 10. How this slices

Three slices, in this order, each pausing for the owner's word before it merges — asked explicitly
even when the answer looks obvious.

1. **§5 navigation, alone**, including the `popstate` reconciliation. Felt hardest, independently
   testable, and it proves the boot/mount split holds before anything else leans on it.
2. **§3's store move together with §7's door**, with birth-on-write. They are one act: the door is
   the birth, and separating them is how birth-on-read arrives by default.
3. **§4's links with §6's outcomes.** §6's fourth state has no meaning until membership is
   path-keyed.

§7's other three faults — prose weight, tree grammar, group ends — are markup and CSS depending on
none of it. Ride them wherever there is room, or trail them; they gate nothing.
