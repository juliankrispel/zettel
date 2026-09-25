// @zettel/editor-core -- the DOM-free editor core. Two engines over @zettel/model, no DOM
// surface (grep-gated by txn-loop.purity.test.ts, which scans this whole package's src):
//
//   - `txn-loop.ts`  -- the INCREMENTAL commit -> history -> clock -> notify loop the DOM
//                       mount drives (one authoritative doc, mutated in place; peers land via
//                       `applyExternal`). Extracted here from @zettel/view-dom by a file move
//                       (ADR 017's scheduled headless-core slice), so `mount.ts` calls IN.
//   - `store.ts`     -- the headless REPLAY Store the collaboration client drives: base + a
//                       causal-ordered txn log + local-agent History, deriving its doc by
//                       canonical-order replay (bit-identical convergence, coincident anchors
//                       included -- the property client-core's gates rest on). Same
//                       dispatch/onCommit/applyExternal shape as the mount seam.
export {
  createTxnLoop,
  type TxnLoop,
  type CommitOrigin,
  type CommitListener,
  type CaretAnchorSpan,
  type ApplyExternalHooks,
} from "./txn-loop.js";
export {
  createStore,
  compareOrder,
  type Store,
  type StoreCommit,
  type ExternalEntry,
  type OrderKey,
} from "./store.js";
