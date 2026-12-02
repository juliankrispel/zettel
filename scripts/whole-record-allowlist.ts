// scripts/whole-record-allowlist.ts
//
// THE GRANDFATHER ALLOWLIST -- data only, no logic. Every future ratchet turn edits THIS file and
// nothing else, so a migration diff shows row counts changing and nothing more.
//
// ROWS ARE (file, callee, count) -- NEVER line numbers. A line-anchored allowlist rots on every
// unrelated edit. Per-file-per-callee counts, shrink-only, is the proportional-bound idiom the
// house already uses.
//
// COUNTS ARE CALL SITES, not lines. `grep -c` reports 46 for this fence; the truth is 44.
import type { BannedName } from "./whole-record-scan.js";

export type RowClass = "migrate" | "by-design";
export type ExpiryToken = "audit-row-1-fallback";

export interface AllowRow {
  readonly file: string;
  readonly callee: BannedName;
  readonly count: number;
  readonly rowClass: RowClass;
  /** Why this row is allowed. A citation, not a feeling. */
  readonly receipt: string;
  /** by-design rows whose justification has a KNOWN DEATH carry it as a resolvable token. */
  readonly expiresWith?: ExpiryToken;
}

export interface Anchor {
  readonly file: string;
  readonly needle: string;
}

/**
 * EXPIRY ANCHORS. A by-design row does not carry its
 * justification as prose (prose is a comment wearing a checksum); it carries a token the gate
 * RESOLVES on every run. Unresolvable => refused, never repaired.
 *
 * Anchors name the most FUNCTIONAL observables available (spec D4's ranking): a pin that asserts
 * the fallback FIRES, a sink registration that counts it. Not a comment, not a
 * symbol name -- those survive refactors that kill the functionality.
 *
 * RESIDUAL, stated: an anchor can outlive its meaning if the fallback is KEPT BUT BYPASSED. That
 * hole closes at the C-flip, the same place the denylist's does.
 *
 * The anchor list is currently EMPTY. A token with no anchors can never expire, so the gate
 * refuses any row that cites it.
 */
export const EXPIRY_ANCHORS: Record<ExpiryToken, readonly Anchor[]> = {
  "audit-row-1-fallback": [],
};

export const ALLOWLIST: readonly AllowRow[] = [
  { file: "packages/editor/src/editor.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "audit row 2 -- decorationsProvider / walkBlocks, separately scheduled" },
  { file: "packages/editor/src/editor.ts", callee: "effectiveBlockTypes", count: 2, rowClass: "migrate", receipt: "audit row 2 -- O(record) fold, cost class stated in the row" },
  { file: "packages/editor/src/editor.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 2" },
  { file: "packages/view-dom/src/mount.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "audit row 5 -- enumerateHostBindings paid one site via IslandReading.topLevelIslands; keys slice 2a paid two: mergeHost and hasPrecedingSibling are deleted, and nothing walks in their place (blockBefore/blockAfter in commands.ts ask store.blockAt and positionIdAt); keys slice 3a paid three: the store.runs() walks in previousSiblingItem, subListChildOf and selectedRootItems are gone, and the list commands in default-keys.ts read BlockHandle and selectedBlocks (store.blockAt) instead -- though a multi-item move now projects the record once per later item, through EditorState.after; keys slice 3b paid two: unlistSplitOps and mount's private selectedBlocks are gone, and toggleList, toggleTodoList, setBlockType and wrapInDetails in default-keys.ts read BlockHandle and selectedBlocks instead -- though the todo and bullet commands (toggleTodoList, setBlockType(list-item)) project the record once per later block, and setBlockType once per later list item leaving a list, through EditorState.after; the remaining mount reads stay separately migratable" },
];
