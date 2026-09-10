import { describe, test, expect, beforeAll } from "vitest";
import { doc, marker, text, pid, getIslandModel, serialize, tx } from "@zettel/model";
import type { IslandRun } from "@zettel/model";
import { project, getIslandProjection } from "@zettel/projection";
import type { ProjTree, BlockNode, IslandNode } from "@zettel/projection";

type InlineNode = BlockNode["inline"][number];
import { getIslandView } from "@zettel/view-dom/island-registry";
import {
  commentThreadIsland,
  setResolved,
  registerCommentIsland,
  type CommentProps,
} from "./index.js";

beforeAll(() => registerCommentIsland());

const props = (i: IslandRun) => i.props as CommentProps;

describe("comment-thread island — construction", () => {
  test("commentThreadIsland has one `body` slot and starts unresolved", () => {
    const i = commentThreadIsland(pid("c", 0), doc(marker(pid("r", 0), "paragraph"), text(pid("r", 1), "hi")));
    expect(i.kind).toBe("island");
    expect(i.islandType).toBe("comment-thread");
    expect(i.props).toEqual({});
    expect(Object.keys(i.slots)).toEqual(["body"]);
  });
});

describe("comment-thread island — model facet (resolved is LWW)", () => {
  const apply = (i: IslandRun, c: unknown) => getIslandModel("comment-thread")!.applyChange(i, c);

  test("setResolved sets resolved + records the writing op id", () => {
    const i = apply(commentThreadIsland(pid("c", 0), doc()), { kind: "setResolved", id: pid("a", 1), value: true });
    expect(props(i).resolved).toBe(true);
    expect(props(i).resolvedBy).toEqual(pid("a", 1));
  });

  test("concurrent resolves CONVERGE regardless of apply order (highest op id wins)", () => {
    const base = commentThreadIsland(pid("c", 0), doc());
    const lo = { kind: "setResolved", id: pid("a", 1), value: true };
    const hi = { kind: "setResolved", id: pid("a", 2), value: false };
    const loThenHi = apply(apply(base, lo), hi);
    const hiThenLo = apply(apply(base, hi), lo);
    expect(loThenHi.props).toEqual(hiThenLo.props); // convergence
    expect(props(loThenHi).resolved).toBe(false); // a:2 > a:1
    expect(props(loThenHi).resolvedBy).toEqual(pid("a", 2));
  });

  test("an unknown change is identity — no throw, no mutation", () => {
    const base = commentThreadIsland(pid("c", 0), doc());
    expect(apply(base, { kind: "somethingElse" })).toBe(base);
  });

  test("setResolved change builder produces an island op; path is included only when non-empty", () => {
    expect(setResolved(pid("c", 0), pid("a", 1), true)).toEqual({
      op: "island",
      islandId: pid("c", 0),
      change: { kind: "setResolved", id: pid("a", 1), value: true },
    });
    const withPath = setResolved(pid("c", 0), pid("a", 1), true, [{ islandId: pid("t", 0), slotId: "body" }]);
    expect("path" in withPath).toBe(true);
  });

  test("fieldTouches declares the props setResolved writes", () => {
    expect(getIslandModel("comment-thread")!.fieldTouches).toEqual({
      setResolved: ["resolved", "resolvedBy"],
      setProposal: ["proposal"],
      react: ["reactions"],
    });
  });

  test("commitLocal accepts a pure setResolved change without changing its canonical wire shape", async () => {
    const { Client } = await import(["../../collaboration/src/client-core.ts"].join(""));
    const thread = pid("thread", 0);
    const client = new Client("reader", serialize(doc(commentThreadIsland(thread, doc()))));
    const file = client.commitLocal(
      tx({ origin: "resolve", agent: "reader" }, setResolved(thread, pid("reader", 1), true)),
      "editor/dispatch",
      17,
    );

    expect(file.json).toBe('{"agent":"reader","meta":{"agent":"reader","door":"editor/dispatch","origin":"resolve","time":17},"ops":[{"change":{"id":{"agent":"reader","counter":1},"kind":"setResolved","value":true},"islandId":{"agent":"thread","counter":0},"op":"island"}],"range":"1","seq":1,"tv":0}');
  });
});

describe("comment-thread island — projection facet", () => {
  test("liveSlots reports the single body slot; corrections is empty", () => {
    const facet = getIslandProjection("comment-thread")!;
    const i = commentThreadIsland(pid("c", 0), doc(marker(pid("r", 0), "paragraph"), text(pid("r", 1), "hi")));
    expect(facet.liveSlots(i).map((s) => s.slotId)).toEqual(["body"]);
    expect(facet.corrections(i)).toEqual([]);
  });

  test("zero-core gate: a doc holding a comment-thread projects through the UNMODIFIED core project()", () => {
    const body = doc(marker(pid("r", 0), "paragraph"), text(pid("r", 1), "looks good"));
    const thread = commentThreadIsland(pid("c", 0), body);
    const tree = project(doc(marker(pid("m", 0), "paragraph"), thread));

    const islands = [...eachInline(tree)].filter((n): n is IslandNode => n.kind === "island");
    expect(islands.map((i) => i.islandType)).toContain("comment-thread");
    const thr = islands.find((i) => i.islandType === "comment-thread")!;
    // the body slot was projected: its block carries the reply text
    const bodyText = (thr.slots["body"]!.children[0] as BlockNode).inline
      .map((n) => (n.kind === "text" ? n.text : ""))
      .join("");
    expect(bodyText).toBe("looks good");
  });
});

describe("comment-thread island — view facet (minimal fallback)", () => {
  test("a view facet is registered with a render and NO editing binding (rail owns editing)", () => {
    const v = getIslandView("comment-thread")!;
    expect(typeof v.render).toBe("function");
    expect(v.binding).toBeUndefined();
  });
});

// Walk every inline node in a projected tree (blocks + nested block children).
function* eachInline(tree: ProjTree): Generator<InlineNode> {
  for (const block of tree.children) {
    // A shadow holds no inline of its own — recurse straight into its members.
    if (block.kind === "shadow") { yield* eachInline({ kind: "root", children: block.children }); continue; }
    yield* block.inline;
    yield* eachInline({ kind: "root", children: block.children });
  }
}

import { setProposal, expandIdRanges, type ProposalProps } from "./index.js";

describe("comment-thread island — proposal prop (spec §3.8)", () => {
  const apply = (i: IslandRun, c: unknown) => getIslandModel("comment-thread")!.applyChange(i, c);
  const open: ProposalProps = {
    status: "open",
    removes: [{ id: pid("julian", 5), length: 3 }],
    inserts: [{ id: pid("cc/x", 10), length: 4 }],
  };

  test("commentThreadIsland carries props given at filing time", () => {
    const i = commentThreadIsland(pid("c", 0), doc(), { proposal: open });
    expect(props(i).proposal).toEqual(open);
    expect(commentThreadIsland(pid("c", 1), doc()).props).toEqual({}); // the old two-arg form is byte-identical
  });

  test("setProposal writes status + decidedBy and keeps the ranges", () => {
    const i = apply(commentThreadIsland(pid("c", 0), doc(), { proposal: open }), { kind: "setProposal", id: pid("julian", 9), status: "accepted" });
    expect(props(i).proposal).toEqual({ ...open, status: "accepted", decidedBy: pid("julian", 9) });
  });

  test("two concurrent decisions CONVERGE in either order (highest op id wins), like setResolved", () => {
    const base = commentThreadIsland(pid("c", 0), doc(), { proposal: open });
    const a = { kind: "setProposal", id: pid("julian", 9), status: "accepted" };
    const r = { kind: "setProposal", id: pid("nik", 3), status: "rejected" };
    const ar = apply(apply(base, a), r);
    const ra = apply(apply(base, r), a);
    expect(ar.props).toEqual(ra.props);
    expect((ar.props as CommentProps).proposal!.status).toBe("rejected"); // "nik" > "julian" by pidCompare
  });

  test("setProposal on a thread with no proposal is identity (faithful, no throw)", () => {
    const i = apply(commentThreadIsland(pid("c", 0), doc()), { kind: "setProposal", id: pid("a", 1), status: "accepted" });
    expect(i.props).toEqual({});
  });

  test("setProposal builder names the island op", () => {
    expect(setProposal(pid("c", 0), pid("a", 1), "rejected")).toEqual(
      { op: "island", islandId: pid("c", 0), change: { kind: "setProposal", id: pid("a", 1), status: "rejected" } });
  });

  test("expandIdRanges walks consecutive counters", () => {
    expect(expandIdRanges([{ id: pid("a", 4), length: 2 }, { id: pid("b", 0), length: 1 }]))
      .toEqual([pid("a", 4), pid("a", 5), pid("b", 0)]);
  });

  test("idsInProps reports decidedBy and the first AND LAST id of every range (finding G)", () => {
    const i = commentThreadIsland(pid("c", 0), doc(), { proposal: { ...open, decidedBy: pid("julian", 9) } });
    const ids = getIslandModel("comment-thread")!.idsInProps!(i.props).map((p) => `${p.agent}.${p.counter}`);
    // removes: { id: julian.5, length: 3 } -> julian.5 .. julian.7; inserts: { id: cc/x.10, length: 4 } -> cc/x.10 .. cc/x.13.
    expect(ids).toEqual(expect.arrayContaining(["julian.9", "julian.5", "julian.7", "cc/x.10", "cc/x.13"]));
  });
});
