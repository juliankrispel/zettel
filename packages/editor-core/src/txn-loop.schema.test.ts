// The loop reads its block and mark vocabulary from the schema it is given: it repairs a
// blockless doc with the schema's text block, and undo/redo rebuild a mark with the schema's
// edge rule rather than the default one.
import { describe, expect, test } from "vitest";
import {
  addMark, removeMark, attributesAt, createSchema, defineBlock, defineMark, doc, marker, pid,
  spliceAt, text, tx, type Doc,
} from "@zettel/model";
import { createTxnLoop } from "@zettel/test-islands/bound";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";

const defaultSchema = schemaOf(kit);

const lineSchema = createSchema({ name: "t", version: 1, textBlock: "line", use: defineBlock("line") });

// A schema whose "pin" mark does not grow when text is typed at its edges. Under the default
// schema "pin" is undeclared, and an undeclared mark expands.
const pinSchema = createSchema({
  name: "pins", version: 1, textBlock: "paragraph",
  use: [defineBlock("paragraph"), defineMark("pin", { expands: false })],
});

const liveMarkerTypes = (d: Doc): string[] => {
  const out: string[] = [];
  for (const r of d.store.runs()) if (r.kind === "marker" && !r.deleted) out.push(r.markerType);
  return out;
};

// Offsets: the marker is 0, "hello world" is 1..11, so [1, 6) is "hello" and 6 is its end.
const seed = (type: string): Doc => doc(marker(pid("seed", 0), type), text(pid("seed", 1), "hello world"));

describe("createTxnLoop takes a schema", () => {
  test("a doc left with no block is repaired with the schema's text block", () => {
    const loop = createTxnLoop(doc(marker(pid("seed", 0), "line")), { peer: "user", schema: lineSchema });
    loop.commit(tx({ origin: "user", peer: "user" }, spliceAt(loop.getDoc(), 0, 1, undefined, undefined, undefined, loop.alloc.alloc(1)[0]!)), "edit");
    expect(liveMarkerTypes(loop.getDoc())).toEqual(["line"]);
  });

  test("a seed that arrives with no block is repaired with the schema's text block", () => {
    const loop = createTxnLoop(doc(), { peer: "user", schema: lineSchema });
    expect(liveMarkerTypes(loop.getDoc())).toEqual(["line"]);
  });

  test("the loop exposes its schema", () => {
    expect(createTxnLoop(seed("line"), { schema: lineSchema }).schema).toBe(lineSchema);
  });

  test("without a schema the loop reads the default one", () => {
    expect(createTxnLoop(seed("paragraph")).schema).toBe(defaultSchema);
  });

  test("redo rebuilds a mark with the loop's edge rule: typing at its end does not grow it", () => {
    const loop = createTxnLoop(seed("paragraph"), { peer: "user", schema: pinSchema });
    const pin = addMark(loop.getDoc(), 1, 6, "pin", loop.alloc.alloc(1)[0]!, true, undefined, pinSchema);
    loop.commit(tx({ origin: "user", peer: "user" }, pin), "edit");
    expect(loop.undoRedo("undo")).toBe(true);
    expect(attributesAt(loop.getDoc(), 1).pin).toBeUndefined();
    expect(loop.undoRedo("redo")).toBe(true);
    expect(attributesAt(loop.getDoc(), 5).pin).toBe(true);
    loop.commit(tx({ origin: "user", peer: "user" }, spliceAt(loop.getDoc(), 6, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    expect(attributesAt(loop.getDoc(), 6).pin).toBeUndefined();
  });

  test("undo rebuilds a removed mark with the loop's edge rule: typing at its end does not grow it", () => {
    const loop = createTxnLoop(seed("paragraph"), { peer: "user", schema: pinSchema });
    const pin = addMark(loop.getDoc(), 1, 6, "pin", loop.alloc.alloc(1)[0]!, true, undefined, pinSchema);
    loop.commit(tx({ origin: "user", peer: "user" }, pin), "edit");
    loop.commit(tx({ origin: "user", peer: "user" }, removeMark(loop.getDoc(), 1, 6, "pin", loop.alloc.alloc(1)[0]!, undefined, pinSchema)), "edit");
    expect(attributesAt(loop.getDoc(), 1).pin).toBeUndefined();
    expect(loop.undoRedo("undo")).toBe(true);
    expect(attributesAt(loop.getDoc(), 5).pin).toBe(true);
    loop.commit(tx({ origin: "user", peer: "user" }, spliceAt(loop.getDoc(), 6, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    expect(attributesAt(loop.getDoc(), 6).pin).toBeUndefined();
  });
});
