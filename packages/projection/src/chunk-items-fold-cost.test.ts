// The projector folds a chunk's marks into attributes once per stretch of text where no mark starts
// or ends, not once per character: every character of such a stretch is covered by the same marks.
// A paste of 200,000 todo items made 2.2 million folds, each with a fresh Map.
import { expect, test, vi } from "vitest";
import { pid, text, marker, apply, sumTree, tx, type Doc } from "@zettel/model";
import { addMark, project, projector } from "@zettel/test-islands/bound";

const folds = vi.hoisted(() => ({ count: 0 }));
vi.mock(import("./mark-index.js"), async (original) => {
  const m = await original();
  return { ...m, foldAttrsAt: (...a: Parameters<typeof m.foldAttrsAt>) => { folds.count++; return m.foldAttrsAt(...a); } };
});

const meta = { origin: "fold-cost", peer: "r" } as const;
const P = 1_000;

test(`projecting ${P} marked paragraphs folds once per run and mark edge, not per character`, () => {
  // Paragraph i is a marker at 2i on peer "m" and a run of text on peer "t".
  const words = (i: number): string => `paragraph number ${i}`;
  const runs = Array.from({ length: P }, (_, i) => [marker(pid("m", i), "paragraph"), text(pid("t", 100 * i), words(i))]).flat();
  let d: Doc = { store: sumTree(runs), markOps: [] };
  const starts: number[] = [];
  for (let i = 0, at = 0; i < P; i++) { starts.push(at); at += 1 + words(i).length; }
  // Bold inside every 10th paragraph, and one italic mark across paragraphs 500 to 520.
  const ops = [
    ...Array.from({ length: P / 10 }, (_, k) => addMark(d, starts[10 * k]! + 4, starts[10 * k]! + 10, "bold", pid("b", k), true)),
    addMark(d, starts[500]! + 3, starts[520]! + 5, "italic", pid("i", 0), true),
  ];
  d = apply(d, tx(meta, ...ops));
  const marks = ops.length;

  folds.count = 0;
  const tree = projector().project(d);
  const counted = folds.count;
  expect(tree).toEqual(project(d));
  // One fold per run (each marker, and the first stretch of each text run), and at most one more
  // per mark edge inside a text run. The floor fails if the mock stops reaching the projector.
  expect(counted).toBeGreaterThanOrEqual(runs.length);
  expect(counted).toBeLessThanOrEqual(runs.length + 2 * marks);
});
