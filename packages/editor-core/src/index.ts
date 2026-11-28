// @zettel/editor-core -- the DOM-free commit -> history -> clock -> notify loop the DOM mount
// drives. No DOM surface: txn-loop.purity.test.ts greps this whole package's src.
export {
  createTxnLoop,
  type TxnLoop,
  type CommitOrigin,
  type CommitListener,
  type CaretAnchorSpan,
  type ApplyExternalHooks,
} from "./txn-loop.js";
