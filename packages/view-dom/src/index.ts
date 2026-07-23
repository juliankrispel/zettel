export const VIEW_DOM = "0.0.0";

export { mount, type MountHandle } from "./mount.js";
export { planEdit, intentOf, isComposition, type Intent } from "./input.js";
export { render } from "./render.js";
// The table reference module's public surface (registration + constructors + the slot
// helpers that now live there). Wildcard so core names no table concept even in this
// barrel. Core tests reach these via @zettel/test-islands, never view-dom directly; the
// demo reaches the slot helpers here, from the reference module's public exports.
export * from "./islands/table.js";
// The figure reference module's public surface (registration + constructor). Figure is the
// SECOND registered island type — a structurally-different 2-slot shape proving the seam is
// island-type-agnostic. Named exports (not a wildcard) so its slot-name constants stay private.
export { registerFigureIsland, figureIsland } from "./islands/figure.js";
