export const VIEW_DOM = "0.0.0";

export { mount, type MountHandle, type CommitOrigin, type MountCapabilities, type Sel } from "./mount.js";
export { planEdit, intentOf, isComposition, type Intent } from "./input.js";
export { render } from "./render.js";
// Core view-dom is island-AGNOSTIC: this barrel re-exports NO island module. The island
// types live in standalone downstream packages (@zettel/island-table / @zettel/island-figure),
// which depend on view-dom via the "./island-registry" subpath -- so view-dom cannot import
// them back (cycle). Consumers import island constructors/registration from those packages
// directly (or, for tests, via @zettel/test-islands).
