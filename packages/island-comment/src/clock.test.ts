import { describe, expect, test } from "vitest";
import { apply, doc, marker, pid, requireIsland, serialize, tx, type Doc, type Transaction } from "@zettel/model";
import { commentThreadIsland, registerCommentIsland, type CommentProps, type ProposalProps } from "./index.js";

registerCommentIsland();

// Comment registers are decided by clock, then name: `z` writes at clock 1, `a` writes the
// opposite at clock 2, and `a`'s value stands in either arrival order.
const ID = pid("c", 0);
const open: ProposalProps = { status: "open", removes: [{ id: pid("julian", 5), length: 3 }], inserts: [{ id: pid("cc/x", 10), length: 4 }] };
const seed = (): Doc => doc(marker(pid("p", 0), "paragraph"), commentThreadIsland(ID, doc(), { proposal: open }));
const write = (agent: string, clock: number, change: Record<string, unknown>): Transaction =>
  tx({ agent, origin: "test", clock }, { op: "island", islandId: ID, change });
const propsOf = (d: Doc): CommentProps => requireIsland(d, ID).island.props as CommentProps;
const bothOrders = (z: Transaction, a: Transaction): [Doc, Doc] => [apply(apply(seed(), z), a), apply(apply(seed(), a), z)];

describe("comment registers: clock, then name", () => {
  test("resolved", () => {
    const [x, y] = bothOrders(
      write("z", 1, { kind: "setResolved", id: pid("z", 5), value: true }),
      write("a", 2, { kind: "setResolved", id: pid("a", 5), value: false }));
    expect(propsOf(x).resolved).toBe(false);
    expect(propsOf(y).resolved).toBe(false);
    expect(propsOf(x).resolvedBy).toEqual({ agent: "a", counter: 5, clock: 2 });
    expect(serialize(x)).toEqual(serialize(y));
  });
  test("proposal decision", () => {
    const [x, y] = bothOrders(
      write("z", 1, { kind: "setProposal", id: pid("z", 5), status: "rejected" }),
      write("a", 2, { kind: "setProposal", id: pid("a", 5), status: "accepted" }));
    expect(propsOf(x).proposal!.status).toBe("accepted");
    expect(propsOf(y).proposal!.status).toBe("accepted");
    expect(propsOf(x).proposal!.decidedBy).toEqual({ agent: "a", counter: 5, clock: 2 });
    expect(serialize(x)).toEqual(serialize(y));
  });
  test("reaction", () => {
    // Same (target, agent, emoji) key requires one agent, so both writes come from `a`; the
    // second has the LOWER counter but the later clock, and must win.
    const target = pid("r", 1);
    const [x, y] = bothOrders(
      write("a", 1, { kind: "react", id: pid("a", 9), target, emoji: "+", value: true }),
      write("a", 2, { kind: "react", id: pid("a", 5), target, emoji: "+", value: false }));
    for (const d of [x, y]) {
      const e = Object.values(propsOf(d).reactions!)[0]!;
      expect(e.present).toBe(false);
      expect(e.opId).toEqual({ agent: "a", counter: 5, clock: 2 });
    }
    expect(serialize(x)).toEqual(serialize(y));
  });
});
