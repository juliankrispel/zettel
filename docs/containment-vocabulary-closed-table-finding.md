# The containment vocabulary is a closed table, not a registry

**Found:** 2026-08-10, reviewing PR #138 (`fix(editor): preserve containment in markdown
input rules`).
**Status:** filed, NOT fixed. This is a design finding, not a defect — nothing is broken
today. PR #138 is correct as written; it is filed here because that PR is what made the
cost visible, and because the plan for that slice named "changing the containment
vocabulary" as an explicit non-goal
(`docs/superpowers/plans/2026-08-10-m2.5-input-rule-containment.md`, § Non-goals).
**Surface affected:** every consumer of block-type semantics — the projector's parent
corrections, the serializer, the input rules, and any future userland block type.

## The finding

`CONTAINMENT` in `packages/projection/src/corrections.ts:31` is a closed `const Record`
that enumerates every block type the system may ever contain:

```ts
export const CONTAINMENT: Readonly<Record<string, readonly string[]>> = {
  root: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code", "marginalia"],
  list: ["list-item"],
  "ordered-list": ["list-item"],
  "list-item": ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "code"],
  blockquote: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list"],
};
```

Core owning the containment *predicate* is correct and should not change — see § Why the
seam belongs in core. Core owning the *list of type names* is the part that does not
scale, because a new block type cannot declare itself; someone must remember to edit this
table on its behalf.

## The failure this shape already produced

The file records the failure in its own comment (`corrections.ts:24-30`):

> `marginalia` (the end-of-doc comment region, @zettel/marginalia's MARGINALIA marker) was
> **MISSING** from this row until 2026-08-06, and was found as an ABSENCE rather than a bug
> … a vocabulary that is incomplete by accident will be incomplete again, which is what
> `root-vocabulary.test.ts` now pins.

Note what the remedy was: a test that pins the table, i.e. core is now *permanently*
responsible for knowing every downstream type, and the enforcement mechanism is a human
remembering to update two places. `@zettel/marginalia` still cannot declare its own
containment. The comment's own prediction — "incomplete by accident will be incomplete
again" — is a statement about the shape, and the shape did not change.

The pinning test then documents the shape's second symptom, a dependency inversion
(`packages/projection/src/root-vocabulary.test.ts:26-29`):

> `"marginalia"` is spelled literally here rather than imported: @zettel/marginalia
> depends on @zettel/projection, so importing its MARGINALIA constant down here would
> invert the dependency. The paired assertion that the constant MATCHES this string lives
> in @zettel/marginalia …

That is the closed table stated precisely: core must name a downstream package's type, but
cannot import it, so the name is duplicated as a string literal and the two copies are kept
in agreement by a test in each package. A registry removes the problem rather than pinning
it — the downstream package registers itself, and core never spells the name at all.

## Why the seam belongs in core (do not push this to userland wholesale)

The containment predicate is a **convergence** property, not a styling preference.
Concurrent edits can leave a `parent` mark pointing at a block that cannot legally hold the
child, or at a cycle. `resolveParentDetailed` (`corrections.ts:97`) consults `canContain` to
promote invalid nesting to root, and that is what guarantees every doc has exactly one
coherent reading regardless of merge order.

If two replicas could hold different vocabularies, they would read the same record
differently. So the predicate, the `"root"` sentinel, `DEFAULT_CONTAINER`, `shadowTypeFor`,
and the correction algorithm all stay in core. Only the *contents* of the table move.

The model layer is already type-agnostic and needs no change: `@zettel/model` treats
`blockType` as an opaque string, and `marker`, `turnInto`, `indent`, and `spliceAt` never
inspect it.

## The cost PR #138 made visible

PR #138 is a net improvement — the code it replaced was an if-chain on literal type strings
with no containment check at all, so structurally illegal conversions simply happened.
Reading the shared vocabulary is strictly better than inventing a second answer.

But it grows the hand-synced surface. `packages/editor/src/input-rule-ops.ts` (at PR head
`942c73d3e44d27c4015cbb6f6bff3a2447bc4922`) now carries a second, independent mini-
vocabulary that must agree with `CONTAINMENT` by hand:

| line | hardcoded knowledge |
| --- | --- |
| `21` | `containerFor`: `ordered-list-item` → `ordered-list`, everything else → `list` |
| `28` | `isListRule`: three literal type names |
| `34` | `resultTypeFor`: special-cases `"code"` |
| `86` | `upgradesExistingItem`: the `list-item` / `task-list-item` pair |

Adding a block type in userland tomorrow means editing two tables in two packages, with
nothing but review catching a miss. That is the same class of gap as the marginalia
absence, one package further out.

## The shape the fix should take

This codebase already has the registry pattern, three times over, for islands:

- `packages/model/src/island-registry.ts:45` — `defineIslandModel`
- `packages/projection/src/island-registry.ts:22` — `defineIslandProjection`
- `packages/view-dom/src/islands/island-registry.ts:50` — `defineIslandView`

`CONTAINMENT` is the one vocabulary that never got the treatment. The fix is a block-type
facet carrying its own containment, with `canContain` becoming a registry lookup rather
than a literal-table lookup. `containerFor` then becomes a facet field ("what container
does this item type need") instead of a conditional in the editor.

## Deliberately not decided here

- Whether the registry is per-type (`defineBlockType("list", { contains: [...] })`) or a
  single vocabulary object passed at document construction. The second has a real argument
  in its favour: a *global mutable* registry is a worse fit for a convergence-critical
  table than for island views, because two replicas that registered different types would
  diverge silently rather than fail loudly. Whichever is chosen must make that divergence
  unconstructible rather than merely unlikely.
- Whether existing records need a migration. Probably not — the table's contents would be
  unchanged at first, only their source would move — but that must be proven, not assumed.

## Not to be confused with

The projector's *corrections* are not this finding. Those guarantee a valid reading, and
`corrections.ts:13-19` already warns that a valid reading is not a gesture's intended
semantics. This finding is only about where the list of type names lives.
