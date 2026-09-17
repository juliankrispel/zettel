import { isImageWidth, isFileProps } from "@zettel/island-figure";
import { scopedReading, materializeRange, type ReadingScope } from "@zettel/model";
import {
  marker, text, inlineObject, spliceAt, tx, positionCount, serializePositionId, parsePositionId,
  anchorAt, resolveAnchor, materialize, offsetOf, apply, addMark, attributesAt, retiredSet, isLiveClaim, retireMark,
  pidCompare, turnInto, blockTypeAt, isDeleted, pidEquals, liveClaimsCovering, retirerMap, requireIsland, emptyDoc,
  retireIsland, docAtPath, island, doc as makeDoc,
  type Doc, type Transaction, type PositionId, type Allocator, type AgentId, type Run, type MarkOp, type MarkChange,
  type Path, type Op,
} from "@zettel/model";
import { commentThreadIsland, setResolved, react, summarizeReactions, COMMENT_MARK } from "@zettel/island-comment";
import { MENTION_OBJECT } from "./mentions.js";
import type { CommentProps, ReactionSummary } from "@zettel/island-comment";
import { project, type BlockNode, type ChildNode } from "@zettel/projection";
// margin-questions Task 6 (spec §4, "a ruled question freezes"): the ONE ruling-detection
// predicate, shared by the fold (question-card.ts's `questionCardOf`) and this file's own
// `buildEditReply` refusal below — "ONE decider, two doors" (this slice's own plan). This is a
// same-package import, not a foreign dependency: question-card.ts's own import of `Reply`/`Thread`
// from THIS file is `import type` only (verbatimModuleSyntax is on in this repo, so it is fully
// erased at compile time) — there is no runtime cycle for a bundler or Node's ESM loader to trip
// on, only a type-level one that TypeScript itself resolves lazily.
import { rulingsTargeting } from "./question-card.js";
// suggested-edits Task 3: the SAME circular-import shape as question-card.ts's own import above
// (this file's own comment, lines 13-20) -- proposals.ts imports `anchorAddOp`/`buildReplyRich`/
// `liveMarkClaims` from THIS file, and this file imports these value bindings back. Every use on
// both sides is inside a function body (never at top-level module-init evaluation), so ESM's
// live-binding circular-import handling resolves both directions once both modules finish
// loading -- ordinary, not `import type`-only, because `readThreads`/`buildRetractThread` need
// the runtime VALUES `ProposalRefusedError`/`SUGGEST_INSERT_MARK`/`SUGGEST_DELETE_MARK`/
// `proposalReading`, not just their types.
import { ProposalRefusedError, SUGGEST_INSERT_MARK, SUGGEST_DELETE_MARK, proposalReading, type ProposalReading } from "./proposals.js";

// Shared comment mechanics for the prototype — used by the browser client, the CLI, and
// the proof gates. Entry 001 of the design: a comment's ANCHOR is a mark over the commented
// range (value = the thread's ADR-014 handle), and the THREAD is a `comment-thread` island
// whose `body` slot holds one reply per block. Threads live in a `marginalia` region at the
// document's end.

export const MARGINALIA = "marginalia"; // markerType of the end-of-doc comment region
// The mark type whose value is a thread handle. Defined by @zettel/island-comment (the package
// that owns the thread island, and whose `reMint` must re-point an anchor at a new handle);
// re-exported here because every reader of a record reaches for it through this package.
export { COMMENT_MARK };
const REPLY_FIRST = "reply";       // markerType of a reply's FIRST block — the boundary signal
const REPLY_CONT = "paragraph";    // continuation blocks within a reply

// THE BLOCK-LEVEL MARK VOCABULARY — the marks that live on a reply block's MARKER (there is no
// attrs slot on a marker run) rather than over its text.
//
// ONE LIST, because three sites must agree about it and nothing but agreement makes them correct:
// `blockKindMarks` EMITS them, `buildEditReply` RETIRES them from the marker it preserves, and
// `readReplies` READS them back. Add a fourth type to the emit site alone and the edit path
// silently stops retiring it — a stale claim surviving on the surviving marker, which is the exact
// defect this slice was opened to fix, walking back in through the back door.
//
// Agreement is enforced by the TYPE, not by this comment: `blockKindMarks` emits through a seam
// that only accepts a `BlockMarkType`, so a fourth mark cannot be emitted until it is in this
// list — and being in this list is what makes `buildEditReply` retire it. Drift is a `tsc` error.
//
// `blockType` is named here for the list's sake, but the model owns its emission (`turnInto`) and
// its reading (`blockTypeAt`); the rest are this package's to write and read.
const BLOCK_TYPE_MARK = "blockType";
const LANG_MARK = "lang";
const CHECKED_MARK = "checked";
// margin-questions Task 1: `recommended` (option) and `ordinal` (ruling) — same precedent as
// `lang`/`checked` above. Both MUST be in `BLOCK_MARK_TYPES`, for the same reason those two are:
// that is the list `buildEditReply` retires from the marker it preserves, and being absent from
// it is exactly the drift class this file's own comment (above) warns about.
const RECOMMENDED_MARK = "recommended";
const ORDINAL_MARK = "ordinal";
export const BLOCK_MARK_TYPES = [BLOCK_TYPE_MARK, LANG_MARK, CHECKED_MARK, RECOMMENDED_MARK, ORDINAL_MARK] as const;
export type BlockMarkType = (typeof BLOCK_MARK_TYPES)[number];

// THE ONE REFERENCE A REPLY MAY CARRY (spec 2026-08-19-reply-branches-design.md §2). Value is
// the TARGET reply's first-block handle. Deliberately NOT a BlockMarkType: that list is what
// buildEditReply retires from the surviving marker, and editing a reply's wording must never
// detach it from its branch. B-G3 gates this in both directions.
export const IN_REPLY_TO_MARK = "in-reply-to";

// THE ONE DEFINITION OF "WHAT COUNTS AS BODY TEXT", shared by every reader of a record.
//
// The comment region is a real block at the document's end, and it is NOT prose: it holds one
// opaque `comment-thread` island per thread, whose only text-space footprint is a single U+FFFC
// OBJECT REPLACEMENT CHARACTER. A reader that shows it shows a glyph nobody wrote. `zettel read`
// has always skipped it (the region is shown by `--comments`); the newsprint surface — a
// text-only editor that registers no island types this milestone — must skip exactly the same
// blocks, or two readers of one record disagree about what the document says. That disagreement
// is what produced the dotted [OBJ] box a `zettel comment` put under someone's prose.
//
// It lives HERE, in the package that owns the region's name, precisely so it cannot be
// half-changed: a second copy of this rule beside a second reader is the failure mode, not the
// cost. Callers on the CLI side hold a projected `BlockNode.blockType`; the browser side hands
// this straight to `createEditor`'s `showBlock`.
export const isBodyBlock = (blockType: string): boolean => blockType !== MARGINALIA;

// THE ONE DEFINITION OF "WHERE THE BODY ENDS", and it lives beside `isBodyBlock` for the same
// reason that one does: a second copy of this rule next to a second writer is the failure mode.
//
// The end of the BODY and the end of the DOCUMENT are the same offset only until somebody files
// a comment. After that the comment region occupies the tail, and a writer that appends at
// `positionCount(doc)` puts prose BEHIND it -- which strands the region in the middle of the
// body while it stays invisible on screen, and from then on any selection crossing that seam
// sweeps the threads. Measured, not theorised: two `origin: "append"` transactions did exactly
// this to weird-machines-thesis.zettel on 2026-08-14, and five conversations reported themselves
// "[retracted by julian]" four days later over an ordinary prose delete.
//
// So every BODY writer asks here instead. A comment still files itself at `positionCount` -- the
// region belongs at the tail, and only body writes are held in front of it.
//
// The invariant this restores ("the comment region is the last thing in the document") is what
// view-dom's carve no longer has to assume. Both halves are permanent: this one stops new
// records entering the stranded state, the carve protects every record already in it.
export const bodyEndOffset = (doc: Doc): number => marginaliaOffset(doc) ?? positionCount(doc);

const meta = (origin: string, agent: AgentId) => ({ origin, agent });

// The comment mark is NON-EXPANDING (like `link`): editing at either boundary does not
// pull the comment over the new text. Built directly (the model's `configFor` treats an
// unknown type as expanding), so this needs no model change.
export const commentMark = (doc: Doc, from: number, to: number, id: PositionId, handle: string): { op: "mark"; markOp: MarkOp } => ({
  op: "mark",
  markOp: { id, type: COMMENT_MARK, action: "add", start: anchorAt(doc, from, "before"), end: anchorAt(doc, to, "after"), value: handle },
});

// THE ONE WALK THAT FINDS THE COMMENT REGION. `findMarginalia` and `bodyEndOffset` are both
// expressed through it rather than each keeping a scan of their own: the whole-record fence
// (scripts/whole-record-fence.test.ts) ratchets the number of `store.runs()` sites in this file
// downward and refuses new ones, and it is right to -- two functions asking the same question of
// the same record is a second O(record) read bought for nothing.
const marginaliaOffset = (doc: Doc): number | null => {
  for (const r of doc.store.runs()) {
    if (r.kind !== "marker" || r.deleted || r.markerType !== MARGINALIA) continue;
    // A tombstoned region resolves to no offset and holds no positions: there is nothing for a
    // body write to stay behind, so callers fall through to the document end.
    const off = offsetOf(doc, r.id);
    if (off !== null) return off;
  }
  return null;
};

const findMarginalia = (doc: Doc): boolean => marginaliaOffset(doc) !== null;

// Build the ONE transaction that files a comment over [from, to): mint a fresh comment-thread
// island straight into the doc-level `unplaced` collection + the anchoring comment mark over
// the selection. Returns the thread's ADR-014 handle.
//
// Spec §4: no position, no path, no splice, no marginalia region -- an unplaced island is
// outside the liveness register by construction (spec §1.2). `findMarginalia`/`marginaliaOffset`/
// `bodyEndOffset` stay (0.23.0 guards are permanent, for the records that already have a
// region); this builder is simply not one of their callers anymore, because after ship there is
// no code path that can file a NEW placed thread (G3).
export const buildComment = (
  doc: Doc, agent: AgentId, alloc: Allocator, from: number, to: number,
): { txn: Transaction; handle: string } => {
  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const thread = commentThreadIsland(threadId, emptyDoc());
  const file: Op = { op: "island-file", island: thread };

  const mark = commentMark(doc, from, to, alloc.alloc(1)[0]!, handle);
  return { txn: tx(meta("comment", agent), file, mark), handle };
};

// A thread scoped to the RECORD (record-scoped-threads spec §3.2): the same island, filed the
// same way (`island-file` into `doc.unplaced`), with `scope: "record"` in its props and NO
// comment mark. A sibling of `buildComment`, never a flag on it -- a `from`/`to` that could be
// omitted is how a caller files a fake anchor by accident, and the wrong shape must be
// unconstructible rather than discouraged. `_doc` is unused on purpose: nothing about the
// document decides anything here, and the signature stays parallel to `buildResolve`'s.
export const buildRecordThread = (
  _doc: Doc, agent: AgentId, alloc: Allocator,
): { txn: Transaction; handle: string } => {
  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const thread = commentThreadIsland(threadId, emptyDoc(), { scope: "record" });
  return { txn: tx(meta("comment", agent), { op: "island-file", island: thread }), handle };
};

/** The block a ruling act addresses: its live offset and its permanent marker id. */
export interface RulingTarget {
  readonly markerOffset: number;
  readonly markerId: PositionId;
  readonly path?: Path;
}

/**
 * ONE MARK CHANGE, RETIRE-THEN-ADD (row 47's ruling, ADR 019). The (type, span) register takes
 * the `pidCompare`-max and `pidCompare` compares agent NAME first, so a bare `add` from a
 * lower-sorting seat can never displace an incumbent — not "until they act again", ever. A
 * `remove` that NAMES an op id retires it unconditionally, so it never has to outrank anything.
 *
 * Zero incumbents falls out as a bare add with no branch, which is the ordinary case for
 * `status` on a question posed without one. Same shape as `Client.replaceMarkerMark`
 * (packages/collaboration/src/client-core.ts, `replaceMarkerMark`); this is the builder-side twin, so the
 * ops can be composed into a transaction that carries other acts too.
 */
export const questionMarkOps = (
  doc: Doc, alloc: Allocator, target: RulingTarget, type: string, value: unknown,
): Op[] => {
  const incumbents = liveClaimsCovering(doc, type, [target.markerOffset]);
  const ids = alloc.alloc(incumbents.length + 1);
  const ops: Op[] = incumbents.map((op, at) => retireMark(op, ids[at]!, target.path));
  ops.push(addMark(doc, target.markerOffset, target.markerOffset + 1, type, ids[incumbents.length]!, value, target.path));
  return ops;
};

// A ruling refuses when either target names a block the record no longer has -- an ordinary,
// expected outcome (a peer deleted it between render and tap), not a bug. A DEDICATED type
// (mirroring tools/newsprint/web/writes.ts's own `MintRefusedError`, for the identical reason:
// a caller can catch exactly THIS refusal and show it, without mistaking some other, unrelated
// throw deeper in the ruling's own call chain for "a block went missing" and silently
// mis-explaining it). Fix round 1, Finding 2: this used to be a bare `Error`, which
// `main.ts`'s `onOptionTap` catch (built to catch `MintRefusedError` by type, per writes.ts's
// own doc comment) could not distinguish from a genuine bug -- so it rethrew, the reader saw an
// uncaught console exception instead of a notice, and the click handler's own caret restore
// (which runs AFTER the mint) never ran, stranding the caret wherever the tap button put it.
export class RulingRefusedError extends Error {}

export interface RulingInput {
  readonly question: RulingTarget;
  readonly option: RulingTarget;
  /** The seat to summon — the question block's author. */
  readonly asker: string;
  readonly optionText: string;
}

// Every LIVE sibling OPTION offset under `questionId`'s own two-hop nested list -- the SAME
// walk `decorateQuestion` (packages/view-dom/src/render.ts) performs over the projected tree
// to find a question's options, not a second derivation of it. This needs `project()`
// (`@zettel/projection`), not a model-only resolution: the ordinary, unindented case parents a
// list-item via the run's OWN `.parent` field at birth, never a `parent` MARK override, and
// `attributesAt`/`parentAt` see only mark overrides -- only `project`'s containment corrections
// resolve both halves (see packages/model/src/marks.ts's `parentAt` doc comment, and
// docs/effective-parent-vs-run-parent, for the class of bug that follows from forgetting this).
//
// Returns an EMPTY array if the question cannot be found in the projected tree (should not
// happen here -- `buildQuestionRuling`'s own `live()` already proved the question's marker is
// live and resolvable before this ever runs -- but a caller that gets nothing back degrades to
// retiring only the tapped option, never worse than before this fix).
const siblingOptionOffsets = (doc: Doc, questionId: PositionId): readonly number[] => {
  const findBlock = (nodes: readonly ChildNode[]): BlockNode | undefined => {
    for (const n of nodes) {
      if (n.kind === "block" && pidEquals(n.id, questionId)) return n;
      const found = findBlock(n.children);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const question = findBlock(project(doc).children);
  if (question === undefined) return [];
  const out: number[] = [];
  for (const list of question.children) {
    for (const opt of list.children) {
      if (opt.blockType !== "list-item") continue; // mirrors decorateQuestion's own filter
      const off = offsetOf(doc, opt.id);
      if (off !== null) out.push(off);
    }
  }
  return out;
};

/**
 * THE SINGLE-WINNER RULE (fix round 1, Finding 1). `questionMarkOps` retires only incumbents
 * covering the TAPPED offset -- correct within one block (and still exactly right for
 * `status`, which has nowhere else to live), but a `chosen` claim on a SIBLING option is a
 * DIFFERENT offset entirely, invisible to that scan. Tapping option A then option B left BOTH
 * marked `chosen`: two winners, two threads, the asker summoned twice -- a record-level defect,
 * not a rendering one (`[data-z-chosen]` is real, `decorateQuestion` just showed the first DOM
 * match).
 *
 * The spec: the card always shows THE CURRENT ruling, singular; re-ruling is a new attributed
 * act, not an additional one. So this retires every LIVE `chosen` claim across EVERY sibling
 * option of the question `option` belongs to (via `siblingOptionOffsets`), then adds the new
 * claim at `option`'s own offset -- same retire-then-add shape `questionMarkOps` uses, widened
 * to the question's whole option set rather than one offset.
 *
 * Used by `buildQuestionRuling` alone: `zettel rule` (tools/zettel-cli) and the browser tap
 * both mint through `Client.rule` -> this builder, so fixing it here fixes both by construction
 * -- there is no second copy of the ruling logic for the CLI to drift from.
 */
const chosenMarkOps = (doc: Doc, alloc: Allocator, question: RulingTarget, option: RulingTarget): Op[] => {
  const siblings = new Set<number>(siblingOptionOffsets(doc, question.markerId));
  siblings.add(option.markerOffset); // belt and suspenders: the tapped option itself, always
  const incumbents = liveClaimsCovering(doc, "chosen", siblings);
  const ids = alloc.alloc(incumbents.length + 1);
  const ops: Op[] = incumbents.map((op, at) => retireMark(op, ids[at]!, question.path));
  ops.push(addMark(doc, option.markerOffset, option.markerOffset + 1, "chosen", ids[incumbents.length]!, true, question.path));
  return ops;
};

/**
 * THE TAP: three acts, one transaction.
 *
 * No existing verb does thread-plus-reply in one transaction — `zettel comment --text` mints both
 * and then writes TWO files (tools/zettel-cli/src/index.ts:473-481), which buys whole-write
 * refusal but not atomicity. Gate 2 asks for atomicity, so the acts are composed here.
 *
 * The two-step is the one `buildAppendOps` and `buildReplyRich` already use: build the splice,
 * apply it locally to derive the doc the next ops must anchor against, then ship every op in one
 * `tx()`. `buildReplyRich` resolves its thread through `bodyDocOf(doc, ...)`, and the island this
 * transaction creates is not in the pre-transaction doc — hence `postComment`.
 *
 * The mention is MINTED, not parsed: `objects` carries the seat structurally, so an asker absent
 * from any roster is still summoned. `parseMentions` would silently emit plain text for them.
 *
 * A removed option REFUSES. Liveness is `isDeleted` — `offsetOf(...) === null` means "never seen",
 * and a tombstoned id still resolves to a collapse point, so that guard would mark a corpse.
 *
 * The CALLER'S `markerOffset` is trusted only as far as `isDeleted`, then discarded: once a
 * target's id is proven live, `offsetOf(doc, markerId)` is the only authoritative offset for it.
 * A live multi-seat record makes the caller's cached offset go stale the moment a peer inserts a
 * block above the question — trusting it anyway would write `chosen`/`status=decided` and anchor
 * the thread onto whatever now sits at that stale offset, the same wrong-block failure the
 * liveness guard exists to prevent, just reached through the offset half instead of the id half.
 * So every op below is built from a freshly re-resolved `RulingTarget`, never `input.*` directly.
 */
export const buildQuestionRuling = (
  doc: Doc, agent: AgentId, alloc: Allocator, input: RulingInput,
): { txn: Transaction; thread: string } => {
  const path = input.question.path ?? [];
  const optionPath = input.option.path ?? [];
  const samePath = path.length === optionPath.length && path.every((step, index) => {
    const other = optionPath[index];
    return other !== undefined && step.slotId === other.slotId && pidEquals(step.islandId, other.islandId);
  });
  if (!samePath) throw new RulingRefusedError("zettel: the question and option are not in the same document slot — nothing was written.");
  const targetDoc = path.length === 0 ? doc : docAtPath(doc, path);

  const live = (name: string, t: RulingTarget): RulingTarget => {
    if (isDeleted(targetDoc, t.markerId)) {
      throw new RulingRefusedError(
        `zettel: the ${name} block was removed from this record — nothing was written. ` +
        "Re-read the record for a live handle.",
      );
    }
    const markerOffset = offsetOf(targetDoc, t.markerId);
    if (markerOffset === null) {
      throw new RulingRefusedError(
        `zettel: the ${name} block was never seen in this record — nothing was written. ` +
        "Re-read the record for a live handle.",
      );
    }
    return { markerOffset, markerId: t.markerId, ...(path.length > 0 ? { path } : {}) };
  };

  const question = live("question", input.question);
  const option = live("option", input.option);

  const chosenOps = chosenMarkOps(targetDoc, alloc, question, option);
  const statusOps = questionMarkOps(targetDoc, alloc, question, "status", "decided");

  // Threads still live in the outer record. For a cell question, anchor the discussion to the
  // containing table island while the chosen/status marks remain precisely path-scoped.
  const anchorOffset = path.length === 0 ? question.markerOffset : offsetOf(doc, path[0]!.islandId);
  if (anchorOffset === null) throw new RulingRefusedError("zettel: the question's containing block was removed — nothing was written.");
  const comment = buildComment(doc, agent, alloc, anchorOffset, anchorOffset + 1);
  const postComment = apply(doc, comment.txn);

  const body: ReplyInputBlock = {
    text: `${input.optionText} `,
    spans: [],
    objects: [{ offset: input.optionText.length + 1, seat: input.asker }],
  };
  const reply = buildReplyRich(postComment, agent, alloc, comment.handle, [body]);

  return {
    txn: tx(meta("ruling", agent), ...chosenOps, ...statusOps, ...comment.txn.ops, ...reply.ops),
    thread: comment.handle,
  };
};

// Append a reply block (one paragraph) to the thread's `body` slot via a path-scoped splice.
export const buildReply = (
  doc: Doc, agent: AgentId, alloc: Allocator, handle: string, body: string, replyTo?: string,
): Transaction =>
  buildReplyRich(doc, agent, alloc, handle, [{ text: body, spans: [] }], replyTo);

// A rich reply built from structured blocks. Source parsing stays a door concern; accepted
// vocabulary and whole-write refusal live below, in the builder. Text contains characters only.
// Inline-object and span offsets use CONTENT space (characters plus objects), matching record
// positions without smuggling a placeholder character through either door. One transaction.
// THE ACCEPTED BLOCK VOCABULARY OF A REPLY — R-1's set, and the ONE definition of it.
//
// Spec § 4.4's claim is that "the accepted set has one definition, and both the composer's
// vocabulary and the CLI's refusal derive from it". A `type` alone could not deliver that: the
// CLI's refusal message needs the VALUES, so it grew a second `as const` list that agreed with
// this one only by hand. Two hand-maintained literals that happen to agree is the defect class
// this slice exists to remove, and it had re-entered inside the mechanism built to prevent it.
//
// The const is the source; the type is `[number]` of it. Consumers:
//   - `REPLY_LIST_FAMILY` (below) — a TOTAL record, so a new kind is a compile error there;
//   - the canonical builder's refusal message — the VALUES, minus `paragraph`, which the
//     message names separately because paragraph is the ground state rather than a grant;
//   - `BLOCK_FEATURE_TO_REPLY_KIND` (newsprint's `surfaces.ts`) — its values are constrained by
//     this type, and `REPLY_FEATURES.blocks` is that mapping's `Object.keys`.
//
// `paragraph` is IN the list because it is a block kind a reply can hold. It is not a grant: an
// absent `InlinePara.kind` means paragraph, and no UI feature maps to it.
// margin-questions Task 1 adds `question`/`option`/`ruling` — the flat carrier for margin
// cards (docs/superpowers/specs/2026-08-30-margin-questions-design.md §2). They join this list
// like any other kind: `ACCEPTED_REPLY_KINDS` (below) now names them in the refusal message,
// and `REPLY_LIST_FAMILY` must account for all three (a compile error until it does — see there).
export const REPLY_BLOCK_KINDS = [
  "paragraph", "list-item", "ordered-list-item", "task-list-item", "blockquote", "code",
  "question", "option", "ruling", "heading", "heading-2", "heading-3", "image", "file",
] as const;
export type ReplyBlockKind = (typeof REPLY_BLOCK_KINDS)[number];

// WHICH LIST A BLOCK KIND BELONGS TO — `null` for a kind that is not a list item at all.
// One partition for readers: `blocksToHtml` closes and reopens `<ul>`/`<ol>` on a family
// change, while CLI presentation uses the same fact when spelling saved blocks.
//
// A bullet list holds task items too (`- [x] done` is an item of a `<ul>`), which is why
// `task-list-item` is "bullet" and not a family of its own — the checkbox is a property of the
// item, not a different container. `@zettel/markdown`'s own `serialize` makes the same split.
//
// TOTAL over `ReplyBlockKind` by construction: a new kind is a compile error here, and the two
// readers below inherit that check for free rather than each needing their own.
export type ReplyListFamily = "bullet" | "ordered";
export const REPLY_LIST_FAMILY: Readonly<Record<ReplyBlockKind, ReplyListFamily | null>> = {
  "paragraph": null,
  "heading": null,
  "heading-2": null,
  "heading-3": null,
  "image": null,
  "file": null,
  "list-item": "bullet",
  "task-list-item": "bullet",
  "ordered-list-item": "ordered",
  "blockquote": null,
  "code": null,
  // Not list items (spec §2): the DEGRADATION to list lines for old readers happens in the
  // readers themselves (Task 7/8), not by making these kinds members of a list family here.
  "question": null,
  "option": null,
  "ruling": null,
};

export interface ReplyInputBlock {
  readonly name?: string;
  readonly bytes?: number;
  readonly text: string;
  readonly spans: readonly ReplyMarkSpan[];
  readonly objects?: readonly { readonly offset: number; readonly seat: string }[];
  // The public doors accept an open string so the canonical builder can refuse unsupported
  // vocabulary at runtime. Narrowing this at an adapter would recreate adapter-owned policy.
  readonly kind?: string;
  readonly width?: number; // preferred image width in CSS pixels; clamped by its container
  readonly asset?: string;       // `image`: record-relative assets/<sha256>.<ext>
  readonly alt?: string;         // `image`: accessibility text, never Markdown
  readonly caption?: readonly ReplyInputBlock[]; // figure caption slot; flat blocks
  readonly lang?: string;        // `code` only
  readonly checked?: boolean;    // `task-list-item` only
  readonly recommended?: boolean; // `option` only (margin-questions Task 1)
  readonly ordinal?: number;      // `ruling` only, REQUIRED there (margin-questions Task 1)
  readonly nested?: boolean;     // parser/editor evidence that this block is below v1's flat root
  readonly unsupported?: string; // structured object/island evidence that v1 cannot store
}

export interface InlinePara extends ReplyInputBlock {
  readonly kind?: ReplyBlockKind;
}

export const isReplyImageAsset = (asset: unknown): asset is string =>
  typeof asset === "string" && /^assets\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(asset);

// THE one place image markdown is constructed. EXPORTED (row 78) because the CLI's `zettel image`
// door was hand-building the same string and getting neither the asset-path check nor the alt
// escaping — and a bad alt did not merely arrive unescaped, it made the markdown malformed so no
// image block was built at all: the record gained a paragraph of literal `![…](…)` text and the
// imported asset was orphaned. A second construction site is how the two drifted; there is one now.
export const imageMarkdown = (src: string, alt: string): string => {
  if (!isReplyImageAsset(src)) throw new Error("image: invalid asset path");
  return `![${alt.replace(/[\]\r\n]/g, " ").trim()}](${src})`;
};

const REPLY_BLOCK_KIND_SET: ReadonlySet<string> = new Set(REPLY_BLOCK_KINDS);
const REPLY_MARK_KIND_SET: ReadonlySet<string> = new Set([
  "bold", "italic", "underline", "strikethrough", "link", "code",
]);
const ACCEPTED_REPLY_KINDS = REPLY_BLOCK_KINDS.filter((kind) => kind !== "paragraph");

/**
 * Validate the complete structured input before the builder allocates its first durable id.
 * Both public write doors terminate here, so an unsupported block is a whole-write refusal
 * rather than something one adapter can accidentally flatten or partially accept.
 */
export const validateReplyBlocks = (paras: readonly ReplyInputBlock[]): readonly InlinePara[] => {
  paras.forEach((para, index) => {
    if (para.unsupported !== undefined) {
      throw new Error(`reply: block ${index + 1} contains unsupported ${para.unsupported}. Nothing was written.`);
    }
    const kind = para.kind ?? "paragraph";
    if (!REPLY_BLOCK_KIND_SET.has(kind)) {
      throw new Error(
        `reply: block ${index + 1} has unsupported kind '${kind}'. ` +
        `Replies accept paragraphs plus: ${ACCEPTED_REPLY_KINDS.join(", ")}. Nothing was written.`,
      );
    }
    if (para.nested === true) {
      throw new Error(`reply: block ${index + 1} contains a nested list or block; replies take flat blocks. Nothing was written.`);
    }
    if (kind === "file") {
      if (!isFileProps(para)) throw new Error("reply: invalid file attachment. Nothing was written.");
      if (para.text !== "" || para.spans.length > 0 || (para.objects?.length ?? 0) > 0
        || para.alt !== undefined || para.width !== undefined || para.caption !== undefined)
        throw new Error("reply: files cannot contain inline content or image metadata. Nothing was written.");
    } else if (para.name !== undefined || para.bytes !== undefined) {
      throw new Error("reply: file metadata belongs on a file block. Nothing was written.");
    }
    if (kind === "image") {
      if (!isReplyImageAsset(para.asset)) throw new Error(`reply: block ${index + 1} needs a valid record image asset. Nothing was written.`);
      if (para.alt !== undefined && typeof para.alt !== "string") throw new Error("reply: invalid image alt text. Nothing was written.");
      if (para.text !== "" || para.spans.length > 0 || (para.objects?.length ?? 0) > 0) {
        throw new Error("reply: image content belongs in its caption. Nothing was written.");
      }
      if (para.width !== undefined && !isImageWidth(para.width)) throw new Error("reply: invalid image width. Nothing was written.");
      if (para.caption !== undefined) validateReplyBlocks(para.caption);
    } else if (kind !== "file" && (para.width !== undefined || para.asset !== undefined || para.alt !== undefined || para.caption !== undefined)) {
      throw new Error(`reply: block ${index + 1} has image metadata on '${kind}'. Nothing was written.`);
    }
    let previousOffset = -1;
    (para.objects ?? []).forEach((object, objectIndex) => {
      const maxOffsetBeforeObject = para.text.length + objectIndex;
      if (!Number.isInteger(object.offset) || object.offset <= previousOffset || object.offset > maxOffsetBeforeObject) {
        throw new Error(`reply: block ${index + 1} has an invalid object offset. Nothing was written.`);
      }
      if (object.seat.length === 0) {
        throw new Error(`reply: block ${index + 1} has an empty mention seat. Nothing was written.`);
      }
      previousOffset = object.offset;
    });
    const contentLength = para.text.length + (para.objects?.length ?? 0);
    para.spans.forEach((span) => {
      if (!REPLY_MARK_KIND_SET.has(span.type)) {
        throw new Error(`reply: block ${index + 1} has unsupported mark '${span.type}'. Nothing was written.`);
      }
      if (!Number.isInteger(span.from) || !Number.isInteger(span.to)
        || span.from < 0 || span.to <= span.from || span.to > contentLength) {
        throw new Error(`reply: block ${index + 1} has an invalid '${span.type}' mark range. Nothing was written.`);
      }
      if (span.type === "link" && (typeof span.value !== "string" || span.value.length === 0)) {
        throw new Error(`reply: block ${index + 1} has a link without a destination. Nothing was written.`);
      }
    });
    if (para.lang !== undefined && (kind !== "code" || typeof para.lang !== "string")) {
      throw new Error(`reply: block ${index + 1} has invalid code language metadata. Nothing was written.`);
    }
    if (para.checked !== undefined && (kind !== "task-list-item" || typeof para.checked !== "boolean")) {
      throw new Error(`reply: block ${index + 1} has invalid task state metadata. Nothing was written.`);
    }
    if (para.recommended !== undefined && (kind !== "option" || typeof para.recommended !== "boolean")) {
      throw new Error(`reply: block ${index + 1} has invalid option metadata. Nothing was written.`);
    }
    if (para.ordinal !== undefined && kind !== "ruling") {
      throw new Error(`reply: block ${index + 1} has invalid ruling metadata. Nothing was written.`);
    }
  });

  // THE SHAPE PASS (spec §2, §5): a question turn is one `question` block followed immediately
  // by two or more `option` blocks (no other kind between), at most one `option` carrying
  // `recommended`; a `ruling` names its chosen ordinal and is its turn's only block. This is a
  // property of the WHOLE `paras` array — one reply builder call is one turn (agent instructions
  // item 7: "a turn is one point") — so it runs once, after the per-block checks above, never
  // per-block.
  let sawQuestion = false;
  let optionRunOpen = false; // true while walking the contiguous run of options right after a question
  let optionCount = 0;
  let recommendedCount = 0;
  paras.forEach((para) => {
    const kind = para.kind ?? "paragraph";
    if (kind === "question") {
      if (sawQuestion) throw new Error("reply: one question per turn. Nothing was written.");
      sawQuestion = true;
      optionRunOpen = true;
      return;
    }
    if (kind === "option") {
      if (!optionRunOpen) {
        throw new Error("reply: an option block needs a question block above it in the same turn. Nothing was written.");
      }
      optionCount += 1;
      if (para.recommended === true) recommendedCount += 1;
      return;
    }
    optionRunOpen = false; // any non-option block ends the contiguous run
  });
  if (sawQuestion && optionCount < 2) {
    throw new Error("reply: a question offers at least two options. Nothing was written.");
  }
  if (recommendedCount > 1) {
    throw new Error("reply: at most one option is recommended. Nothing was written.");
  }
  paras.forEach((para) => {
    if ((para.kind ?? "paragraph") !== "ruling") return;
    if (!Number.isInteger(para.ordinal) || (para.ordinal as number) < 0) {
      throw new Error("reply: a ruling names its option by ordinal. Nothing was written.");
    }
    if (paras.length !== 1) throw new Error("reply: a ruling is its own turn. Nothing was written.");
  });

  return paras as readonly InlinePara[];
};

// Clone one block's structured inline content into freshly allocated runs. Object offsets are
// CONTENT offsets (characters + earlier objects), while `text` contains characters only.
const appendInlineRuns = (content: Run[], para: InlinePara, alloc: Allocator): number => {
  if (para.kind === "file") {
    content.push(island(alloc.alloc(1)[0]!, "file", { asset: para.asset, name: para.name, bytes: para.bytes }, {}));
    return 1;
  }
  if (para.kind === "image") {
    // The document's figure shape, inside this reply block. Bytes stay beside the record.
    content.push(island(alloc.alloc(1)[0]!, "figure", { asset: para.asset, alt: para.alt ?? "", ...(para.width === undefined ? {} : { width: para.width }) }, {
      caption: replyCaptionDoc(para.caption ?? [], alloc),
    }));
    return 1;
  }
  let textCursor = 0;
  let objectCount = 0;
  let positions = 0;
  for (const object of para.objects ?? []) {
    const plainOffset = object.offset - objectCount;
    const lead = para.text.slice(textCursor, plainOffset);
    if (lead.length > 0) {
      content.push(text(alloc.alloc(lead.length)[0]!, lead));
      positions += lead.length;
    }
    content.push(inlineObject(alloc.alloc(1)[0]!, MENTION_OBJECT, { seat: object.seat }));
    positions += 1;
    objectCount += 1;
    textCursor = plainOffset;
  }
  const tail = para.text.slice(textCursor);
  if (tail.length > 0) {
    content.push(text(alloc.alloc(tail.length)[0]!, tail));
    positions += tail.length;
  }
  return positions;
};

const replyCaptionDoc = (paras: readonly ReplyInputBlock[], alloc: Allocator): Doc => {
  const source = paras.length === 0 ? [{ text: "", spans: [] }] : paras as readonly InlinePara[];
  const runs: Run[] = [];
  const ids: PositionId[] = [];
  const marks: { from: number; span: ReplyMarkSpan }[] = [];
  let offset = 0;
  for (const para of source) {
    const id = alloc.alloc(1)[0]!;
    ids.push(id);
    runs.push(marker(id, "paragraph"));
    offset += 1;
    for (const span of para.spans) marks.push({ from: offset, span });
    offset += appendInlineRuns(runs, para, alloc);
  }
  const base = makeDoc(...runs);
  return apply(base, tx(meta("reply", ids[0]!.agent),
    ...blockKindMarks(base, ids, source, alloc, []),
    ...marks.map(({ from, span }) => addMark(base, from + span.from, from + span.to, span.type, alloc.alloc(1)[0]!, span.value)),
  ));
};

// All write doors share this representation: replyTo is a message reference, not a
// nesting level. foldBranches places every reference chain in one flat branch and
// retains the specific target as pointsAt. Do not rewrite the target to the root:
// that would discard which message was answered (including structured questions).
export const buildReplyRich = (
  doc: Doc, agent: AgentId, alloc: Allocator, handle: string, paras: readonly ReplyInputBlock[], replyTo?: string,
): Transaction => {
  const valid = validateReplyBlocks(paras);
  const threadId = parsePositionId(handle);
  const slot = bodyDocOf(doc, threadId);
  // Whole-write refusal, BEFORE any op is minted (house law): a replyTo naming anything other
  // than a reply boundary that has EVER existed in this thread — a foreign id, a continuation
  // block's id, or nothing this thread has ever seen — is refused rather than silently minting
  // a dangling reference.
  if (replyTo !== undefined && !isReplyBoundaryEver(slot, parsePositionId(replyTo))) {
    throw new Error(`reply: in-reply-to target names no reply in this thread: ${replyTo}. Nothing was written.`);
  }
  const path = [{ islandId: threadId, slotId: "body" }];
  const source = valid.length > 0 ? valid : [{ text: "", spans: [] as readonly ReplyMarkSpan[] }];
  const base = positionCount(slot);
  const content: Run[] = [];
  const markSpecs: { from: number; to: number; type: string; value?: string | undefined }[] = []; // exactOptionalPropertyTypes: allow explicit `undefined` writes below
  const markerIds: PositionId[] = [];
  let off = base;
  source.forEach((para, i) => {
    const mid = alloc.alloc(1)[0]!;
    markerIds.push(mid);
    content.push(marker(mid, i === 0 ? REPLY_FIRST : REPLY_CONT));
    off += 1;
    for (const sp of para.spans) markSpecs.push({ from: off + sp.from, to: off + sp.to, type: sp.type, value: sp.value });
    off += appendInlineRuns(content, para, alloc);
  });
  const splice = spliceAt(slot, base, 0, content, undefined, path);
  const postSlot = applyToSlot(doc, threadId, splice);
  const markOps: MarkChange[] = markSpecs.map((m) => addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));

  markOps.push(...blockKindMarks(postSlot, markerIds, source, alloc, path));

  // THE CARRIER (spec §2): one non-retirable mark on the new reply's OWN first-block marker,
  // value = the target reply's handle. Minted last among the mark ops (order among adds within
  // one transaction is immaterial — none of these compete on the same (type, span) key), after
  // the marker exists in `postSlot` so `offsetOf` can resolve it.
  if (replyTo !== undefined) {
    const off2 = offsetOf(postSlot, markerIds[0]!)!; // markerIds[0] was minted into postSlot two lines up
    markOps.push(addMark(postSlot, off2, off2 + 1, IN_REPLY_TO_MARK, alloc.alloc(1)[0]!, replyTo, path));
  }

  return tx(meta("reply", agent), splice, ...markOps);
};

// THE BLOCK KIND, for EVERY block a builder writes. markerType keeps saying "a reply starts here";
// this says what the block IS.
//
// ONE function, shared by `buildReplyRich` (a fresh reply, every marker newly minted) and
// `buildEditReply` (an edit, whose first marker survives and whose continuations are newly minted).
// It was a loop inside buildReplyRich until the edit path needed the same emission; copying the
// loop is how the two drift, and two mechanisms for one fact is precisely the defect this slice
// exists to remove. The caller supplies `markerIds` — one per entry of `source`, in order —
// because only the caller knows which markers it minted and which it preserved. This function
// does not care: a marker is a marker.
//
// PARAGRAPH IS THE GROUND STATE and claims nothing, so an absent `kind` emits no mark at all. That
// is what makes a reply written before block types existed read back as prose rather than as a
// missing value.
const blockKindMarks = (
  postSlot: Doc, markerIds: readonly PositionId[], source: readonly InlinePara[],
  alloc: Allocator, path: Path,
): MarkChange[] => {
  const out: MarkChange[] = [];
  source.forEach((para, i) => {
    const kind = para.kind ?? "paragraph";
    if (kind === "paragraph") return;
    const mid = markerIds[i];
    // The caller's two arrays must line up index-for-index. Refusing here beats reading a marker
    // from the wrong block: `markerIds[i]!` would have written this block's kind onto `undefined`.
    if (mid === undefined) throw new Error(`block kind: no marker for block ${i}`);
    out.push(turnInto(postSlot, mid, kind, alloc.alloc(1)[0]!, path)); // REFUSES if the marker is gone
    // `turnInto` resolved this exact (doc, id) pair one line above and threw when it came back
    // null, so this cannot be null. `!` rather than a second `if`: a guard that can never fire is
    // a gate that cannot go red, and this slice has caught several of those already. The refusal
    // is real, it is just one line up and inside the model.
    const off = offsetOf(postSlot, mid)!;
    // SECOND MARK on the SAME marker -- there is no attrs slot on a marker run. `lang` and
    // `checked` are established mark types (marks.ts, input-rule-ops.ts, from-doc.ts), not
    // inventions of this codepath.
    //
    // THE SEAM: `type` is a `BlockMarkType`, so this is where a fourth block-level mark would have
    // to be declared in BLOCK_MARK_TYPES before it could be written — and that same list is what
    // `buildEditReply` retires. Emitting a mark the edit path would not retire is a type error.
    const emit = (type: BlockMarkType, value: unknown) =>
      out.push(addMark(postSlot, off, off + 1, type, alloc.alloc(1)[0]!, value, path));
    if (kind === "code" && para.lang !== undefined) emit(LANG_MARK, para.lang);
    if (kind === "task-list-item" && para.checked !== undefined) emit(CHECKED_MARK, para.checked);
    if (kind === "option" && para.recommended === true) emit(RECOMMENDED_MARK, true);
    if (kind === "ruling") emit(ORDINAL_MARK, para.ordinal);
  });
  return out;
};

// Resolve `splice` (a path-scoped, not-yet-applied Splice op on the thread's body slot) against
// `doc`, returning the body slot's post-splice state — the doc `addMark`'s `anchorAt` must resolve
// the freshly-inserted content's offsets against (anchors can only be taken over positions that
// already exist).
const applyToSlot = (doc: Doc, threadId: PositionId, splice: ReturnType<typeof spliceAt>): Doc =>
  bodyDocOf(apply(doc, tx({ origin: "reply", agent: threadId.agent }, splice)), threadId);

// Resolve a thread (LWW island op on the thread's `resolved` prop).
export const buildResolve = (_doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction =>
  tx(meta("resolve", agent), setResolved(parsePositionId(handle), alloc.alloc(1)[0]!, true));

// Reopen a thread — D2's "if it is free": the SAME LWW island op `buildResolve` uses
// (`setResolved`), with `false` in place of `true`. `setResolved` already takes the boolean, so
// this needs no new op kind, no model change, and no new island facet — a sibling builder is
// the whole slice. Converges exactly like `buildResolve`: the highest-ranked `setResolved` op
// (by `pidCompare`) wins, so a resolve and a reopen racing concurrently settle deterministically
// regardless of delivery order.
export const buildReopen = (_doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction =>
  tx(meta("reopen", agent), setResolved(parsePositionId(handle), alloc.alloc(1)[0]!, false));

// React to a target (the thread's opening comment, target = thread id; or a reply block, target =
// that block's marker id). One island op on the thread. `value=false` retracts (toggle off).
export const buildReact = (
  _doc: Doc, agent: AgentId, alloc: Allocator, thread: string, target: string, emoji: string, value: boolean,
): Transaction =>
  tx(meta("react", agent), react(parsePositionId(thread), alloc.alloc(1)[0]!, parsePositionId(target), emoji, value));

// THE ONE BOUNDARY RULE, shared by both walkers of a thread's body slot (the reader below and
// this retract lookup): a marker starts a NEW reply when it carries REPLY_FIRST (the shape every
// builder in this repo mints — buildReply/buildReplyRich allocate every block of one call
// through the same `alloc`, hence the same agent, so no builder has ever produced one reply's
// blocks under two agents), OR no reply is currently open (`openAuthor === null` — a
// continuation cannot legally be the first thing in a slot), OR the marker's minting agent
// differs from the reply already open (a block minted by a DIFFERENT agent can never be someone
// else's continuation, however it's typed). The third arm is what the live record needs: thread
// 379.anVsaWFu holds three blocks by two agents (julian, claude-cowork, julian), every one typed
// REPLY_CONT ("paragraph") because they predate the reply/continuation distinction — without
// this arm they fold into one Reply and the second author's words render under the first
// author's byline. See specimen.test.ts (the read side) and its retract-round-trip sibling
// (the write side, below).
const opensNewReply = (r: { readonly markerType: string; readonly id: PositionId }, openAuthor: AgentId | null): boolean =>
  r.markerType === REPLY_FIRST || openAuthor === null || r.id.agent !== openAuthor;

// Has this slot EVER held a reply boundary with this marker id? Tombstoned boundaries count —
// answering a turn that was (or is being concurrently) retracted is a legitimate state (§4),
// a continuation block or a foreign id is not. Mirrors readReplies' boundary walk including
// dead markers (showDeleted semantics).
const isReplyBoundaryEver = (body: Doc, target: PositionId): boolean => {
  let openAuthor: AgentId | null = null;
  for (const r of body.store.runs()) {
    if (r.kind !== "marker") continue;
    if (opensNewReply(r, openAuthor)) {
      openAuthor = r.id.agent;
      if (pidEquals(r.id, target)) return true;
    }
  }
  return false;
};

// The live-offset range of a WHOLE reply (all its blocks) whose first-block marker is
// `replyMarkerId`, within the body slot: from that marker through every run up to (excluding)
// the next reply boundary (`opensNewReply`, above), or the slot end. The marker is found BY ID
// alone, not by type — `readThreads` can hand back a reply whose boundary marker is typed
// REPLY_CONT (the legacy shape), and retract must be able to find exactly the block a caller
// named, whatever it is typed. Tombstones are skipped in both the offset accumulation
// (live-offset space) and the length accumulation (retract only live runs).
//
// Finding the marker by id is not enough on its own: an id can belong to a CONTINUATION block —
// one `opensNewReply` says does NOT start a reply (same agent, not REPLY_FIRST, something
// already open). Before this check existed, such an id was accepted anyway and retract sliced
// out exactly that one continuation block, silently truncating someone's reply with no
// `deleted`/`deletedBy` anywhere in the reading — a write-side "silently gone", worse than the
// loud refusal this function used to give back when it keyed on the marker's own REPLY_FIRST
// type. No reader hands out a continuation block's id today (`Reply.handle` is always the
// FIRST block), so this refuses a shape nothing in this repo currently produces as input — but
// the function must not trust its caller to be well-behaved forever. `openAuthor` is threaded
// through the scan up to the target so the check asks the exact question `readReplies` would:
// "does this marker open a reply, given what's open right before it?"
const replyBlockRange = (body: Doc, replyMarkerId: PositionId): { start: number; len: number } => {
  const runs = [...body.store.runs()];
  let offset = 0;
  let openAuthor: AgentId | null = null; // mirrors readReplies' `current?.author` as we scan forward
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const rlen = r.kind === "text" ? r.text.length : 1;
    if (r.kind === "marker" && !r.deleted) {
      const isTarget = r.id.agent === replyMarkerId.agent && r.id.counter === replyMarkerId.counter;
      if (isTarget) {
        if (!opensNewReply(r, openAuthor)) {
          // A continuation-block id: not a reply boundary. Same loud refusal a REPLY_FIRST-only
          // type check used to give — retract must never silently drop a fragment of a reply.
          throw new Error(`retract-reply: reply block not found: ${serializePositionId(replyMarkerId)}`);
        }
        const author = r.id.agent;
        let len = rlen;
        for (let j = i + 1; j < runs.length; j++) {
          const rr = runs[j]!;
          if (rr.kind === "marker" && opensNewReply(rr, author)) break; // next reply — stop
          if (rr.deleted) continue;                                          // skip tombstones (Minor-1 fix)
          len += rr.kind === "text" ? rr.text.length : 1;
        }
        return { start: offset, len };
      }
      if (opensNewReply(r, openAuthor)) openAuthor = r.id.agent;
    }
    if (!r.deleted) offset += rlen; // live-offset space skips tombstones
  }
  throw new Error(`retract-reply: reply block not found: ${serializePositionId(replyMarkerId)}`);
};

// Retract a reply: one path-scoped splice-delete over the reply block's [marker, ...text]
// range in the thread's `body` slot, with a fresh livenessId. Invert = revive (same ids,
// text + reactions preserved). No new op kind.
export const buildRetractReply = (
  doc: Doc, agent: AgentId, alloc: Allocator, thread: string, replyHandle: string,
): Transaction => {
  const threadId = parsePositionId(thread);
  const body = bodyDocOf(doc, threadId);
  const { start, len } = replyBlockRange(body, parsePositionId(replyHandle));
  const path = [{ islandId: threadId, slotId: "body" }];
  const op = spliceAt(body, start, len, undefined, undefined, path, alloc.alloc(1)[0]!);
  return tx(meta("retract-reply", agent), op);
};

// Edit a reply IN PLACE: one path-scoped splice that replaces the reply's CONTENT while
// keeping its first-block marker. That marker is the reply's identity — its handle, its
// byline, its reaction target and its position among siblings all key off it — so preserving
// it is what makes this an edit rather than a retract-and-repost. A repost would change all
// four, and orphan every reaction the reply had collected.
//
// THE RANGE IS LOOKED UP HERE, FROM `doc`, AT CALL TIME — never passed in, and there is
// deliberately no parameter through which it could be. ADR 024: a reference that crosses a
// boundary is a name, never an offset, and the boundary this one crosses is TIME. Between an
// edit opening on screen and its save, peer transactions land in the same slot; a range
// captured at open and used at save writes to whatever now occupies those offsets. The
// `replyHandle` is the name; `{start, len}` is derived from it here, immediately before use.
// DO NOT add a range parameter, however convenient it looks at a call site — the signature is
// the enforcement, and a comment asking nicely is not.
//
// CONCURRENCY: last-writer-wins over the range. Two seats editing one reply converge on the
// later splice by ordinary splice-over-splice rules; the record keeps both transactions and
// the reading shows the winner. No merge, no interleave, and nothing is lost from the record.
//
// An EMPTY `paras` empties the reply rather than retracting it: retraction is a different verb
// with a different reading (`deleted`), and an edit must not quietly become one.
export const buildEditReply = (
  doc: Doc, agent: AgentId, alloc: Allocator, thread: string, replyHandle: string,
  paras: readonly ReplyInputBlock[],
): Transaction => {
  const valid = validateReplyBlocks(paras);
  const threadId = parsePositionId(thread);
  const body = bodyDocOf(doc, threadId);
  const firstMarkerId = parsePositionId(replyHandle);
  const { start, len } = replyBlockRange(body, firstMarkerId); // fresh, every time — the ordinary
  // edit path needs this regardless, so hoisting it above the freeze check (below) buys the
  // freeze its cheap kind-read for free rather than paying a second lookup for it.

  // THE FREEZE (margin-questions spec §4, Task 6): a ruled question turn refuses every edit,
  // whole-write, before a single op is minted.
  //
  // A CHEAP SHORT-CIRCUIT GATES THE EXPENSIVE HALF (fix round 1, Important finding).
  // `readThreads(doc)` is a full `materialize(doc)` + whole-record `doc.store.runs()` fold that
  // builds EVERY thread and EVERY reply in the record — real, unconditional cost on every
  // `buildEditReply` call if paid up front, for the overwhelming majority of edits that touch
  // neither a question turn nor a ruled one. So it is gated behind the one fact that decides
  // whether it could possibly be needed: the target reply's OWN first-block kind. Only a
  // `question` turn can ever be frozen (a `ruling` reply never IS one — `validateReplyBlocks`'s
  // shape pass refuses that shape outright), so every other kind (including a still-un-ruled
  // question, checked next) never pays the fold at all.
  //
  // Read the SAME way `blockClaims` (this file's reader, further down) reads a block's kind: one
  // `blockTypeAt` call against the marker's own live offset. `start` (from `replyBlockRange`
  // above) IS that offset — `replyBlockRange` resolves the marker's own live-offset position, and
  // the ordinary edit path already pays for it below, so this short-circuit adds no new O(record)
  // read of its own, only an O(marks-on-one-block) one `attributesAt` call underneath.
  if ((blockTypeAt(body, start) ?? "paragraph") === "question") {
    // ONLY NOW is `readThreads(doc)` paid — reused, not duplicated: it is this file's own reader
    // (defined further down, in this same module), so calling it here is not a new
    // `store.runs()` call site for the whole-record fence to count, and it is what keeps this
    // refusal and the fold's `decided` state (question-card.ts's `questionCardOf`) sharing
    // exactly one predicate (`rulingsTargeting`) rather than growing a second, driftable one.
    //
    // A still-un-ruled question turn is untouched: `rulingsTargeting` comes back empty, and this
    // falls straight through to the ordinary edit path below. Concurrency across hosts is legal
    // by design (spec §4's crossed-writes law, pinned in
    // packages/collaboration/src/margin-question-crossed-writes.test.ts): this door only ever
    // consults the CALLER's own `doc`, so an edit that races a ruling on a different replica is
    // not something this refusal can or should catch.
    const threadRow = readThreads(doc).find((t) => t.handle === thread);
    const targetTurn = threadRow?.replies.find((r) => r.handle === replyHandle);
    if (threadRow !== undefined && targetTurn !== undefined) {
      const ruling = rulingsTargeting(threadRow, targetTurn)[0];
      if (ruling !== undefined) {
        // `RulingRefusedError`, not a bare `Error` (Task 9 carry-forward from Task 6's binding
        // ruling): this is RECORD STATE, exactly the same category `buildQuestionRuling`'s own
        // refusals already are (this file, above) -- a peer ruled the question between this
        // caller's render and their edit. Browser callers (tools/newsprint/web/main.ts's
        // turn-editor save path) distinguish this from `MintRefusedError` (editor STATE) by
        // type, the same two-refusal-types split `onOptionTap` already made for the body card's
        // tap; a bare `Error` here is indistinguishable from a genuine bug and used to rethrow
        // uncaught past that catch entirely.
        throw new RulingRefusedError(
          `edit-reply: this question was ruled (${ruling.handle}); a ruled slate is frozen — ` +
          "reply with dissent instead. Nothing was written.",
        );
      }
    }
  }

  const path = [{ islandId: threadId, slotId: "body" }];
  const source = valid.length > 0 ? valid : [{ text: "", spans: [] as readonly ReplyMarkSpan[] }];

  // The reply's FIRST marker survives at `start`; everything after it is replaced. So the
  // content built here omits the leading REPLY_FIRST marker (buildReplyRich mints one) and
  // starts at the first paragraph's text, with REPLY_CONT markers opening each subsequent one.
  const content: Run[] = [];
  const markSpecs: { from: number; to: number; type: string; value?: string | undefined }[] = [];
  // One marker id per block of `source`, in order — the contract `blockKindMarks` reads. Index 0
  // is the SURVIVING marker (not minted here); every later entry is minted by this loop. That
  // asymmetry is the whole difference between this builder and buildReplyRich, and it is confined
  // to this one array.
  const markerIds: PositionId[] = [firstMarkerId];
  let off = start + 1; // just past the surviving marker
  source.forEach((para, i) => {
    if (i > 0) {
      const mid = alloc.alloc(1)[0]!;
      markerIds.push(mid);
      content.push(marker(mid, REPLY_CONT));
      off += 1;
    }
    for (const sp of para.spans) markSpecs.push({ from: off + sp.from, to: off + sp.to, type: sp.type, value: sp.value });
    off += appendInlineRuns(content, para, alloc);
  });

  const splice = spliceAt(body, start + 1, len - 1, content, undefined, path, alloc.alloc(1)[0]!);
  const postSlot = applyToSlot(doc, threadId, splice);
  const markOps: MarkChange[] = markSpecs.map((m) =>
    addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));

  // RETIREMENT IS THE FIRST MARKER'S PROBLEM ALONE. Every continuation marker is replaced by the
  // splice, so the claims anchored to it go unreachable with it. The FIRST marker is the exception:
  // it is deliberately preserved (that is what makes this an edit), and so are its claims. Left
  // alone, a list reply edited into prose stays a list item.
  //
  // ADR 019, and NOT a competing claim: among live adds of one type the winner is pidCompare-max,
  // which compares agent name first — so "just write a newer one" means "hope you outrank the
  // original author". Retire the old claim by NAME, then add the new one.
  const staleClaims = [
    ...liveMarkClaimsOn(body, start, BLOCK_MARK_TYPES),
    // Replacing the content must retire its inline claims too: expanding anchors on deleted
    // text otherwise stretch across the replacement, bolding later headings and the image.
    ...liveMarkClaims(body, [...REPLY_MARK_KIND_SET], op =>
      resolveAnchor(body, op.start) >= start + 1 && resolveAnchor(body, op.end) <= start + len),
  ];
  const retirements: MarkChange[] = staleClaims.map((op) => retireMark(op, alloc.alloc(1)[0]!, path));

  // EMISSION IS EVERY BLOCK'S. The same call buildReplyRich makes, over the same contract: one
  // marker id per block. Restricting this to `source[0]` is what left an untouched save of a
  // two-item list reading ["list-item", "paragraph"] — the surviving marker was re-typed and the
  // freshly minted continuation was not.
  const kindMarks = blockKindMarks(postSlot, markerIds, source, alloc, path);

  return tx(meta("edit-reply", agent), splice, ...retirements, ...markOps, ...kindMarks);
};

// EVERY live mark claim of `types` covering `markerOffset` in the thread's body slot — not the
// pidCompare winner. The caller retires all of them, so "which one currently wins" is the wrong
// question: leaving a loser live means it wins the moment the winner is retired.
//
// Modelled on `anchorAddOp` (below) and `resolveLiveMarks` (further down): one `retiredSet` over
// the slot's own `markOps`, then `isLiveClaim` per op. ADR 019: an id-form remove is a retirement,
// never a claim, and a claim a remove has NAMED is already dead — retiring it a second time would
// be aimed at a corpse while a genuinely live re-claim stood untouched (the exact bug `anchorAddOp`
// documents for a second retract).
//
// Returns the OPS, not their ids: `retireMark` reuses the target's exact anchors and type, and
// re-deriving anchors from offsets is the drift hazard it exists to remove.
//
// ONE WALK, TWO SELECTIONS. The retirement/coverage question ("which claims does the READER see
// at this offset") and the reference question ("which claims NAME this marker") differ only in
// which ops the walk keeps, so they share the walk and split on `selects`. Keeping it one walk is
// not tidiness: this file's `markOps` reads are FENCED and counted textually
// (scripts/whole-record-allowlist.ts, row `packages/marginalia/src/comments.ts` × `doc.markOps`,
// count 8), so a second hand-rolled loop would be a ratchet turn paid for a read this shape
// already performs.
export const liveMarkClaims = (body: Doc, types: readonly string[], selects: (op: MarkOp) => boolean): MarkOp[] => {
  const retired = retiredSet(body.markOps);
  const out: MarkOp[] = [];
  for (const op of body.markOps) {
    if (op.action !== "add" || !types.includes(op.type)) continue;
    if (!isLiveClaim(op, retired)) continue;
    if (!selects(op)) continue;
    out.push(op);
  }
  return out;
};

// BY OFFSET — every live claim of `types` COVERING `markerOffset`. The coverage test is
// `attributesAt`'s, half-open [start, end), so this sees precisely what the reader sees. Correct
// for the retirement caller, which is asking about a marker it is about to splice around and which
// therefore has a live offset by construction; WRONG for anything that must survive a tombstone —
// a dead marker has no live offset at all (see `liveMarkClaimsAnchoredAt`).
const liveMarkClaimsOn = (body: Doc, markerOffset: number, types: readonly string[]): MarkOp[] =>
  liveMarkClaims(body, types, (op) =>
    markerOffset >= resolveAnchor(body, op.start) && markerOffset < resolveAnchor(body, op.end));

// BY NAME — every live claim of `types` whose START ANCHOR names `markerId` itself (spec §3.1:
// "Derivation is by name, not by offset ... so a tombstoned (retracted) turn keeps its reference
// readable and keeps its place in a chain").
//
// TOMBSTONE-SAFE BY CONSTRUCTION, not by a guard: it never asks the doc where the marker currently
// sits, so there is no offset to be `null`, and no neighbouring block's claims to borrow by
// accident. That is the same failure `blockClaims` represents as absence — except a reference must
// not go absent, because absence there is a lie the FOLD acts on (it re-roots the branch).
//
// The two sentinel refs are excluded rather than compared: `"doc-start"`/`"doc-end"` are anchors
// that name NO marker (`anchorAt` mints them at the document's ends), so a claim carrying one
// answers "which marker do you name?" with nothing — never with this one.
//
// Anchor-to-marker identity is what makes this exact: `IN_REPLY_TO_MARK` is registered
// NON-EXPANDING (`markConfig`, packages/model/src/marks.ts), so a carrier built over the marker's
// own [off, off+1) pins `start` to `{ ref: <the marker's pid>, bias: "before" }` and cannot drift
// onto a neighbour.
const liveMarkClaimsAnchoredAt = (body: Doc, markerId: PositionId, types: readonly string[]): MarkOp[] =>
  liveMarkClaims(body, types, (op) =>
    op.start.ref !== "doc-start" && op.start.ref !== "doc-end" && pidEquals(op.start.ref, markerId));

// The winning `comment` add op for `handle` (the anchor), or undefined. Same lookup readThreads
// uses (by op.value === handle among action:"add" comment ops).
export const anchorAddOp = (doc: Doc, handle: string): MarkOp | undefined => {
  // ADR 019: skip claims that are already retired, or a second retract would name an op that is
  // dead anyway and leave the LIVE anchor (a re-anchored one) standing.
  const retired = retiredSet(doc.markOps);
  for (const op of doc.markOps) {
    if (op.type === COMMENT_MARK && op.action === "add" && String(op.value) === handle && isLiveClaim(op, retired)) return op;
  }
  return undefined;
};

// Retract a thread: the seam (spec §2) decides which of two shapes fires.
//
// PLACED (today's records, and any thread born before this slice): ONE transaction = tombstone
// the island's single position (LWW liveness register, sets IslandRun.deleted/livenessId) +
// RETIRE the anchor `comment` mark by name (ADR 019). `retireMark` reuses the add op's exact
// anchors and type, which is what this code already did by hand (buildComment used
// before/after, non-expanding — removeMark's configFor("comment") default biases would not
// match). Invert restores both (revive island + base-diff the mark back to an `add` with a
// FRESH id) as one inverse transaction. Byte-identical to before this slice.
//
// UNPLACED (every thread `buildComment` files now, spec §4): an unplaced island holds no
// position, so there is nothing for a splice to tombstone. The transaction is
// `[retireIsland(islandId, span), retireMark(anchorAdd)]` — two id-form removes, no splice, no
// livenessId. `retireIsland` reuses the anchor mark's own span as provenance (the retract
// already carries it, §1.3); with no live anchor left to copy, it collapses to `doc-start`.
// A retirement NAMES what it retires, so — unlike the placed arm's tombstone, which is a BID in
// the liveness register a lower-sorting seat can permanently lose — it cannot lose: G5 pins a
// lower-sorting seat's retract of a higher-sorting author's thread landing anyway.
//
// The limitation this comment used to record for the placed arm is GONE: the anchor remove was
// a key-form LWW competitor, so a retractor whose agent sorted below the commenter lost
// attributesAt and the mark stayed live — correct rendering depended entirely on the tombstoned
// island dropping the thread. The remove now NAMES the add, so it wins by definition, at any
// agent rank, with no tombstone rescue. Pinned in retract-honesty.test.ts.
export const buildRetractThread = (doc: Doc, agent: AgentId, alloc: Allocator, thread: string): Transaction => {
  const threadId = parsePositionId(thread);
  const hit = requireIsland(doc, threadId); // refuses (IslandAbsentError) if the thread never existed at all
  // suggested-edits §3.7: retract refuses while the proposal is OPEN -- tombstoning the island
  // would leave live `suggest-insert`/`suggest-delete` claims painted over text with no card to
  // answer them, forever. Reject is always available to the proposing agent (except the §3.3
  // losing-bid case, which reject's own refusal names); a DECIDED proposal has no live claims
  // and retracts like any ordinary thread, so this check is scoped to `status === "open"` alone.
  const proposal = (hit.island.props as CommentProps).proposal;
  if (proposal !== undefined && proposal.status === "open") {
    throw new ProposalRefusedError(
      `retract-thread: ${thread} is an open proposal; retracting it would leave painted text with no card. ` +
      "Reject it instead (zettel_reject), or ask a human to decide it.",
    );
  }
  // Spec §3.3: a record-scoped thread never owned an anchor, so a live `comment` claim valued
  // with its handle is somebody else's forgery, not this thread's to retire. Skip the lookup.
  const add = (hit.island.props as CommentProps).scope === "record" ? undefined : anchorAddOp(doc, thread);

  if (hit.placement === "unplaced") {
    const span = add ? { start: add.start, end: add.end } : undefined;
    const retire: MarkChange = retireIsland(threadId, alloc.alloc(1)[0]!, span);
    if (!add) return tx(meta("retract-thread", agent), retire); // no anchor to remove (already gone)
    const markRemove: MarkChange = retireMark(add, alloc.alloc(1)[0]!);
    return tx(meta("retract-thread", agent), retire, markRemove);
  }

  const islandOffset = offsetOf(doc, threadId);
  if (islandOffset === null) throw new Error(`retract-thread: island not found: ${thread}`);
  const tombstone = spliceAt(doc, islandOffset, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!);

  if (!add) return tx(meta("retract-thread", agent), tombstone); // no anchor to remove (already gone)

  const markRemove: MarkChange = retireMark(add, alloc.alloc(1)[0]!);
  return tx(meta("retract-thread", agent), tombstone, markRemove);
};

// ---- reading ---------------------------------------------------------------

export interface ReplyMarkSpan { readonly type: string; readonly from: number; readonly to: number; readonly value?: string | undefined } // exactOptionalPropertyTypes: allow explicit `undefined` writes below
// `objects` is present only when the block holds at least one inline object. `text` contains
// characters only; object and mark offsets are in content space (characters plus objects).
export interface ReplyBlock {
  readonly name?: string;
  readonly bytes?: number;
  readonly width?: number; // preferred image width in CSS pixels; clamped by its container
  readonly asset?: string;
  readonly alt?: string;
  readonly caption?: readonly ReplyBlock[];
  readonly text: string;
  readonly marks: readonly ReplyMarkSpan[];
  readonly objects?: readonly { readonly offset: number; readonly seat: string }[];
  readonly kind: ReplyBlockKind;   // REQUIRED: a reader may not ignore it
  readonly lang?: string;
  readonly checked?: boolean;
  readonly recommended?: boolean;  // `option` only (margin-questions Task 1)
  readonly ordinal?: number;       // `ruling` only (margin-questions Task 1)
}
// The raw handle a reply's carrier mark names, plus which of three states that name resolves
// to in THIS slot (spec §4): `resolved` — a boundary this slot holds, live; `retracted` — a
// boundary this slot holds, dead; `missing` — a value naming no boundary this slot ever held
// (a foreign id, a hostile write, or a value from before the target was ever minted). The value
// is carried verbatim in all three states — classification never rewrites what the mark said.
export interface InReplyTo {
  readonly value: string;
  readonly state: "resolved" | "retracted" | "missing";
}
export interface Reply {
  readonly author: AgentId;
  readonly handle: string;                        // the reply block marker's serialized id (react target)
  readonly text: string;
  readonly blocks: readonly ReplyBlock[];          // one per paragraph, with block-local inline mark spans
  readonly reactions: readonly ReactionSummary[];
  readonly deleted: boolean;
  readonly deletedBy?: AgentId | undefined;        // the retractor (reply run's livenessId agent), when deleted — exactOptionalPropertyTypes: allow explicit `undefined` writes below
  readonly inReplyTo?: InReplyTo | undefined;      // present only when a live carrier claim exists on this reply's own marker — exactOptionalPropertyTypes: allow explicit `undefined` writes below
}
export interface Thread {
  readonly handle: string;
  /**
   * WHAT THIS THREAD IS ABOUT: prose it points at, or the record itself (spec §4.1). Derived by
   * STRICT EQUALITY on the island's own `props.scope === "record"`; absence -- and any third
   * value this reader does not know -- is the anchored ground state, not a fallback. A future
   * scope is a new named claim with its own reader update (spec §4.1's inheritance warning).
   * ALWAYS present; for `"record"`, `anchor` is null and `anchorText` is "" unconditionally.
   */
  readonly scope: "anchored" | "record";
  readonly resolved: boolean;
  readonly deleted: boolean;
  readonly deletedBy?: AgentId | undefined;        // the retractor (island livenessId agent), when deleted — exactOptionalPropertyTypes: allow explicit `undefined` writes below
  /**
   * Was this thread WITHDRAWN, or did it go with the text around it?
   *
   * `deleted` says the island is tombstoned. `deletedBy` says whose splice did it. Neither says
   * whether removing the thread was the POINT, and for a long time the reading assumed it was --
   * printing "[retracted by <agent>]" for both. Retract is a verb somebody speaks; a sweep is an
   * accident. Reporting the second as the first invents a speech act nobody performed, and it
   * did: five threads in weird-machines-thesis.zettel were attributed to a retraction their
   * author never ran (2026-08-18).
   *
   * True when the same splice that tombstoned this island ALSO removed body text -- which is
   * what a prose delete does and what a retraction, by construction, never does.
   */
  readonly removedWithText: boolean;
  readonly replies: readonly Reply[];
  readonly reactions: readonly ReactionSummary[]; // reactions on the opening comment (target = thread id)
  readonly anchor: { readonly from: number; readonly to: number } | null; // resolved doc offsets (collapse point if the text was deleted)
  readonly anchorText: string; // the commented prose (best-effort; "" if since deleted)
  /**
   * Every reply-boundary handle this slot has EVER held, live or tombstoned (spec §3/§4) —
   * `Reply.inReplyTo`'s own classifier's ground truth, surfaced here for `foldBranches`
   * (branches.ts) to resolve a dangling/retracted root without re-walking the record. ALWAYS
   * present (a Map, possibly empty) — a new field on a TypeScript interface, not a rendered
   * reading, so B-G1's byte-identity gate (which never prints it) is untouched by its addition.
   */
  readonly replyBoundaries: ReadonlyMap<string, { readonly deleted: boolean; readonly deletedBy?: AgentId | undefined }>;
  // suggested-edits §4: present only when this thread's island carries a `proposal` prop --
  // an ordinary comment has no `proposal`, so it has no field here either. See proposals.ts.
  readonly proposal?: ProposalReading | undefined;
}

// Every comment-thread island in the doc, with its resolved state, replies (each with its
// author = the reply-block marker's minting agent), and the resolved anchor of its comment
// mark. Resolved threads are included (the caller filters); the record keeps them forever.
// Default reading hides deleted threads/replies (byte-for-byte the pre-deletion behavior);
// `showDeleted: true` reveals them, each carrying the deleter agent from its livenessId.
// Immutable versions share the structural fold through declared model scopes. Absolute anchor
// offsets and their text are read against the current sequence: an edit before an untouched
// conversation moves its coordinates without changing its replies or its standing claims.
//
// A SHALLOW COPY IS RETURNED, never the cached array: 26 call sites take this array, and one that
// sorted or spliced it in place would otherwise poison every later reader of the same version.
const threadReadings = new WeakMap<Doc, Map<boolean, Thread[]>>();

// A DIAGNOSTIC, NOT A FEATURE: how many whole-record folds have actually run since this module
// loaded. Gates count folds instead of timing them (a millisecond budget says nothing on a
// loaded laptop, and a 3-conversation fixture is fast however wasteful the code is), so a new
// reader that asks the same question a second time per render reds a test rather than reaching
// the one person with a long record. See `read-budget.test.ts`.
let threadFolds = 0;
export const threadFoldCount = (): number => threadFolds;

export const readThreads = (doc: Doc, opts?: { showDeleted?: boolean }): Thread[] => {
  const showDeleted = opts?.showDeleted === true;
  const cached = threadReadings.get(doc)?.get(showDeleted);
  if (cached !== undefined) return [...cached];
  const reading = readThreadsUncached(doc, showDeleted);
  const perDoc = threadReadings.get(doc) ?? new Map<boolean, Thread[]>();
  perDoc.set(showDeleted, reading);
  threadReadings.set(doc, perDoc);
  return [...reading];
};

const threadSources = (doc: Doc) => {
  const scopes: ReadingScope[] = ["island-membership", `marks:${COMMENT_MARK}`, `marks:${SUGGEST_INSERT_MARK}`,
    `marks:${SUGGEST_DELETE_MARK}`, "marks:island-retire", "marks:retirement"];
  return scopedReading(doc, "marginalia:thread-sources", scopes, () => {
    threadFolds += 1;
    // ADR 019: a retired anchor is gone from this lookup, so a retracted thread's anchor is
    // dropped by NAME rather than rescued by the island tombstone (see buildRetractThread).
    // ONE fold gets both the membership test AND the pidCompare-max retirer for display
    // (retirerMap's keyset IS retiredSet's set -- both collect every id-form remove's target) --
    // the unplaced fold below reads `retirers` instead of a second doc.markOps walk, so this
    // file's fenced `doc.markOps` count does not grow for it (scripts/whole-record-fence.test.ts).
    const retirers = retirerMap(doc.markOps);
    const retired = new Set(retirers.keys());
    const markByHandle = new Map<string, MarkOp>();
    // suggested-edits §4: the live `suggest-insert`/`suggest-delete` claims, gathered by handle in
    // this SAME walk (never a second `doc.markOps` loop -- the whole-record fence
    // (scripts/whole-record-fence.test.ts) counts this file's `doc.markOps` sites and refuses a
    // new one). `rowFor` hands the per-handle slice to `proposalReading`, which folds it into
    // live `inserts`/`deletes` spans for threads whose island carries a `proposal` prop.
    const suggestByHandle = new Map<string, MarkOp[]>();
    for (const op of doc.markOps) {
      if (op.type === COMMENT_MARK && op.action === "add" && isLiveClaim(op, retired)) markByHandle.set(String(op.value), op);
      if ((op.type === SUGGEST_INSERT_MARK || op.type === SUGGEST_DELETE_MARK) && op.action === "add" && isLiveClaim(op, retired)) {
        const k = String(op.value);
        let list = suggestByHandle.get(k);
        if (list === undefined) { list = []; suggestByHandle.set(k, list); }
        list.push(op);
      }
    }
    // THE SPLICES THAT TOOK PROSE WITH THEM. A `livenessId` names the splice that tombstoned a
    // run, so runs sharing one were removed by the SAME act -- and an act that removed body text
    // is a text delete, whatever else it happened to cover. `buildRetractThread` splices exactly
    // one position (the island) and never appears here; a reader dragging across a hidden comment
    // region always does. That asymmetry is the whole distinction, read off the materialized doc
    // with no provenance field to trust and no txn log to consult.
    //
    // Root-level text runs only: a retracted REPLY is spliced inside the thread's own `body` slot,
    // which is a separate Doc and contributes nothing here.
    // ONE pass over the record collects both, because the whole-record fence
    // (scripts/whole-record-fence.test.ts) ratchets this file's `store.runs()` sites downward and
    // a second walk for the same reading would be a new O(record) read. Thread rows are then built
    // from `islands`, which is bounded by the number of threads, not the size of the record --
    // and the two-phase shape is REQUIRED regardless of the fence: an island can appear before the
    // text runs that share its livenessId, so the set must be complete before any row is decided.
    const tookText = new Set<string>();
    const islands: { id: PositionId; deleted: boolean; livenessId: PositionId | undefined }[] = [];
    for (const r of doc.store.runs()) {
      if (r.kind === "text") {
        if (r.deleted && r.livenessId) tookText.add(serializePositionId(r.livenessId));
        continue;
      }
      if (r.kind === "island" && r.islandType === "comment-thread") islands.push({ id: r.id, deleted: r.deleted === true, livenessId: r.livenessId });
    }

    // Only a placed tombstone asks whether text shares its liveness stamp. Depending on those
    // stamps, rather than all text liveness, lets ordinary Backspace preserve the fold too.
    for (const island of islands) if (island.deleted && island.livenessId) {
      scopes.push(`liveness:${serializePositionId(island.livenessId)}`);
    }
    return { retirers, retired, markByHandle, suggestByHandle, tookText, islands, unplaced: [...doc.unplaced].filter(([, r]) => r.islandType === "comment-thread").map(([k, r]) => [k, r.id] as const) };
  });
};

const readThreadsUncached = (doc: Doc, showDeleted: boolean): Thread[] => {
  const { retirers, retired, markByHandle, suggestByHandle, tookText, islands, unplaced } = threadSources(doc);
  const full = { slice: (from: number, to: number) => materializeRange(doc, from, to) };

  // THE ROW BUILDER, lifted out of the loop so BOTH folds below (placed, then unplaced) read
  // rows through the same code. The body is unchanged from before this fold existed — only its
  // `dead` argument is new, because the two storage forms disagree about exactly THREE fields
  // (deleted / deletedBy / removedWithText) and nothing else. Everything else — anchor
  // resolution, replies, reactions, resolved — is read identically regardless of where the
  // island lives, which is the whole point of the anchor-carries-placement design (spec §1).
  const rowFor = (id: PositionId, dead: ThreadDeath): Thread => {
    // Membership survives a slot edit; the current island supplies props and slot state by id.
    const r = requireIsland(doc, id).island;
    const handle = serializePositionId(r.id);
    const props = r.props as CommentProps;
    // SCOPE FIRST (spec §3.3): a record-scoped row never asks `markByHandle` at all -- its anchor
    // is null because the question was never put, not because a lookup came back empty. A forged
    // `comment` mark valued with this handle is therefore inert here (G5).
    const scope: Thread["scope"] = props.scope === "record" ? "record" : "anchored";
    const mark = scope === "record" ? undefined : markByHandle.get(handle);
    let anchor: Thread["anchor"] = null;
    let anchorText = "";
    if (mark && !dead.deleted) {                          // a retracted thread's anchor mark was removed
      const from = resolveAnchor(doc, mark.start), to = resolveAnchor(doc, mark.end);
      anchor = { from, to };
      anchorText = full.slice(from, to);
    }
    const proposal = props.proposal === undefined ? undefined : proposalReading(doc, full, props.proposal, suggestByHandle.get(handle) ?? []);
    const { replies, replyBoundaries } = scopedReading(doc, `marginalia:replies:${handle}:${showDeleted}`,
      [`thread:${handle}`], () => readReplies(r.slots["body"], props, showDeleted));
    return {
      handle,
      scope,
      resolved: props.resolved === true,
      deleted: dead.deleted,
      deletedBy: dead.deletedBy,
      removedWithText: dead.removedWithText,
      replies,
      reactions: summarizeReactions(props, r.id),   // target = thread island id
      anchor,
      anchorText,
      replyBoundaries,
      ...(proposal === undefined ? {} : { proposal }),
    };
  };

  const out: Thread[] = [];
  for (const r of islands) {
    if (r.deleted && !showDeleted) continue;              // default reading hides deleted threads
    out.push(rowFor(r.id, {
      deleted: r.deleted === true,
      deletedBy: r.deleted ? r.livenessId?.agent : undefined,
      removedWithText: r.deleted === true && r.livenessId !== undefined && tookText.has(serializePositionId(r.livenessId)),
    }));
  }

  // THE SECOND FOLD — unplaced islands, read through the same `rowFor`. Everything the fold has
  // to decide differently is in the `ThreadDeath` argument, and every difference is a
  // SUBTRACTION (spec §3, the probe's central positive result):
  //   · `deletedBy` is always undefined — retirement is set membership (ADR 019's retired-set,
  //     the SAME `retirers`/`retired` this function already computed above for the anchor mark
  //     lookup), not an LWW winner a livenessId records. `retirers.get(k)` names the
  //     pidCompare-max retiring op's agent for display, when one exists — O(1) per row, the SAME
  //     map, never a second per-row doc.markOps walk (that was fix round 1's finding: a per-row
  //     `retirerOf(doc.markOps, k)` call is a new unbounded read on this fenced file, which the
  //     plan's Global Constraints forbid regardless of what the brief's own sketch showed).
  //   · `removedWithText` is always false, and not "false because we didn't check" — an unplaced
  //     island holds no position, so no splice's `deleteIds` can ever name it, so the state this
  //     field exists to describe is UNCONSTRUCTIBLE.
  const unplacedRows: Thread[] = [];
  for (const [k, id] of unplaced) {
    const dead = retired.has(k); // the SAME retiredSet-equivalent computed at the top of readThreads
    if (dead && !showDeleted) continue;
    unplacedRows.push(rowFor(id, {
      deleted: dead,
      deletedBy: dead ? retirers.get(k)?.id.agent : undefined,
      removedWithText: false, // no position ⇒ no splice can name it ⇒ unconstructible (spec §3)
    }));
  }
  // Placed rows above keep TODAY's byte-stable document order untouched. Unplaced rows have no
  // sequence position to order by, so they sort by the one thing every reading DOES resolve for
  // them — the anchor — with a total tiebreak (pidCompare of the thread's own handle) for two
  // threads sharing one span, and null-anchor rows (a RECORD-SCOPED thread, spec §4.2 -- every one
  // of them has a null anchor by construction, so they follow every anchored row, in
  // pidCompare(handle) order; this is the rule, not an incidental null arm) sorted last.
  unplacedRows.sort((x, y) =>
    x.anchor === null ? (y.anchor === null ? pidCompare(parsePositionId(x.handle), parsePositionId(y.handle)) : 1)
    : y.anchor === null ? -1
    : (x.anchor.from - y.anchor.from) || pidCompare(parsePositionId(x.handle), parsePositionId(y.handle)));
  out.push(...unplacedRows);
  return out;
};

/** The three fields of a `Thread` row that PLACEMENT decides. Nothing else. */
interface ThreadDeath {
  readonly deleted: boolean;
  readonly deletedBy: AgentId | undefined;
  readonly removedWithText: boolean;
}

// ---- helpers ---------------------------------------------------------------

// THE FOURTH LOOKUP SITE (alongside buildReplyRich/applyToSlot/buildRetractReply/buildEditReply):
// a BUILDER's read, not a reader's — `buildReplyRich` asks for the thread's body to compute
// `base = positionCount(slot)`, the offset its splice appends at. `requireIsland` is the model's
// one resolution seam (spec §2): it checks the doc-level `unplaced` collection first (O(1)), then
// falls back to the placed store walk, and REFUSES (throws `IslandAbsentError`) rather than
// silently substituting an empty doc for a thread that simply isn't there — a caller asking for
// the body of a thread that was never minted is a bug, not "no reply yet".
const bodyDocOf = (doc: Doc, threadId: PositionId): Doc => {
  const hit = requireIsland(doc, threadId);
  return hit.island.slots["body"] ?? emptyDoc();
};

// Coalesce inline mark spans over the slot's [start, end) LIVE-offset range by folding
// `attributesAt` per offset (per-offset, not per-run — mirrors how attributesAt itself resolves
// mark ops against anchors). Runs of identical attribute sets merge into one span; `from`/`to`
// come back BLOCK-LOCAL (shifted by `start`).
//
// ORACLE — sole caller is the differential gate; deleting it unproves the equivalence claim;
// same pattern as arrayStore/sumtree. It is the one thing in the repo that still calls
// `attributesAt` per offset, on purpose, so block-marks-equivalence.test.ts has something
// independent to compare `blockMarks` against.
//
// FROZEN. Any future change to this function needs its own justification note in the commit —
// an oracle "fixed" in the same change as the fast path it's meant to check proves nothing but
// that the two agree with each other, not that either is correct.
const blockMarksPerOffset = (body: Doc, start: number, end: number): ReplyMarkSpan[] => {
  const spans: ReplyMarkSpan[] = [];
  const open = new Map<string, { from: number; value?: string | undefined }>(); // exactOptionalPropertyTypes: allow explicit `undefined` writes below
  for (let o = start; o < end; o++) {
    const attrs = attributesAt(body, o); // { [type]: value|true }
    for (const [type, s] of [...open]) {                 // close spans no longer present
      if (!(type in attrs)) { spans.push({ type, from: s.from - start, to: o - start, value: s.value }); open.delete(type); }
    }
    for (const type of Object.keys(attrs)) {              // open new spans
      if (!open.has(type)) {
        const v = attrs[type];
        open.set(type, { from: o, value: typeof v === "string" ? v : undefined });
      }
    }
  }
  for (const [type, s] of open) spans.push({ type, from: s.from - start, to: end - start, value: s.value });
  return spans.sort((a, b) => a.from - b.from || (a.type < b.type ? -1 : 1));
};

// One live mark op with its anchors already resolved. Resolving is the expensive half of
// `attributesAt` -- `resolveAnchor` walks the id-hamt -- and a mark's resolved range cannot move
// while we sweep a single block, so it is hoisted out of the offset loop. Measured cause: with the
// resolution inside the loop, `resolveAnchor` was 76.5% of a 711ms undo on the roadmap record.
interface ResolvedMark {
  readonly type: string;
  readonly id: PositionId;
  readonly action: MarkOp["action"];
  readonly value: string | undefined;
  readonly from: number;
  readonly to: number;
}

const resolveLiveMarks = (body: Doc): ResolvedMark[] => {
  const retired = retiredSet(body.markOps);
  const out: ResolvedMark[] = [];
  for (const op of body.markOps) {
    if (!isLiveClaim(op, retired)) continue; // ADR 019: retired by name, or a retirement itself
    const from = resolveAnchor(body, op.start);
    const to = resolveAnchor(body, op.end);
    if (to <= from) continue; // empty range covers no offset; skipping it changes no answer
    out.push({ type: op.type, id: op.id, action: op.action, value: typeof op.value === "string" ? op.value : undefined, from, to });
  }
  return out;
};

// The same span-coalescing sweep as before, reading pre-resolved ranges instead of calling
// `attributesAt` per offset. The winner rule is unchanged and deliberately spelled out rather than
// delegated: highest `pidCompare` per type wins, and only an `add` publishes an attribute.
const blockMarks = (body: Doc, start: number, end: number): ReplyMarkSpan[] => {
  const marks = resolveLiveMarks(body);
  const spans: ReplyMarkSpan[] = [];
  const open = new Map<string, { from: number; value?: string | undefined }>();
  const winner = new Map<string, ResolvedMark>();

  for (let o = start; o < end; o++) {
    winner.clear();
    for (const m of marks) {
      if (o < m.from || o >= m.to) continue;
      const cur = winner.get(m.type);
      if (cur === undefined || pidCompare(m.id, cur.id) > 0) winner.set(m.type, m);
    }
    for (const [type, s] of [...open]) {                       // close spans no longer present
      const w = winner.get(type);
      if (w === undefined || w.action !== "add") {
        spans.push({ type, from: s.from - start, to: o - start, value: s.value });
        open.delete(type);
      }
    }
    for (const [type, w] of winner) {                          // open new spans
      if (w.action !== "add") continue;
      if (!open.has(type)) open.set(type, { from: o, value: w.value });
    }
  }
  for (const [type, s] of open) spans.push({ type, from: s.from - start, to: end - start, value: s.value });
  return spans.sort((a, b) => a.from - b.from || (a.type < b.type ? -1 : 1));
};

// Test-only seam: the equivalence gate needs both implementations side by side. Exported under a
// `__debug` name so it reads as a test affordance at every call site, never as public API.
export const __debugBlockMarks = { perRun: blockMarks, perOffset: blockMarksPerOffset };

// Groups a run of blocks — one "reply" (boundary) marker followed by zero or more "paragraph"
// (continuation) markers — into a single Reply. `Reply.handle` is the "reply" marker's id (the
// react/retract target); continuation blocks join with a "\n" and contribute no separate handle.
// Alongside the joined `text`, tracks each block's own text + its LIVE-offset [start, end) range
// in the slot (start = just after the block's marker) so `flush()` can fold `blockMarks` per block.
const readReplies = (
  body: Doc | undefined, props: CommentProps, showDeleted: boolean,
): { replies: Reply[]; replyBoundaries: Thread["replyBoundaries"] } => {
  if (!body) return { replies: [], replyBoundaries: new Map() };
  const replies: Reply[] = [];
  // The raw reference value for each entry of `replies`, index-aligned, 1:1 with each `flush()`
  // push -- `null` for a referenceless row. `referenceOf` (below) does not depend on `boundaries`
  // at all (it resolves the winning live mark claim by pidCompare, nothing else), so recording it
  // here is safe at walk time; CLASSIFYING it (`classify`, which reads `boundaries`) is deferred
  // to a pass AFTER the loop -- see the finding this fixes, at the bottom of this function.
  const refs: (string | null)[] = [];
  let current: {
    author: AgentId; markerId: PositionId; text: string; deleted: boolean; deletedBy?: AgentId | undefined; // exactOptionalPropertyTypes: allow explicit `undefined` writes below
    // `markerOffset` is `null` for a TOMBSTONED marker — see `blockClaims`.
    blocks: { text: string; start: number; end: number; objects: { offset: number; seat: string }[]; markerOffset: number | null; file?: Pick<ReplyBlock, "asset" | "name" | "bytes">; image?: Pick<ReplyBlock, "asset" | "alt" | "caption" | "width"> }[];
  } | null = null;
  let offset = 0; // live-offset cursor into the body slot (Task 1 convention: skip tombstones)

  // EVERY BOUNDARY THIS SLOT HAS EVER HELD, with liveness — `Reply.inReplyTo`'s classifier's
  // ground truth (spec §4). Built INSIDE the loop below (its own `boundaryAuthor` tracker,
  // independent of `current`/`offset`), not as a separate pre-pass over `body.store.runs()`:
  // this file's `store.runs()` count is fenced (scripts/whole-record-fence.test.ts) and a second
  // walk here would be a new call site for a read the existing walk already performs. Recorded
  // BEFORE the loop's `showDeleted` early-continue so a retracted target is never invisible to
  // classification even when `showDeleted` is hiding its own row (mirrors `isReplyBoundaryEver`,
  // which also does not filter on showDeleted).
  const boundaries = new Map<string, { deleted: boolean; deletedBy?: AgentId | undefined }>();
  let boundaryAuthor: AgentId | null = null;

  // PER-MARKER WINNING IN-REPLY-TO CLAIM, BY NAME (spec §3.1). The winner among the live claims
  // that NAME this marker is the pidCompare-max one (LWW by agent name, never arrival order).
  //
  // THE MARKER'S ID, NEVER ITS OFFSET. This used to take a live offset and was gated on
  // `markerOffset !== null` at the flush() call site — the ADR 024 shape `blockClaims` (below)
  // still correctly uses — which meant a RETRACTED turn's own reference read back as absent. That
  // absence is not cosmetic: `foldBranches` reads `inReplyTo`, so a chain running through a
  // retracted turn stopped AT the tombstone and the whole downstream branch re-rooted onto it,
  // deriving a branch of one. Spec §4 blesses answering a retracted turn ("a legitimate state"),
  // `isReplyBoundaryEver` accepts a tombstoned target by design, and `answer` defaults `replyTo`
  // to the summoning turn — so plain CLI traffic reaches this, and the butler's envelope fold
  // (which keeps a retracted turn's parent link and walks THROUGH it) disagreed with the reading
  // about who a wake belongs to. The differential that says so:
  // tools/butler/test/branch-routing.test.ts, "a reply targeting a RETRACTED turn".
  //
  // A REFERENCE IS NOT A BLOCK CLAIM, which is why this diverges from `blockClaims` rather than
  // matching it: a dead block's *rendering* is genuinely unknowable and absence is the honest
  // answer, whereas a dead turn's *reference* is a fact the record still holds — the claim is
  // right there, live, naming the marker — and the fold acts on its absence.
  const referenceOf = (markerId: PositionId): string | null => {
    let win: MarkOp | null = null;
    for (const op of liveMarkClaimsAnchoredAt(body, markerId, [IN_REPLY_TO_MARK])) {
      if (win === null || pidCompare(op.id, win.id) > 0) win = op;
    }
    return win !== null && typeof win.value === "string" ? win.value : null;
  };
  const classify = (value: string): InReplyTo => {
    const hit = boundaries.get(value);
    return hit === undefined ? { value, state: "missing" } : { value, state: hit.deleted ? "retracted" : "resolved" };
  };

  // WHAT A BLOCK'S MARKER CLAIMS ABOUT IT — the BLOCK_MARK_TYPES, read back at the marker's
  // own live offset.
  //
  // A TOMBSTONED MARKER HAS NO LIVE OFFSET, and that is not a technicality. `offset` never
  // advances past a dead run, so whatever number was current when the dead marker was seen is the
  // live offset of the first LIVE position after the tombstoned region — the NEXT reply's marker.
  // Reading marks there returns THAT block's claims, so a retracted plain-prose reply rendered as
  // a fenced `python` block it never was, borrowed wholesale from the reply below it. Reachable
  // today from `zettel read --comments --show-deleted` and the Newsprint page (the seam demo and
  // the homepage panel, which could also reach it, both retired).
  //
  // So the absence is represented as absence: `null`, never a number that would be a lie, which
  // makes the wrong read unconstructible rather than merely discouraged. A dead block is a
  // `paragraph` with no attributes — `paragraph` because it is the ground state (`InlinePara.kind`
  // absent means paragraph), not because it is a safe-looking default.
  const blockClaims = (
    markerOffset: number | null,
  ): { kind: ReplyBlockKind; lang?: string; checked?: boolean; recommended?: boolean; ordinal?: number } => {
    if (markerOffset === null) return { kind: "paragraph" };
    const attrs = attributesAt(body, markerOffset);
    return {
      // ?? "paragraph", NEVER ?? markerType -- the first block's raw type is "reply", a boundary
      // signal, and falling back to it would leak the delimiter into the reading API.
      // The mark TYPES come from the shared list (the model owns `blockType`'s reader,
      // `blockTypeAt`); the field names are ReplyBlock's own and deliberately stay literal — a
      // mark type and an API field are two namespaces that happen to spell two of these the same.
      kind: (blockTypeAt(body, markerOffset) ?? "paragraph") as ReplyBlockKind,
      ...(typeof attrs[LANG_MARK] === "string" ? { lang: attrs[LANG_MARK] } : {}),
      ...(typeof attrs[CHECKED_MARK] === "boolean" ? { checked: attrs[CHECKED_MARK] } : {}),
      ...(typeof attrs[RECOMMENDED_MARK] === "boolean" ? { recommended: attrs[RECOMMENDED_MARK] } : {}),
      ...(typeof attrs[ORDINAL_MARK] === "number" ? { ordinal: attrs[ORDINAL_MARK] } : {}),
    };
  };
  const flush = () => {
    if (!current) return;
    // The reply's OWN marker ID — never its offset. `current.markerId` exists whether or not the
    // marker is tombstoned, which is exactly the point: a retracted turn's reference is read back
    // like any other turn's (spec §3.1). `blockClaims` above still takes the OFFSET, and still
    // gets `null` for a dead block, because those are two different questions — see `referenceOf`.
    const ref = referenceOf(current.markerId);
    // CLASSIFICATION IS DEFERRED (see `refs` above and the post-loop pass below): pushing the raw
    // `ref` here, not `classify(ref)`. `boundaries` is built progressively as this SAME walk
    // proceeds, so at THIS reply's own flush -- which fires when the NEXT reply boundary starts,
    // not at the end -- it holds only the boundaries seen so far. A reference to a boundary that
    // exists later in this thread (a forged one; every builder-made reference already points
    // backward by construction, see `isReplyBoundaryEver`) would misclassify as "missing" here,
    // contradicting the spec ("names no boundary this slot ever held") for a boundary the slot
    // plainly does hold, just not-yet-walked. Recorded verbatim; classified after the full walk.
    refs.push(ref);
    replies.push({
      author: current.author,
      handle: serializePositionId(current.markerId),
      text: current.text,
      blocks: current.blocks.map((b) => ({
        text: b.text,
        marks: blockMarks(body, b.start, b.end),
        ...(b.objects.length > 0 ? { objects: b.objects } : {}),
        ...blockClaims(b.markerOffset),
        ...b.image,
        ...b.file,
      })),
      reactions: summarizeReactions(props, current.markerId),
      deleted: current.deleted,
      deletedBy: current.deletedBy,
      // NO inReplyTo HERE -- attached in the post-loop pass below, once `boundaries` is complete.
    });
  };
  for (const r of body.store.runs()) {
    // BOUNDARY MAP, recorded BEFORE the showDeleted early-continue below (see the comment on
    // `boundaries` above): a tombstoned target must still classify as `retracted`, not vanish
    // into `missing`, when `showDeleted` is false.
    if (r.kind === "marker" && opensNewReply(r, boundaryAuthor)) {
      boundaryAuthor = r.id.agent;
      boundaries.set(serializePositionId(r.id), {
        deleted: r.deleted === true,
        deletedBy: r.deleted ? r.livenessId?.agent : undefined,
      });
    }
    if (r.deleted && !showDeleted) continue;             // default: hide tombstoned reply runs
    const live = !r.deleted;                             // Task 1 convention: live-offset space skips tombstones
    if (r.kind === "marker") {
      const start = live ? offset + 1 : offset;           // the block's text starts just after a LIVE marker
      // The marker's OWN offset, captured before `offset` advances past it. `blockTypeAt` reads
      // the `blockType` mark at exactly this offset. Deliberately NOT `start - 1`: `start` is
      // `live ? offset + 1 : offset`, so that derivation is off by one for a live marker's
      // arithmetic once the dead case is taken out of it.
      //
      // A DEAD MARKER GETS `null`, NOT A NUMBER. `offset` does not advance past a tombstone, so
      // the number in hand here belongs to the next LIVE position — the following reply's marker —
      // and reading marks at it returns that reply's claims. This used to be `const markerOffset =
      // offset` for both cases, under a comment calling the dead case "harmless rather than
      // wrong"; it was wrong, and a retracted prose reply rendered as its neighbour's code fence.
      // `blockClaims` cannot make that mistake now because there is no offset for it to make it at.
      const markerOffset = live ? offset : null;
      // `opensNewReply` (above `replyBlockRange`) is the ONE boundary rule, shared with the
      // retract lookup: REPLY_FIRST, or nothing open yet, or a change of minting agent — never
      // the marker's raw type alone, which is what used to fold a second author's paragraph into
      // the first author's reply (see the comment on `opensNewReply` for the live specimen this
      // recovers, and why a same-agent run is the only thing a continuation can legally be).
      if (opensNewReply(r, current?.author ?? null)) {
        flush();
        current = { author: r.id.agent, markerId: r.id, text: "", deleted: r.deleted === true, deletedBy: r.deleted ? r.livenessId?.agent : undefined, blocks: [] };
        current.blocks.push({ text: "", start, end: start, objects: [], markerOffset });
      } else if (current) {                               // a continuation paragraph of the current reply
        // `opensNewReply` returning false already implies `current` is non-null (its second arm
        // is `openAuthor === null`, which is always true otherwise) -- this check is for the
        // type-checker, which cannot see through the function call, not a new failure mode.
        current.text += "\n";
        current.blocks.push({ text: "", start, end: start, objects: [], markerOffset });
      }
      if (live) offset += 1;
      continue;
    }
    if (r.kind === "text") {
      if (current) {
        current.text += r.text;
        const block = current.blocks[current.blocks.length - 1];
        if (block && live) { block.text += r.text; block.end += r.text.length; }
      }
      if (live) offset += r.text.length;
      continue;
    }
    if (r.kind === "island") {
      const block = current?.blocks[current.blocks.length - 1];
      if (block && live) {
        if (r.islandType === "file" && isFileProps(r.props)) {
          block.file = { asset: r.props.asset, name: r.props.name, bytes: r.props.bytes };
          current!.text += r.props.name;
        }
        if (r.islandType === "figure") {
          const captionReplies = readReplies(r.slots["caption"], {}, false).replies;
          const caption = captionReplies.flatMap(reply => reply.blocks);
          current!.text += captionReplies.map(reply => reply.text).join("\n");
          block.image = {
            ...(isImageWidth(r.props["width"]) ? { width: r.props["width"] } : {}),
            ...(typeof r.props["asset"] === "string" ? { asset: r.props["asset"] } : {}),
            alt: typeof r.props["alt"] === "string" ? r.props["alt"] : "",
            ...(caption.some(b => b.text !== "" || b.objects?.length || b.kind !== "paragraph") ? { caption } : {}),
          };
        }
        block.end += 1;
      }
      if (live) offset += 1;
      continue;
    }
    // An inline object occupies ONE content position. `block.end` advances so mark offsets stay
    // aligned with record positions; the character-only `block.text` deliberately does not.
    if (r.kind === "inline-object") {
      const seat = typeof r.props["seat"] === "string" ? (r.props["seat"] as string) : "";
      if (current) {
        if (r.objectType === MENTION_OBJECT && seat !== "") current.text += `@${seat}`;
        const block = current.blocks[current.blocks.length - 1];
        if (block && live) {
          if (r.objectType === MENTION_OBJECT && seat !== "") block.objects.push({ offset: block.end - block.start, seat });
          block.end += 1;
        }
      }
      if (live) offset += 1;
      continue;
    }
  }
  flush();
  // THE DEFERRED HALF: `boundaries` is complete now (every marker in this slot has been walked),
  // so a reference to ANY boundary this slot ever held -- forward or backward, live or
  // tombstoned -- classifies correctly. Spread-when-present is preserved (`refs[i] === null`
  // rows come back unchanged, no `inReplyTo` key), and `inReplyTo` still lands LAST in property
  // order (spread onto the already-built row), matching the shape byte-identity readers
  // (pre-ship-reading.test.ts) already expect.
  const classified = replies.map((r, i) => {
    const ref = refs[i] ?? null;
    return ref === null ? r : { ...r, inReplyTo: classify(ref) };
  });
  return { replies: classified, replyBoundaries: boundaries };
};
