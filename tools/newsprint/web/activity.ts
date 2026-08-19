// tools/newsprint/web/activity.ts
//
// What KIND of thing a transaction was, and where to look to see it.
//
// The attention feed used to call everything "revisions", which made a record full of
// conversation read as if nobody had said a word. This classifies each transaction from its own
// ops, so a comment reads as a comment.
//
// This is NOT the block memoir, and must not become it. The memoir (Margin rung 2) describes
// what happened INSIDE a block, per block, with verbs derived from op kinds. This answers a
// much coarser question -- did this transaction open a thread, reply in one, resolve one, or
// touch the body -- which is exactly the vocabulary advisor/claude's proposal named when it
// listed what earns an entry ("replies in your threads, resolve/reopen, ... body-append
// bursts"). Keep it at that grain. If you find yourself wanting per-block verbs here, you want
// the memoir, and the memoir belongs in one place.
//
// Everything below reads the ops STRUCTURALLY rather than through the model's Op union,
// because a transaction arriving off the wire is untrusted input: a shape this code does not
// recognize must degrade to "revision", never throw. A feed that crashes on one odd
// transaction is worse than a feed that calls it by the wrong noun.

import { serializePositionId, type PositionId } from "@zettel/model";

export type ActivityKind = "comment" | "reply" | "resolve" | "revision";

export interface TxnActivity {
  readonly kind: ActivityKind;
  /** The thread this activity belongs to, as an ADR-014 handle, when there is one. */
  readonly thread?: string;
  /** The inserted reply boundary, so attention can land on the exact turn rather than its pane. */
  readonly reply?: string;
  /** An `agent:counter` key naming a position this transaction touched, for body scrolling. */
  readonly anchor?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const asPositionId = (v: unknown): PositionId | null => {
  if (!isRecord(v)) return null;
  const { agent, counter } = v;
  return typeof agent === "string" && typeof counter === "number" ? { agent, counter } : null;
};

/** `serializePositionId` throws on malformed ids; a bad id costs a link, never the feed. */
const handleOf = (v: unknown): string | undefined => {
  const id = asPositionId(v);
  if (id === null) return undefined;
  try {
    return serializePositionId(id);
  } catch {
    return undefined;
  }
};

const idKeyOf = (v: unknown): string | undefined => {
  const id = asPositionId(v);
  return id === null ? undefined : `${id.agent}:${id.counter}`;
};

/** The island a path-scoped op reaches into: `path[0].islandId` is the thread's own id. */
const threadFromPath = (op: Record<string, unknown>): string | undefined => {
  const path = op["path"];
  if (!Array.isArray(path) || path.length === 0) return undefined;
  const step = path[0];
  return isRecord(step) ? handleOf(step["islandId"]) : undefined;
};

/** A newly opened thread: an inserted `comment-thread` island. Its id IS the handle. */
const threadFromInsert = (op: Record<string, unknown>): string | undefined => {
  const insert = op["insert"];
  if (!isRecord(insert)) return undefined;
  const content = insert["content"];
  if (!Array.isArray(content)) return undefined;
  for (const item of content) {
    if (isRecord(item) && item["kind"] === "island" && item["islandType"] === "comment-thread") {
      const handle = handleOf(item["id"]);
      if (handle !== undefined) return handle;
    }
  }
  return undefined;
};

/** A newly opened UNPLACED thread (spec §9): an island-file is not a splice, and a noticing
 *  seam must learn a new op shape the day that op ships. */
const threadFromIslandFile = (op: Record<string, unknown>): string | undefined => {
  if (op["op"] !== "island-file") return undefined;
  const island = op["island"];
  if (!isRecord(island) || island["islandType"] !== "comment-thread") return undefined;
  return handleOf(island["id"]);
};

/** A path-scoped reply's inserted reply-boundary marker is the durable handle of that turn. */
const replyFromInsert = (op: Record<string, unknown>): string | undefined => {
  const insert = op["insert"];
  if (!isRecord(insert)) return undefined;
  const content = insert["content"];
  if (!Array.isArray(content)) return undefined;
  for (const item of content) {
    // Reply edits preserve their original `reply` marker and insert only `paragraph`
    // continuation markers. Treating the first marker of an edit as a handle points at a
    // block that can never be a `.turn[data-reply]`; no exact target is more honest, and lets
    // Attention fall back to the reply list.
    if (!isRecord(item) || item["kind"] !== "marker" || item["markerType"] !== "reply") continue;
    const handle = handleOf(item["id"]);
    if (handle !== undefined) return handle;
  }
  return undefined;
};

/** Something to scroll to for a body edit: what this op inserted, else what it removed. */
const anchorFromOp = (op: Record<string, unknown>): string | undefined => {
  const insert = op["insert"];
  if (isRecord(insert)) {
    const content = insert["content"];
    if (Array.isArray(content)) {
      for (const item of content) {
        if (!isRecord(item)) continue;
        const key = idKeyOf(item["id"]) ?? idKeyOf(item["startId"]);
        if (key !== undefined) return key;
      }
    }
    const after = idKeyOf(insert["after"]);
    if (after !== undefined) return after;
  }
  const deleted = op["deleteIds"];
  if (Array.isArray(deleted) && deleted.length > 0) {
    const key = idKeyOf(deleted[0]);
    if (key !== undefined) return key;
  }
  const markOp = op["markOp"];
  if (isRecord(markOp)) {
    const start = markOp["start"];
    if (isRecord(start)) {
      const key = idKeyOf(start["ref"]);
      if (key !== undefined) return key;
    }
  }
  return undefined;
};

/**
 * Classify a transaction's ops.
 *
 * Precedence is deliberate and ordered by what a reader would call the event. Opening a thread
 * also writes a comment MARK over the body range it points at, so a "new comment" transaction
 * genuinely contains a body edit too -- calling it a revision would be technically defensible
 * and completely useless. The strongest conversational signal wins.
 */
export const classifyTxnActivity = (ops: readonly unknown[]): TxnActivity => {
  let replyThread: string | undefined;
  let replyHandle: string | undefined;
  let resolve: string | undefined;
  let anchor: string | undefined;

  for (const raw of ops) {
    if (!isRecord(raw)) continue;

    const opened = threadFromInsert(raw) ?? threadFromIslandFile(raw);
    if (opened !== undefined) return { kind: "comment", thread: opened };

    const inThread = threadFromPath(raw);
    if (inThread !== undefined) {
      replyThread ??= inThread;
      // Some reply transactions split their marker insertion across path-scoped ops. Keep
      // looking until the concrete boundary appears rather than letting an earlier path op
      // permanently reduce the notification target to the thread as a whole.
      if (replyHandle === undefined && inThread === replyThread) replyHandle = replyFromInsert(raw);
    }
    if (resolve === undefined && raw["op"] === "island") {
      const target = handleOf(raw["islandId"]);
      if (target !== undefined) resolve = target;
    }
    if (anchor === undefined) anchor = anchorFromOp(raw);
  }

  if (replyThread !== undefined) return {
    kind: "reply",
    thread: replyThread,
    ...(replyHandle === undefined ? {} : { reply: replyHandle }),
  };
  if (resolve !== undefined) return { kind: "resolve", thread: resolve };
  return anchor === undefined ? { kind: "revision" } : { kind: "revision", anchor };
};

/** The noun a burst of this kind reads as. */
export const activityNoun = (kind: ActivityKind, count: number): string => {
  const one = count === 1;
  switch (kind) {
    case "comment": return one ? "comment" : "comments";
    case "reply": return one ? "reply" : "replies";
    case "resolve": return one ? "thread resolved" : "threads resolved";
    case "revision": return one ? "revision" : "revisions";
  }
};
