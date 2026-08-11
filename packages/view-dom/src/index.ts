export const VIEW_DOM = "0.0.0";

export { mount, type MountHandle, type CommitOrigin, type MountCapabilities, type Sel } from "./mount.js";
export { planEdit, intentOf, isComposition, type Intent } from "./input.js";
export { render, renderChild, renderBlock, type OffsetMap } from "./render.js";
// renderChild/renderBlock/OffsetMap are re-exported (not just render()) so a caller can build
// the SAME block subtree render() produces WITHOUT its hardcoded `contenteditable="true"` root
// -- the seam tools/newsprint/web/scrub-render.ts (time-machine scrub mode, Task 5) depends on.
// Deliberately no NEW behaviour here: render.ts already exports both at module scope (render.ts
// exports renderBlock at :303 for reconcile.ts's own use); this only widens what the PACKAGE
// barrel re-exports, so an outside-package consumer can reach the inert (non-editable) render
// path without a second, forked block-renderer implementation.
// Core view-dom is island-AGNOSTIC: this barrel re-exports NO island module. The island
// types live in standalone downstream packages (@zettel/island-table / @zettel/island-figure),
// which depend on view-dom via the "./island-registry" subpath -- so view-dom cannot import
// them back (cycle). Consumers import island constructors/registration from those packages
// directly (or, for tests, via @zettel/test-islands).
