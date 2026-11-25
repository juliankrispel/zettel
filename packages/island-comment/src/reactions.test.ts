import { describe, test, expect, beforeAll } from "vitest";
import { pid, apply, doc, getIslandModel, pidCompare, createAllocator, serialize, deserialize } from "@zettel/model";
import type { Doc, Op, IslandRun } from "@zettel/model";
import { commentThreadIsland, react, reactionKey, registerCommentIsland, summarizeReactions } from "./index.js";
import type { CommentProps, CommentChange, ReactionSummary } from "./index.js";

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

describe("react undo", () => {
  test("invert of a toggle-on restores present:false for the same key, with a dominating id", () => {
    const facet = getIslandModel("comment-thread")!;
    const target = pid("julian", 1);
    const { d, islandId } = withThread(target);
    // invertChange is always dispatched with the PRE-op island snapshot (transaction.ts:141
    // passes `islandBefore`; every invert.test.ts case does the same) — the register hasn't
    // been written yet, so this island has no entry for the key.
    const before = [...d.store.runs()].find((r) => r.kind === "island") as IslandRun;
    const onId = pid("julian", 5);
    const on = react(islandId, onId, target, "👍", true);
    const afterOn = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [on] });

    const alloc = createAllocator("julian", 10);
    const inv = facet.invertChange!(before, (on as { change: unknown }).change, alloc) as
      { kind: "react"; id: ReturnType<typeof pid>; target: ReturnType<typeof pid>; emoji: string; value: boolean };
    expect(inv.kind).toBe("react");
    expect(inv.value).toBe(false);          // prior state was absent → false
    expect(inv.emoji).toBe("👍");
    expect(inv.target).toEqual(target);
    expect(pidCompare(inv.id, onId)).toBeGreaterThan(0); // fresh id dominates the op it reverses

    // applying the inverse toggles the chip off, register entry retained (present:false)
    const afterUndo = apply(afterOn, { meta: { origin: "undo", agent: "julian" }, ops: [react(islandId, inv.id, target, "👍", false)] });
    const reg = ([...afterUndo.store.runs()].find((r) => r.kind === "island") as IslandRun).props as CommentProps;
    expect(reg.reactions![reactionKey(target, "julian", "👍")]!.present).toBe(false);
  });
});

describe("summarizeReactions", () => {
  test("two agents, same emoji, same target → one chip, count 2, both agents", () => {
    const target = pid("julian", 1);
    const props: CommentProps = {
      reactions: {
        [reactionKey(target, "julian", "👍")]: { present: true, opId: pid("julian", 5), emoji: "👍", target, agent: "julian" },
        [reactionKey(target, "mira", "👍")]:   { present: true, opId: pid("mira", 2),   emoji: "👍", target, agent: "mira" },
      },
    };
    const sum = summarizeReactions(props, target);
    expect(sum).toEqual([{ emoji: "👍", count: 2, agents: ["julian", "mira"] }] satisfies ReactionSummary[]);
  });

  test("present:false entries are excluded; other targets excluded", () => {
    const t1 = pid("julian", 1), t2 = pid("julian", 2);
    const props: CommentProps = {
      reactions: {
        [reactionKey(t1, "julian", "👍")]: { present: false, opId: pid("julian", 6), emoji: "👍", target: t1, agent: "julian" },
        [reactionKey(t2, "julian", "🎉")]: { present: true,  opId: pid("julian", 7), emoji: "🎉", target: t2, agent: "julian" },
      },
    };
    expect(summarizeReactions(props, t1)).toEqual([]);
    expect(summarizeReactions(props, t2)).toEqual([{ emoji: "🎉", count: 1, agents: ["julian"] }]);
  });
});

// All permutations of an array (small n) — for order-independence gates.
const permutations = <T,>(xs: readonly T[]): T[][] =>
  xs.length <= 1 ? [xs.slice()] : xs.flatMap((x, i) =>
    permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

// Fold a sequence of island ops onto `base` one at a time, returning the resulting island's
// props. `meta.agent` is cosmetic here — island apply routes purely on `op.islandId` + `change`.
const applyOps = (base: Doc, islandId: ReturnType<typeof pid>, ops: Op[]): CommentProps =>
  (([...ops.reduce((d, op) => apply(d, { meta: { origin: "react", agent: "x" }, ops: [op] }), base).store.runs()]
    .find((r) => r.kind === "island") as IslandRun).props) as CommentProps;

describe("§6 Reactions gates", () => {
  test("convergence: a single agent's toggle storm per key converges to the last (highest-id) toggle in every order", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    // three toggles by julian on the same key, increasing counters: on(5) → off(6) → on(7)
    const ops: Op[] = [
      react(islandId, pid("julian", 5), target, "👍", true),
      react(islandId, pid("julian", 6), target, "👍", false),
      react(islandId, pid("julian", 7), target, "👍", true),
    ];
    const key = reactionKey(target, "julian", "👍");
    const finals = permutations(ops).map((perm) => applyOps(d, islandId, perm).reactions![key]);
    // every delivery order converges to the highest-id write (counter 7, present:true)
    for (const f of finals) expect(f).toEqual({ present: true, opId: pid("julian", 7), emoji: "👍", target, agent: "julian" });
  });

  test("cross-agent same-emoji → TWO registers, never one", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    const ops: Op[] = [
      react(islandId, pid("julian", 5), target, "👍", true),
      react(islandId, pid("mira", 2),   target, "👍", true),
    ];
    for (const perm of permutations(ops)) {
      const reg = applyOps(d, islandId, perm).reactions!;
      expect(Object.keys(reg).sort()).toEqual([reactionKey(target, "julian", "👍"), reactionKey(target, "mira", "👍")].sort());
    }
  });

  test("react → undo → chip gone, claim still in record", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    // invertChange is always dispatched with the PRE-op island snapshot (transaction.ts:141
    // passes `islandBefore`; the "react undo" describe block above does the same) — using the
    // post-op snapshot here would make invertCommentChange read the just-written present:true
    // as "before" and emit a redundant on-inverse instead of an off-inverse.
    const before = [...d.store.runs()].find((r) => r.kind === "island") as IslandRun;
    const on = react(islandId, pid("julian", 5), target, "👍", true);
    const afterOn = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [on] });
    const facet = getIslandModel("comment-thread")!;
    const inv = facet.invertChange!(before, (on as { change: unknown }).change, createAllocator("julian", 10)) as CommentChange;
    const afterUndo = apply(afterOn, { meta: { origin: "undo", agent: "julian" }, ops: [{ op: "island", islandId, change: inv } as Op] });
    const props = ([...afterUndo.store.runs()].find((r) => r.kind === "island") as IslandRun).props as CommentProps;
    expect(summarizeReactions(props, target)).toEqual([]);                      // chip gone
    expect(props.reactions![reactionKey(target, "julian", "👍")]).toBeTruthy(); // claim retained
  });

  test("react → serialize → deserialize round-trips byte-identically", () => {
    const { d, islandId } = withThread();
    const target = islandId;
    const afterOn = apply(d, { meta: { origin: "react", agent: "julian" }, ops: [react(islandId, pid("julian", 5), target, "🎉", true)] });
    const bytes = serialize(afterOn);
    expect(serialize(deserialize(bytes))).toEqual(bytes);
  });
});
