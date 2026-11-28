// @zettel/editor-core -- the DOM-free editor core: the incremental commit -> history -> clock ->
// notify loop over @zettel/model that the DOM mount drives (one authoritative doc, mutated in
// place; peers land via `applyExternal`). No DOM surface (grep-gated by txn-loop.purity.test.ts,
// which scans this whole package's src).
export {
  createTxnLoop,
  type TxnLoop,
  type CommitOrigin,
  type CommitListener,
  type CaretAnchorSpan,
  type ApplyExternalHooks,
} from "./txn-loop.js";
