import { test, expect } from "vitest";
import { doc, marker, text, pid, apply, tx, turnInto, indent } from "./index.js";
import type { Doc, PositionId, Run } from "./index.js";
import { readingOf } from "./reading.js";

// "one" at offsets 1-3 (marker at 0), "two" at offsets 5-7 (marker at 4).
// `doc()` takes runs directly (fixtures.ts) -- no spliceAt/apply needed to build this fixture.
const twoBlocks = () =>
  doc(
    marker(pid("t", 1), "paragraph"), text(pid("t", 2), "one"),
    marker(pid("t", 5), "heading"), text(pid("t", 6), "two"),
  );

// Three blocks, middle one ("two", heading) entirely deleted. `deleted: true` spread directly
// onto the fixture run -- doc.test.ts's established idiom for a dead run -- is enough to drive
// offsetOf/isDeleted/runsFrom; livenessId is a merge-conflict concern, not a read-path one.
const threeBlocksMiddleDeleted = () =>
  doc(
    marker(pid("t", 1), "paragraph"), text(pid("t", 2), "one"),
    { ...marker(pid("t", 5), "heading"), deleted: true },
    { ...text(pid("t", 6), "two"), deleted: true },
    marker(pid("t", 9), "paragraph"), text(pid("t", 10), "three"),
  );

// A container marker ("t":1) holding `n` child blocks, each STRUCTURALLY parented to it (the
// marker run's own `parent` field -- `indent`'s mark-space equivalent is exercised separately
// below). `containerDeleted` kills the CONTAINER only: every child stays live and keeps naming
// it, which is what makes the deleted-parent gate a real observation rather than an empty
// fixture answering "no" for the wrong reason.
const nested = (n: number, containerDeleted = false) => {
  const runs: Run[] = [
    containerDeleted
      ? { ...marker(pid("t", 1), "list"), deleted: true }
      : marker(pid("t", 1), "list"),
  ];
  for (let i = 0; i < n; i++) {
    runs.push(marker(pid("t", 10 + i * 2), "list-item", undefined, pid("t", 1)));
    runs.push(text(pid("t", 11 + i * 2), "item"));
  }
  return doc(...runs);
};

test("blockSpanAt returns the block a caret sits in, with text and contentStart", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockSpanAt(2)?.text).toBe("one");
  expect(r.blockSpanAt(2)?.contentStart).toBe(1);
  expect(r.blockSpanAt(6)?.structuralType).toBe("heading");
  expect(r.blockSpanAt(6)?.text).toBe("two");
});

test("blockSpan reads ONE block by marker id", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockSpan(pid("t", 5))?.text).toBe("two");
  expect(r.blockSpan(pid("zzz", 9))).toBe(null);
});

// CRITICAL FIX (review round 1): `offsetOf` is NOT a liveness test -- for a deleted id it
// returns a live collapse point, not null (store.ts:22). The original guard (`offsetOf ===
// null`) let a deleted marker id through, and the runsFrom loop's `if (r.deleted) continue`
// then skipped the dead marker's own run and silently adopted the NEXT marker's type/text --
// mislabelled under the DEAD marker's own key. `blockSpan` must return null for a
// known-but-deleted marker id, not the next live block's content.
test("blockSpan returns null for a known-but-deleted marker id, never the next block's content", () => {
  const r = readingOf(threeBlocksMiddleDeleted());
  expect(r.blockSpan(pid("t", 5))).toBe(null);
});

// blockSpanAt has no analogous exposure to check: blockAt (both backends, array-store.ts and
// sumtree.ts) skips `r.deleted` runs while scanning and so can NEVER return a dead marker id --
// there is no live offset "inside" a fully-deleted block for a caret to land on, since live
// offsets don't index deleted content at all. Proved here across the doc's whole live range,
// rather than left as an unverified claim: no live offset ever resolves to the dead marker or
// its ("heading") type.
test("blockSpanAt never surfaces a deleted block, at any live offset", () => {
  const d = threeBlocksMiddleDeleted();
  const r = readingOf(d);
  for (let o = 0; o <= d.store.liveLength(); o++) {
    expect(r.blockAt(o)).not.toEqual(pid("t", 5));
    expect(r.blockSpanAt(o)?.structuralType).not.toBe("heading");
  }
});

// THE BOUNDARY GATE. The asymmetry that is REAL is marker-offset vs caret-offset: blockAt is
// strictly preceding, so asking it about a MARKER'S OWN offset returns the PRECEDING block.
// `blockInfo(markerId)` is that question's answer and no caller should ever compose it by hand.
//
// BOTH HALVES ARE PINNED HERE, and that is load-bearing rather than tidy: `reading.ts` warns
// against the `blockAt(offsetOf(markerId))` composition in THREE doc comments (on `blockAt`, on
// `blockInfo`, and at `mount.ts`'s marker-question call site), each of them citing "the BOUNDARY
// test in reading.test.ts" by name. Written for Task 2, this test asserted only the `blockAt`
// half and carried a note deferring the other to Task 7. Task 7 shipped `blockInfo` and never
// came back, so for the rest of the branch three shipped comments cited a pin that did not
// exist -- the failure class the branch itself calls Important rather than Minor. Deleting
// either expectation below makes those three citations false again.
//
// (The spec's original claim -- that blockAt and blockSpanAt diverge at a block's contentStart
// -- was REFUTED by measurement before this was written; see the spec's struck paragraph. They
// agree at every caret offset, and that equivalence is now itself pinned below.)
test("BOUNDARY: a marker's own offset is not its own block", () => {
  const d = twoBlocks();
  const r = readingOf(d);
  const marker5 = pid("t", 5);
  const markerOff = 4; // marker "t":5 sits here; its contentStart is 5

  // The real trap: blockAt at the marker's OWN offset names the block BEFORE it.
  expect(r.blockAt(markerOff)).toEqual(pid("t", 1));
  // And the answer: blockInfo names the marker asked about, at exactly that offset.
  expect(r.blockInfo(marker5)).toEqual({ markerId: marker5, off: markerOff, type: "heading", parent: "root" });
  // Stated as the composition the comments forbid, so the trap is the assertion and not an
  // inference a reader has to make from the two lines above.
  expect(r.blockAt(d.store.offsetOf(marker5)!), "blockAt(offsetOf(id)) is NOT blockInfo(id)")
    .not.toEqual(r.blockInfo(marker5)?.markerId);
});

// THE GUARDED EQUIVALENCE. blockAt and blockSpanAt agree at EVERY caret offset, because a
// block's contentStart is its marker's offset + 1 -- the two definitions are one statement
// shifted by the marker. Measured, then pinned: if they ever diverge at a caret offset, a
// contract changed and this says so.
test("BOUNDARY: blockAt and blockSpanAt agree at every caret offset", () => {
  const d = twoBlocks();
  const r = readingOf(d);
  for (let o = 0; o <= 8; o++) { // contentStart (5), one before, one after, and the rest
    const viaBlockAt = r.blockAt(o);
    const expected = viaBlockAt === null ? null : r.blockSpan(viaBlockAt);
    expect(r.blockSpanAt(o), `blockAt and blockSpanAt diverged at caret offset ${o}`)
      .toEqual(expected);
  }
});

test("Reading exposes no unbounded door", () => {
  const r = readingOf(twoBlocks()) as unknown as Record<string, unknown>;
  for (const forbidden of ["runs", "chunks", "markOps", "store", "doc"]) {
    expect(r[forbidden], `Reading must not expose ${forbidden}`).toBeUndefined();
  }
});

// THE DEEP DOOR. The shallow check above only proves `Reading` itself carries no `.store`. ADR
// 007/022 require the stronger claim: no value a `Reading` method RETURNS carries one either --
// not nested, not on a prototype. A single leaked reference anywhere in a returned value's
// reachable graph restores the O(record) path this interface exists to remove.
//
// EVERY struct-shaped return, not just the first one written. This originally covered `BlockSpan`
// alone, because `BlockSpan` was the only one that existed when it was written; Task 7 added
// `BlockInfo` and left it UNCERTIFIED while the enforcement claim -- "no value a Reading method
// returns carries a path back to Doc" -- is the milestone's headline. The certification is per
// RETURN TYPE, so a new one is not covered by an old one's test, and the loop below is written
// over a list precisely so the next type is added by appending an entry rather than by
// remembering to. (`blockAt` and `hasChildren` return a `PositionId | null` and a `boolean`; there
// is no struct to walk, which is why they are absent rather than overlooked.)
test("Reading exposes no unbounded door in its RETURN VALUES either", () => {
  const r = readingOf(twoBlocks());
  const returns: readonly [string, Record<string, unknown> | null][] = [
    ["BlockSpan (blockSpan)", r.blockSpan(pid("t", 5)) as Record<string, unknown> | null],
    ["BlockSpan (blockSpanAt)", r.blockSpanAt(6) as Record<string, unknown> | null],
    ["BlockInfo (blockInfo)", r.blockInfo(pid("t", 5)) as unknown as Record<string, unknown> | null],
  ];
  for (const [name, value] of returns) {
    expect(value, `fixture check: ${name} must be non-null for this to certify anything`).not.toBeNull();
    const v = value as Record<string, unknown>;
    for (const forbidden of ["store", "doc", "runs", "chunks", "markOps"]) {
      expect(v[forbidden], `${name} must not expose ${forbidden}`).toBeUndefined();
    }
    // Plain frozen data: no iterator protocol, no function values reachable.
    expect(typeof v[Symbol.iterator as unknown as string], `${name} must not be iterable`).toBe("undefined");
    for (const [k, field] of Object.entries(v)) {
      expect(typeof field, `${name}.${k} is a function -- plain data only`).not.toBe("function");
    }
    expect(Object.isFrozen(v), `${name} must be frozen`).toBe(true);
  }
});

// ── blockInfo: THE MARKER QUESTION ────────────────────────────────────────────────────────────

test("blockInfo: a blockType mark beats the marker run's own type", () => {
  let d = twoBlocks();
  d = apply(d, tx({ origin: "test", agent: "t" }, turnInto(d, pid("t", 1), "list-item", pid("t", 20))));
  expect(readingOf(d).blockInfo(pid("t", 1))?.type).toBe("list-item");
});

test("blockInfo: with no mark, the run's own markerType stands", () => {
  expect(readingOf(twoBlocks()).blockInfo(pid("t", 5))?.type).toBe("heading");
});

test("blockInfo: a parent of \"root\" reads as top-level, and off is the marker's offset", () => {
  const info = readingOf(twoBlocks()).blockInfo(pid("t", 5));
  expect(info?.parent).toBe("root");
  expect(info?.off).toBe(4);
});

test("blockInfo and hasChildren are safe on an unknown id", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockInfo(pid("zzz", 9))).toBe(null);
  expect(r.hasChildren(pid("zzz", 9))).toBe(false);
});

// The same trap `blockSpan` already pins: `offsetOf` is NOT a liveness test -- for a deleted id
// it returns a live COLLAPSE POINT, not null (store.ts:22). A `blockInfo` guarded only by
// `offsetOf === null` would sail past that and answer with whatever the index still holds for a
// marker that has no block. `isDeleted` is the liveness predicate; here it arrives through the
// index's own `run.deleted`, which `effectiveOf` already gates on.
test("blockInfo returns null for a known-but-deleted marker id", () => {
  expect(readingOf(threeBlocksMiddleDeleted()).blockInfo(pid("t", 5))).toBe(null);
});

// ── effectiveType ON BlockSpan (DECISION 1) ───────────────────────────────────────────────────
//
// The whole reason `structuralType` was renamed: `turnInto` is a mark op and never touches a
// marker's `markerType`, so after a conversion the two facts permanently disagree. This pins
// that they disagree AND that both are readable from the same span -- which is what makes row
// 3's pending migration `span.effectiveType`, one field, rather than a hand-composed second
// call whose null branch is one more place to get the type wrong.
test("blockSpan: effectiveType is mark-resolved where structuralType is the run's own", () => {
  let d = twoBlocks();
  d = apply(d, tx({ origin: "test", agent: "t" }, turnInto(d, pid("t", 1), "list-item", pid("t", 20))));
  const span = readingOf(d).blockSpan(pid("t", 1));
  expect(span?.structuralType).toBe("paragraph"); // the marker run, untouched by the mark
  expect(span?.effectiveType).toBe("list-item");  // mark space, which is what a caller means
  // One fact, two doors: the span's effective half and blockInfo's `type` are the same read.
  expect(readingOf(d).blockInfo(pid("t", 1))?.type).toBe(span?.effectiveType);
});

// Row 3 reaches its span through an OFFSET (`blockSpanAt(caretOffset)`), never through a marker
// id it already holds -- so the field has to be there on that path too, or the migration is not
// one call after all.
test("blockSpanAt carries effectiveType too -- the path row 3 actually uses", () => {
  let d = twoBlocks();
  d = apply(d, tx({ origin: "test", agent: "t" }, turnInto(d, pid("t", 1), "list-item", pid("t", 20))));
  const span = readingOf(d).blockSpanAt(2);
  expect(span?.structuralType).toBe("paragraph");
  expect(span?.effectiveType).toBe("list-item");
});

// ── hasChildren ───────────────────────────────────────────────────────────────────────────────

test("hasChildren: true for a parent with one child, false for a leaf", () => {
  let d = twoBlocks();
  d = apply(d, tx({ origin: "test", agent: "t" }, indent(d, pid("t", 5), pid("t", 1), pid("t", 21))));
  const r = readingOf(d);
  expect(r.hasChildren(pid("t", 1))).toBe(true);
  expect(r.hasChildren(pid("t", 5))).toBe(false);
});

// DECISION 2, carried here explicitly from the index task. `childCounts` keys on each child's
// EFFECTIVE parent and never asks whether that parent is alive, so the raw map says "3" for a
// marker with no block. Both the fold and the frozen oracle derive the map through the SAME
// `childCounts`, so the differential gate is structurally blind to this -- it can only be
// caught here, at the read.
//
// The gate is built so a `false` can only come from the liveness test: the children are asserted
// LIVE and asserted to still name the dead container, and the live-container fixture is the
// positive control proving the fixture shape really does produce `true` when the parent is alive.
test("hasChildren: a DELETED parent has no children, though its children survive and still name it", () => {
  expect(readingOf(nested(3)).hasChildren(pid("t", 1))).toBe(true); // positive control

  const r = readingOf(nested(3, true));
  // The children outlive the container and still point at it -- so `false` below is the liveness
  // gate answering, not an empty fixture.
  expect(r.blockInfo(pid("t", 10))?.parent).toEqual(pid("t", 1));
  expect(r.blockInfo(pid("t", 12))?.parent).toEqual(pid("t", 1));
  expect(r.blockInfo(pid("t", 1))).toBe(null); // the container itself has no block
  expect(r.hasChildren(pid("t", 1))).toBe(false);
});

// The interface must not contradict itself. `blockInfo(id) === null` means "this id names no
// block"; `hasChildren(id) === true` asserts a parent-child edge whose parent is that same
// block. Both cannot hold at once, and this sweeps every marker id in a fixture built to make
// them disagree if the liveness gate is dropped.
test("INVARIANT: hasChildren(id) implies blockInfo(id) is not null", () => {
  for (const d of [twoBlocks(), threeBlocksMiddleDeleted(), nested(3), nested(3, true)]) {
    const r = readingOf(d);
    for (const run of d.store.runs()) {
      if (run.kind !== "marker") continue;
      if (!r.hasChildren(run.id)) continue;
      expect(r.blockInfo(run.id), `hasChildren said true for a marker with no block`).not.toBe(null);
    }
  }
});

// ── THE HEADLINE'S OWN GATE: hasChildren CONTAINS NO LOOP ─────────────────────────────────────
//
// COUNTED, NEVER TIMED. Two containers, because `hasChildren` can reach two:
//
//   1. THE INDEX -- `Map`. A `for (const … of state.byMarker)` (the "arguably linear"
//      implementation this design exists to refuse) trips `Symbol.iterator`;
//      `.forEach`/`.keys()`/`.values()`/`.entries()` are the other doors. All five are patched
//      on `Map.prototype` and counted, and `get` is counted separately and asserted CONSTANT
//      across three record sizes -- the boundedness claim as a counter, not an equality check
//      against a magic number.
//   2. THE STORE -- `runs()` / `runsFrom()`. `hasChildren`'s closure holds `doc`, and the
//      implementation it replaces (`hasChildBlocks`, packages/view-dom/src/mount.ts -- cited by
//      SYMBOL, because this branch measured line-number citations to have no stable referent at
//      all, and the number this comment shipped with, `:793`, was already a different line by the
//      end of the same branch) is LITERALLY
//      `for (const r of doc.store.runs())`. An earlier version of this gate patched
//      `Map.prototype` only and asserted in a comment that "Map is the only container
//      hasChildren may touch" -- an assumption the gate then RELIED ON instead of TESTING.
//      Measured: injecting exactly that `runs()` walk left the file 19/19 green, iterations 0,
//      gets 3. A gate that passes under the mutation it names is not a gate. The fixture doc's
//      store is now shimmed and both counters asserted zero; the injected walk reddens it
//      (see the fix-round mutation table in the task report).
//
// Deliberately holds its saved originals in an ARRAY, and reads every one of them BEFORE the
// patch goes on: a `Map` (or any `.get`) used by the harness itself inside the counted window
// lands in the counter and turns a meaningful "3" into a meaningless "8". Measured that way
// first; the array is the fix, not a style preference.
const ITER_KEYS = ["forEach", "keys", "values", "entries", Symbol.iterator] as const;
const countMapWork = <T>(fn: () => T): { result: T; gets: number; iterations: number } => {
  const proto = Map.prototype as unknown as Record<string | symbol, unknown>;
  const originalGet = Map.prototype.get;
  const originalIters = ITER_KEYS.map((k) => proto[k] as (this: unknown, ...a: unknown[]) => unknown);
  let gets = 0;
  let iterations = 0;
  try {
    proto["get"] = function (this: Map<unknown, unknown>, k: unknown) { gets++; return originalGet.call(this, k); };
    ITER_KEYS.forEach((k, i) => {
      const original = originalIters[i]!;
      proto[k] = function (this: unknown, ...a: unknown[]) { iterations++; return original.call(this, ...a); };
    });
    const result = fn();
    return { result, gets, iterations };
  } finally {
    proto["get"] = originalGet;
    ITER_KEYS.forEach((k, i) => { proto[k] = originalIters[i]; });
  }
};

// The store half of the gate. The shim wraps the two unbounded/bounded run doors a `Reading`'s
// closure can still reach; the counters are zeroed AFTER the Reading is constructed, because the
// index build legitimately calls `runs()` and is not the claim being measured.
const shimmedDoc = (d: Doc) => {
  const counts = { runs: 0, runsFrom: 0 };
  const store = {
    ...d.store,
    runs: () => { counts.runs++; return d.store.runs(); },
    runsFrom: (id: PositionId) => { counts.runsFrom++; return d.store.runsFrom(id); },
  };
  return { doc: { ...d, store }, counts };
};

test("hasChildren is a bounded lookup: no Map iteration, no run walk, and a get-count constant in record size", () => {
  const measured: { blocks: number; gets: number; iterations: number; runs: number; runsFrom: number }[] = [];
  for (const blocks of [8, 64, 512]) {
    const { doc: d, counts } = shimmedDoc(nested(blocks));
    const r = readingOf(d); // built OUTSIDE the window: the index build is not the claim
    counts.runs = 0;
    counts.runsFrom = 0;
    const m = countMapWork(() => r.hasChildren(pid("t", 1)));
    expect(m.result, `hasChildren wrong at ${blocks} blocks`).toBe(true);
    measured.push({ blocks, gets: m.gets, iterations: m.iterations, runs: counts.runs, runsFrom: counts.runsFrom });
  }
  for (const m of measured) {
    expect(m.iterations, `hasChildren iterated a Map at ${m.blocks} blocks -- it grew a loop`).toBe(0);
    expect(m.runs, `hasChildren called store.runs() at ${m.blocks} blocks -- it walked the record`).toBe(0);
    expect(m.runsFrom, `hasChildren called store.runsFrom() at ${m.blocks} blocks -- it walked runs`).toBe(0);
  }
  // The boundedness claim, as a COUNTER rather than an equality against a magic number: whatever
  // the lookup count is, it must be the SAME at 8, 64 and 512 blocks. (Measured today: 3 --
  // serializePositionId's own base64 cache hit, byMarker, children. Recorded, not asserted; a
  // fourth bounded lookup is a refactor, a count that MOVES with the record is the bug.)
  const counts = new Set(measured.map((m) => m.gets));
  expect(counts.size, `hasChildren's lookup count moved with record size: ${JSON.stringify(measured)}`).toBe(1);
});
