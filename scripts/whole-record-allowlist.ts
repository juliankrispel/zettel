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
 * EXPIRY ANCHORS -- ADR 024 applied to allowlist rows. A by-design row does not carry its
 * justification as prose (prose is a comment wearing a checksum); it carries a token the gate
 * RESOLVES on every run. Unresolvable => refused, never repaired.
 *
 * Anchored to the most FUNCTIONAL observables available (spec D4's ranking): the pin that asserts
 * the fallback FIRES, and the ADR 022 sink registration that counts it. Not a comment, not a
 * symbol name -- those survive refactors that kill the functionality.
 *
 * RESIDUAL, stated: an anchor can outlive its meaning if the fallback is KEPT BUT BYPASSED. That
 * hole closes at the C-flip, the same place the denylist's does.
 */
export const EXPIRY_ANCHORS: Record<ExpiryToken, readonly Anchor[]> = {
  "audit-row-1-fallback": [
    {
      file: "tools/newsprint/web/thread-cache.test.ts",
      needle: '"cold start: the first classify of a session reports cold-start, on the threads layer"',
    },
    { file: "tools/newsprint/web/threads.ts", needle: 'fallbackSink({ layer: "threads"' },
  ],
};

// AUDIT ROW 8, sharpened after fix-round-1 review: comments.ts is NOT uniformly row 1's fallback
// body. Its markOps/store.runs() call sites split into a READ half (downstream of readThreads,
// which threads.ts:3 imports and threads.ts:21 binds as the fallback threadReader) and a WRITE
// half (feeding buildComment/buildReply/buildReplyRich/buildEditReply/buildRetractReply/
// buildRetractThread -- one call per user ACTION: file a comment, post/edit/retract a reply,
// retract a thread -- never per keystroke, which is their own legitimate cost-class receipt and
// was never covered by the fallback story). scanFence counts per (file, callee), not per
// function, so one row necessarily carries both halves.
const RECLASSIFY_ON_EXPIRY =
  "when audit-row-1-fallback stops resolving, this row reclassifies to migrate for every site it " +
  "counts -- over-broad for the write-path sites (their own justification survives independently " +
  "of the fallback), but conservative: it forces a future look rather than forgiving them silently";

const MARKOPS_SPLIT =
  "8 sites split 4 read-path / 4 write-path. READ (downstream of readThreads, row 1's actual " +
  "fallback body): readThreads itself (2 sites: retirerMap(doc.markOps) -- ONE fold giving both " +
  "the retired-membership set and the pidCompare-max retirer per target, so Task 6's unplaced " +
  "fold reads deletedBy off the resulting map with zero extra doc.markOps reads -- and the " +
  "for-of over doc.markOps building markByHandle) and resolveLiveMarks, which feeds blockMarks " +
  "<- readReplies <- readThreads (2 sites). WRITE (once per user action, not per keystroke): " +
  "liveMarkClaimsOn, feeding buildEditReply (2 sites), and anchorAddOp, feeding " +
  "buildRetractThread (2 sites). " + RECLASSIFY_ON_EXPIRY;

const RUNS_SPLIT =
  "5 sites split 2 read-path / 3 write-path. Task 6 paid one write-path site: bodyDocOf's own " +
  "store.runs() walk is GONE, migrated to the model's requireIsland (packages/model, outside " +
  "this fence) -- the collection-first, then-placed-store-walk resolution seam (spec §2), which " +
  "also makes an absent thread REFUSE (IslandAbsentError) instead of silently handing back an " +
  "empty doc. READ (downstream of readThreads): readThreads itself (1 site) and readReplies, " +
  "called exclusively from readThreads (1 site). WRITE (once per user action, not per " +
  "keystroke): findMarginalia, feeding buildComment (1 site); replyBlockRange, feeding " +
  "buildRetractReply and buildEditReply (1 site); isReplyBoundaryEver, feeding buildReplyRich " +
  "-- reply-branches slice, Task 2 (1 site). isReplyBoundaryEver's walk is SLOT-DOC-BOUNDED, not " +
  "record-bounded: it takes `body` (the target thread's own body slot, already resolved by its " +
  "caller via bodyDocOf) and walks only that slot's runs -- bounded by one thread's reply count, " +
  "the same cost class replyBlockRange already carries and was already admitted at this row. It " +
  "fires only when a caller supplies `replyTo` (buildReplyRich's short-circuit: " +
  "`replyTo !== undefined && !isReplyBoundaryEver(...)`), so it is gated behind the same " +
  "once-per-user-action, never-per-keystroke boundary as its siblings. It cannot be folded into " +
  "readReplies (the existing read-path site downstream of readThreads): readReplies skips " +
  "tombstoned boundaries by design (default showDeleted semantics feed a materialized Reply[] " +
  "for RENDERING), while isReplyBoundaryEver must see a tombstoned boundary as a legitimate " +
  "in-reply-to target (spec §4 -- answering a turn that was, or is being concurrently, " +
  "retracted) -- forcing showDeleted:true through the read path for a write-side validity check " +
  "would change readReplies' own contract for every caller to serve one. Nor can it be folded " +
  "into replyBlockRange, which explicitly filters `!r.deleted` and throws on a continuation id -- " +
  "both wrong for this question (a tombstoned or non-open marker is exactly what must be told " +
  "apart from a live boundary, not skipped or refused). " + RECLASSIFY_ON_EXPIRY;

export const ALLOWLIST: readonly AllowRow[] = [
  { file: "packages/editor/src/editor.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "audit row 2 -- decorationsProvider / walkBlocks, separately scheduled" },
  { file: "packages/editor/src/editor.ts", callee: "effectiveBlockTypes", count: 2, rowClass: "migrate", receipt: "audit row 2 -- O(record) fold, cost class stated in the row" },
  { file: "packages/editor/src/editor.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 2" },
  { file: "packages/marginalia/src/annotations.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "swept in by the directory fence; not in the audit's keypress discussion -- migrate is the honest default until someone reads it" },
  { file: "packages/marginalia/src/annotations.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "swept in by the directory fence; see above" },
  { file: "packages/marginalia/src/comments.ts", callee: "doc.markOps", count: 8, rowClass: "by-design", receipt: MARKOPS_SPLIT, expiresWith: "audit-row-1-fallback" },
  { file: "packages/marginalia/src/comments.ts", callee: "store.runs()", count: 5, rowClass: "by-design", receipt: RUNS_SPLIT, expiresWith: "audit-row-1-fallback" },
  { file: "packages/marginalia/src/mentions.ts", callee: "doc.markOps", count: 1, rowClass: "migrate", receipt: "swept in by the directory fence; mentionableSeats is ADR 022's own named exemplar" },
  { file: "packages/marginalia/src/mentions.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "swept in by the directory fence; see above" },
  { file: "packages/view-dom/src/mount.ts", callee: "store.runs()", count: 9, rowClass: "migrate", receipt: "audit row 5 -- enumerateHostBindings paid one site via IslandReading.topLevelIslands; the remaining mount reads stay separately migratable" },
  { file: "tools/newsprint/web/attribution.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "audit row 4" },
  { file: "tools/newsprint/web/main.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 6 -- half-paid, remaining half owned by ADR 023 as an amendment to itself" },
  { file: "tools/newsprint/web/threads.ts", callee: "doc.markOps", count: 7, rowClass: "migrate", receipt: "audit row 1 -- the layer whose fallback comments.ts is; migrating this is what expires the by-design rows" },
];
