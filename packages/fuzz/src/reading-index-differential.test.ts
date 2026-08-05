// THE DIFFERENTIAL GATE for the Reading index (packages/model/src/reading-index.ts).
//
// WHAT IT PROVES, PRECISELY: the incremental update function is CORRECT -- equal to a from-scratch
// recompute at EVERY generation, not merely at the end of a multi-step edit. It is NOT the wall
// between us and corruption: under the memo design (reading.ts, Task 5) a miss recomputes, so a
// bug here is SLOW, not WRONG. Stating that here so nobody later mistakes this gate's scope and
// builds something load-bearing on a claim it does not make.
//
// WHY IT LIVES IN `@zettel/fuzz` and not beside `reading-index.ts`: it needs `OP_CORPUS`, and
// `@zettel/fuzz` depends on `@zettel/model` -- the reverse import would be a package cycle, and
// `packages/model/tsconfig.json` has `rootDir: src`, so `tsc -b` refuses it outright. This is the
// placement `sumtree-fallback.test.ts` and `projector-fallback.test.ts` already document for the
// same reason; the plan's sketch put this file in `packages/model/src/`.
import { expect, test } from "vitest";
import {
  apply, effectiveOf, foldTxn, pid, recomputeIndex, serializePositionId, tx,
  type Doc, type IndexState,
} from "@zettel/model";
import { OP_CORPUS } from "./op-corpus.js";
import { buildAgedRecord } from "./aged-record.js";

// Vitest's `toEqual` compares Maps and Sets by CONTENT, which is what these are. Compared whole
// rather than field-by-field on purpose: a field this gate forgot to name is a field it would
// stop checking the day someone added one.
const expectEqualIndexes = (actual: IndexState, expected: IndexState, message: string): void => {
  expect(actual, message).toEqual(expected);
};

test("the incremental fold equals the frozen oracle at every corpus generation", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue; // declared, not yet runnable -- see op-corpus.ts
    const start = buildAgedRecord(8);
    const docs = member.steps(start);
    const txns = member.txns(start);
    expect(txns.length, `corpus shape "${member.name}": steps() and txns() disagree`).toBe(docs.length);
    let state = recomputeIndex(start);
    for (const [i, next] of docs.entries()) {
      state = foldTxn(state, txns[i]!);
      expectEqualIndexes(
        state, recomputeIndex(next),
        `corpus shape "${member.name}" generation ${i + 1} diverged from the oracle`,
      );
    }
  }
});

// THE MEMBER'S OWN POINT, asserted at the level the gate above cannot see. `toEqual` on the whole
// state would go green for a claim-set state AND for a winner-only state that happened to agree
// with a winner-only oracle -- the two mutations in this task's report are what rule that out, but
// only this test says what the shape MEANS. gen2's winner is `heading`; retiring it in gen3 must
// promote `list-item`, which is a value a winner-only state no longer holds.
test("retire-promotes-runner-up: retiring the winning blockType claim promotes the loser", () => {
  const member = OP_CORPUS.find((m) => m.name === "retire-promotes-runner-up");
  if (!member) throw new Error('no corpus member named "retire-promotes-runner-up"');
  const start = buildAgedRecord(8);
  const docs = member.steps(start);
  expect(docs.length, "fixture check: three generations -- claim A, claim B, retire B").toBe(3);

  // `buildAgedRecord`'s first marker, which is the one `firstLiveMarkerOf` picks.
  const firstMarker = serializePositionId(pid("aged", 0));
  const typeOfFirstBlock = (d: Doc): string | undefined => {
    const entry = recomputeIndex(d).byMarker.get(firstMarker);
    if (entry === undefined) throw new Error("fixture check: the first marker is not in the index");
    return effectiveOf(entry)?.type;
  };

  expect(typeOfFirstBlock(docs[0]!), "gen1: claim A stands alone").toBe("list-item");
  expect(typeOfFirstBlock(docs[1]!), "gen2: claim B outranks A").toBe("heading");
  expect(typeOfFirstBlock(docs[2]!), "gen3: retiring B must promote A, not fall to the run's own type").toBe("list-item");
});

// The fold is order-free about RETIREMENT, and that is not decoration: ADR 019 §2's convergence
// claim is exactly this. A retirement delivered BEFORE the claim it names must still suppress it,
// which is only possible because `IndexState` carries the grow-only retired set rather than merely
// deleting from the claim arrays.
test("a retirement that arrives before the claim it names still suppresses it", () => {
  const member = OP_CORPUS.find((m) => m.name === "retire-promotes-runner-up");
  if (!member) throw new Error('no corpus member named "retire-promotes-runner-up"');
  const start = buildAgedRecord(8);
  const [t1, t2, t3] = member.txns(start);

  // Deliver: claim A, then the RETIREMENT of B, then B itself.
  const reordered = [t1!, t3!, t2!];
  let folded = recomputeIndex(start);
  let doc = start;
  for (const t of reordered) {
    folded = foldTxn(folded, t);
    doc = apply(doc, t);
  }
  expect(folded, "the fold disagreed with the oracle on an out-of-order retirement").toEqual(recomputeIndex(doc));
  for (const e of folded.byMarker.values()) {
    for (const c of e.blockType) expect(c.value, "the retired claim survived reordering").not.toBe("heading");
  }
});

// A transaction carrying no ops at all must be a no-op on the state, not a rebuild -- the shape a
// seam emits when it has nothing to say.
test("an empty transaction leaves the state equal to the oracle", () => {
  const d = buildAgedRecord(4);
  const state = recomputeIndex(d);
  expect(foldTxn(state, tx({ origin: "test", agent: "t" }))).toEqual(recomputeIndex(d));
});
