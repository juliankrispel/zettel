// The position-indexed mark index answers `overlap` with two binary searches over its marks, each
// comparison needing a mark's anchor position. Positions only change with the document, so within
// one document each mark side's position is looked up once, however many queries ask and
// whether a query searches by it or resolves it: the projector asks one query per chunk it
// renders, and a paste renders every chunk it made.
import { expect, test } from "vitest";
import { pid, text, marker, apply, sumTree, tx, type Doc, type PositionId, type RunStore } from "@zettel/model";
import { addMark } from "@zettel/test-islands/bound";
import { buildMarkIndex, createPositionIndexedMarkIndex } from "./mark-index.js";

const meta = { origin: "query-cost", peer: "r" } as const;

// A store that counts its `offsetOf` calls. The store is frozen, so the count sits on an object
// that has it as prototype.
const counted = (store: RunStore): { store: RunStore; calls: () => number } => {
  let calls = 0;
  const offsetOf = (id: PositionId) => { calls++; return store.offsetOf(id); };
  return { store: Object.create(store, { offsetOf: { value: offsetOf } }) as RunStore, calls: () => calls };
};

const M = 2_000;

test(`querying each of ${M} marked paragraphs looks each mark's position up once per side`, () => {
  const runs = Array.from({ length: M }, (_, i) => [marker(pid("m", i), "paragraph"), text(pid("t", 2 * i), "ab")]).flat();
  let d: Doc = { store: sumTree(runs), markOps: [] };
  d = apply(d, tx(meta, ...Array.from({ length: M }, (_, i) => addMark(d, 3 * i + 1, 3 * i + 2, "bold", pid("h", i), true))));
  const index = createPositionIndexedMarkIndex(d);
  const oracle = buildMarkIndex(d);
  const c = counted(d.store);
  index.addOps({ ...d, store: c.store }, []);
  let returned = 0;
  for (let i = 0; i < M; i++) {
    const got = index.overlap(3 * i, 3 * i + 3);
    expect(got).toEqual(oracle.overlap(3 * i, 3 * i + 3));
    returned += got.length;
  }
  expect(returned).toBe(M);
  // Each anchor placed once (2 x M): the searches read its key, and the exact filter its resolved
  // offset, from the same place. (A window has two candidates: its own mark, and the next
  // paragraph's, whose start anchor ties with the window's end; neither costs a second lookup.)
  expect(c.calls()).toBeLessThanOrEqual(2 * M);
});
