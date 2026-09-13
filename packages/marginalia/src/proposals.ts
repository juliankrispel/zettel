// SUGGESTED EDITS -- the builders (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §3).
//
// The proposal's words go INTO the sequence (agent-authored splices, marked `suggest-insert`);
// the words to remove stay put (marked `suggest-delete`); the thread's `proposal` prop names,
// by position id, the atoms to remove and the atoms inserted. Accept and reject each mint ONE
// splice naming those ids -- never offsets, never the painted span -- plus a retirement of every
// live claim of both mark types by name (ADR 019) and an LWW status change.
//
// FENCE (scripts/whole-record-fence.test.ts): this file is inside packages/marginalia/src and
// reads NO `doc.markOps` / `store.runs()` directly. Claims come through comments.ts's exported
// `liveMarkClaims` / `anchorAddOp`; liveness through the model's `isDeleted`.
import {
  addMark, apply, emptyDoc, isDeleted, materialize, offsetOf, parsePositionId, positionIdAt, requireIsland, retireMark,
  readingOf, resolveAnchor, serializePositionId, spliceAt, text, tx,
  type AgentId, type Allocator, type Doc, type MarkOp, type Op, type PositionId, type Transaction,
} from "@zettel/model";
import { textDiffHunks } from "@zettel/text-diff";
import {
  commentThreadIsland, expandIdRanges, setProposal,
  type CommentProps, type IdRange, type ProposalProps, type ProposalStatus,
} from "@zettel/island-comment";
import { anchorAddOp, buildReplyRich, commentMark, liveMarkClaims, readThreads, type Thread } from "./comments.js";

export const SUGGEST_INSERT_MARK = "suggest-insert";
export const SUGGEST_DELETE_MARK = "suggest-delete";

/** A refusal about RECORD STATE, thrown before any op is minted (shape of RulingRefusedError). */
export class ProposalRefusedError extends Error {
  constructor(message: string) { super(message); this.name = "ProposalRefusedError"; }
}

export interface SuggestionHunk { readonly deleted: string; readonly inserted: string }

const meta = (origin: string, agent: AgentId) => ({ origin, agent });

// Consecutive counters from one agent fold into one range -- the run-shaped spelling.
const idRanges = (ids: readonly PositionId[]): IdRange[] => {
  const out: IdRange[] = [];
  for (const id of ids) {
    const last = out[out.length - 1];
    if (last && last.id.agent === id.agent && last.id.counter + last.length === id.counter) out[out.length - 1] = { ...last, length: last.length + 1 };
    else out.push({ id, length: 1 });
  }
  return out;
};

const positionIds = (doc: Doc, from: number, to: number): PositionId[] => {
  const out: PositionId[] = [];
  for (let at = from; at < to; at++) out.push(positionIdAt(doc, at));
  return out;
};

/** Attach only to the caller's live reply. The reply is the note; attach excludes note/replyTo. */
export interface SuggestionConversation { readonly thread: string; readonly replyTo?: string; readonly attach?: string }

/** Text doors take prose; Markdown doors parse their own structural prefixes. */
export const refuseBlockTextMarker = (doc: Doc, from: number, newText: string, verb: "suggest" | "revise"): void => {
  const kind = readingOf(doc).blockSpanAt(from)?.effectiveType;
  const marker = kind === "list-item" ? /^[ \t]*(?:-|\d+\.)[ \t]/u
    : kind === "blockquote" ? /^[ \t]*>[ \t]/u
    : kind === "heading" || kind === "heading-2" || kind === "heading-3" ? /^[ \t]*#{1,6}[ \t]/u
    : undefined;
  if (marker?.test(newText)) throw new ProposalRefusedError(`${verb}: ${kind} text starts with a Markdown marker. Pass the text only, without the marker. Nothing was written.`);
};

export const buildSuggestion = (
  doc: Doc, agent: AgentId, alloc: Allocator, from: number, to: number, newText: string, note?: string, conversation?: SuggestionConversation,
): { txn: Transaction; handle: string; hunks: SuggestionHunk[] } => {
  refuseBlockTextMarker(doc, from, newText, "suggest");
  const oldText = materialize(doc).slice(from, to);
  const hunks = textDiffHunks(oldText, newText, "word");
  if (hunks.length === 0) throw new ProposalRefusedError("suggest: the proposed text is the block's text -- nothing to propose, nothing was written.");
  const existingThreads = readThreads(doc, { showDeleted: true });

  // Reuse the reply builder's validation before minting any proposal atoms.
  let conversationReply: Transaction | undefined;
  let link: ProposalProps["conversation"];
  if (conversation !== undefined) {
    const parentId = parsePositionId(conversation.thread);
    const parent = existingThreads.find((thread) => thread.handle === conversation.thread);
    if (parent === undefined || parent.deleted || parent.proposal !== undefined) {
      throw new ProposalRefusedError("suggest: the conversation must be a live ordinary thread. Nothing was written.");
    }
    if (conversation.attach !== undefined) {
      if (note !== undefined || conversation.replyTo !== undefined) {
        throw new ProposalRefusedError("suggest: attach cannot be combined with note or replyTo; the existing reply is the note. Nothing was written.");
      }
      const target = parent.replies.find((reply) => reply.handle === conversation.attach);
      if (target === undefined || target.deleted) {
        throw new ProposalRefusedError("suggest: attach must name a live reply in this thread. Nothing was written.");
      }
      if (target.author !== alloc.agent) {
        throw new ProposalRefusedError("suggest: only the reply's author may attach a suggestion. Nothing was written.");
      }
      link = { thread: parentId, reply: parsePositionId(target.handle) };
    } else {
      if (!note?.trim()) throw new ProposalRefusedError("suggest: thread without attach requires a non-empty note. Nothing was written.");
      conversationReply = buildReplyRich(doc, agent, alloc, conversation.thread,
        [{ text: note.trim(), spans: [] }], conversation.replyTo);
      const first = conversationReply.ops[0]!;
      if (first.op !== "splice" || first.insert?.content[0]?.kind !== "marker") throw new Error("reply has no boundary");
      link = { thread: parentId, reply: first.insert.content[0].id };
    }
  }

  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);

  // Descending oldStart: an insert at a higher offset never moves a lower one, so every hunk's
  // OWN offsets stay valid in `working` at the moment they're computed, without rebasing.
  //
  // Each mark is minted INLINE, right where its span is known -- never deferred to a pass over
  // `deleteSpans`/`insertSpans` after the loop. `addMark` resolves a numeric offset to a
  // PositionId-based Anchor immediately (`anchorAt`); once resolved, that Anchor is immune to
  // offset drift elsewhere in the doc. But a hunk processed LATER in this loop has a SMALLER
  // oldStart -- it sits to the LEFT of every hunk already handled -- so its insert shifts every
  // later-in-file offset rightward. An `addMark` deferred until after the whole loop would
  // resolve an earlier hunk's now-stale offset against the FINAL `working`, landing the mark on
  // whatever text has since slid into that slot (verified against this file's own suite: the
  // deferred form marks part of "brown" instead of "fox" on the two-hunk fixture below).
  // Minting each mark the moment its offset is valid sidesteps that entirely.
  let working = doc;
  const splices: Op[] = [];
  const marks: Op[] = [];
  const removes: PositionId[] = [];
  const inserts: IdRange[] = [];
  const shapes: SuggestionHunk[] = [];
  for (const h of [...hunks].sort((a, b) => b.oldStart - a.oldStart)) {
    const at = from + h.oldStart;
    if (h.deleteCount > 0) {
      removes.unshift(...positionIds(working, at, at + h.deleteCount));
      marks.unshift(addMark(working, at, at + h.deleteCount, SUGGEST_DELETE_MARK, alloc.alloc(1)[0]!, handle));
    }
    if (h.insertText.length > 0) {
      const startId = alloc.alloc(h.insertText.length)[0]!;
      const op = spliceAt(working, at + h.deleteCount, 0, [text(startId, h.insertText)]);
      working = apply(working, tx(meta("suggest", agent), op));
      splices.push(op);
      inserts.unshift({ id: startId, length: h.insertText.length });
      marks.unshift(addMark(working, at + h.deleteCount, at + h.deleteCount + h.insertText.length, SUGGEST_INSERT_MARK, alloc.alloc(1)[0]!, handle));
    }
    shapes.unshift({ deleted: oldText.slice(h.oldStart, h.oldStart + h.deleteCount), inserted: h.insertText });
  }

  const pendingOffsets = new Set(proposalInsertions(doc, existingThreads).flatMap(({ from, to }) =>
    Array.from({ length: to - from }, (_, i) => from + i)));
  const originalWording = oldText.split("").filter((_, i) => !pendingOffsets.has(from + i)).join("");
  const props: CommentProps = { proposal: { status: "open", wording: { original: originalWording, proposed: newText }, removes: idRanges(removes), inserts, ...(link === undefined ? {} : { conversation: link }) } };
  const file: Op = { op: "island-file", island: commentThreadIsland(threadId, emptyDoc(), props) }; // body slot: an EMPTY doc, exactly as buildComment files one

  // blockTo > from always: `hunks.length === 0` refused above, so a proposal against an empty
  // block ([from, to) with from === to) always minted at least one insert, and `[from, blockTo)`
  // is never empty -- the "anchor on the marker" arm this used to need can't arise.
  const blockTo = to + inserts.reduce((n, r) => n + r.length, 0);
  const anchor: Op = commentMark(working, from, blockTo, alloc.alloc(1)[0]!, handle);

  const filed = apply(working, tx(meta("suggest", agent), file, anchor));
  const reply = conversationReply?.ops ?? (note === undefined || note.trim() === "" ? [] : buildReplyRich(filed, agent, alloc, handle, [{ text: note, spans: [] }]).ops);
  return { txn: tx(meta("suggest", agent), ...splices, ...marks, file, anchor, ...reply), handle, hunks: shapes };
};

const proposalOf = (doc: Doc, handle: string, verb: string): { threadId: PositionId; proposal: ProposalProps } => {
  const threadId = parsePositionId(handle);
  const hit = requireIsland(doc, threadId); // IslandAbsentError if the thread never existed
  if (anchorAddOp(doc, handle) === undefined) throw new ProposalRefusedError(`${verb}: thread ${handle} was retracted -- nothing was written.`);
  const proposal = (hit.island.props as CommentProps).proposal;
  if (proposal === undefined) throw new ProposalRefusedError(`${verb}: thread ${handle} is a comment, not a proposal -- nothing was written.`);
  if (proposal.status !== "open") {
    throw new ProposalRefusedError(`${verb}: this proposal was already ${proposal.status} by ${proposal.decidedBy?.agent ?? "?"} -- nothing was written.`);
  }
  return { threadId, proposal };
};

const decide = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, status: Exclude<ProposalStatus, "open">): Transaction => {
  const verb = status === "accepted" ? "accept" : "reject";
  const { threadId, proposal } = proposalOf(doc, handle, verb);
  if (status === "accepted" && proposal.wording !== undefined) {
    const current = readProposalVersions(doc, readThreads(doc)).get(handle);
    if (current?.original !== proposal.wording.original) {
      throw new ProposalRefusedError("accept: this proposal is stale — the wording has changed since it was suggested. Reject it or request a new suggestion. Nothing was written.");
    }
  }
  const named = expandIdRanges(status === "accepted" ? proposal.removes : proposal.inserts);
  const live = named.filter((id) => !isDeleted(doc, id));
  const ops: Op[] = [];
  if (live.length > 0) ops.push({ op: "splice", deleteIds: live, livenessId: alloc.alloc(1)[0]! });
  const claims = liveMarkClaims(doc, [SUGGEST_INSERT_MARK, SUGGEST_DELETE_MARK], (op: MarkOp) => String(op.value) === handle);
  for (const claim of claims) ops.push(retireMark(claim, alloc.alloc(1)[0]!));
  ops.push(setProposal(threadId, alloc.alloc(1)[0]!, status));
  return tx(meta(verb, agent), ...ops);
};

export const buildAccept = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction => decide(doc, agent, alloc, handle, "accepted");
export const buildReject = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction => decide(doc, agent, alloc, handle, "rejected");

// ---- reading (called by readThreads's rowFor; the claims are handed in, never re-walked) ----

export interface ProposalSpan { readonly from: number; readonly to: number; readonly text: string }
export interface ProposalReading {
  readonly wording?: { readonly original: string; readonly proposed: string };
  readonly conversation?: { readonly thread: string; readonly reply: string };
  readonly status: ProposalStatus;
  readonly decidedBy?: AgentId | undefined;
  readonly inserts: readonly ProposalSpan[];
  readonly deletes: readonly ProposalSpan[];
  readonly survives: boolean;
}

export const proposalReading = (doc: Doc, full: Pick<string, "slice">, props: ProposalProps, claims: readonly MarkOp[]): ProposalReading => {
  const span = (op: MarkOp): ProposalSpan => { const from = resolveAnchor(doc, op.start), to = resolveAnchor(doc, op.end); return { from, to, text: full.slice(from, to) }; };
  const inserts = claims.filter((op) => op.type === SUGGEST_INSERT_MARK).map(span).sort((a, b) => a.from - b.from);
  const deletes = claims.filter((op) => op.type === SUGGEST_DELETE_MARK).map(span).sort((a, b) => a.from - b.from);
  const kept = props.status === "accepted" ? props.inserts : props.status === "rejected" ? props.removes : [];
  // Lazy over `kept`'s ranges, not `expandIdRanges(kept).some(...)`: the latter materializes
  // every id in every range before `.some` can short-circuit, even though the answer is usually
  // yes on the very first live atom.
  const anyLive = (): boolean => {
    for (const r of kept) for (let i = 0; i < r.length; i++) {
      if (!isDeleted(doc, { agent: r.id.agent, counter: r.id.counter + i })) return true;
    }
    return false;
  };
  const survives = props.status === "open" || anyLive();
  return { ...(props.wording === undefined ? {} : { wording: props.wording }), ...(props.conversation === undefined ? {} : { conversation: { thread: serializePositionId(props.conversation.thread), reply: serializePositionId(props.conversation.reply) } }), status: props.status, decidedBy: props.decidedBy?.agent, inserts, deletes, survives };
};

const liveOffsets = (doc: Doc, ranges: readonly IdRange[], into: Set<number>): void => {
  for (const id of expandIdRanges(ranges)) {
    if (isDeleted(doc, id)) continue;
    const at = offsetOf(doc, id);
    if (at !== null) into.add(at);
  }
};

/** Clean live readings use the decision's named atoms, not expanding paint spans. */
export const readProposalVersions = (doc: Doc, threads: readonly Thread[]): ReadonlyMap<string, { original: string; proposed: string }> => {
  const inserted = new Set<number>();
  const subjects = new Map<string, { inserts: Set<number>; removes: Set<number> }>();
  for (const thread of threads) {
    if (thread.proposal?.status !== "open") continue;
    const props = (requireIsland(doc, parsePositionId(thread.handle)).island.props as CommentProps).proposal!;
    const own = { inserts: new Set<number>(), removes: new Set<number>() };
    liveOffsets(doc, props.inserts, own.inserts);
    liveOffsets(doc, props.removes, own.removes);
    for (const at of own.inserts) inserted.add(at);
    subjects.set(thread.handle, own);
  }
  return new Map(threads.map((thread) => {
    const own = subjects.get(thread.handle);
    let original = "", proposed = "";
    const from = thread.anchor?.from ?? 0;
    for (let i = 0; i < thread.anchorText.length; i++) {
      const at = from + i, char = thread.anchorText[i]!;
      if (!inserted.has(at)) original += char;
      if (!own?.removes.has(at) && (!inserted.has(at) || own?.inserts.has(at))) proposed += char;
    }
    return [thread.handle, { original, proposed }];
  }));
};

/** Paint only proposal-owned insertions; a human's later text inside a mark stays visible. */
export const proposalInsertions = (doc: Doc, threads: readonly Thread[]): { from: number; to: number }[] => {
  const offsets = new Set<number>();
  for (const thread of threads) {
    if (thread.proposal?.status !== "open") continue;
    const props = (requireIsland(doc, parsePositionId(thread.handle)).island.props as CommentProps).proposal!;
    liveOffsets(doc, props.inserts, offsets);
  }
  const spans: { from: number; to: number }[] = [];
  for (const at of [...offsets].sort((a, b) => a - b)) {
    const last = spans.at(-1);
    if (last?.to === at) last.to++;
    else spans.push({ from: at, to: at + 1 });
  }
  return spans;
};
