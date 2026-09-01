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

**What this costs, stated plainly.** A global shelf is machine-local: it does not travel with a
clone, is not committed beside the records it organises, and does not reach a collaborator. The
previous design chose per-root precisely to avoid that, and choosing "a record" over "a
`groups.json`" rested partly on it.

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

**Born automatically.** The server creates `<held>/shelf.zettel` when it first needs to answer for
an arrangement and finds none. No `zettel init`, no button, no root to choose. It is host storage,
so creating it is not an imposition on anyone's repository.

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

### Autocomplete

Typing `[[` offers the records the server already lists, ranked the way Quick Find ranks them —
the same `matchingDocuments` the shelf's own search uses, so a picked row and a typed row cannot
drift. Accepting inserts the name **and** the mark. Declining leaves you with plain text, which
still works.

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

**This section is separable.** §5 shares no mechanism with §3, §4 or §7: it touches navigation and
nothing touches it back. If the plan wants a first slice that is shippable on its own, this is it,
and it is the one the owner felt most (*"it should be extremely fast"*).

## 6. What a broken member looks like

The three outcomes stay rendered rather than swallowed, and gain a fourth:

| outcome | shown as |
|---|---|
| resolved | the record's row, named as it is called now |
| ambiguous | the name, marked, naming both candidates |
| dangling | the name, marked, offering to create it |
| **moved** | the name, marked, saying the path no longer holds a record |

**Moved is new** and is the honest consequence of §4: a path-keyed member whose path is empty is a
different fact from a name that never resolved, and a reader must be able to tell which repair is
needed.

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

- **The shelf is born once.** Two arrangement requests against a host with no shelf record create
  one record, not two, and the second answers from it.
- **A born shelf is a well-formed record** — it loads, it is editable, and it carries a birth
  transaction under a host seat.
- **The shelf does not list itself**, and is still reachable through §7's door.
- **A collision does not break a member.** Two records collide, `shelve()` lengthens both names,
  and a path-marked member still resolves to its own record — the case that is broken today.
- **A moved member reads as moved**, not as dangling: one case per row of §6's table, including
  the new one.
- **The mark degrades.** Text with no `record` mark resolves by name exactly as today, so an
  older shelf record keeps working.
- **Autocomplete inserts both** the name and the mark, and ranks by the same `matchingDocuments`
  the shelf search uses.
- **A plain click does not reload.** Asserted by identity: the editor instance and the shelf
  fetch survive a navigation. A cmd/middle/modified click is **not** intercepted — asserted
  separately, because that is the half a naive interception silently breaks.
- **Back returns to the previous record**, and the control is absent when there is nowhere to go.
- **Reading never writes**, still: the whole cycle leaves every `txns/` byte-identical apart from
  the shelf's own birth.

## 9. Out of scope

- **Dragging records between groups**, and any direct manipulation of the arrangement in the pane.
- **Making a link survive a genuine `mv`.** Path-keyed membership fixes collisions, which is the
  rot that exists. Surviving a real move needs record identity for unsigned records — 27 of 30
  here — and that is its own question.
- **Signing records** to obtain `recordIdOf` as a key.
- **Migrating per-root shelf records.** None exist; §3 retires the path rather than converting it.
- **A per-reply timestamp in the margin**, still owed from two specs ago.
