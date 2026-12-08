// Serialization is a model-value concern (DOM-free, registry-independent) — see @zettel/model's
// serialize.ts. @zettel/editor re-exports for API continuity.
export { serialize, deserialize, encodeTransaction, decodeTransaction } from "@zettel/model";
