import { describe, expect, test } from "vitest";
import { apply, deserialize, doc, highClock, marker, pid, requireIsland, serialize, tx, type Doc, type Transaction } from "@zettel/model";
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

// A register's stamp carries the TRANSACTION's clock and nothing else: a clock that rode in on the
// change's id (a peer's clockless transaction, or JSON `1e999` read as Infinity) is not stored, so
// the carried high-water mark stays the one a cold walk finds and `serialize` cannot throw.
describe("comment registers: a clock on the change's id is not stored", () => {
  const regs: [string, (id: object) => Record<string, unknown>, (p: CommentProps) => object | undefined][] = [
    ["setResolved", (id) => ({ kind: "setResolved", id, value: true }), (p) => p.resolvedBy],
    ["setProposal", (id) => ({ kind: "setProposal", id, status: "accepted" }), (p) => p.proposal?.decidedBy],
    ["react", (id) => ({ kind: "react", id, value: true, emoji: "+1", target: pid("r", 1) }), (p) => Object.values(p.reactions ?? {})[0]?.opId],
  ];
  for (const [kind, change, stored] of regs) {
    for (const bad of [50, Infinity]) {
      test(`${kind}: a clockless change whose id carries clock ${bad}`, () => {
        const before = seed();
        expect(highClock(before)).toBe(0);
        const after = apply(before, tx({ agent: "p", origin: "peer" },
          { op: "island", islandId: ID, change: change({ agent: "p", counter: 5, clock: bad }) }));
        const stamp = stored(propsOf(after))!;
        expect(stamp).toEqual({ agent: "p", counter: 5 });
        expect("clock" in stamp).toBe(false);
        expect(() => serialize(after)).not.toThrow();
        expect(highClock(after)).toBe(highClock(deserialize(serialize(after))));
      });
    }
  }
});
