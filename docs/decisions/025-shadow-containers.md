# 025 — Shadow containers: the reading satisfies CONTAINMENT even when the record does not

- **Status:** Accepted — 2026-08-06.
- **Relates to:** ADR 005 (correction order), ADR 008 (nearest-valid-ancestor, still Proposed),
  ADR 006 (tombstones), ADR 019 (retirement by name);
  `packages/projection/src/corrections.ts`, `packages/projection/src/segment.ts`.

## Context

Projection corrects structurally-invalid parent references at read time: an orphaned,
cyclic, or invalidly-nested parent collapses the block to **root**. That rule is total,
convergent, and has been correct since M0 — but it is not *sufficient*, because collapsing
to root is not itself checked against `CONTAINMENT`.

`CONTAINMENT.root` lists the types a document may hold at top level, and `list-item` is not
among them — it is, today, the **only** declared type root cannot contain. So the
correction could produce a tree that the projection's own vocabulary calls invalid.

This was not hypothetical. `zettel revise` against a container handle deletes the container
marker without reparenting its children (`tools/collab-proto/src/client-core.ts`'s
`buildAppendOps` only ever parents markers it mints itself). In the live roadmap record,
that tombstoned the `ordered-list` marker `julian-krispel:3888` and stranded its seven
items, which promoted to root and rendered as bare `<li>` elements — escaping the `ul/ol`
width rule and running under the margin rail. The record was never corrupt; the *reading*
was.

## Decision

**A projected tree always satisfies `CONTAINMENT` with respect to its parent, root
included.** Where a root-promoted block's type cannot live at root, the reading encloses it
in a **shadow container**.

- **Placement.** Shadows wrap only *root-promoted* blocks, so they occur only at root.
  `BlockNode.children` therefore stays `BlockNode[]`; only `ProjTree.children` widens to
  `ChildNode = BlockNode | ShadowNode`.
- **Type recovery.** The container type is the block's **declared** parent's raw
  `markerType` when that parent can contain it — read through the tombstone if the parent
  is dead (`runsFrom`, O(log n), and only ever consulted for a damaged block). Otherwise
  it is `DEFAULT_CONTAINER[childType]` (`list-item → list`). This is what lets a deleted
  `ordered-list` still read as an ordered list rather than degrading to bullets.
- **Grouping.** Maximal runs of *consecutive* root-level blocks sharing a declared parent
  share one shadow. Consecutive-only is load-bearing: grouping distant siblings would
  reorder the reading, a worse defect than the one being repaired.
- **Enclosure predicate.** "A container is known for this type", not "root cannot contain
  it". `CONTAINMENT.root` is a declared vocabulary, not a census — types outside it that
  legitimately live at root (`marginalia`) are not damage and are left alone.
- **No `blockType` is ever mutated**, and no repair transaction is minted. The record is
  untouched; this is interpretation, not migration.

## A shadow has no identity, by construction

A shadow corresponds to no run in the record, so `ShadowNode` has **no id-shaped field at
all** — not a synthetic id, not a reserved sentinel, not the dead marker's id.

This is the whole point, and it was the condition on which the design was accepted. The
alternative considered — reusing the tombstoned marker's `PositionId` — is the
**wrong-referent** family in a container costume. `offsetOf` does not return `null` for a
tombstoned id; it returns a **collapse point**. Every existing "is this block real?" guard
in the codebase is written against `$implicit`, which is a *never-seen* id and therefore
returns `null`, so all of them fail **closed** for `$implicit` and would have failed
**open** for a tombstoned lookalike: `view-dom/src/selection.ts` (caret mis-mapping),
`mount.ts`'s `toggleTaskCheckbox` (a mark written at the wrong live range),
`markdown/src/from-doc.ts` (`lang`/`checked` read off a neighbouring run).

Mitigating that with a whitelist of exclusion sites would have been nine chances to fail
open, and whitelists rot. With no id field, the offending sentence is not merely
discouraged — it does not typecheck. The compiler is the whitelist, and compilers do not
rot.

Consequently a shadow also carries **no `data-z`** and is **never recorded in the
`OffsetMap`** (`render.ts`'s `renderShadow`). Selection, caret mapping, and every write
path resolve through that map, so a shadow is structurally invisible to all of them. Its
DOM key (`data-z-shadow`) is view-local, used only for reconcile's element matching.

## Why not the alternatives

**Re-type root-invalid blocks (`list-item → paragraph`).** Smaller, and it appeared to
close the invariant for cycles and invalid-nesting too. It does not: re-typing a block
silently invalidates its **own children**, which were validated against its old type
(`canContain("list-item", "list")` holds; `canContain("paragraph", "list")` does not). The
executable counterexample is case 2 in `shadow-containment.test.ts`. Making it total would
require cascading the re-type into descendants, destroying the per-block locality that
ADR 005's cycle valve depends on.

**Orphan-scoped shadows.** Also insufficient: cases 3 and 4 show the defect reaching root
via cycle and invalid-nesting, with no absent parent anywhere. Hence the uniform rule
above, keyed on the declared parent whatever its state.

## Consequences

- Locality survives. Shadow *type* and *group key* are pure functions of a block's own
  fields, so `resolveParent` is untouched and ADR 005's argument still holds. Grouping is
  neighbour-dependent, but only in tree construction — and adding or removing a root block
  is a structural change, which already forces a full forest rebuild.
- Both projectors share one implementation (`encloseRootInvalid`), so the pure/incremental
  differential cannot drift.
- Readers agree: `@zettel/markdown` exports a shadowed list as the list it visually is, or
  the screen and the export would be two different documents.
- Consumers that walk `ProjTree.children` must handle `ChildNode`. `rootBlocks(tree)` is
  the narrowing helper for callers that know their document is well-formed; it **throws**
  rather than filtering, so an unexpected repair surfaces instead of silently dropping
  content.
- **Not addressed here:** `corrections()` still reports an `orphaned-parent` repair for an
  enclosed block. That remains correct — the repair removes a dangling parent reference and
  is a no-op on the reading — but a future "materialize shadow containers into the record"
  door is a separate decision.
- **Surfaced, not fixed:** `marginalia` lives at root but is absent from `CONTAINMENT.root`,
  so the vocabulary is incomplete. Harmless today (the enclosure predicate ignores types
  with no known container), but the row should be added deliberately.
- **The write-side defect stands.** `zettel revise` still strands children when it replaces
  a container. This ADR is the reading's guarantee; it reduces the blast radius of that
  gesture but does not excuse it.
