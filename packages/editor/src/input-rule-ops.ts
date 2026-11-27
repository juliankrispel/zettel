// M2.5 Task 8, the op half. `matchInputRule` (input-rules.ts) decides WHAT a typed
// trigger means; this turns that decision into the model's own ops, as ONE list. The
// surface hands the list to `dispatch`, which commits it as one compound transaction —
// so the whole conversion is a single undo unit and one Cmd+Z gives the author back the
// literal characters they typed (the seam contract).
//
// Model-level and DOM-free, so every property worth pinning — the trigger really
// disappears, an ordered item really gets an `ordered-list` container, undo really
// returns the text — is answerable without a browser.
import {
  parsePositionId, spliceAt, turnInto, indent, addMark, marker, text, readingOf, defaultSchema,
  type Doc, type Op, type Allocator, type Schema,
} from "@zettel/model";
import { adjacentCompatibleLists, mergeListIntoOps, type ListFamily } from "@zettel/projection";
import type { InputRule } from "./input-rules.js";

// `list-item` is the child of BOTH list containers — what makes an item ordered is the
// container above it, not a different item type (see the default schema in
// packages/model/src/default-schema.ts). So the rule's `ordered-list-item` name maps
// here to a container choice, and nowhere else.
const containerFor = (blockType: "list-item" | "ordered-list-item" | "task-list-item"): string =>
  blockType === "ordered-list-item" ? "ordered-list" : "list";

const familyFor = (blockType: "list-item" | "ordered-list-item" | "task-list-item"): ListFamily =>
  blockType === "ordered-list-item" ? "ordered" : blockType === "task-list-item" ? "task" : "bullet";

type ListRule = Extract<InputRule, { kind: "block" }> & {
  readonly blockType: "list-item" | "ordered-list-item" | "task-list-item";
};

const isListRule = (rule: InputRule): rule is ListRule =>
  rule.kind === "block"
  && (rule.blockType === "list-item"
    || rule.blockType === "ordered-list-item"
    || rule.blockType === "task-list-item");

const resultTypeFor = (rule: Exclude<InputRule, { kind: "inline-code" }>): string =>
  rule.kind === "code"
    ? "code"
    : isListRule(rule)
      ? containerFor(rule.blockType)
      : rule.blockType;

/**
 * Build the ops that apply `rule` to the block containing `caretOffset`, plus the caret
 * position they leave behind — in POST-commit offsets, for `dispatch`'s `select`.
 *
 * Every op is computed against the SAME `doc` and anchored by position id, never by raw
 * offset (`spliceAt` resolves both its deletes and its insertion point to ids), so the
 * list composes in one transaction without the ops having to be applied in a particular
 * order to stay meaningful.
 *
 * The caret is reported rather than inferred because only this function knows how many
 * positions it removed before the caret (`consume`) and how many it put back (the list
 * container's marker). Leaving that to the mount's preserve-or-clamp fallback is what
 * put the caret in the NEXT block on a real record: with a sibling after the converted
 * paragraph the stale offset stays "valid", so nothing notices it now means something
 * else. Measured 2026-08-01 — `> ` off by one, a ```fence off by five.
 *
 * Returns null when the caret sits in no live block or the transition would violate
 * containment — a refusal, not a guess. Structural refusals happen before allocation.
 */
export const inputRuleOps = (
  doc: Doc,
  alloc: Allocator,
  rule: InputRule,
  caretOffset: number,
  schema: Schema = defaultSchema,
): { ops: Op[]; select: { lo: number; hi: number } } | null => {
  const reading = readingOf(doc);
  const span = reading.blockSpanAt(caretOffset);
  if (span === null) return null;
  const markerId = parsePositionId(span.key);
  const info = reading.blockInfo(markerId);
  if (info === null) return null;
  const markerOffset = span.contentStart - 1;

  if (rule.kind === "inline-code") {
    const ops: Op[] = [];
    const open = span.contentStart + rule.open;
    const close = span.contentStart + rule.close;
    ops.push(spliceAt(doc, close, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
    ops.push(spliceAt(doc, open, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
    ops.push(spliceAt(doc, close + 1, 0, [text(alloc.alloc(1)[0]!, " ")]));
    ops.push(addMark(doc, open + 1, close, "code", alloc.alloc(1)[0]!, true, undefined, schema));
    const caret = caretOffset - 2 + 1; // two backticks removed, one plain space inserted
    return { ops, select: { lo: caret, hi: caret } };
  }

  const upgradesExistingItem = info.type === "list-item"
    && rule.kind === "block"
    && rule.blockType === "task-list-item";
  if (info.type === "list-item" && !upgradesExistingItem) return null;
  if (!upgradesExistingItem && reading.hasChildren(markerId)) return null;

  if (!upgradesExistingItem) {
    const parentType = info.parent === "root"
      ? "root"
      : reading.blockInfo(info.parent)?.type;
    if (parentType === undefined) return null;
    if (!schema.canContain(parentType, resultTypeFor(rule))) return null;
  }

  const ops: Op[] = [];

  // The trigger characters themselves, deleted from the block's start. They are the
  // only thing consumed: text the author had already typed to the caret's right stays.
  if (rule.consume > 0) {
    ops.push(spliceAt(doc, span.contentStart, rule.consume, undefined, undefined, undefined, alloc.alloc(1)[0]!));
  }

  // The block's content start, which is where the author goes on typing. Unchanged by
  // the consume (it deletes what follows this offset) and by turnInto/indent (marks
  // move nothing); a list container's marker, spliced in BEFORE the block, shifts it +1.
  const caretAt = (shift: number) => ({ lo: span.contentStart + shift, hi: span.contentStart + shift });

  if (rule.kind === "code") {
    ops.push(turnInto(doc, markerId, "code", alloc.alloc(1)[0]!));
    if (rule.lang !== undefined) {
      // `lang` rides as a mark over the marker's own position, exactly as `blockType`
      // and `parent` do — segment.ts reads all three through `attributesAt`. NOTE: no
      // renderer reads it yet (BlockNode carries no attrs), so today this is written
      // for the SERIALIZER, which reads the Doc rather than the projection. Recorded
      // rather than dropped: a fence whose language the author typed and the record
      // silently forgot is the kind of loss that is invisible until export.
      ops.push(addMark(doc, markerOffset, markerOffset + 1, "lang", alloc.alloc(1)[0]!, rule.lang, undefined, schema));
    }
    return { ops, select: caretAt(0) };
  }

  if (!isListRule(rule)) {
    ops.push(turnInto(doc, markerId, rule.blockType, alloc.alloc(1)[0]!));
    return { ops, select: caretAt(0) };
  }

  const checked = rule.blockType === "task-list-item" ? rule.checked ?? false : undefined;
  if (upgradesExistingItem) {
    if (checked !== undefined) ops.push(addMark(doc, markerOffset, markerOffset + 1, "checked", alloc.alloc(1)[0]!, checked, undefined, schema));
    return { ops, select: caretAt(0) };
  }
  const family = familyFor(rule.blockType);
  const neighbors = adjacentCompatibleLists(doc, markerId, family, schema);
  const listId = neighbors.previous ?? alloc.alloc(1)[0]!;
  const listType = containerFor(rule.blockType);
  if (neighbors.previous === null) {
    ops.push(spliceAt(doc, markerOffset, 0, [
      info.parent === "root"
        ? marker(listId, listType)
        : marker(listId, listType, {}, info.parent),
    ]));
  }
  ops.push(turnInto(doc, markerId, "list-item", alloc.alloc(1)[0]!));
  ops.push(indent(doc, markerId, listId, alloc.alloc(1)[0]!));
  if (neighbors.previous === null && rule.blockType === "ordered-list-item" && rule.start !== undefined) {
    // The container is minted by this same compound transaction, so addMark(doc, ...)
    // cannot address it by a pre-transaction offset. Exact id anchors can: once the splice
    // lands they cover precisely the new marker, independent of its eventual offset.
    ops.push({
      op: "mark",
      markOp: {
        id: alloc.alloc(1)[0]!,
        type: "start",
        action: "add",
        start: { ref: listId, bias: "before" },
        end: { ref: listId, bias: "after" },
        value: rule.start,
      },
    });
  }
  if (checked !== undefined) ops.push(addMark(doc, markerOffset, markerOffset + 1, "checked", alloc.alloc(1)[0]!, checked, undefined, schema));
  for (const following of neighbors.following) ops.push(...mergeListIntoOps(doc, following, listId, alloc, schema));
  return { ops, select: caretAt(neighbors.previous === null ? 1 : 0) };
};
