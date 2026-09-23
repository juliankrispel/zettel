import { readBlockProjection, type ChangeSet } from "@zettel/projection";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { APPEND_ALLOWED_MARKS, listDepthOf } from "@zettel/collaboration";
import { attributesAt, serializePositionId, type Doc } from "@zettel/model";
import { parseMentions, validateReplyBlocks, readThreads, REPLY_BLOCK_KINDS, type ReplyBlock, type ReplyInputBlock } from "@zettel/marginalia";
import { parseBlocks, validateBlocks, WRITABLE_KINDS } from "./block-input.ts";
import { blockReading, bodyReadings } from "./reading.ts";
import type { AppendPlacement } from "./structured-writes.ts";

export const spanSchema = {
  type: "object", additionalProperties: false, required: ["type", "from", "to"],
  properties: { type: { type: "string", enum: [...APPEND_ALLOWED_MARKS] }, from: { type: "integer", minimum: 0 }, to: { type: "integer", minimum: 1 }, value: { type: "string" } },
};
export const bodyBlocksSchema = {
  type: "array", minItems: 1, description: "Colophon blocks. Text is literal; formatting uses spans (UTF-16 offsets). A parent is an earlier block's id or a live block handle. details text is its summary.",
  items: { type: "object", additionalProperties: false, properties: {
    kind: { type: "string", enum: [...WRITABLE_KINDS] }, text: { type: "string" }, spans: { type: "array", items: spanSchema },
    id: { type: "string" }, parent: { type: "string" }, checked: { type: "boolean" }, lang: { type: "string" },
  } },
};
const replyBlockProperties = {
  kind: { type: "string", enum: [...REPLY_BLOCK_KINDS] }, text: { type: "string" }, spans: { type: "array", items: spanSchema },
  objects: { type: "array", items: { type: "object", additionalProperties: false, required: ["offset", "seat"], properties: { offset: { type: "integer" }, seat: { type: "string" } } } },
  checked: { type: "boolean" }, lang: { type: "string" }, asset: { type: "string" }, alt: { type: "string" }, width: { type: "number" },
  name: { type: "string" }, bytes: { type: "integer" }, recommended: { type: "boolean" }, ordinal: { type: "integer" },
};
export const replyBlocksSchema = {
  type: "array", minItems: 1, description: "Flat Colophon reply blocks. Text is literal; use spans for formatting and objects for mentions. Replies do not support containers such as details.",
  items: { type: "object", additionalProperties: false, properties: {
    ...replyBlockProperties,
    caption: { type: "array", items: { type: "object", additionalProperties: false, properties: {
      ...replyBlockProperties, kind: { type: "string", enum: REPLY_BLOCK_KINDS.filter(kind => kind !== "image" && kind !== "file") },
    } } },
  } },
};

export const objectFields = (value: unknown, allowed: readonly string[], label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object. Nothing was written.`);
  const row = value as Record<string, unknown>;
  const unknown = Object.keys(row).filter(key => !allowed.includes(key));
  if (unknown.length) throw new Error(`${label}: unsupported fields ${unknown.join(", ")}. Nothing was written.`);
  return row;
};

export const bodyBlocks = (value: unknown, doc: Doc, placement: AppendPlacement) => {
  const blocks = parseBlocks(JSON.stringify(value));
  const typeOf = (handle: string) => blockReading(doc, handle)?.blockType ?? null;
  validateBlocks(blocks, typeOf, placement.parent === undefined ? null : typeOf(serializePositionId(placement.parent)),
    handle => { const row = blockReading(doc, handle); return row ? listDepthOf(doc, row.markerId) : 0; },
    placement.parent === undefined ? 0 : listDepthOf(doc, placement.parent));
  return blocks;
};

/** Shape validation at the JSON boundary; block vocabulary and containment stay in the reply builder. */
export const replyBlocks = (value: unknown, dir: string, seats: readonly string[], caption = false): ReplyInputBlock[] => {
  if (!Array.isArray(value) || (!caption && value.length === 0)) throw new Error("blocks must be a non-empty array. Nothing was written.");
  const blocks = value.map((value, i): ReplyInputBlock => {
    const row = objectFields(value, Object.keys(replyBlocksSchema.items.properties), `reply block ${i + 1}`);
    for (const key of ["kind", "text", "lang", "asset", "alt", "name"]) if (row[key] !== undefined && typeof row[key] !== "string") throw new Error(`${key} must be a string. Nothing was written.`);
    if (caption && (row.kind === "image" || row.kind === "file")) throw new Error("Captions cannot contain attachments. Nothing was written.");
    const text = (row.text ?? "") as string;
    if (row.spans !== undefined && !Array.isArray(row.spans)) throw new Error("spans must be an array. Nothing was written.");
    const spans = ((row.spans ?? []) as unknown[]).map(value => {
      const span = objectFields(value, ["type", "from", "to", "value"], "span");
      if (typeof span.type !== "string" || !Number.isInteger(span.from) || !Number.isInteger(span.to) || (span.value !== undefined && typeof span.value !== "string")) throw new Error("Invalid span. Nothing was written.");
      return span as unknown as ReplyInputBlock["spans"][number];
    });
    if (row.objects !== undefined && !Array.isArray(row.objects)) throw new Error("objects must be an array. Nothing was written.");
    const objects = ((row.objects ?? []) as unknown[]).map(value => {
      const object = objectFields(value, ["offset", "seat"], "mention");
      if (!Number.isInteger(object.offset) || typeof object.seat !== "string" || !seats.includes(object.seat)) throw new Error("A mention needs an integer offset and a seat granted or present in this record. Nothing was written.");
      return object as unknown as { offset: number; seat: string };
    });
    if (row.asset !== undefined) {
      if (typeof row.asset !== "string" || !/^assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(row.asset)) throw new Error("Invalid record asset. Nothing was written.");
      if (!existsSync(join(dir, row.asset)) || !statSync(join(dir, row.asset)).isFile()) throw new Error(`Asset not found: ${row.asset}. Nothing was written.`);
    }
    return { ...row, text, spans, objects, ...(row.caption === undefined ? {} : { caption: replyBlocks(row.caption, dir, seats, true) }) } as ReplyInputBlock;
  });
  // Use the same mention conversion as the editor, with no Markdown round trip.
  validateReplyBlocks(blocks);
  return parseMentions(blocks, seats);
};

export const structuredBody = (doc: Doc, changes?: ChangeSet) => bodyReadings(doc, changes).map(row => {
  const spans: { type: string; from: number; to: number; value?: string }[] = [];
  const active = new Map<string, typeof spans[number]>();
  // The LIVE projection, deliberately, even under a change set: the loop below pairs each inline
  // node with `row.inlineSegments[i]`, and a diff reading's shown tombstones are in the nodes but
  // (rightly) not in the segments, so pairing against them would shift every mark span after the
  // first removal. The diff travels as `row.changes`, which carries its own offsets.
  const inline = readBlockProjection(doc, row.markerId)?.block.inline ?? [];
  inline.forEach((node, i) => {
    const segment = row.inlineSegments[i]!;
    if (node.kind !== "text") { active.clear(); return; }
    for (const type of APPEND_ALLOWED_MARKS) {
      const value = node.attrs[type];
      if (value === undefined || value === false) { active.delete(type); continue; }
      const markValue = typeof value === "string" ? value : undefined, previous = active.get(type);
      if (previous?.to === segment.displayFrom && previous.value === markValue) previous.to = segment.displayTo;
      else {
        const span = { type, from: segment.displayFrom, to: segment.displayTo, ...(markValue === undefined ? {} : { value: markValue }) };
        spans.push(span); active.set(type, span);
      }
    }
  });
  const lang = attributesAt(doc, row.markerOffset)["lang"];
  return { handle: row.handle, kind: row.blockType, text: row.text, spans,
    ...(row.changes === undefined ? {} : { changes: row.changes }),
    ...(row.parent === undefined ? {} : { parent: serializePositionId(row.parent) }),
    ...(row.checked === undefined ? {} : { checked: row.checked }), ...(typeof lang === "string" ? { lang } : {}),
    ...(row.textOnly ? {} : { objects: row.inlineSegments.filter(s => s.object).map(s => ({ from: s.displayFrom, to: s.displayTo })) }),
  };
});

/** Reads expose the same spans field accepted by writes, including figure captions. */
const editableReply = (blocks: readonly ReplyBlock[]): ReplyInputBlock[] => blocks.map(({ marks, caption, ...block }) => ({
  ...block, spans: marks, ...(caption === undefined ? {} : { caption: editableReply(caption) }),
}));
export const structuredThreads = (doc: Doc) => readThreads(doc).map(thread => ({
  ...thread, replies: thread.replies.map(reply => ({ ...reply, blocks: editableReply(reply.blocks) })),
}));

/**
 * WHAT MOVED SINCE A READING, rather than the document (row 170).
 *
 * An agent working a record over time re-read the whole thing on every turn. Measured through
 * the live MCP door on 2026-09-23: one board's `view:"body"` is 385 KB, of which 373 KB is the
 * comment threads -- so scoping BLOCKS alone would have left almost all of the cost in place.
 * Turns are scoped here for that reason, not for symmetry.
 *
 * The comparison is a plain structural diff of the two readings rather than a seq filter, and
 * deliberately: neither `structuredBody` nor `structuredThreads` carries a seq, and threading one
 * through every row to save a replay would buy a little speed for a lot of new bookkeeping in the
 * one family (readings) this repo has already had to un-quadratic once.
 *
 * REMOVALS ARE NAMED, never merely absent. A changed-blocks-only answer cannot distinguish "this
 * block is unchanged" from "this block is gone", and an agent that cannot tell carries a stale
 * picture forward -- absence refusing rather than substituting (house law).
 */
export const movedSince = (before: Doc, now: Doc) => {
  const wasBlock = new Map(structuredBody(before).map(b => [b.handle, JSON.stringify(b)]));
  const nowBlocks = structuredBody(now);
  const live = new Set(nowBlocks.map(b => b.handle));
  const blocks = nowBlocks.filter(b => wasBlock.get(b.handle) !== JSON.stringify(b));
  const removed = [...wasBlock.keys()].filter(handle => !live.has(handle));

  const beforeThreads = structuredThreads(before);
  const wasReply = new Map<string, string>();
  for (const thread of beforeThreads) for (const reply of thread.replies) wasReply.set(reply.handle, JSON.stringify(reply));
  // A thread's OWN state (resolved, retracted, its anchor) moves independently of its replies,
  // so it is compared with the replies stripped -- otherwise a thread that was merely resolved
  // would either be missed or drag every reply it holds back across the wire.
  const wasThread = new Map(beforeThreads.map(t => [t.handle, JSON.stringify({ ...t, replies: [] })]));

  const threads = structuredThreads(now).flatMap(thread => {
    const replies = thread.replies.filter(r => wasReply.get(r.handle) !== JSON.stringify(r));
    const settled = wasThread.get(thread.handle) === JSON.stringify({ ...thread, replies: [] });
    return replies.length === 0 && settled ? [] : [{ ...thread, replies }];
  });

  return { blocks, removed, threads };
};
