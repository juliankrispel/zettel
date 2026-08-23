# collab-proto

Assembly pieces of the sneakernet collaboration prototype. `txn-io.ts` and the headless client depend on the workspace `@zettel/*` packages, resolved through this tool's `node_modules/@zettel/*` symlinks. (The browser client and seam demo that lived in `web/` retired in row 74 — Newsprint is the browser surface.)

## `src/txn-io.ts` — provisional transaction serialization

> ## ⚠️ `tv: 0` — THIS IS NOT A FROZEN FORMAT.
> The model froze the **document** format (ADR 015); the **transaction** format is the operator's to design. This module is a working draft that the operator's official txn-format slice **supersedes**. Do not build anything durable on these bytes.

`txnToJson` / `txnFromJson` serialize a model `Transaction` (`{ ops, meta }`) with an envelope `{ tv: 0, agent, range, meta, ops }`, using the **same** canonicalization as ADR 015 (the model's exported `canonicalJson`). The only non-JSON-plain part of an op — an island run's `Doc` slot values inside a splice's `insert.content` — is converted via the model's own `serialize`/`deserialize`, so this never drifts from the frozen doc format. `agent`/`range` match the butler filename `<agent>.<counter-range>.json`. Claimed wall-time (`meta.time`, epoch ms) is a writer's claim, **never** consulted by merge/rebase logic.

Run under `tsx` (the model's internal `.js` specifiers need a loader): `npm run test:model`. Tests: round-trip fidelity (incl. a comment-thread island's body-slot Doc), **semantic equivalence** (applying a round-tripped txn is byte-identical to the original), canonical fixpoint, wall-time survival, and envelope strictness.

## `src/layout.ts` — the margin-rail layout algorithm

`layoutRail(cards, gap)` turns comment-card anchors into non-overlapping y-positions for the right-margin rail (docs/sneakernet-collab.md §6). A pure projection of the anchors — cacheable, testable, no DOM.

```ts
layoutRail(
  [{ id, anchorY, height, active? }, …], // sorted ascending by anchorY
  gap,
) // => [{ id, y }, …]  (input order preserved)
```

- **Greedy pass:** `y[i] = max(anchorY[i], y[i-1] + height[i-1] + gap)` — cards push each other down, never overlap.
- **Active pin:** the (at most one) `active` card is fixed exactly at its `anchorY`; cards below relax downward and cards above relax upward (reverse greedy), so a focused card holds its place beside its highlight while its neighbours yield in both directions.

The caller re-invokes on every edit/scroll/resize.

## Test

```sh
npm test              # layout (zero-dep) + txn-io (tsx + workspace model)
npm run test:layout   # just the pure layout suite (Node ≥ 22.18, no deps)
npm run test:model    # just the txn-io round-trip suite (tsx)
```

Layout covers overlap push-down, the active pin with both-direction relaxation, reflow on height change, single card, empty input, two cards sharing one anchorY, active-at-edges, and input purity.
