import { expect, test } from "vitest";
import { pid, pidEquals } from "./ids.js";
import { marker, text, doc } from "./fixtures.js";
import { materialize, offsetOf, isDeleted, positionCount } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { turnInto } from "./marks.js";
import { rebase } from "./rebase.js";
import { resolveBlock } from "./block-link.js";

// Edit-matrix guarantee tests for resolveBlock — the PERMANENT model contract
// for block-link handles (ADR 013's block-level sibling of resolveAnchor).
// A block link is a marker PositionId. resolveBlock returns exactly one of:
//   {position, exact:true}  -> the block is live, right here.
//   {position, exact:false} -> the block WAS here and died (merge/delete);
//                              position is the collapse point.
//   null                    -> the id was NEVER in this doc (foreign/unknown).
// Fixtures use SPACED ids (agent "u", counters spaced by >=10) so a marker id
// never collides with an adjacent text run's claimed counter range (a text
// run `text(pid(agent,N), s)` claims counters N..N+s.length-1).

const meta = (agent = "u") => ({ origin: agent, agent });

test("text-edit-elsewhere: position tracks the insert width, handle id unchanged", () => {
  const P1 = pid("u", 0);
  const P2 = pid("u", 20);
  const d = doc(
    marker(P1, "paragraph"),
    text(pid("u", 30), "one"),
    marker(P2, "paragraph"),
    text(pid("u", 40), "two"),
  );
  // 0:P1, 1:'o', 2:'n', 3:'e', 4:P2, 5:'t', 6:'w', 7:'o'
  expect(resolveBlock(d, P2)).toEqual({ position: 4, exact: true });

  // Insert "XY" into P1's block (offset 1), well away from P2's marker.
  const d2 = apply(d, tx(meta(), spliceAt(d, 1, 0, [text(pid("v", 0), "XY")])));
  expect(materialize(d2)).toBe(" XYone two");
  // P2 shifted right by exactly the insert width (2); same id, still exact.
  expect(resolveBlock(d2, P2)).toEqual({ position: 6, exact: true });
});

test("turnInto: {exact:true}, position unchanged, id stable", () => {
  const P1 = pid("u", 0);
  const d = doc(marker(P1, "paragraph"), text(pid("u", 30), "one"));
  expect(resolveBlock(d, P1)).toEqual({ position: 0, exact: true });

  const d2 = apply(d, tx(meta(), turnInto(d, P1, "heading", pid("u", 900))));
  // turnInto is a mark op only — no structural change, no offset shift.
  expect(resolveBlock(d2, P1)).toEqual({ position: 0, exact: true });
});

test("split mid-block: original marker stays with the FIRST half; second half gets a NEW id", () => {
  const P1 = pid("u", 0);
  const d = doc(marker(P1, "paragraph"), text(pid("u", 30), "one"));
  expect(resolveBlock(d, P1)).toEqual({ position: 0, exact: true });

  // Enter at "on|e": caret offset 3 (marker + "on"). Split = insert a new
  // marker at the caret (mirrors planEdit's split in view-dom/src/input.ts:
  // spliceAt(doc, lo, 0, [marker(newId, type)])).
  const newMarker = pid("u", 100);
  const d2 = apply(d, tx(meta(), spliceAt(d, 3, 0, [marker(newMarker, "paragraph")])));
  expect(materialize(d2)).toBe(" on e");

  // Original marker: unchanged position, still exact — it heads the FIRST half ("on").
  expect(resolveBlock(d2, P1)).toEqual({ position: 0, exact: true });
  // New marker: a genuinely different id, heads the SECOND half ("e").
  expect(pidEquals(P1, newMarker)).toBe(false);
  expect(resolveBlock(d2, newMarker)).toEqual({ position: 3, exact: true });
});

// CHARACTERIZATION (grounded via scratch run before pinning): splitting at the
// very START of a block's content (Enter at "|one") inserts the new marker
// immediately after the original marker and before the prose — because the
// split op anchors on `positionIdAt(doc, offset-1)`, which at content-start
// IS the original marker's own id. The prose therefore lands after the NEW
// marker, and the ORIGINAL marker is left heading an EMPTY block. This
// matches the design spec's stated expectation exactly (prose moves under
// the new marker; original marker heads an empty block, {exact:true}) — so
// it is pinned as-is, not reinterpreted.
test("split-at-start (characterization): prose moves under the new marker; original marker heads an empty block", () => {
  const P1 = pid("u", 0);
  const d = doc(marker(P1, "paragraph"), text(pid("u", 30), "one"));

  // Enter at content start: caret offset 1 (immediately after the marker).
  const newMarker = pid("u", 200);
  const d2 = apply(d, tx(meta(), spliceAt(d, 1, 0, [marker(newMarker, "paragraph")])));
  expect(materialize(d2)).toBe("  one"); // P1's marker, newMarker, then "one"

  // Original marker: still exact, but now heads an EMPTY block (immediately
  // followed by newMarker, no content in between).
  expect(resolveBlock(d2, P1)).toEqual({ position: 0, exact: true });
  // New marker: heads the prose that used to belong to P1.
  expect(resolveBlock(d2, newMarker)).toEqual({ position: 1, exact: true });
});

test("merge/delete: {exact:false} at the collapse point (a valid in-doc offset)", () => {
  const P1 = pid("u", 0);
  const P2 = pid("u", 20);
  const d = doc(
    marker(P1, "paragraph"),
    text(pid("u", 30), "one"),
    marker(P2, "paragraph"),
    text(pid("u", 50), "two"),
  );
  const offP2 = offsetOf(d, P2)!;
  expect(offP2).toBe(4);

  // Delete P2's marker -> P2's block merges into P1's block.
  const merged = apply(
    d,
    tx(meta(), spliceAt(d, offP2, 1, undefined, undefined, undefined, pid("del", 0))),
  );
  expect(materialize(merged)).toBe(" onetwo");
  expect(isDeleted(merged, P2)).toBe(true);

  // Tombstone still addressable (collapse point), and resolveBlock reports
  // the dead-but-known outcome, distinct from foreign/unknown (null).
  expect(offsetOf(merged, P2)).not.toBeNull();
  expect(resolveBlock(merged, P2)).toEqual({ position: offsetOf(merged, P2), exact: false });
  expect(resolveBlock(merged, P2)).toEqual({ position: 4, exact: false });

  // P1 (the surviving block) is unaffected.
  expect(resolveBlock(merged, P1)).toEqual({ position: 0, exact: true });
});

test("paste: a fresh-id copy of the block's subtree; original stays exact, copy is a distinct id", () => {
  const P1 = pid("u", 0);
  const d = doc(marker(P1, "paragraph"), text(pid("u", 30), "one"));
  expect(resolveBlock(d, P1)).toEqual({ position: 0, exact: true });

  // Paste appends a COPY of the block's subtree at doc-end, with FRESH ids.
  const P1copy = pid("u", 300);
  const pasted = apply(
    d,
    tx(meta(), spliceAt(d, positionCount(d), 0, [marker(P1copy, "paragraph"), text(pid("u", 310), "one")])),
  );
  expect(materialize(pasted)).toBe(" one one");

  // Original handle: unchanged, still exact, same position.
  expect(resolveBlock(pasted, P1)).toEqual({ position: 0, exact: true });
  // The copy: a genuinely different id, its own exact position.
  expect(pidEquals(P1, P1copy)).toBe(false);
  expect(resolveBlock(pasted, P1copy)).toEqual({ position: 4, exact: true });
});

test("concurrent: a second agent's rebased-in ops don't disturb the local handle's resolution (agent-scoped ids)", () => {
  const base = doc(text(pid("base", 0), "XY"));
  const P_loc = pid("loc", 0);
  // Local agent "loc" inserts a new block (marker + "hi") at doc-end.
  const t1: Transaction = tx(
    { origin: "loc", agent: "loc" },
    spliceAt(base, 2, 0, [marker(P_loc, "paragraph"), text(pid("loc", 10), "hi")]),
  );
  // Remote agent "rem" concurrently inserts unrelated text at doc-start.
  const t2: Transaction = tx(
    { origin: "rem", agent: "rem" },
    spliceAt(base, 0, 0, [text(pid("rem", 0), "Z")]),
  );

  const orderA = apply(apply(base, t1), rebase(t2, t1));
  const orderB = apply(apply(base, t2), rebase(t1, t2));
  // Convergence: both merge orders land on the same document...
  expect(materialize(orderA)).toBe(materialize(orderB));
  // ...and the LOCAL handle resolves IDENTICALLY in both orders — the
  // "rem" agent's concurrent, unrelated insert (which shifts P_loc's offset
  // by the same +1 in both orders) never disturbs P_loc's own identity or
  // exactness. Agent-scoped ids: "rem" can never mint a colliding id.
  expect(resolveBlock(orderA, P_loc)).toEqual(resolveBlock(orderB, P_loc));
  expect(resolveBlock(orderA, P_loc)).toEqual({ position: 3, exact: true });
});

test("foreign id: never in this doc -> null, no throw", () => {
  const d = doc(marker(pid("u", 0), "paragraph"), text(pid("u", 30), "one"));
  const foreign = pid("nope", 9999);
  expect(() => resolveBlock(d, foreign)).not.toThrow();
  expect(resolveBlock(d, foreign)).toBeNull();
});
