export const VIEW_DOM = "0.0.0";

export { mount, type MountHandle } from "./mount.js";
export { planEdit, intentOf, isComposition, type Intent } from "./input.js";
export { render } from "./render.js";
// The table reference module's public surface (registration + constructors). Core tests
// reach these via @zettel/test-islands, never view-dom directly. cellKey stays in core
// this task (projection/view still consume it) — re-exported here for the same test seam.
export { registerTableIsland, tableIsland, addRow, addColumn, removeRow, removeColumn, type TableChange, type TableProps } from "./islands/table.js";
export { cellKey } from "@zettel/model";
