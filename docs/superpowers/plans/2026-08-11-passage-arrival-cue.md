# Passage arrival cue

**Status:** implemented on `codex/attention-marker-motion`

**2026-08-18 amendment:** the SVG swish below is retired. A wrapped real document exposed a
one-line-only paint failure, and arrival targets are not inherently blocks: they may be exact
DOM ranges. The cue now uses one native CSS Custom Highlight over the target contents and
animates a custom property on the target element (or a range's common ancestor). No copied
geometry, generated presentation nodes, or editor-DOM wrappers remain.

## Decision

Use one fast, broad SVG marker swish (prototype C) for every deliberate arrival at a passage.
It won because it reads as one human gesture, remains legible across wrapped lines, and adds
personality without making the reader decode a second navigation symbol. The zigzag fill
(prototype B), the variant switcher, and all prototype-only controls are deleted.

The marker begins only after navigation settles, lingers long enough to identify the arrived
passage, then leaves through a short pigment fade. Reduced-motion presentation remains static.
A new arrival replaces it immediately; it also clears when the marked block changes or is removed,
when scrub mode takes over the document surface, or when the page is left.

## Arrival contract

`arrive(handle, source)` is shared by notifications, canonical hashes, and in-page links. The
source may change URL/scroll behavior, but never marker geometry or motion. Deliberate gestures
replay even when the passage is already visible. History restoration navigates without replay.

The hash is the CLI block handle verbatim. Rendered blocks retain their internal `data-z` key and
also expose the canonical handle as their native HTML `id`; no second spelling is introduced.

## Composition rules

- A removed handle resolves to its tombstone collapse point, centres the surviving neighbours,
  and shows “This passage was removed.” Unknown/foreign handles are refused without guessing.
- An arrival during scrub exits to live head, waits for the remounted DOM's next frame, then
  resolves, scrolls, and draws.
- Local editor commits, peer arrivals, and direct write-door transactions reuse the transaction
  footprint lookup. Only a footprint touching the marked block clears it; deletion also clears
  when the post-delete footprint names the collapse neighbour.
- Quote click-through uses the same removed-passage presenter as deep links.

## Gates

- canonical handle survives initial render and reconcile retagging while `data-z` stays unchanged
- native TOC links carry `href="#<canonical-handle>"`
- source-invariant marker, one active mark, and a single post-arrival fade
- no replay on history restoration; deliberate visible-link replay is deduplicated from hashchange
- footprint clear for local, peer, write-door, unrelated, and removed-target cases
- scrub arrival exits to head before resolving geometry
- removed quote/deep link collapse-point fallback
- real Chromium: one snug swish per wrapped glyph line and replay removes the old generated nodes
