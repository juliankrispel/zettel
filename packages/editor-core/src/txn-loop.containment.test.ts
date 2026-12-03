import { expect, test } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, anchorAt, materialize, type Skip } from "@zettel/model";
import { createTxnLoop } from "@zettel/test-islands/bound";

const base = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

// GUARD THE FAILURE CLASS, NOT THE CORPSE. Row 29's original trigger — a doc-end caret resolving
// into a region showBlock hides — is FIXED (ed121e2, nearestRenderedOffset). Reproducing it would
// prove nothing about the class. An injected throw is the honest instrument: ANY presentation
// hook that throws must not take the repaint with it.
const throwing = () => { throw new Error("caret restore blew up"); };

test("a throwing restoreCaret does not abort applyExternal, and IS reported", () => {
  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { peer: "obs", onSkip: (s) => skips.push(s) });
  let painted = 0;

  const ok = loop.applyExternal(
    tx({ origin: "user", peer: "peer" }, spliceAt(base, 0, 0, [text(pid("peer", 0), "X")])),
    {
      snapshotCaret: () => ({ lo: anchorAt(base, 0, "before"), hi: anchorAt(base, 0, "before") }),
      afterApply: () => { painted += 1; },
      restoreCaret: throwing,
    },
  );

  expect(ok).toBe(true);                              // the caller's post-call notify() is reachable
  expect(painted).toBe(1);                            // the repaint ran
  expect(materialize(loop.getDoc())).toContain("X");  // the peer's write landed
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
  expect(skips[0]!.detail).toContain("restoreCaret");
});

test("a throwing afterApply is contained too, and the doc still integrates", () => {
  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { peer: "obs", onSkip: (s) => skips.push(s) });
  const ok = loop.applyExternal(
    tx({ origin: "user", peer: "peer" }, spliceAt(base, 0, 0, [text(pid("peer", 0), "Y")])),
    { afterApply: throwing },
  );
  expect(ok).toBe(true);
  expect(materialize(loop.getDoc())).toContain("Y");
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
});

// THE BOUNDARY. Containment must not creep down into the doc mutation: a transaction that cannot
// apply is a correctness failure, and swallowing it would turn this fix into the bug it fixes.
test("a throw from the APPLY itself is NOT contained", () => {
  const loop = createTxnLoop(base, { peer: "obs", onSkip: () => {} });
  const forged = { ops: [{ op: "splice", deleteIds: [pid("a", 1)] }], meta: { origin: "user", peer: "peer" } } as never;
  expect(() => loop.applyExternal(forged, {})).toThrow(/livenessId/);
});
