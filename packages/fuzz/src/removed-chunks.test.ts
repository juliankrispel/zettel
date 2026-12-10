// `RunStore.removedChunks()` is the single-step delta of chunk ids that left the store: exactly the
// ids the predecessor's `chunks()` listed and the successor's do not. Checked over random edits on
// both backends, including the edits that reach sumTree's rebuild-first fallback (a scattered
// revive), which repacks the whole tree and so can retire leaf ids.
import { expect, test } from "vitest";
import { arrayStore, marker, pid, sumTree, text, type PositionId, type RunStore } from "@zettel/model";

const rng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const idsOf = (s: RunStore): Set<string> => new Set(Array.from(s.chunks(), (c) => c.id));

const base = () => {
  const runs = [];
  for (let i = 0; i < 12; i++) runs.push(marker(pid("b", i * 100), "paragraph"), text(pid("b", i * 100 + 1), "x".repeat(30)));
  return runs;
};

for (const [name, make] of [["sumTree", sumTree], ["arrayStore", arrayStore]] as const) {
  test(`${name}: removedChunks() is exactly the chunk ids the predecessor held and the successor does not, over random edits`, () => {
    let reportedSome = false;
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      let store = make(base());
      const dead: PositionId[] = [];
      for (let step = 0; step < 60; step++) {
        const stamp = pid("l", seed * 1000 + step);
        const live = store.liveLength();
        const roll = r();
        let next: RunStore;
        if (roll < 0.5 || live < 2) {
          // insert a few characters after a live position (grows and splits leaves)
          const after = live === 0 ? "doc-start" : store.positionIdAt(Math.floor(r() * live));
          next = store.applySplice([], [], undefined, after, [text(pid(`t${seed}`, 10_000 * step), "y".repeat(1 + Math.floor(r() * 40)))]);
        } else if (roll < 0.8 || dead.length < 2) {
          // delete a live range, up to about two leaves long (the multi-leaf range path)
          const at = Math.floor(r() * live);
          const ids = Array.from({ length: Math.min(live - at, 1 + Math.floor(r() * 120)) }, (_, i) => store.positionIdAt(at + i));
          dead.push(...ids);
          next = store.applySplice(ids, [], stamp, "doc-start", []);
        } else {
          // revive two tombstones at once: when they sit in separate leaves, sumTree's fast paths
          // decline and the rebuild-first fallback repacks every leaf
          const a = dead.splice(Math.floor(r() * dead.length), 1)[0]!;
          const b = dead.splice(Math.floor(r() * dead.length), 1)[0]!;
          next = store.applySplice([], [a, b], stamp, "doc-start", []);
        }
        const before = idsOf(store);
        const after = idsOf(next);
        const expected = [...before].filter((id) => !after.has(id)).sort();
        expect([...next.removedChunks()].sort(), `${name} seed ${seed} step ${step}`).toEqual(expected);
        if (expected.length > 0) reportedSome = true;
        store = next;
      }
    }
    // Non-vacuity, for the backend that can lose an id: the walk must reach a removal.
    if (name === "sumTree") expect(reportedSome, "no edit removed a chunk id, so the property was never tested").toBe(true);
  });
}
