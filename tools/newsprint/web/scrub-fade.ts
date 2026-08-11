// THE FOOTPRINT FADE -- which rendered blocks get marked `data-changed`, and when the whole
// surface degrades to `data-changed-all` instead (spec § 5.0).
//
// Extracted out of main.ts's scrub wiring so it is IMPORTABLE and therefore testable: main.ts
// runs fetch/EventSource/location.search at module top level and cannot be imported by a test --
// the same reason boundary-render.ts / live-sync.ts were extracted (Task 8 fix round 1, Finding
// 3: wiring with zero coverage is exactly where this slice's defects have lived).
//
// CROSS-PACKAGE COUPLING, not something this file can prove alone (footprint.ts's own header,
// fix round 1 Important-2): `footprintOf` mints block keys via marginalia's local `agent:counter`
// one-liner; the DOM is addressed by view-dom's `zid`, a SEPARATE one-liner in a package
// marginalia cannot depend on. The two must stay byte-identical -- if either ever drifts, this
// function's `querySelector` calls below silently select nothing, and the fade goes quiet while
// every test in both packages stays green. `scrub-fade.test.ts`'s coupling gate closes the loop
// footprint.ts's own comment says it cannot close: it renders a real document, computes a real
// footprint, and asserts a footprint key actually SELECTS a rendered node.
import type { Doc, Transaction } from "@zettel/model";
import { footprintOf, FADE_THRESHOLD } from "@zettel/marginalia";

/**
 * Mark `surface`'s rendered blocks for the transactions crossed by one scrub move. `doc` is the
 * doc being SHOWN (the position moved TO, not the position moved from) -- `footprintOf` resolves
 * ids against it. An empty `txns` list (nothing crossed -- the first frame of a scrub session)
 * clears any stale markers and fades nothing, matching "the first frame is 'now'" (scrub-mode.ts).
 *
 * Idempotent per call: always clears the PREVIOUS call's markers first, rather than accumulating
 * across positions. `renderScrub`'s own `replaceChildren` already discards any `[data-changed]`
 * attribute that lived on a CHILD (a fresh subtree is rebuilt every position), but `data-changed-
 * all` sits on `surface` itself, which `replaceChildren` does not touch -- so this function is the
 * one place that clears it, or a whole-surface fade from a big jump would linger on every
 * following single-block move.
 */
export const applyFootprintFade = (
  surface: HTMLElement,
  doc: Doc,
  txns: readonly Transaction[],
): void => {
  surface.removeAttribute("data-changed-all");
  for (const el of surface.querySelectorAll("[data-changed]")) el.removeAttribute("data-changed");
  if (txns.length === 0) return;

  const keys = footprintOf(doc, txns);
  if (keys.length === 0) return;

  // One pass over the rendered blocks, matching by attribute VALUE rather than building a
  // `[data-z="…"]` selector string per key: `CSS.escape` (the convention this file's siblings use
  // for a handful of keys, e.g. main.ts's `attentionTargetElement`) is unimplemented in jsdom
  // (confirmed against jsdom 25.0.1 -- `window.CSS` is `undefined`), and this function is
  // deliberately importable/testable, unlike those main.ts call sites which only ever run in a
  // real browser. A plain equality scan needs no escaping at all and costs the same O(rendered
  // blocks) either way.
  const rendered = [...surface.querySelectorAll<HTMLElement>("[data-z]")];
  const totalBlocks = rendered.length;
  if (totalBlocks > 0 && keys.length / totalBlocks >= FADE_THRESHOLD) {
    surface.setAttribute("data-changed-all", "");
    return;
  }
  const wanted = new Set(keys);
  for (const el of rendered) {
    const key = el.getAttribute("data-z");
    if (key !== null && wanted.has(key)) el.setAttribute("data-changed", "");
  }
};
