import { describe, expect, test } from "vitest";
import {
  doc, marker, text, pid, serialize, materialize, spliceAt, tx,
  type Doc, type Transaction, type Allocator,
} from "@zettel/model";
import { createStore, type ExternalEntry, type OrderKey } from "./store.js";

// The Store is the DOM-free replay engine (store.ts). These tests pin the two things that make
// it a DIFFERENT engine from txn-loop: (1) its doc is canonical-order replay, so the same txn set
// converges byte-identically regardless of ARRIVAL order -- including coincident anchors, which
// raw arrival-order apply gets wrong; (2) undo/redo are broadcasts (emit a fresh inverse txn) over
// an incrementally-maintained, replay-independent History.

const seed = (): Doc => doc(marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "Hello world"));
const readText = (d: Doc) => materialize(d);

// A peer insert built against `base`, wrapped as an ExternalEntry with a caller-stamped OrderKey.
// `consumed` is the batch's range end — the text run occupies `s.length` counters from key.counter.
const ext = (base: Doc, agent: string, offset: number, s: string, key: OrderKey): ExternalEntry => ({
  txn: tx({ origin: "insert", agent }, spliceAt(base, offset, 0, [text(pid(agent, key.counter), s)])),
  order: key,
  consumed: key.counter + s.length - 1,
});

describe("headless replay Store", () => {
  test("a local commit advances the doc and reports the id range it consumed", () => {
    const s = createStore(seed(), { agent: "julian" });
    const r = s.commit(1, (d, alloc) => ({
      txn: tx({ origin: "insert", agent: "julian" }, spliceAt(d, 11, 0, [text(alloc.alloc(1)[0]!, "!")])),
      extra: null,
    }));
    expect(readText(s.getDoc())).toBe(" Hello worl!d"); // seed materializes with a leading marker-space; offset 11 sits before "d"
    expect(r.used).toBe(1);
    expect(r.from).toBe(0); // "julian" has no ids in the seed -> starts at highestCounter(-1)+1 = 0
    expect(r.txn.meta.agent).toBe("julian");
  });

  test("CONVERGENCE: coincident-anchor peers replay byte-identically regardless of arrival order", () => {
    // Two agents insert at the SAME offset -- the Bucket-2 class where raw arrival-order `apply`
    // diverges ("AB" vs "BA"). The Store sorts by OrderKey before replay, so both orders converge.
    const base = seed();
    const a = ext(base, "advisor", 6, "A", { seq: 1, agent: "advisor", counter: 0 });
    const b = ext(base, "julian", 6, "B", { seq: 1, agent: "julian", counter: 0 });

    const forward = createStore(seed(), { agent: "obs" }); forward.applyExternal([a, b]);
    const reverse = createStore(seed(), { agent: "obs" }); reverse.applyExternal([b, a]);
    expect(serialize(forward.getDoc())).toBe(serialize(reverse.getDoc()));

    // And integrating one-at-a-time (multi-batch) converges with the all-at-once batch.
    const split = createStore(seed(), { agent: "obs" });
    split.applyExternal([b]); split.applyExternal([a]);
    expect(serialize(split.getDoc())).toBe(serialize(forward.getDoc()));
  });

  test("undo emits the reconciled inverse as a fresh txn and reverts the reading exactly", () => {
    const s = createStore(seed(), { agent: "julian" });
    const before = readText(s.getDoc());
    s.commit(1, (d, alloc) => ({ txn: tx({ origin: "insert", agent: "julian" }, spliceAt(d, 11, 0, [text(alloc.alloc(1)[0]!, "!")])), extra: null }));
    expect(readText(s.getDoc())).toContain("!");
    const u = s.undo(2);
    expect(u).not.toBeNull();
    expect(u && "txn" in u).toBe(true);
    expect(readText(s.getDoc())).toBe(before);
    // redo restores it; a second undo reverts again -- exactness.
    s.redo(3);
    expect(readText(s.getDoc())).toContain("!");
    s.undo(4);
    expect(readText(s.getDoc())).toBe(before);
  });

  test("nothing to undo/redo returns null (never throws)", () => {
    const s = createStore(seed(), { agent: "julian" });
    expect(s.undo(1)).toBeNull();
    expect(s.redo(1)).toBeNull();
  });

  test("onCommit fires for local edit/undo/redo only; subscribe fires for external too", () => {
    const s = createStore(seed(), { agent: "julian" });
    const commits: string[] = [];
    const changes: string[] = [];
    s.onCommit((_txn, meta) => commits.push(meta.origin));
    s.subscribe(() => changes.push("change"));

    s.commit(1, (d, alloc) => ({ txn: tx({ origin: "insert", agent: "julian" }, spliceAt(d, 11, 0, [text(alloc.alloc(1)[0]!, "!")])), extra: null }));
    s.undo(2);
    s.applyExternal([ext(seed(), "advisor", 0, "X", { seq: 3, agent: "advisor", counter: 0 })]);

    expect(commits).toEqual(["edit", "undo"]); // NOT the applyExternal (no echo)
    expect(changes.length).toBe(3); // commit + undo + applyExternal all repaint
  });

  test("a remote txn arriving between edit and undo keeps both replicas convergent", () => {
    // Mirrors collab-proto's undo gate, at the Store layer: divergent local/remote interleavings,
    // identical bytes required. julian edits, advisor edits concurrently, julian integrates the
    // remote, then julian undoes -- and a replica that saw the same txn set in a different local/
    // remote split must land on the same bytes.
    const julian = createStore(seed(), { agent: "julian" });
    const advisor = createStore(seed(), { agent: "advisor" });

    const jEdit = julian.commit(1, (d, alloc) => ({ txn: tx({ origin: "insert", agent: "julian" }, spliceAt(d, 11, 0, [text(alloc.alloc(1)[0]!, "!")])), extra: null }));
    const aEdit = advisor.commit(1, (d, alloc) => ({ txn: tx({ origin: "insert", agent: "advisor" }, spliceAt(d, 0, 0, [text(alloc.alloc(1)[0]!, "X")])), extra: null }));

    const jEntry: ExternalEntry = { txn: jEdit.txn, order: { seq: 1, agent: "julian", counter: jEdit.from }, consumed: jEdit.from + jEdit.used - 1 };
    const aEntry: ExternalEntry = { txn: aEdit.txn, order: { seq: 1, agent: "advisor", counter: aEdit.from }, consumed: aEdit.from + aEdit.used - 1 };

    julian.applyExternal([aEntry]); // remote lands between julian's edit and his undo
    const u = julian.undo(2)!;
    const uc = u as { txn: Transaction; from: number; used: number };
    const uEntry: ExternalEntry = { txn: uc.txn, order: { seq: 2, agent: "julian", counter: uc.from }, consumed: uc.from + Math.max(uc.used, 1) - 1 };

    advisor.applyExternal([jEntry, uEntry]); // advisor receives julian's edit + its undo

    expect(serialize(julian.getDoc())).toBe(serialize(advisor.getDoc()));
    expect(readText(julian.getDoc())).not.toContain("!"); // undone
    expect(readText(julian.getDoc())).toContain("X"); // remote survives
  });
});
