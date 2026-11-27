// The two engines read their block and mark vocabulary from the schema they are given: the loop
// repairs a blockless doc with the schema's text block, and both engines' undo/redo rebuild a
// mark with the schema's edge rule rather than the default one.
import { describe, expect, test } from "vitest";
import {
  addMark, removeMark, attributesAt, createSchema, defaultSchema, defineBlock, defineMark, doc, marker, pid,
  spliceAt, text, tx, type Doc, type Schema,
} from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";
import { createStore } from "./store.js";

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
    const loop = createTxnLoop(doc(marker(pid("seed", 0), "line")), { agent: "user", schema: lineSchema });
    loop.commit(tx({ origin: "user", agent: "user" }, spliceAt(loop.getDoc(), 0, 1, undefined, undefined, undefined, loop.alloc.alloc(1)[0]!)), "edit");
    expect(liveMarkerTypes(loop.getDoc())).toEqual(["line"]);
  });

  test("a seed that arrives with no block is repaired with the schema's text block", () => {
    const loop = createTxnLoop(doc(), { agent: "user", schema: lineSchema });
    expect(liveMarkerTypes(loop.getDoc())).toEqual(["line"]);
  });

  test("the loop exposes its schema", () => {
    expect(createTxnLoop(seed("line"), { schema: lineSchema }).schema).toBe(lineSchema);
  });

  test("without a schema the loop reads the default one", () => {
    expect(createTxnLoop(seed("paragraph")).schema).toBe(defaultSchema);
  });

  test("redo rebuilds a mark with the loop's edge rule: typing at its end does not grow it", () => {
    const loop = createTxnLoop(seed("paragraph"), { agent: "user", schema: pinSchema });
    const pin = addMark(loop.getDoc(), 1, 6, "pin", loop.alloc.alloc(1)[0]!, true, undefined, pinSchema);
    loop.commit(tx({ origin: "user", agent: "user" }, pin), "edit");
    expect(loop.undoRedo("undo")).toBe(true);
    expect(attributesAt(loop.getDoc(), 1).pin).toBeUndefined();
    expect(loop.undoRedo("redo")).toBe(true);
    expect(attributesAt(loop.getDoc(), 5).pin).toBe(true);
    loop.commit(tx({ origin: "user", agent: "user" }, spliceAt(loop.getDoc(), 6, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    expect(attributesAt(loop.getDoc(), 6).pin).toBeUndefined();
  });

  test("undo rebuilds a removed mark with the loop's edge rule: typing at its end does not grow it", () => {
    const loop = createTxnLoop(seed("paragraph"), { agent: "user", schema: pinSchema });
    const pin = addMark(loop.getDoc(), 1, 6, "pin", loop.alloc.alloc(1)[0]!, true, undefined, pinSchema);
    loop.commit(tx({ origin: "user", agent: "user" }, pin), "edit");
    loop.commit(tx({ origin: "user", agent: "user" }, removeMark(loop.getDoc(), 1, 6, "pin", loop.alloc.alloc(1)[0]!, undefined, pinSchema)), "edit");
    expect(attributesAt(loop.getDoc(), 1).pin).toBeUndefined();
    expect(loop.undoRedo("undo")).toBe(true);
    expect(attributesAt(loop.getDoc(), 5).pin).toBe(true);
    loop.commit(tx({ origin: "user", agent: "user" }, spliceAt(loop.getDoc(), 6, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
    expect(attributesAt(loop.getDoc(), 6).pin).toBeUndefined();
  });
});

describe("createStore takes a schema", () => {
  const mustCommit = (r: unknown): void => { expect(r).not.toBeNull(); expect(r).not.toHaveProperty("barrier"); };

  test("the store exposes its schema", () => {
    const s: Schema = pinSchema;
    expect(createStore(seed("paragraph"), { agent: "user", schema: s }).schema).toBe(s);
    expect(createStore(seed("paragraph"), { agent: "user" }).schema).toBe(defaultSchema);
  });

  test("redo rebuilds a mark with the store's edge rule: typing at its end does not grow it", () => {
    const s = createStore(seed("paragraph"), { agent: "user", schema: pinSchema });
    s.commit(1, (d, alloc) => ({ txn: tx({ origin: "user", agent: "user" }, addMark(d, 1, 6, "pin", alloc.alloc(1)[0]!, true, undefined, pinSchema)), extra: null }));
    mustCommit(s.undo(2));
    expect(attributesAt(s.getDoc(), 1).pin).toBeUndefined();
    mustCommit(s.redo(3));
    expect(attributesAt(s.getDoc(), 5).pin).toBe(true);
    s.commit(4, (d, alloc) => ({ txn: tx({ origin: "user", agent: "user" }, spliceAt(d, 6, 0, [text(alloc.alloc(1)[0]!, "!")])), extra: null }));
    expect(attributesAt(s.getDoc(), 6).pin).toBeUndefined();
  });

  test("undo rebuilds a removed mark with the store's edge rule: typing at its end does not grow it", () => {
    const s = createStore(seed("paragraph"), { agent: "user", schema: pinSchema });
    s.commit(1, (d, alloc) => ({ txn: tx({ origin: "user", agent: "user" }, addMark(d, 1, 6, "pin", alloc.alloc(1)[0]!, true, undefined, pinSchema)), extra: null }));
    s.commit(2, (d, alloc) => ({ txn: tx({ origin: "user", agent: "user" }, removeMark(d, 1, 6, "pin", alloc.alloc(1)[0]!, undefined, pinSchema)), extra: null }));
    expect(attributesAt(s.getDoc(), 1).pin).toBeUndefined();
    mustCommit(s.undo(3));
    expect(attributesAt(s.getDoc(), 5).pin).toBe(true);
    s.commit(4, (d, alloc) => ({ txn: tx({ origin: "user", agent: "user" }, spliceAt(d, 6, 0, [text(alloc.alloc(1)[0]!, "!")])), extra: null }));
    expect(attributesAt(s.getDoc(), 6).pin).toBeUndefined();
  });
});
