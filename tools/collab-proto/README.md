# collab-proto

Standalone pieces of the sneakernet collaboration prototype that are pure and DOM-free.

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
npm test        # node --test, zero deps; requires Node ≥ 22.18
```

Covers overlap push-down, the active pin with both-direction relaxation, reflow on height change, single card, empty input, two cards sharing one anchorY, active-at-edges, and input purity.
