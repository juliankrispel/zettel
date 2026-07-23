import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as sibling differential files: fast-check properties folding
// a multi-op transaction through nested-doc path resolution, at numRuns in the thousands,
// routinely exceed vitest's 5s default under parallel load.
vi.setConfig({ testTimeout: 30_000 });

import {
  pid, text, doc, docAtPath, spliceAt, addMark, removeMark, tx, apply, invertWith,
  positionCount, attributesAt, createAllocator,
  type Doc, type Path, type Op, type IslandRun,
} from "@zettel/model";
import { tableIsland, cellKey } from "@zettel/test-islands";
import { stableStringify } from "./properties.js";

// ---- Helpers below are the SAME shape as path-invert-differential.test.ts's — same seed
// corpus, same OP_AGENT/UNDO_ALLOC_START scheme, same dump() — so this file's fixtures
// exercise identical transactions to the round-trip differential. See that file's comments
// for the full rationale (agent-dominance requirement, live-only atom-stream dump, etc.);
// not repeated here.
const OP_AGENT = "z";
const UNDO_ALLOC_START = 1000;

const R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1), T = pid("t", 0);
const CELL_PATHS: readonly Path[] = [
  [{ islandId: T, slotId: cellKey(R, C0) }],
  [{ islandId: T, slotId: cellKey(R, C1) }],
];
const seed = (): Doc =>
  doc(tableIsland(T, [R], [C0, C1], {
    [cellKey(R, C0)]: doc(text(pid("a", 0), "hello")),
    [cellKey(R, C1)]: doc(text(pid("b", 0), "world")),
  }));

const dump = (d: Doc): string => {
  const island = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island");
  if (!island) throw new Error("dump: no island run found in doc");
  return Object.entries(island.slots)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([slotId, slot]) => {
      const atoms: string[] = [];
      for (const r of slot.store.runs()) {
        if (r.deleted || r.kind !== "text") continue;
        for (let i = 0; i < r.text.length; i++) atoms.push(`${r.startId.agent}:${r.startId.counter + i}:${r.text[i]}`);
      }
      const n = positionCount(slot);
      const attrs: string[] = [];
      for (let o = 0; o < n; o++) attrs.push(stableStringify(attributesAt(slot, o)));
      return `${slotId}[${atoms.join(",")}][${attrs.join(",")}]`;
    })
    .join("|");
};

// Kept in sync with path-invert-differential.test.ts's widened corpus: mark descriptors
// carry a TYPE (two distinct boolean marks, both DEFAULT_MARK_CONFIG), an ACTION (add vs.
// remove as a FORWARD op), and a WIDTH (>1, clamped to the cell's live length).
interface OpDesc {
  readonly cell: 0 | 1;
  readonly kind: "insert" | "delete" | "mark";
  readonly at: number;
  readonly markType: "bold" | "italic";
  readonly markAction: "add" | "remove";
  readonly width: number;
}
const arbOpDescRaw: fc.Arbitrary<OpDesc> = fc.record({
  cell: fc.constantFrom(0 as const, 1 as const),
  kind: fc.constantFrom("insert" as const, "delete" as const, "mark" as const),
  at: fc.nat({ max: 6 }),
  markType: fc.constantFrom("bold" as const, "italic" as const),
  markAction: fc.constantFrom("add" as const, "remove" as const),
  width: fc.integer({ min: 1, max: 3 }),
});
const arbOpDesc: fc.Arbitrary<readonly OpDesc[]> = fc.array(arbOpDescRaw, { minLength: 1, maxLength: 5 });

const foldOp = (probe: Doc, d: OpDesc, i: number): { op: Op; next: Doc } | null => {
  const path = CELL_PATHS[d.cell]!;
  const slot = docAtPath(probe, path);
  const n = positionCount(slot);
  const id = pid(OP_AGENT, i);
  const apply1 = (op: Op): Doc => apply(probe, tx({ origin: "op", agent: OP_AGENT }, op));

  if (d.kind === "insert") {
    const off = d.at % (n + 1);
    const ch = String.fromCharCode(65 + (i % 26));
    const op = spliceAt(slot, off, 0, [text(id, ch)], undefined, path);
    return { op, next: apply1(op) };
  }
  if (n === 0) return null;
  const off = d.at % n;
  if (d.kind === "delete") {
    const op = spliceAt(slot, off, 1, undefined, undefined, path, id);
    return { op, next: apply1(op) };
  }
  const width = Math.max(1, Math.min(d.width, n - off));
  const op = d.markAction === "add"
    ? addMark(slot, off, off + width, d.markType, id, true, path)
    : removeMark(slot, off, off + width, d.markType, id, path);
  return { op, next: apply1(op) };
};

// The restricted domain (diffDomainFor's "restricted" branch: union of this type's mark-op
// spans in D, plus revived segments) is a PERFORMANCE optimization over the full-slot walk —
// it must be behaviorally invisible. This differential builds BOTH inverses from the exact
// same (before, transaction, allocator seed) and asserts their round-trips land on the same
// doc. If they ever diverge, the restriction is too NARROW (missing offsets the full walk
// would have caught) — the fix is to widen diffDomainFor, never to relax this oracle or fall
// back to "full" in production.
test("restricted-domain invert ≡ full-walk invert over the uncapped corpus", () => {
  fc.assert(
    fc.property(arbOpDesc, (descs) => {
      const before = seed();
      let probe = before;
      const ops: Op[] = [];
      for (let i = 0; i < descs.length; i++) {
        const r = foldOp(probe, descs[i]!, i);
        if (!r) continue;
        ops.push(r.op);
        probe = r.next;
      }
      if (ops.length === 0) return;

      const t = tx({ origin: "burst", agent: OP_AGENT }, ...ops);
      const after = apply(before, t);
      const full = invertWith(t, before, createAllocator(OP_AGENT, UNDO_ALLOC_START), "full");
      const restricted = invertWith(t, before, createAllocator(OP_AGENT, UNDO_ALLOC_START), "restricted");
      if (full.barrier !== false || restricted.barrier !== false) throw new Error("unexpected barrier");

      const a = dump(apply(after, full.tx)), b = dump(apply(after, restricted.tx));
      if (a !== b) throw new Error(`domain divergence:\n full      =${a}\n restricted=${b}`);
    }),
    { numRuns: 1500 },
  );
});
