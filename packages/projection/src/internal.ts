// For other Zettel packages only (the mount): not part of the projection's public API, and not
// re-exported by its index. `placesOf` answers where a block is drawn in the tree a projector
// returned last, from the maps that projector already keeps, without walking the tree.
export { placesOf, type Place } from "./projector.js";
