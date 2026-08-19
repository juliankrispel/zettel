// readThreads, both storage forms, ONE row builder (task-6-brief.md). Fixture vocabulary: two
// docs, storage the ONLY variable — quarried from the probe (cc/threads-unplaced-probe,
// probe-unplaced.test.ts), re-typed against the merged model (plain Doc now carries
// `unplaced` directly; there is no separate RecordDoc).
import { test, expect, beforeAll } from "vitest";
import {
  anchorAt, apply, createAllocator, doc as mkDoc, marker, materialize,
  pid, positionCount, retireIsland, serializePositionId, spliceAt, text, tx,
  type Doc, type MarkOp, type PositionId,
} from "@zettel/model";
import { commentThreadIsland, registerCommentIsland } from "@zettel/island-comment";
import { COMMENT_MARK, MARGINALIA, readThreads, type Thread } from "./comments.js";

beforeAll(() => registerCommentIsland());

// ---- the two fixtures -------------------------------------------------------

const THREAD = pid("t", 0);
const HANDLE = serializePositionId(THREAD);
const ANCHOR_ID = pid("k", 0);

// " hello world" split as marker(a,0)="hello"'s marker, text(a,1)="hello", marker(b,0)="world"'s
// marker, text(b,1)="world" — 12 positions, 0..11. The anchor covers "hello" at [1, 6) in BOTH
// fixtures: prose is what the anchor points at, and prose is identical between the two forms.
const prose = (): Doc => mkDoc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
);

const anchorOp = (d: Doc): MarkOp => ({
  id: ANCHOR_ID, type: COMMENT_MARK, action: "add",
  start: anchorAt(d, 1, "before"), end: anchorAt(d, 6, "after"), value: HANDLE,
});

/** TODAY: the thread occupies two positions at the document's end (region marker + island). */
const placedFixture = (): Doc => {
  const base = mkDoc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
    marker(pid("m", 0), MARGINALIA),
    commentThreadIsland(THREAD, mkDoc()),
  );
  return { ...base, markOps: [anchorOp(base)] };
};

/** PROPOSED: the same thread, in the doc-level collection. The body sequence is pure prose. */
const unplacedFixture = (): Doc => {
  const base = prose();
  const withMark: Doc = { ...base, markOps: [anchorOp(base)] };
  return apply(withMark, tx({ origin: "test", agent: "t" }, { op: "unplaced-add", island: commentThreadIsland(THREAD, mkDoc()) }));
};

const only = (rows: readonly Thread[]): Thread => {
  expect(rows.length, "exactly one thread in the reading").toBe(1);
  return rows[0]!;
};

// ---- G1: identical rows across storage forms --------------------------------

test("G1: identical Thread rows — fresh, after an insert before the anchor, after anchored-prose death", () => {
  // fresh
  expect(only(readThreads(unplacedFixture()))).toEqual(only(readThreads(placedFixture())));

  // after an insert BEFORE the anchor (both forms' anchors must shift identically)
  const insertBefore = (d: Doc): Doc => {
    const alloc = createAllocator("i", 0);
    return apply(d, tx({ origin: "test", agent: "i" }, spliceAt(d, 1, 0, [text(alloc.alloc(2)[0]!, "XX")])));
  };
  const p1 = only(readThreads(insertBefore(placedFixture())));
  const u1 = only(readThreads(insertBefore(unplacedFixture())));
  expect(p1.anchor).toEqual({ from: 3, to: 8 });
  expect(u1).toEqual(p1);

  // after anchored-prose death (the whole "hello" span deleted)
  const killAnchorText = (d: Doc): Doc =>
    apply(d, tx({ origin: "test", agent: "d" }, spliceAt(d, 1, 5, undefined, undefined, undefined, pid("d", 0))));
  const p2 = only(readThreads(killAnchorText(placedFixture())));
  const u2 = only(readThreads(killAnchorText(unplacedFixture())));
  expect(u2).toEqual(p2);
});

test("G1/orphan: dead anchor collapses to a point (to === from, never null) in BOTH forms", () => {
  const killAnchorText = (d: Doc): Doc =>
    apply(d, tx({ origin: "test", agent: "d" }, spliceAt(d, 1, 5, undefined, undefined, undefined, pid("d", 0))));
  for (const make of [placedFixture, unplacedFixture]) {
    const t = only(readThreads(killAnchorText(make())));
    expect(t.deleted, "the thread itself is untouched by a prose delete").toBe(false);
    expect(t.anchor, "orphan is zero-width, never null").toEqual({ from: 1, to: 1 });
    expect(t.anchorText).toBe("");
  }
});

// ---- G4: a whole-body delete cannot name an unplaced thread -----------------

test("G4: a whole-body delete cannot name an unplaced thread; CONTROL: same gesture tombstones the placed twin with removedWithText true", () => {
  // UNPLACED: sweep the entire body. No position names the island, so no splice can touch it.
  const u = unplacedFixture();
  const sweptU = apply(u, tx({ origin: "test", agent: "d" }, spliceAt(u, 0, positionCount(u), undefined, undefined, undefined, pid("d", 0))));
  expect(materialize(sweptU)).toBe("");
  const tu = only(readThreads(sweptU));
  expect(tu.deleted, "no splice can name an island that holds no position").toBe(false);
  expect(tu.removedWithText, "unconstructible, not false-by-check").toBe(false);

  // CONTROL: the identical gesture on the identical prose, PLACED form — the island itself sits
  // in the swept range, so it tombstones and removedWithText reports true.
  const p = placedFixture();
  const sweptP = apply(p, tx({ origin: "test", agent: "d" }, spliceAt(p, 0, positionCount(p), undefined, undefined, undefined, pid("d", 0))));
  expect(readThreads(sweptP).length, "swept threads are hidden from the default reading").toBe(0);
  const tp = only(readThreads(sweptP, { showDeleted: true }));
  expect(tp.deleted).toBe(true);
  expect(tp.removedWithText, "it went with the prose — not a retraction").toBe(true);
});

// ---- G5 (read half): retirement --------------------------------------------

test("G5 (read half): retired unplaced thread — hidden by default; under showDeleted deleted:true, deletedBy = pidCompare-max retirer, removedWithText false (unconstructible, both directions asserted)", () => {
  const base = unplacedFixture();
  // Two retirements of the SAME island, from two agents whose pidCompare order is opposite their
  // arrival order — proves deletedBy is the pidCompare-MAX retirer, not "whichever arrived last".
  const withR1 = apply(base, tx({ origin: "test", agent: "r2" }, retireIsland(THREAD, pid("r2", 0))));
  const retired = apply(withR1, tx({ origin: "test", agent: "r1" }, retireIsland(THREAD, pid("r1", 0))));

  // direction 1: hidden by default
  expect(readThreads(retired).length).toBe(0);

  // direction 2: revealed under showDeleted, with the right fields
  const t = only(readThreads(retired, { showDeleted: true }));
  expect(t.deleted).toBe(true);
  expect(t.deletedBy, "pidCompare-max retirer, not arrival order").toBe("r2");
  expect(t.removedWithText, "no position ⇒ no splice can name it ⇒ unconstructible").toBe(false);

  // "unconstructible", both directions: even LAYERING a whole-body text sweep on top of the
  // retirement cannot make removedWithText true — there is no position for a splice to share a
  // livenessId with, retired or not.
  const swept = apply(retired, tx({ origin: "test", agent: "d" }, spliceAt(retired, 0, positionCount(retired), undefined, undefined, undefined, pid("d", 0))));
  const t2 = only(readThreads(swept, { showDeleted: true }));
  expect(t2.deleted).toBe(true);
  expect(t2.removedWithText).toBe(false);
});

// ---- ordering -----------------------------------------------------------

test("ordering: two unplaced threads on ONE span order by pidCompare(handle); Pin 3: placed rows keep document order and precede unplaced rows", () => {
  const t1 = pid("z", 0); // higher-sorting agent name
  const t2 = pid("a", 0); // lower-sorting agent name
  const h1 = serializePositionId(t1), h2 = serializePositionId(t2);
  const base = prose();
  const markFor = (id: PositionId, handle: string): MarkOp => ({
    id, type: COMMENT_MARK, action: "add",
    start: anchorAt(base, 1, "before"), end: anchorAt(base, 6, "after"), value: handle,
  });
  let d: Doc = { ...base, markOps: [markFor(pid("k1", 0), h1), markFor(pid("k2", 0), h2)] };
  // Insert the HIGHER-sorting thread into the map FIRST — Map iteration order would put it
  // first if the fold trusted insertion order instead of sorting by pidCompare(handle).
  d = apply(d, tx({ origin: "test", agent: "z" }, { op: "unplaced-add", island: commentThreadIsland(t1, mkDoc()) }));
  d = apply(d, tx({ origin: "test", agent: "a" }, { op: "unplaced-add", island: commentThreadIsland(t2, mkDoc()) }));

  const rows = readThreads(d);
  expect(rows.map((r) => r.handle)).toEqual([h2, h1]); // pidCompare("a",...) < pidCompare("z",...)

  // Pin 3: a PLACED thread, anchored later in the body ("world"), still comes FIRST — document
  // order for placed rows, unconditionally ahead of every unplaced row.
  const placedThread = pid("p", 0);
  const placedHandle = serializePositionId(placedThread);
  const placedMark: MarkOp = {
    id: pid("pk", 0), type: COMMENT_MARK, action: "add",
    start: anchorAt(d, 7, "before"), end: anchorAt(d, 12, "after"), value: placedHandle,
  };
  const region = pid("m", 0);
  const withPlaced = apply(
    { ...d, markOps: [...d.markOps, placedMark] },
    tx({ origin: "test", agent: "p" }, spliceAt(d, positionCount(d), 0, [marker(region, MARGINALIA), commentThreadIsland(placedThread, mkDoc())])),
  );
  const rows2 = readThreads(withPlaced);
  expect(rows2.map((r) => r.handle)).toEqual([placedHandle, h2, h1]);
});
