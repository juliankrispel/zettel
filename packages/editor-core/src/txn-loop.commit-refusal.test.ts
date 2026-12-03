import { expect, test } from "vitest";
import { doc, marker, materialize, pid, setIslandAttr, spliceAt, sumTree, text, tx, type Op, type Skip } from "@zettel/model";
import { createTxnLoop } from "@zettel/test-islands/bound";

const base = () => doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "xy"));
const meta = (peer: string) => ({ origin: "test", peer });

test("an id minted before a concurrent insert was seen lands after that insert, on both replicas (correct ordering)", () => {
  const local = createTxnLoop(base(), { peer: "a" });
  const [minted] = local.alloc.alloc(1);
  const remote = tx(meta("z"), spliceAt(base(), 2, 0, [text(pid("z", minted!.counter), "R")]));
  local.applyExternal(remote, {});
  local.commit(tx(meta("a"), spliceAt(local.getDoc(), 2, 0, [text(minted!, "L")])), "dispatch");

  // The remote peer's own view: its insert first, then the local one by applyExternal.
  const mirror = createTxnLoop(base(), { peer: "z" });
  mirror.commit(remote, "dispatch");
  mirror.applyExternal(tx(meta("a"), spliceAt(base(), 2, 0, [text(minted!, "L")])), {});

  expect(materialize(local.getDoc())).toBe(" xRLy"); // the marker materializes as a space
  expect(materialize(mirror.getDoc())).toBe(" xRLy");
});

const absentDelete: Op = { op: "splice", deleteIds: [pid("q", 99)], livenessId: pid("u", 50) };

const refused:[string, Skip["code"], (d: ReturnType<typeof base>) => Op][] = [
  [
    "a non-ascending insert",
    "insert-ids-not-ascending",
    () => ({ op: "splice", deleteIds: [], insert: { after: pid("m", 1), content: [text(pid("u", 9), "A"), text(pid("u", 3), "B")] } }),
  ],
  [
    "an insert after an id not in the doc",
    "anchor-absent",
    () => ({ op: "splice", deleteIds: [], insert: { after: pid("q", 99), content: [text(pid("u", 9), "A")] } }),
  ],
  ["a delete of an id not in the doc", "target-absent", () => absentDelete],
];

for (const [name, code, build] of refused) {
  test(`${name} throws from commit and leaves doc, history, listeners and allocator untouched`, () => {
    const loop = createTxnLoop(base(), { peer: "u" });
    const fired: unknown[] = [];
    loop.onCommit((t) => fired.push(t));
    const before = loop.getDoc();
    const historyBefore = loop.getHistory();
    const next = loop.alloc.alloc(1)[0]!.counter + 1;
    expect(() => loop.commit(tx(meta("u"), build(before)), "dispatch")).toThrow(new RegExp(code));
    loop.drainCommits();
    expect(loop.getDoc()).toBe(before);
    expect(loop.getHistory()).toBe(historyBefore);
    expect(loop.undoRedo("undo")).toBe(false);
    expect(fired).toEqual([]);
    expect(loop.alloc.alloc(1)[0]!.counter).toBe(next);
  });
}

test("a local commit of an unknown op kind is refused", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  const before = loop.getDoc();
  const historyBefore = loop.getHistory();
  const unknown = { op: "future", payload: {} } as unknown as Op;
  const typed = spliceAt(before, 2, 0, [text(loop.alloc.alloc(1)[0]!, "Z")]);
  expect(() => loop.commit(tx(meta("u"), typed, unknown), "dispatch")).toThrow(/commit refused: unknown-op/);
  expect(loop.getDoc()).toBe(before);
  expect(loop.getHistory()).toBe(historyBefore);
});

test("a dispatch after a thrown one succeeds", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  const bad = tx(meta("u"), absentDelete);
  expect(() => loop.runExclusive(() => loop.commit(bad, "dispatch"))).toThrow(/target-absent/);
  loop.runExclusive(() => loop.commit(tx(meta("u"), spliceAt(loop.getDoc(), 2, 0, [text(loop.alloc.alloc(1)[0]!, "Z")])), "dispatch"));
  expect(materialize(loop.getDoc())).toBe(" xZy");
});

test("a refused queued dispatch does not strand the next one, and its error surfaces", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  let once = true;
  loop.onCommit(() => {
    if (!once) return;
    once = false;
    loop.runExclusive(() => loop.commit(tx(meta("u"), absentDelete), "dispatch"));
    loop.runExclusive(() => loop.commit(tx(meta("u"), spliceAt(loop.getDoc(), 2, 0, [text(loop.alloc.alloc(1)[0]!, "Z")])), "dispatch"));
  });
  const typed = tx(meta("u"), spliceAt(base(), 2, 0, [text(loop.alloc.alloc(1)[0]!, "A")]));
  expect(() => loop.runExclusive(() => { loop.commit(typed, "dispatch"); loop.drainCommits(); })).toThrow(/target-absent/);
  expect(materialize(loop.getDoc())).toBe(" xZAy");
});

const stores = [
  ["arrayStore", base],
  ["sumTree", () => ({ store: sumTree([...base().store.runs()]), markOps: [] })],
] as const;

for (const [name, make] of stores) {
  test(`a local delete of text a peer already deleted commits (${name})`, () => {
    const loop = createTxnLoop(make(), { peer: "u" });
    loop.applyExternal(tx(meta("z"), { op: "splice", deleteIds: [pid("m", 1)], livenessId: pid("z", 10) }), {});
    const del: Op = { op: "splice", deleteIds: [pid("m", 1)], livenessId: loop.alloc.alloc(1)[0]! };
    expect(() => loop.commit(tx(meta("u"), del), "dispatch")).not.toThrow();
    expect(materialize(loop.getDoc())).toBe(" y");
  });
}

const intoAbsentIsland = (): Op => setIslandAttr(pid("q", 6), "bold", true, pid("u", 50), [{ islandId: pid("q", 5), slotId: "body" }]);

test("a local commit of a path op naming an absent island is refused and changes nothing", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  const fired: unknown[] = [];
  loop.onCommit((t) => fired.push(t));
  const before = loop.getDoc();
  const historyBefore = loop.getHistory();
  expect(() => loop.commit(tx(meta("u"), intoAbsentIsland()), "dispatch")).toThrow(/commit refused: island-absent/);
  loop.drainCommits();
  expect(loop.getDoc()).toBe(before);
  expect(loop.getHistory()).toBe(historyBefore);
  expect(fired).toEqual([]);
});

test("a local skip is thrown, not sent to onSkip; the same op from a peer is", () => {
  const seen: Skip[] = [];
  const loop = createTxnLoop(base(), { peer: "u", onSkip: (s) => seen.push(s) });
  expect(() => loop.commit(tx(meta("u"), intoAbsentIsland()), "dispatch")).toThrow();
  expect(seen).toEqual([]);
  loop.applyExternal(tx(meta("z"), intoAbsentIsland()), {});
  expect(seen.map((s) => s.code)).toEqual(["island-absent"]);
});
