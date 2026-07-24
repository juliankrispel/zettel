import { describe, test, expect, beforeAll } from "vitest";
import { pid, apply, doc, getIslandModel } from "@zettel/model";
import type { Doc, Op } from "@zettel/model";
import { commentThreadIsland, react, reactionKey, registerCommentIsland } from "./index.js";
import type { CommentProps } from "./index.js";

beforeAll(() => registerCommentIsland());

// Build a doc whose only run is one comment-thread island, so `apply` can route island ops to it.
const withThread = (id = pid("julian", 1)): { d: Doc; islandId: ReturnType<typeof pid> } => {
  const island = commentThreadIsland(id, doc());
  return { d: doc(island), islandId: id };
};

const propsOf = (d: Doc, islandId: ReturnType<typeof pid>): CommentProps => {
  for (const r of d.store.runs()) if (r.kind === "island") return r.props as CommentProps;
  throw new Error("no island");
};

describe("react change", () => {
  test("a toggle-on writes one present register entry keyed by (target, agent, emoji)", () => {
    const { d, islandId } = withThread();
    const opId = pid("julian", 5);
    const target = islandId; // reacting to the opening comment (target = thread id)
    const op: Op = react(islandId, opId, target, "👍", true);
    const after = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [op] });
    const reg = propsOf(after, islandId).reactions!;
    const key = reactionKey(target, "julian", "👍");
    expect(reg[key]).toEqual({ present: true, opId, emoji: "👍", target, agent: "julian" });
  });
});

describe("react clock-advance metadata", () => {
  test("idsInChange enumerates the op id and the target", () => {
    const facet = getIslandModel("comment-thread")!;
    const c = { kind: "react", id: pid("julian", 9), target: pid("julian", 1), emoji: "🎉", value: true };
    const ids = facet.idsInChange!(c);
    expect(ids).toContainEqual(pid("julian", 9));
    expect(ids).toContainEqual(pid("julian", 1));
  });

  test("idsInProps enumerates every reaction opId", () => {
    const facet = getIslandModel("comment-thread")!;
    const opId = pid("mira", 3);
    const props = { reactions: { k: { present: true, opId, emoji: "👍", target: pid("julian", 1), agent: "mira" } } };
    expect(facet.idsInProps!(props)).toContainEqual(opId);
  });

  test("fieldTouches declares react writes reactions", () => {
    const facet = getIslandModel("comment-thread")!;
    expect(facet.fieldTouches["react"]).toEqual(["reactions"]);
  });
});
