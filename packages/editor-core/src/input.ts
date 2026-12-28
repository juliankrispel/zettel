import { spliceAt, text, marker, tx, positionCount, positionIdAt, offsetOf, attributesAt, liveLength, ROOT, blockTypeAt, parentAt, indent, setIslandAttr, type Doc, type Allocator, type Transaction, type PositionId, type Run, type MarkerRun, type Schema, type Op } from "@zettel/model";

// AN ISLAND OWNS ITS LINE: no edit planned here puts text, or another block's content, next to an
// island. A line that already holds both is left as it is.

/** The kind of the live run at position `o`; null outside the doc. */
export const kindAt = (doc: Doc, o: number): Run["kind"] | null =>
  o < 0 || o >= positionCount(doc) ? null : doc.store.runsFrom(positionIdAt(doc, o))[Symbol.iterator]().next().value?.kind ?? null;

// The offsets of the first and last live markers in [lo, hi); null when it holds none.
const markersIn = (doc: Doc, lo: number, hi: number): { first: number; last: number } | null => {
  let at: number | undefined, first: number | undefined, last = -1;
  if (hi > lo) for (const r of doc.store.runsFrom(positionIdAt(doc, lo))) {
    if (r.deleted === true) continue;
    at ??= offsetOf(doc, r.kind === "text" ? r.startId : r.id)!;
    if (at >= hi) break;
    if (r.kind === "marker" && at >= lo) { first ??= at; last = at; }
    at += liveLength(r);
  }
  return first === undefined ? null : { first, last };
};

/** The marker a delete of `[lo, hi)` keeps, so that it joins nothing to an island: with an island
 *  just after the span and content just before it, the span's last marker ("after"); with an
 *  island just before and content just after, its first ("before"). Null when the delete brings no
 *  island next to content, an empty block's included. */
export const keptMarker = (doc: Doc, lo: number, hi: number): { at: number; island: "after" | "before" } | null => {
  const markers = markersIn(doc, lo, hi);
  if (markers === null) return null;
  const before = kindAt(doc, lo - 1), after = kindAt(doc, hi);
  const content = (k: Run["kind"] | null): boolean => k !== null && k !== "marker";
  if (after === "island" && content(before)) return { at: markers.last, island: "after" };
  if (before === "island" && content(after)) return { at: markers.first, island: "before" };
  return null;
};

const key = (id: PositionId): string => `${id.peer}:${id.counter}`;

// A block's parent and type as the projection reads them: the marks over its marker first.
const parentOf = (doc: Doc, off: number, run: MarkerRun): PositionId | undefined => {
  const p = parentAt(doc, off);
  return p === "root" ? undefined : p ?? run.parent;
};

interface Remade { readonly type: string; readonly attrs: readonly [string, unknown][]; readonly parent: PositionId | number | undefined; readonly children: readonly PositionId[] }

/** A BLOCK STAYS AROUND WHAT IT HOLDS: the blocks a delete of `[lo, hi)` takes the marker of while
 *  blocks they hold stay, each to be made again with its type, attributes and parent, those blocks
 *  moved into it. They go just before the first block that stays (`at`); `parent` is an index
 *  into `blocks` for a parent that is made again too. Only a block whose definition `stays` is made
 *  again; any other lets what it holds go. `kept` is a marker the delete keeps. Null when there are
 *  none. */
const remadeAround = (doc: Doc, schema: Schema, lo: number, hi: number, kept: number | undefined): { at: number; blocks: readonly Remade[] } | null => {
  if (hi <= lo || markersIn(doc, lo, hi) === null) return null;
  const taken: { run: MarkerRun; off: number; parent: PositionId | undefined; children: PositionId[]; at?: number }[] = [];
  const index = new Map<string, number>();
  const inside = new Set<string>();
  let at: number | undefined;
  for (const r of doc.store.runsFrom(positionIdAt(doc, lo))) {
    if (r.deleted === true) continue;
    at ??= offsetOf(doc, r.kind === "text" ? r.startId : r.id)!;
    if (r.kind === "marker" && at !== kept) {
      const parent = parentOf(doc, at, r);
      if (at < hi) {
        index.set(key(r.id), taken.length);
        taken.push({ run: r, off: at, parent, children: [] });
        inside.add(key(r.id));
      } else {
        if (parent === undefined || !inside.has(key(parent))) break;
        inside.add(key(r.id));
        const i = index.get(key(parent));
        if (i !== undefined) { taken[i]!.children.push(r.id); taken[i]!.at ??= at; }
      }
    }
    at += liveLength(r);
  }
  const made = taken.map(() => false);
  for (let i = taken.length - 1; i >= 0; i--) {
    const t = taken[i]!;
    const type = blockTypeAt(doc, t.off) ?? t.run.markerType;
    if (schema.block(type)?.stays !== true || (t.children.length === 0 && !taken.some((c, j) => j > i && made[j] && c.parent !== undefined && key(c.parent) === key(t.run.id)))) continue;
    made[i] = true;
  }
  let first: number | undefined;
  for (const [i, t] of taken.entries()) if (made[i] && t.at !== undefined) first = Math.min(first ?? t.at, t.at);
  if (first === undefined) return null;
  const order = taken.flatMap((_, i) => made[i] ? [i] : []);
  const parentFor = (p: PositionId | undefined): PositionId | number | undefined => {
    const i = p === undefined ? undefined : index.get(key(p));
    return i !== undefined && made[i] ? order.indexOf(i) : p;
  };
  const blocks = order.map((i) => {
    const t = taken[i]!, type = blockTypeAt(doc, t.off) ?? t.run.markerType, attrs = attributesAt(doc, t.off);
    return { type, attrs: schema.attrNamesOf(type).filter((n) => Object.hasOwn(attrs, n)).map((n): [string, unknown] => [n, attrs[n]]), parent: parentFor(t.parent), children: t.children };
  });
  return { at: first, blocks };
};

const remake = (doc: Doc, alloc: Allocator, around: { at: number; blocks: readonly Remade[] }): Op[] => {
  const ids = around.blocks.map(() => alloc.alloc(1)[0]!);
  const parent = (p: PositionId | number | undefined): PositionId | undefined => typeof p === "number" ? ids[p] : p;
  return [
    spliceAt(doc, around.at, 0, around.blocks.map((b, i) => marker(ids[i]!, b.type, {}, parent(b.parent)))),
    ...around.blocks.flatMap((b, i) => [
      ...b.attrs.map(([name, value]) => setIslandAttr(ids[i]!, name, value, alloc.alloc(1)[0]!)),
      ...b.children.map((child) => indent(doc, child, ids[i]!, alloc.alloc(1)[0]!)),
    ]),
  ];
};

const markerOf = (doc: Doc, id: PositionId): MarkerRun | undefined => {
  const run = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
  return run?.kind === "marker" ? run : undefined;
};

const blockOf = (doc: Doc, o: number): { run: MarkerRun; off: number } | null => {
  const id = o < 0 ? null : doc.store.blockAt(o + 1);
  const run = id === null ? undefined : markerOf(doc, id);
  return run === undefined ? null : { run, off: offsetOf(doc, id!)! };
};

/** The block that inline content inserted at `lo`, with `[lo, hi)` deleted, needs so as not to land
 *  next to an island: null when it lands beside none, or beside an island that already has
 *  something else on that side. */
export const lineBeside = (doc: Doc, schema: Schema, lo: number, hi: number): { first: boolean; type: string; parent: PositionId | undefined } | null => {
  const edge = (k: Run["kind"] | null): boolean => k === null || k === "marker";
  const before = kindAt(doc, lo - 1), after = kindAt(doc, hi);
  const island = before === "island" && edge(after) ? lo - 1 : after === "island" && edge(before) ? hi : null;
  const line = island === null ? null : blockOf(doc, island);
  if (island === null || line === null) return null;
  const parent = line.run.parent;
  const parentType = parent === undefined ? ROOT : markerOf(doc, parent)?.markerType ?? ROOT;
  return { first: island === lo - 1, type: schema.canContain(parentType, schema.textBlock) ? schema.textBlock : line.run.markerType, parent };
};

const besideIsland = (doc: Doc, alloc: Allocator, schema: Schema, lo: number, hi: number, build: () => Run[]): { content: Run[]; shift: number } => {
  const line = lineBeside(doc, schema, lo, hi);
  const opened = line?.first ? marker(alloc.alloc(1)[0]!, line.type, {}, line.parent) : undefined;
  const content = build();
  if (line === null || content.length === 0) return { content, shift: 0 };
  return opened ? { content: [opened, ...content], shift: 1 } : { content: [...content, marker(alloc.alloc(1)[0]!, line.type, {}, line.parent)], shift: 0 };
};

export interface SplitSibling { readonly type: string; readonly parent?: PositionId }

export type Intent =
  | { kind: "replace"; lo: number; hi: number; text: string }
  | { kind: "paste"; lo: number; hi: number; text: string; sibling?: SplitSibling }
  | { kind: "delete"; lo: number; hi: number }
  | { kind: "split"; lo: number; hi: number };

/** Pure intent -> transaction planner. Returns null for any no-op or out-of-bounds span. */
export const planEdit = (
  doc: Doc,
  alloc: Allocator,
  intent: Intent,
  group: string | undefined,
  schema: Schema,
): { txn: Transaction; caretAfter: number } | null => {
  const meta = group ? { origin: "user", peer: alloc.peer, undoGroup: group } : { origin: "user", peer: alloc.peer };
  const count = positionCount(doc);
  const asked = intent as { lo: number; hi: number };
  if (asked.lo < 0 || asked.hi < asked.lo || asked.hi > count) return null;
  const keep = keptMarker(doc, asked.lo, asked.hi);
  const [lo, hi, restLo, restHi] = keep === null ? [asked.lo, asked.hi, 0, 0]
    : keep.island === "after" ? [asked.lo, keep.at, keep.at + 1, asked.hi] : [keep.at + 1, asked.hi, asked.lo, keep.at];
  const rest = restHi > restLo ? [spliceAt(doc, restLo, restHi - restLo, undefined, undefined, undefined, alloc.alloc(1)[0]!)] : [];
  const base = keep?.island === "before" ? lo - (restHi - restLo) : lo;
  const del = hi - lo;
  const lid = del > 0 ? alloc.alloc(1)[0]! : undefined;
  const around = remadeAround(doc, schema, asked.lo, asked.hi, keep?.at);
  const planned = (content: Run[], caretAfter: number): { txn: Transaction; caretAfter: number } | null =>
    content.length === 0 && del === 0 && rest.length === 0 ? null : {
      txn: tx(meta, ...(content.length === 0 && del === 0 ? [] : [spliceAt(doc, lo, del, content.length ? content : undefined, undefined, undefined, lid)]), ...rest, ...(around === null ? [] : remake(doc, alloc, around))),
      caretAfter,
    };

  switch (intent.kind) {
    case "replace": {
      const { content, shift } = besideIsland(doc, alloc, schema, lo, hi, () => intent.text.length ? [text(alloc.alloc(intent.text.length)[0]!, intent.text)] : []);
      return planned(content, base + shift + intent.text.length);
    }
    case "paste": {
      const lines = intent.text.replace(/\r\n?/g, "\n").split("\n");
      let inserted = 0;
      const placed = besideIsland(doc, alloc, schema, lo, hi, () => {
        const content: Run[] = [];
        for (const [i, line] of lines.entries()) {
          if (i > 0) {
            const id = alloc.alloc(1)[0]!;
            content.push(intent.sibling
              ? marker(id, intent.sibling.type, {}, intent.sibling.parent)
              : marker(id, schema.textBlock));
            inserted += 1;
          }
          if (line.length > 0) {
            content.push(text(alloc.alloc(line.length)[0]!, line));
            inserted += line.length;
          }
        }
        return content;
      });
      return planned(placed.content, base + placed.shift + inserted);
    }
    case "delete":
      return planned([], base);
    case "split":
      return planned([marker(alloc.alloc(1)[0]!, schema.textBlock)], base + 1);
  }
};

/** Maps a beforeinput `inputType` (+ payload + `[lo, hi)` model span + block `multiline`) to a
 *  `planEdit` `Intent`, or null for unsupported input types. */
export const intentOf = (inputType: string, data: string | null, lo: number, hi: number, multiline: boolean): Intent | null => {
  switch (inputType) {
    case "insertText":
    case "insertReplacementText":
      return data !== null ? { kind: "replace", lo, hi, text: data } : null;
    case "insertFromPaste":
    case "insertFromPasteAsQuotation":
      return data ? { kind: "paste", lo, hi, text: data } : null;
    case "deleteByCut":
    case "deleteContentBackward":
    case "deleteContentForward":
    case "deleteWordBackward":
    case "deleteWordForward":
    case "deleteHardLineBackward":
    case "deleteHardLineForward":
    case "deleteSoftLineBackward":
    case "deleteSoftLineForward":
      return { kind: "delete", lo, hi };
    case "insertParagraph":
      return multiline ? { kind: "replace", lo, hi, text: "\n" } : { kind: "split", lo, hi };
    case "insertLineBreak":
      return multiline ? { kind: "replace", lo, hi, text: "\n" } : null;
    default:
      return null;
  }
};

/** True iff every offset in `[lo, hi)` currently carries `markType === true`. */
export const rangeFullyMarked = (doc: Doc, lo: number, hi: number, markType: string): boolean => {
  if (hi <= lo) return false;
  for (let o = lo; o < hi; o++) {
    if (attributesAt(doc, o)[markType] !== true) return false;
  }
  return true;
};

/** Whether an inputType belongs to an active IME composition. */
export const isComposition = (inputType: string): boolean =>
  inputType.startsWith("insertComposition") || inputType === "deleteCompositionText";
