import { createHash } from "node:crypto";
import { APPEND_ALLOWED_MARKS, classifyRecord, type Client, type TxnFile } from "@zettel/collaboration";
import { addMark, removeMark, attributesAt, indent, isDeleted, marker, materialize, offsetOf, positionIdAt, serializePositionId, spliceAt, text, tx, type Doc, type Op } from "@zettel/model";
import { canContain } from "@zettel/projection";
import { textDiffHunks } from "@zettel/text-diff";
import { viewsOf } from "./epoch-keys.ts";
import { readDir, withTxnMessage } from "./doc-io.ts";
import { bodyReadings, blockReading, recordRangeIn, type BlockReading } from "./reading.ts";
import { requireHandle } from "./handles.ts";
import { objectFields } from "./mcp-blocks.ts";
import { alreadyApplied, currentReading, liveTargetText, quotedTarget, resolveReading, spanToken, validTxns, targetFullyDeleted, tokenTarget, touchingAgents, type EditTarget } from "./structured-writes.ts";
import { revisionAnchorImpacts } from "./block-marks.ts";

const string = (value: unknown, name: string): string => {
  if (typeof value !== "string") throw new Error(`${name} must be a string. Nothing was written.`);
  return value;
};
const blockAt = (doc: Doc, dir: string, handle: unknown): BlockReading => {
  const target = requireHandle(doc, dir, string(handle, "block"), { accept: ["block"], door: "edit", surface: "mcp" });
  if (target.kind !== "block") throw new Error("edit requires a body block");
  return target.reading;
};
const boundary = (text: string, at: number): boolean => at === 0 || at === text.length
  || !(text.charCodeAt(at - 1) >= 0xd800 && text.charCodeAt(at - 1) <= 0xdbff && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff);

type Mark = { type: string; remove: boolean; value?: string };
/** One saved reading, one atomic write. The CLI's snapshot-addressing and stale checks own the text semantics. */
export const editBlocks = (c: Client, dir: string, args: Record<string, unknown>, keysRoot?: string) => {
  const files = readDir(dir), access = { dir, keysRoot };
  const cls = classifyRecord(files.txns);
  const readable = cls.kind === "signed" && cls.regime === "sealed" ? viewsOf(dir, keysRoot!)!.txns : files.txns;
  const changes = cls.kind === "signed" ? readable.filter(file => cls.valid.has(file.name)) : readable;
  const reading = resolveReading(files.baseJson, files.txns, string(args.reading, "reading"), access);
  if (!Array.isArray(args.edits) || !args.edits.length) throw new Error("edits must be a non-empty array. Nothing was written.");
  if (args.requireFresh !== undefined && typeof args.requireFresh !== "boolean") throw new Error("requireFresh must be boolean");
  const source = materialize(reading.doc);
  const entries = args.edits.map((value, i) => {
    const row = objectFields(value, ["block", "old", "at", "expect", "from", "to", "new", "mark"], `edit ${i + 1}`);
    const hasRange = row.from !== undefined || row.to !== undefined;
    if ([row.at !== undefined, row.old !== undefined, hasRange].filter(Boolean).length !== 1) throw new Error("Choose one edit address: {at}, {block,old}, or {block,from,to}. Nothing was written.");
    if (row.at !== undefined && row.block !== undefined) throw new Error("at replaces block. Nothing was written.");
    if (row.at === undefined && row.expect !== undefined) throw new Error("expect belongs to at. Nothing was written.");
    let target: EditTarget;
    if (row.at !== undefined) {
      target = tokenTarget(files.baseJson, files.txns, string(row.at, "at"), row.expect === undefined ? null : string(row.expect, "expect"), access);
      if (target.reading.token !== reading.token) throw new Error("Every edit must use the supplied reading. Nothing was written.");
    } else {
      const block = blockAt(reading.doc, dir, row.block);
      if (!hasRange) target = quotedTarget(reading, block, string(row.old, "old"));
      else {
        const from = row.from as number, to = row.to as number;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > block.text.length
          || !boundary(block.text, from) || !boundary(block.text, to)) throw new Error("Invalid UTF-16 range. Nothing was written.");
        if (block.inlineSegments.some(s => s.object && s.displayFrom < from && from < s.displayTo)) throw new Error("Cannot insert inside an inline object. Nothing was written.");
        const range = recordRangeIn(block, from, to);
        if (!range) throw new Error("An edit cannot cross an inline object. Nothing was written.");
        const start = block.from + range.from, end = block.from + range.to;
        target = { reading, from: start, to: end, oldText: source.slice(start, end), span: start === end ? "" : spanToken(reading.token, reading.doc, start, end) };
      }
    }
    if (!boundary(source, target.from) || !boundary(source, target.to)) throw new Error("An edit cannot split a Unicode character. Nothing was written.");
    if ((row.new !== undefined) === (row.mark !== undefined)) throw new Error("Choose new text or a mark, never both. Nothing was written.");
    let mark: Mark | undefined;
    if (row.mark !== undefined) {
      const m = objectFields(row.mark, ["type", "value", "remove"], "mark");
      const type = string(m.type, "mark.type");
      if (!APPEND_ALLOWED_MARKS.has(type as never) || target.from === target.to) throw new Error("Choose a supported inline mark and a non-empty range. Nothing was written.");
      if (m.remove !== undefined && typeof m.remove !== "boolean") throw new Error("mark.remove must be boolean");
      if (m.value !== undefined && (type !== "link" || m.remove === true)) throw new Error("Only adding a link takes value. Nothing was written.");
      const value = m.value === undefined ? undefined : string(m.value, "mark.value");
      if (type === "link" && m.remove !== true && !value) throw new Error("A link needs a destination. Nothing was written.");
      mark = { type, remove: m.remove === true, ...(value === undefined ? {} : { value }) };
    }
    const next = row.new === undefined ? undefined : string(row.new, "new");
    return { target, next, mark, index: i + 1 };
  });
  // Mixing overlapping replacements/marks is ambiguous about whether formatting targets old or new text.
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
    const a = entries[i]!.target, b = entries[j]!.target;
    if (a.from < b.to && b.from < a.to || a.from === a.to && b.from <= a.from && a.from <= b.to || b.from === b.to && a.from <= b.from && b.from <= a.to)
      throw new Error(`Edits ${i + 1} and ${j + 1} overlap. Send distinct ranges or make separate calls. Nothing was written.`);
  }
  // The whole request is one transaction. Remember its identity so a retried multi-edit
  // insertion cannot duplicate text (the single-edit shape matcher cannot match a batch).
  const request = `edit:${createHash("sha256").update(JSON.stringify([c.agent, reading.token, entries.map(e => ({
    from: e.target.from, to: e.target.to, next: e.next, mark: e.mark,
  }))])).digest("hex")}`;
  if (args.requireFresh !== true && validTxns(changes).some(({ env }) => env.agent === c.agent && env.meta.message === request)) return { file: null, result: { alreadyApplied: entries.map(e => e.index) } };
  const dropped: number[] = [], live: typeof entries = [];
  for (const entry of entries) {
    const { target, next } = entry;
    const block = bodyReadings(reading.doc).find(row => row.from <= target.from && target.to <= row.to)!;
    if (!block || !blockReading(c.doc, block.handle)) throw new Error("The edited block is no longer live. Nothing was written.");
    if (args.requireFresh === true) {
      // ponytail: gap freshness uses the whole reading; narrow to adjacent anchors if unrelated edits cause needless retries.
      const touched = target.from === target.to
        ? currentReading(files.baseJson, files.txns, c.doc, access).token !== reading.token
        : touchingAgents(changes, target, c.doc).length > 0;
      if (touched) throw new Error("The target changed since your reading. Read again or omit requireFresh to merge. Nothing was written.");
    }
    if (next !== undefined && (next === target.oldText || alreadyApplied(changes, target, next))) { dropped.push(entry.index); continue; }
    if (target.from !== target.to && targetFullyDeleted(c.doc, target)) throw new Error("The named text is no longer live. Read again. Nothing was written.");
    live.push(entry);
  }
  if (!live.length) return { file: null, result: { alreadyApplied: dropped } };
  const before = c.doc;
  const replaced = live.filter(e => e.next !== undefined).map(e => ({ edit: e.index, text: liveTargetText(c.doc, e.target) }));
  const file = c.edit((_doc, alloc) => tx({ origin: "edit", agent: c.agent }, ...live.flatMap<Op>(({ target, next, mark }) => {
    if (mark) return [mark.remove
      ? removeMark(target.reading.doc, target.from, target.to, mark.type, alloc.alloc(1)[0]!)
      : addMark(target.reading.doc, target.from, target.to, mark.type, alloc.alloc(1)[0]!, mark.value)];
    return textDiffHunks(target.oldText, next!).map(h => spliceAt(target.reading.doc, target.from + h.oldStart, h.deleteCount,
      h.insertText ? [text(alloc.alloc(h.insertText.length)[0]!, h.insertText)] : undefined, undefined, undefined, h.deleteCount ? alloc.alloc(1)[0]! : undefined));
  })), "edit/mcp", Date.now());
  // A losing mark must not be reported as success. Like liveness, mark ownership uses seat ordering.
  for (const { target, mark } of live) if (mark) for (let i = target.from; i < target.to; i++) {
    const id = positionIdAt(reading.doc, i), at = offsetOf(c.doc, id);
    if (at === null || isDeleted(c.doc, id)) continue;
    const actual = attributesAt(c.doc, at)[mark.type];
    if (mark.remove ? actual !== undefined && actual !== false : actual !== (mark.value ?? true)) throw new Error("Formatting is held by another seat. Ask its author or a higher-ranked member to change it. Nothing was written.");
  }
  return { file: withTxnMessage(file, request), result: { edited: live.map(e => e.index), alreadyApplied: dropped, replaced, affectedThreads: revisionAnchorImpacts(before, c.doc) } };
};

/** Wrap a contiguous set of siblings by reparenting their markers; text and comment anchors stay put. */
export const wrapBlocks = (c: Client, dir: string, args: Record<string, unknown>, keysRoot?: string): TxnFile => {
  const files = readDir(dir);
  if (currentReading(files.baseJson, files.txns, c.doc, { dir, keysRoot }).token !== string(args.reading, "reading")) throw new Error("The record changed. Read again before wrapping blocks. Nothing was written.");
  const title = string(args.title, "title");
  if (!title.trim()) throw new Error("A collapsible needs a title. Nothing was written.");
  if (!Array.isArray(args.blocks) || !args.blocks.length) throw new Error("blocks must name one or more sibling handles. Nothing was written.");
  const selected = args.blocks.map(h => blockAt(c.doc, dir, h)).sort((a, b) => a.markerOffset - b.markerOffset);
  if (new Set(selected.map(b => b.handle)).size !== selected.length) throw new Error("Duplicate block handle. Nothing was written.");
  const first = selected[0]!, parent = first.parent, parentName = parent === undefined ? undefined : serializePositionId(parent);
  const parentType = parentName === undefined ? "root" : blockReading(c.doc, parentName)?.blockType;
  if (!parentType || !canContain(parentType, "details") || selected.some(b => (b.parent === undefined ? undefined : serializePositionId(b.parent)) !== parentName || !canContain("details", b.blockType))) throw new Error("Choose siblings that can be contained in details. Nothing was written.");
  const siblings = bodyReadings(c.doc).filter(b => (b.parent === undefined ? undefined : serializePositionId(b.parent)) === parentName);
  const start = siblings.findIndex(b => b.handle === first.handle);
  if (selected.some((b, i) => siblings[start + i]?.handle !== b.handle)) throw new Error("Choose consecutive sibling blocks. Nothing was written.");
  let handle = "";
  const file = c.edit((doc, alloc) => {
    const id = alloc.alloc(1)[0]!; handle = serializePositionId(id);
    return tx({ origin: "wrap", agent: c.agent },
      spliceAt(doc, first.markerOffset, 0, [marker(id, "details", {}, parent), text(alloc.alloc(title.length)[0]!, title)]),
      ...selected.map(b => indent(doc, b.markerId, id, alloc.alloc(1)[0]!)));
  }, "wrap/mcp", Date.now());
  if (selected.some(b => { const now = blockReading(c.doc, b.handle); return !now?.parent || serializePositionId(now.parent) !== handle; })) throw new Error("A block's parent is held by another seat. Ask its author or a higher-ranked member to wrap it. Nothing was written.");
  return file;
};
