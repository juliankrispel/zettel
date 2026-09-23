import {
  attributesAt, authorOf, pidEquals, serializePositionId, scopedReading,
  type Doc, type MarkOp, type PositionId, type ReadingScope,
} from "@zettel/model";
import {
  diffPieces, project, readBlockProjection, serializeChangeSet,
  type ChangeRegion,
  type BlockNode, type ChangeSet, type ChildNode,
} from "@zettel/projection";
import {
  isBodyBlock,
  foldBranches,
  questionCardOf,
  type Reply,
  type Thread,
} from "@zettel/marginalia";
import { renderReplyBlocks } from "./reply-blocks.ts";
import type { ReactionSummary } from "@zettel/island-comment";

// The CLI's ONE reading kernel. Full reads, find, scoped reads and named writes all consume
// these logical rows. Presentation offsets stay private to this module and are never serialized.

const PREFIX: Record<string, (text: string) => string> = {
  heading: (text) => `# ${text}`,
  "heading-2": (text) => `## ${text}`,
  "heading-3": (text) => `### ${text}`,
  paragraph: (text) => text,
  "list-item": (text) => `  - ${text}`,
  blockquote: (text) => `> ${text}`,
  code: (text) => text.split("\n").map((line) => `    ${line}`).join("\n"),
};

// ONE definition of how an inline node reads. `inlineText` and `inlineSegments` must agree
// character-for-character: the segments are what translates a quoted `--old` back into record
// offsets, so a placeholder whose displayed width drifted from the width the segments claim
// would move every edit after it by exactly that drift, silently.
const displayOf = (node: BlockNode["inline"][number]): string =>
  node.kind === "text" ? node.text : node.kind === "island" ? "🗨" : "￼";

/**
 * A node shown ONLY because a diff reading was asked for: text some named write removed.
 *
 * It occupies no live position, so it is part of `rendered` and of nothing else. `text` and
 * `inlineSegments` -- the sequence a `revise --old` quotes against and the record offsets it
 * writes at -- must be identical to the live reading's, or every named write against a diffed
 * reading lands at the wrong offset, silently, under a clean receipt.
 */
const isTombstone = (node: BlockNode["inline"][number]): boolean =>
  node.kind === "text" && node.attrs["deleted"] === true;

const liveInline = (block: BlockNode): BlockNode["inline"] => block.inline.filter((n) => !isTombstone(n));

const inlineText = (block: BlockNode): string => liveInline(block).map(displayOf).join("");

// CRITICMARKUP FOR A PENDING PROPOSAL (spec §4): `rendered` shows the proposal in place; `text`
// stays the sequence, because it is what `--old` quotes against.
const criticOf = (node: BlockNode["inline"][number]): string => {
  if (node.kind !== "text") return displayOf(node);
  if (typeof node.attrs["suggest-insert"] === "string") return `{++${node.text}++}`;
  if (typeof node.attrs["suggest-delete"] === "string") return `{--${node.text}--}`;
  return node.text;
};
const criticText = (block: BlockNode): string => block.inline.map(criticOf).join("");

// WDIFF FOR WHAT HAPPENED. `criticOf` above renders a PENDING proposal; this renders a LANDED
// change, and the two never share a delimiter:
//
//   CriticMarkup is proposed   {--…--} / {++…++}   a suggestion awaiting a decision
//   wdiff is happened          [-…-]   / {+…+}     an edit that has already landed
//
// A node carrying neither falls through to `criticOf`, which is what lets one reading show a
// pending suggestion and a landed change at once, each in its own syntax.
//
// GROUPED INTO WORDS by `diffPieces`, not rendered node by node. `revise` diffs at the character,
// so a faithful per-node rendering of "brown fox" -> "badger" reads `b{+adge+}r[-own fox-]`: true,
// and unreadable. Measured on a real record, 2026-09-23.
const wdiffText = (block: BlockNode): string => diffPieces(block, criticOf)
  .map((piece) => piece.kind === "same"
    ? piece.text
    : `${piece.old === "" ? "" : `[-${piece.old}-]`}${piece.now === "" ? "" : `{+${piece.now}+}`}`)
  .join("");
const proposalsOf = (block: BlockNode): string[] => {
  const out: string[] = [];
  for (const n of block.inline) {
    if (n.kind !== "text") continue;
    for (const k of ["suggest-insert", "suggest-delete"] as const) {
      const v = n.attrs[k];
      if (typeof v === "string" && !out.includes(v)) out.push(v);
    }
  }
  return out;
};

/**
 * One inline node's extent, in the displayed reading and in the record at once.
 *
 * These are not the same width. An island shows as a two-code-unit emoji and occupies ONE
 * record position; a text node occupies its own length in both. Named writes match against
 * the display and must write against the record, so the two coordinate systems have to be
 * carried together rather than assumed equal.
 */
export interface InlineSegment {
  /** True for an island or any other inline object — a placeholder with no writable interior. */
  readonly object: boolean;
  /** Indices into the block's `text`. */
  readonly displayFrom: number;
  readonly displayTo: number;
  /** Record offsets RELATIVE to the block's `from`. */
  readonly recordFrom: number;
  readonly recordTo: number;
}

const inlineSegmentsOf = (block: BlockNode): readonly InlineSegment[] => {
  const out: InlineSegment[] = [];
  let display = 0;
  let record = 0;
  // LIVE nodes only: a tombstone shown by a diff reading occupies neither coordinate system, and
  // letting one contribute a width here would move every subsequent named write by that width.
  for (const node of liveInline(block)) {
    const shown = displayOf(node).length;
    const held = node.kind === "text" ? node.text.length : 1;
    out.push({
      object: node.kind !== "text",
      displayFrom: display, displayTo: display + shown,
      recordFrom: record, recordTo: record + held,
    });
    display += shown;
    record += held;
  }
  return out;
};

export interface RecordRange { readonly from: number; readonly to: number; }

/**
 * Translates a half-open range of `block.text` indices into record offsets relative to the
 * block's `from`.
 *
 * Returns null when the range TOUCHES an inline object. That is the whole refusal: a
 * placeholder has no interior to address, and a replacement spanning one would delete the
 * object — and, for a comment island, the conversation hanging off it. Prose either side of
 * a placeholder is ordinary writable text and translates cleanly.
 */
export const recordRangeIn = (
  block: BlockReading,
  displayFrom: number,
  displayTo: number,
): RecordRange | null => {
  const segments = block.inlineSegments;
  for (const segment of segments) {
    if (segment.object && segment.displayFrom < displayTo && displayFrom < segment.displayTo) return null;
  }
  const boundary = (index: number): number => {
    for (const segment of segments) {
      if (index < segment.displayTo) return segment.recordFrom + (segment.object ? 0 : index - segment.displayFrom);
    }
    const last = segments[segments.length - 1];
    return last === undefined ? 0 : last.recordTo;
  };
  return { from: boundary(displayFrom), to: boundary(displayTo) };
};

/** True when an absolute record range overlaps any inline object inside this block. */
export const objectInRecordRange = (block: BlockReading, from: number, to: number): boolean =>
  block.inlineSegments.some(
    (segment) => segment.object && block.from + segment.recordFrom < to && from < block.from + segment.recordTo,
  );

interface BlockSpan {
  readonly id: PositionId;
  readonly markerOffset: number;
  readonly markerType: string;
  readonly parent: PositionId | undefined;
  readonly from: number;
  readonly to: number;
}

export interface BlockReading {
  readonly handle: string;
  /** The marker's identity. `handle` is its serialization — carry this and nothing re-parses it. */
  readonly markerId: PositionId;
  readonly blockType: string;
  /** Plain inline materialization, without heading/list reading prefixes. */
  readonly text: string;
  /** Task state for a list-item that carries a `checked` mark. Absent on a plain bullet. */
  readonly checked?: boolean;
  /** Thread handles of proposals painting this block; absent when none. */
  readonly proposals?: readonly string[];
  /**
   * What the writes a DIFF READING was asked about did to this block, grouped into words.
   * Absent unless a change set was named, and absent on a block those writes never touched.
   */
  readonly changes?: readonly ChangeRegion[];
  /** The existing human reading of this logical block. May contain newlines. */
  readonly rendered: string;
  readonly author: string;
  /** True when every displayed code unit maps directly to a record text position. */
  readonly textOnly: boolean;
  /** Per-inline-node extents in both coordinate systems. See `recordRangeIn`. */
  readonly inlineSegments: readonly InlineSegment[];
  /** Internal live coordinates used by named write verbs. Never serialize these fields. */
  readonly markerOffset: number;
  readonly from: number;
  readonly to: number;
  readonly parent: PositionId | undefined;
}

const blockSpans = (doc: Doc): readonly BlockSpan[] => {
  const runs = [...doc.store.runs()].filter((run) => !run.deleted);
  const out: BlockSpan[] = [];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    if (run.kind === "marker") {
      const markerOffset = offset;
      const from = markerOffset + 1;
      let to = from;
      for (let j = i + 1; j < runs.length; j++) {
        const next = runs[j]!;
        if (next.kind === "marker") break;
        to += next.kind === "text" ? next.text.length : 1;
      }
      const parentClaim = attributesAt(doc, markerOffset)["parent"];
      const parent = parentClaim === "root"
        ? undefined
        : (parentClaim as PositionId | undefined) ?? run.parent;
      out.push({ id: run.id, markerOffset, markerType: run.markerType, parent, from, to });
    }
    offset += run.kind === "text" ? run.text.length : 1;
  }
  return out;
};

// ── THE MEMO (board row 44) ────────────────────────────────────────────────────────────────────
//
// Reading ONE block cost a full-document reading, and nothing remembered it. Measured on
// `docs/newsprint-lifetime.zettel`: `read --handles` 1.67s and `read --block <one>` 1.66s — the
// same price for one row as for all of them, because `blockReading` was a `find` over
// `bodyReadings`. Verbs that touch several blocks paid it several times: `remove` of 77 blocks
// took 508s before it was hand-rewritten to take one reading, which fixed that verb and left the
// defect.
//
// Keyed on the `(store, markOps)` PAIR by identity, exactly as `packages/model/src/reading.ts`
// keys its own memo, and safe for the same reason: every op returns a new `{store, markOps}`
// object (`ops.ts` — `replaceRun`, `applySplice`), so a doc that has changed is never the doc
// that was cached. `markOps` must be checked as well as the store: `mark --set` changes attributes
// with no splice at all, and `attributesAt` is what decides a block's effective parent.
//
// A WeakMap rather than a cache with a size: entries die with the docs that own them, so probe
// docs cost nothing and there is no capacity number to tune.
const readingsMemo = new WeakMap<object, {
  readonly markOps: readonly MarkOp[];
  readonly rows: readonly BlockReading[];
}>();

// An unresolved mark ref can become bound when a later text insertion supplies its id. Such
// a record has no stable block/claim relationship yet. Keep the conservative sequence dependency
// until the next mark version; tombstones mean a known reference never becomes unknown again.
// ponytail: malformed/non-causal anchor histories use record invalidation; add position scopes if these become a measured editing workload.
const bodyScopes = (doc: Doc): readonly ReadingScope[] => scopedReading(doc, "cli:body-scopes", ["marks"], () =>
  doc.markOps.some(op => [op.start.ref, op.end.ref].some(ref => typeof ref === "object" && doc.store.offsetOf(ref) === null))
    ? ["structure", "marks", "sequence"] : ["structure", "marks"]);

interface BodyLayout { readonly id: PositionId; readonly parent: PositionId | undefined; readonly parentType: string | undefined; readonly ordinal: number }

const bodyLayout = (doc: Doc): readonly BodyLayout[] => scopedReading(doc, "cli:body-layout", bodyScopes(doc), () => {
  const layout: BodyLayout[] = [];
  visitBody(doc, (block, span, parentType, ordinal) => {
    layout.push({ id: block.id, parent: span.parent, parentType, ordinal });
  });
  return layout;
});

const scopedBodyRow = (doc: Doc, layout: BodyLayout, changes?: ChangeSet): BlockReading | null => {
  const key = serializePositionId(layout.id);
  // The change set joins the SCOPE KEY, never just the value: two readings of one block that
  // answer different questions must not share a cache entry.
  const asked = changes === undefined ? "" : `:${serializeChangeSet(changes)}`;
  const row = scopedReading(doc, `cli:body-row:${key}${asked}`, [`block:${key}`, ...bodyScopes(doc)], () => {
    const projected = readBlockProjection(doc, layout.id, changes === undefined ? undefined : { changes });
    if (!projected) return null;
    return rowOfBlock(projected.block, { id: layout.id, markerOffset: 0, markerType: projected.block.blockType,
      from: 1, to: projected.width, parent: layout.parent }, layout.parentType, layout.ordinal);
  });
  if (!row) return null;
  const offset = doc.store.offsetOf(layout.id)!;
  return { ...row, markerOffset: offset, from: offset + row.from, to: offset + row.to };
};

export const bodyReadings = (doc: Doc, changes?: ChangeSet): readonly BlockReading[] => {
  // The memo holds the LIVE reading only. It is the one read repeatedly -- every keystroke path
  // goes through it -- while a diff reading is asked for once per command, and keying the memo by
  // a question that varies per call would evict the reading that must stay hot.
  if (changes !== undefined) {
    return bodyLayout(doc).flatMap(layout => { const row = scopedBodyRow(doc, layout, changes); return row ? [row] : []; });
  }
  const cached = readingsMemo.get(doc.store);
  if (cached !== undefined && cached.markOps === doc.markOps) return cached.rows;
  const rows = bodyLayout(doc).flatMap(layout => { const row = scopedBodyRow(doc, layout); return row ? [row] : []; });
  readingsMemo.set(doc.store, { markOps: doc.markOps, rows });
  return rows;
};

// Every block sharing `row`'s own effective PARENT -- siblings under the same nested list,
// INCLUDING `row` itself. `bodyReadings` is memoized (above), so this costs one filter pass
// over an already-computed reading, not a re-derivation.
//
// Used to resolve a cross-sibling mark contest -- `chosen` on a question's own options (fix
// round 1, Finding 1's amendment, docs/superpowers/specs/2026-08-15-question-cards-design.md,
// "Singular is a property of the READING"). This needs no `kind=question` check of its own to
// be correct in practice: `chosen` never appears on anything but a question's option, so
// "every block sharing this one's parent" already IS "every sibling option" whenever it
// matters, and for anything else the caller is asking about a mark type siblings never carry.
export const siblingsOf = (doc: Doc, row: BlockReading): readonly BlockReading[] => {
  if (row.parent === undefined) return [row];
  const parent = row.parent;
  return bodyReadings(doc).filter((r) => r.parent !== undefined && pidEquals(r.parent, parent));
};

const rowOfBlock = (block: BlockNode, span: BlockSpan, parentType: string | undefined, ordinal: number): BlockReading => {
  const value = inlineText(block);
  const segments = inlineSegmentsOf(block);
  // A task item is a list-item CARRYING A `checked` MARK -- there is no distinct block
  // type to match on, which is why a reading that switched on blockType alone saw a
  // ticked box as a bullet. Read it exactly as view-dom does (render.ts: `blockType ===
  // "list-item" ? b.checked : undefined`), so the two surfaces cannot drift apart.
  //
  // The box joins the READING PREFIX, never `text`: `text` is what named writes match
  // against, and a `revise --old` that had to include "[x] " would make task state part
  // of the prose it is supposed to annotate.
  const checked = block.blockType === "list-item" ? block.checked : undefined;
  const box = checked === undefined ? "" : checked ? "[x] " : "[ ] ";
  const shown = wdiffText(block); // == criticText(block) when no diff attrs are present
  const rendered = block.blockType === "list-item" && parentType === "ordered-list"
    ? `  ${ordinal}. ${box}${shown}`
    : (PREFIX[block.blockType] ?? ((text: string) => text))(`${box}${shown}`);
  const proposals = proposalsOf(block);
  // Present only when this block actually holds a change: an empty array on every untouched block
  // would make "nothing happened here" and "you did not ask about this" the same JSON.
  const regions = diffPieces(block, criticOf)
    .filter((piece): piece is Extract<typeof piece, { kind: "changed" }> => piece.kind === "changed")
    .map(({ old, now, from, to, seats }) => ({ old, now, from, to, seats }));
  return {
    handle: serializePositionId(block.id),
    markerId: block.id,
    blockType: block.blockType,
    text: value,
    ...(checked === undefined ? {} : { checked }),
    ...(proposals.length === 0 ? {} : { proposals }),
    ...(regions.length === 0 ? {} : { changes: regions }),
    rendered,
    // THE ADDRESS IS THE BYLINE (attribution.ts's own first rule): a PositionId's agent
    // is its author, "a field read that cannot drift". A block's address is its marker,
    // and `span` is keyed by that marker's own id -- so this was already the answer the
    // old line fell back to, after spending a whole-document `authorship` scan per block
    // to arrive at it. Reading one byline is not a question about the document.
    author: authorOf(block.id),
    // DERIVED, not recomputed. `textOnly` and the segments answer the same question --
    // does this block hold a placeholder -- and two independent answers to one question
    // is how a guard and the arithmetic it guards start disagreeing.
    textOnly: !segments.some((segment) => segment.object),
    inlineSegments: segments,
    markerOffset: span.markerOffset,
    from: span.from,
    to: span.to,
    parent: span.parent,
  };
};

const visitBody = (doc: Doc, visit: (block: BlockNode, span: BlockSpan, parentType: string | undefined, ordinal: number) => void): void => {
  const spans = new Map(blockSpans(doc).map((span) => [serializePositionId(span.id), span]));

  const walk = (blocks: readonly ChildNode[], parentType?: string): void => {
    let ordinal = 0;
    for (const block of blocks) {
      // A shadow is a reading-only container synthesized around structurally stranded
      // blocks. It has no record identity (and therefore no handle), but its type still
      // determines how its real children read — notably ordered-list numbering.
      if (block.kind === "shadow") {
        walk(block.children, block.blockType);
        continue;
      }
      if (block.blockType === "list-item") ordinal += 1;
      if (isBodyBlock(block.blockType)) {
        const handle = serializePositionId(block.id);
        const span = spans.get(handle);
        // Projection repairs an entirely markerless snapshot with an ephemeral `$implicit`
        // paragraph so the editor can mount it. That repair is not a record position and has no
        // handle a CLI verb could accept, so named readings omit it. The first real birth txn
        // supplies the addressable empty paragraph in every initialized record.
        if (span !== undefined) {
          visit(block, span, parentType, ordinal);
        }
      }
      walk(block.children, block.blockType);
    }
  };

  walk(project(doc).children);
};

// The cold oracle bypasses scope memoization while keeping exactly the same row derivation.
export const computeBodyReadings = (doc: Doc): readonly BlockReading[] => {
  const out: BlockReading[] = [];
  visitBody(doc, (block, span, parentType, ordinal) => out.push(rowOfBlock(block, span, parentType, ordinal)));
  return out;
};

export const unlabeledHandle = (handle: string): string =>
  handle.startsWith("thread=") || handle.startsWith("reply=") || handle.startsWith("block=")
    ? handle.slice(handle.indexOf("=") + 1)
    : handle;

export const blockReading = (doc: Doc, handle: string): BlockReading | null => {
  const target = unlabeledHandle(handle);
  const cached = readingsMemo.get(doc.store);
  if (cached?.markOps === doc.markOps) return cached.rows.find(row => row.handle === target) ?? null;
  const layout = bodyLayout(doc).find(row => serializePositionId(row.id) === target);
  return layout ? scopedBodyRow(doc, layout) : null;
};

const annotatedRow = (
  row: BlockReading,
  opts: { readonly handles?: boolean; readonly authors?: boolean },
  handleWidth: number,
): string => {
  const cells: string[] = [];
  if (opts.handles) cells.push(row.handle.padEnd(handleWidth));
  if (opts.authors) cells.push(`[${row.author}]`);
  if (cells.length === 0) return row.rendered;

  const prefix = `${cells.join(" ")} `;
  const lines = row.rendered.split("\n");
  const first = `${prefix}${lines[0] ?? ""}`.replace(/\s+$/, "");
  const indent = " ".repeat(prefix.length);
  return [first, ...lines.slice(1).map((line) => `${indent}${line}`.replace(/\s+$/, ""))].join("\n");
};

export const renderBody = (
  rows: readonly BlockReading[],
  opts: { readonly handles?: boolean; readonly authors?: boolean } = {},
): string => {
  const handleWidth = opts.handles
    ? rows.reduce((width, row) => Math.max(width, row.handle.length), 0)
    : 0;
  return rows.map((row) => annotatedRow(row, opts, handleWidth)).join("\n");
};

export const renderBodyJson = (rows: readonly BlockReading[], reading?: string): string => rows
  .map((row) => JSON.stringify({
    handle: row.handle,
    kind: "block",
    blockType: row.blockType,
    text: row.text,
    ...(row.checked === undefined ? {} : { checked: row.checked }),
    ...(row.proposals === undefined ? {} : { proposals: row.proposals }),
    ...(row.changes === undefined ? {} : { changes: row.changes }),
    author: row.author,
    ...(reading === undefined ? {} : { reading }),
  }))
  .join("\n");

const reactionChip = (reactions: readonly ReactionSummary[]): string =>
  reactions.length > 0 ? `  ${reactions.map((reaction) => `${reaction.emoji}${reaction.count}`).join(" ")}` : "";

const deletionTag = (deleted: boolean, by?: string): string =>
  deleted ? `[retracted by ${by ?? "?"}] ` : "";

// A THREAD's tombstone has two possible causes and they are not the same act. `retract` is a
// verb somebody speaks: they name a thread and withdraw it. A sweep is an accident -- a prose
// delete whose range covered a comment region nobody could see, taking the island with it.
//
// This used to print the first for both, because it had only `deleted` and `deletedBy` to go on
// and `deletedBy` merely names whose splice did it. That invented a speech act: five threads in
// weird-machines-thesis.zettel were reported "[retracted by julian]" over an edit in which
// Julian never used the word, and the conversations read as withdrawn rather than lost.
// `readThreads` now derives the difference from the record (`removedWithText` -- see its doc
// comment in @zettel/marginalia), and this says it in words.
//
// Replies keep the plain retraction wording, and correctly: a reply is spliced inside the
// thread's own `body` slot by `retract-reply`, which no prose delete can reach.
const threadDeletionTag = (thread: Thread): string =>
  thread.removedWithText
    ? `[removed with surrounding text by ${thread.deletedBy ?? "?"}] `
    : deletionTag(true, thread.deletedBy);

// margin-questions Task 7 (spec §4's testimony law, carried into the CLI reader): a ruling
// turn's honesty suffix. This needs the enclosing Thread (to find the question turn the ruling
// targets and re-derive its card), which `renderReplyBlocks` never sees — that function reads
// one reply's blocks in isolation, by design (reply-blocks.ts). Only the turn `questionCardOf`
// actually recorded as THE decider gets checked: a later, dissenting ruling is not "the decided
// paint" spec §4 is talking about, and printing testimony about a ruling that never decided
// anything would be inventing a claim the fold itself does not make.
const rulingSuffix = (thread: Thread, reply: Reply): string => {
  if (reply.blocks[0]?.kind !== "ruling") return "";
  if (reply.inReplyTo === undefined || reply.inReplyTo.state !== "resolved") return "";
  const target = thread.replies.find((r) => r.handle === reply.inReplyTo!.value);
  if (target === undefined) return "";
  const decided = questionCardOf(thread, target)?.decided;
  if (decided === null || decided === undefined || decided.rulingHandle !== reply.handle) return "";
  return decided.quoteMatchesSlate ? "" : " — the options have since changed";
};

// ONE reply renderer (Task 7, reply-branches slice): a top-level reply and a branch turn both
// render through this. They differ only by extra indent and an optional pointer/unresolved
// suffix appended at the CALL SITE below — never a second, branch-flavoured copy of this lambda.
const renderReply = (thread: Thread, reply: Reply): string => {
  // The reply's block kinds, not its flattened whole-reply string — otherwise a list reply
  // prints as bare lines with no bullets. Continuation lines get the reply's own indent, or
  // the second line of a list would not line up under the first.
  const body = (renderReplyBlocks(reply.blocks) + rulingSuffix(thread, reply))
    .split("\n")
    .map((line, i) => (i === 0 ? line : `    ${line}`))
    .join("\n");
  return `    ${deletionTag(reply.deleted, reply.deletedBy)}${reply.author}: ${body}` +
    `${reactionChip(reply.reactions)}   reply=${reply.handle}`;
};

// A reply whose OWN carrier names no boundary this slot ever held (spec §4, "missing"): the raw
// value rides the text verbatim, on the reply's own line. `rootOf` (branches.ts) always
// quarantines a "missing" reply to its own root, so this only ever fires for a branch's root —
// never a turn — which is what keeps the dangling arm at top level, never indented under a
// branch. No --json surface exists for `read --comments` (index.ts:219 refuses the mix), so this
// text line is the only agent-readable dangling surface for now (Task 7 brief, named deviation).
const unresolvedSuffix = (reply: Reply): string => {
  const irt = reply.inReplyTo;
  return irt !== undefined && irt.state === "missing" ? ` ↩ unresolved: reply=${irt.value}` : "";
};

// One branch level (4 spaces), applied to EVERY line so a multi-block turn's continuation lines
// nest with it rather than past it.
const indentTurn = (s: string): string => s.split("\n").map((line) => `    ${line}`).join("\n");

// A PROPOSAL'S HUNKS, RENDERED AS CRITICMARKUP (spec §4). Sorted by record position; a
// delete-then-insert pair from the same hunk is adjacent in the record (the delete's `to` meets
// the insert's `from`) and joins with no separator (`{--quick--}{++slow++}`), while a genuinely
// distant pair — e.g. a delete at the front and an unrelated insert at the tail — keeps the
// ` … ` gap. This is a positional rule on `to`/`from`, not a text-level regex: a regex over the
// joined string cannot tell "adjacent in the record" from "happens to look adjacent once
// stringified", so a distant pure-delete followed by a distant pure-insert used to print as one
// replacement.
const critic = (p: NonNullable<Thread["proposal"]>): string => {
  const parts = [
    ...p.deletes.map((s) => ({ from: s.from, to: s.to, s: `{--${s.text}--}` })),
    ...p.inserts.map((s) => ({ from: s.from, to: s.to, s: `{++${s.text}++}` })),
  ].sort((a, b) => a.from - b.from);
  return parts.map((x, i) => (i > 0 && parts[i - 1]!.to < x.from ? " … " : "") + x.s).join("");
};
const proposalLine = (p: NonNullable<Thread["proposal"]>): string => {
  if (p.status === "open") return `${critic(p)} · open`;
  return `${p.status} by ${p.decidedBy ?? "?"}${p.survives ? "" : " · text since removed"}`;
};

export const renderThread = (thread: Thread): string => {
  const state = thread.deleted
    ? threadDeletionTag(thread)
    : thread.resolved ? "[resolved] " : "";
  // A record-scoped thread (spec §4.4) quotes nothing: "(this record)" in the reader's
  // parenthetical register, never "(deleted)" -- nothing was deleted.
  const about = thread.scope === "record" ? "(this record)" : `“${thread.anchorText || "(deleted)"}”`;
  const head = `● ${state}${about}  thread=${thread.handle}${reactionChip(thread.reactions)}`;
  const proposes = thread.proposal === undefined ? "" : `\n  proposes: ${proposalLine(thread.proposal)}`;

  // The grouping path only engages when some reply actually carries a reference (B-G1): a
  // referenceless record's every reply is trivially its own root with no turns, and this keeps
  // that path physically unreachable for the byte-identity gate rather than relying on the fold
  // happening to be a no-op.
  const grouped = thread.replies.some((reply) => reply.inReplyTo !== undefined);

  const body = grouped
    ? foldBranches(thread)
        .map((branch) => {
          const rootLine = branch.root !== null
            ? renderReply(thread, branch.root) + unresolvedSuffix(branch.root)
            : `    [retracted by ${branch.rootRetractedBy ?? "?"}]  reply=${branch.rootHandle}`;
          const turnLines = branch.turns.map((turn) => {
            const pointer = turn.pointsAt !== null ? ` ↳ reply=${turn.pointsAt}` : "";
            return indentTurn(renderReply(thread, turn.reply) + pointer);
          });
          return [rootLine, ...turnLines].join("\n");
        })
        .join("\n")
    : thread.replies.map((reply) => renderReply(thread, reply)).join("\n");

  return body ? `${head}${proposes}\n${body}` : `${head}${proposes}`;
};

export const renderThreads = (threads: readonly Thread[]): string =>
  threads.length === 0 ? "(no comments)" : threads.map(renderThread).join("\n\n");
