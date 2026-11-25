// Serialization is a model-value concern (DOM-free, registry-independent) — see @zettel/model's
// serialize.ts + ADR 015. @zettel/editor re-exports for API continuity.
export { serialize, deserialize } from "@zettel/model";
