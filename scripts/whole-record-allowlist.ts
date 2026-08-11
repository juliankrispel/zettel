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

const ROW1_FALLBACK_BODY =
  "audit row 8: comments.ts IS row 1's fallback body -- threads.ts:3 imports readThreads from " +
  "@zettel/marginalia and binds it at :21 as the full-read path behind its sink";

export const ALLOWLIST: readonly AllowRow[] = [
  { file: "packages/editor/src/editor.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "audit row 2 -- decorationsProvider / walkBlocks, separately scheduled" },
  { file: "packages/editor/src/editor.ts", callee: "effectiveBlockTypes", count: 2, rowClass: "migrate", receipt: "audit row 2 -- O(record) fold, cost class stated in the row" },
  { file: "packages/editor/src/editor.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 2" },
  { file: "packages/marginalia/src/annotations.ts", callee: "doc.markOps", count: 2, rowClass: "migrate", receipt: "swept in by the directory fence; not in the audit's keypress discussion -- migrate is the honest default until someone reads it" },
  { file: "packages/marginalia/src/annotations.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "swept in by the directory fence; see above" },
  { file: "packages/marginalia/src/comments.ts", callee: "doc.markOps", count: 8, rowClass: "by-design", receipt: ROW1_FALLBACK_BODY, expiresWith: "audit-row-1-fallback" },
  { file: "packages/marginalia/src/comments.ts", callee: "store.runs()", count: 5, rowClass: "by-design", receipt: ROW1_FALLBACK_BODY, expiresWith: "audit-row-1-fallback" },
  { file: "packages/marginalia/src/mentions.ts", callee: "doc.markOps", count: 1, rowClass: "migrate", receipt: "swept in by the directory fence; mentionableSeats is ADR 022's own named exemplar" },
  { file: "packages/marginalia/src/mentions.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "swept in by the directory fence; see above" },
  { file: "packages/view-dom/src/mount.ts", callee: "store.runs()", count: 10, rowClass: "migrate", receipt: "audit row 5 -- enumerateHostBindings is the NEXT slice; erratum (c) refuted its deferral ground" },
  { file: "tools/newsprint/web/attribution.ts", callee: "store.runs()", count: 2, rowClass: "migrate", receipt: "audit row 4" },
  { file: "tools/newsprint/web/main.ts", callee: "store.runs()", count: 1, rowClass: "migrate", receipt: "audit row 6 -- half-paid, remaining half owned by ADR 023 as an amendment to itself" },
  { file: "tools/newsprint/web/threads.ts", callee: "doc.markOps", count: 7, rowClass: "migrate", receipt: "audit row 1 -- the layer whose fallback comments.ts is; migrating this is what expires the by-design rows" },
];
