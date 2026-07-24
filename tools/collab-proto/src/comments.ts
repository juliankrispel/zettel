import {
  marker, text, spliceAt, tx, arrayStore, positionCount, serializePositionId, parsePositionId,
  anchorAt, resolveAnchor, materialize,
  type Doc, type Transaction, type PositionId, type Allocator, type AgentId, type Run, type MarkOp,
} from "@zettel/model";
import { commentThreadIsland, setResolved } from "@zettel/island-comment";

// Shared comment mechanics for the prototype — used by the browser client, the CLI, and
// the proof gates. Entry 001 of the design: a comment's ANCHOR is a mark over the commented
// range (value = the thread's ADR-014 handle), and the THREAD is a `comment-thread` island
// whose `body` slot holds one reply per block. Threads live in a `marginalia` region at the
// document's end.

export const MARGINALIA = "marginalia"; // markerType of the end-of-doc comment region
export const COMMENT_MARK = "comment"; // mark type whose value is a thread handle
const REPLY_BLOCK = "paragraph";

const meta = (origin: string, agent: AgentId) => ({ origin, agent });

// The comment mark is NON-EXPANDING (like `link`): editing at either boundary does not
// pull the comment over the new text. Built directly (the model's `configFor` treats an
// unknown type as expanding), so this needs no model change.
const commentMark = (doc: Doc, from: number, to: number, id: PositionId, handle: string): { op: "mark"; markOp: MarkOp } => ({
  op: "mark",
  markOp: { id, type: COMMENT_MARK, action: "add", start: anchorAt(doc, from, "before"), end: anchorAt(doc, to, "after"), value: handle },
});

const findMarginalia = (doc: Doc): boolean => {
  for (const r of doc.store.runs()) if (r.kind === "marker" && !r.deleted && r.markerType === MARGINALIA) return true;
  return false;
};

// Build the ONE transaction that files a comment over [from, to): create the marginalia
// marker if absent + a fresh comment-thread island in the region + the anchoring comment
// mark over the selection. Returns the thread's ADR-014 handle.
export const buildComment = (
  doc: Doc, agent: AgentId, alloc: Allocator, from: number, to: number,
): { txn: Transaction; handle: string } => {
  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const thread = commentThreadIsland(threadId, emptyBody());

  const content: Run[] = findMarginalia(doc)
    ? [thread]
    : [marker(alloc.alloc(1)[0]!, MARGINALIA), thread];
  const insert = spliceAt(doc, positionCount(doc), 0, content); // append to the region at doc end

  const mark = commentMark(doc, from, to, alloc.alloc(1)[0]!, handle);
  return { txn: tx(meta("comment", agent), insert, mark), handle };
};

// Append a reply block (one paragraph) to the thread's `body` slot via a path-scoped splice.
export const buildReply = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, body: string): Transaction => {
  const threadId = parsePositionId(handle);
  const slot = bodyDocOf(doc, threadId);
  const path = [{ islandId: threadId, slotId: "body" }];
  const content: Run[] = [marker(alloc.alloc(1)[0]!, REPLY_BLOCK), text(alloc.alloc(body.length)[0]!, body)];
  const op = spliceAt(slot, positionCount(slot), 0, content, undefined, path);
  return tx(meta("reply", agent), op);
};

// Resolve a thread (LWW island op on the thread's `resolved` prop).
export const buildResolve = (_doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction =>
  tx(meta("resolve", agent), setResolved(parsePositionId(handle), alloc.alloc(1)[0]!, true));

// ---- reading ---------------------------------------------------------------

export interface Reply { readonly author: AgentId; readonly text: string }
export interface Thread {
  readonly handle: string;
  readonly resolved: boolean;
  readonly replies: readonly Reply[];
  readonly anchor: { readonly from: number; readonly to: number } | null; // resolved doc offsets (collapse point if the text was deleted)
  readonly anchorText: string; // the commented prose (best-effort; "" if since deleted)
}

// Every comment-thread island in the doc, with its resolved state, replies (each with its
// author = the reply-block marker's minting agent), and the resolved anchor of its comment
// mark. Resolved threads are included (the caller filters); the record keeps them forever.
export const readThreads = (doc: Doc): Thread[] => {
  const markByHandle = new Map<string, MarkOp>();
  for (const op of doc.markOps) if (op.type === COMMENT_MARK && op.action === "add") markByHandle.set(String(op.value), op);
  const full = materialize(doc);

  const out: Thread[] = [];
  for (const r of doc.store.runs()) {
    if (r.kind !== "island" || r.deleted || r.islandType !== "comment-thread") continue;
    const handle = serializePositionId(r.id);
    const mark = markByHandle.get(handle);
    let anchor: Thread["anchor"] = null;
    let anchorText = "";
    if (mark) {
      const from = resolveAnchor(doc, mark.start), to = resolveAnchor(doc, mark.end);
      anchor = { from, to };
      anchorText = full.slice(from, to);
    }
    out.push({ handle, resolved: (r.props as { resolved?: boolean }).resolved === true, replies: readReplies(r.slots["body"]), anchor, anchorText });
  }
  return out;
};

// ---- helpers ---------------------------------------------------------------

const bodyDocOf = (doc: Doc, threadId: PositionId): Doc => {
  for (const r of doc.store.runs()) if (r.kind === "island" && r.id.agent === threadId.agent && r.id.counter === threadId.counter) return r.slots["body"] ?? emptyBody();
  return emptyBody();
};

const readReplies = (body: Doc | undefined): Reply[] => {
  if (!body) return [];
  const replies: Reply[] = [];
  let current: { author: AgentId; text: string } | null = null;
  for (const r of body.store.runs()) {
    if (r.deleted) continue;
    if (r.kind === "marker") { if (current) replies.push(current); current = { author: r.id.agent, text: "" }; continue; }
    if (r.kind === "text" && current) current.text += r.text;
  }
  if (current) replies.push(current);
  return replies;
};

const emptyBody = (): Doc => ({ store: arrayStore([]), markOps: [] });
