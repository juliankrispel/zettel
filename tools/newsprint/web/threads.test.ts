import { test, expect } from "vitest";
import {
  apply, createAllocator, doc, marker, pid, text, serialize, tx, anchorAt, spliceAt, type MarkOp,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildRecordThread, COMMENT_MARK } from "@zettel/marginalia";
import { Client } from "@zettel/collaboration";
import { classify, debugSetFallbackSinkForTest, decorationsFor, groupLine, ORPHAN_SENTENCE } from "./threads.ts";

// `resolve()` is a `setResolved` island-change op, dispatched through the global island
// registry (packages/model/src/island-registry.ts's `getIslandModel`). Unregistered, `apply`
// no-ops the change silently (resolved stays false with no error) -- confirmed by reading
// tools/collab-proto/test/resolved-reading.test.ts, which registers for exactly this reason.
registerCommentIsland();

const PROSE = "Zettel is a rich text editing framework that is different.";

// A record with three threads: one open, one resolved-with-live-anchor, one that is BOTH
// resolved and orphaned -- the shape the real record actually holds (379.anVsaWFu).
const seeded = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const open = c.comment(1, 7, "test", 1_785_000_000_000).handle;              // "Zettel"
  const resolved = c.comment(13, 17, "test", 1_785_000_000_001).handle;        // "rich"
  c.resolve(resolved, "test", 1_785_000_000_002);
  const both = c.comment(18, 22, "test", 1_785_000_000_003).handle;            // "text"
  c.resolve(both, "test", 1_785_000_000_004);
  // Kill the third thread's anchored text -- the orphan-making edit, through the Client's own
  // delete verb (never a hand-forged txn). The verb is `deleteRange`, NOT `delete`.
  c.deleteRange(18, 4, "test", 1_785_000_000_005);
  return { c, open, resolved, both };
};

test("the fixture really produces a collapsed anchor — prove the fixture first", () => {
  const { c, both } = seeded();
  const t = classify(c.doc).group.find((v) => v.thread.handle === both)!;
  expect(t.thread.anchor).not.toBe(null);
  expect(t.thread.anchor!.to, "an orphan is zero-width, not null (F2)").toBe(t.thread.anchor!.from);
  expect(t.thread.anchorText).toBe("");
});

test("open threads are in the rail; resolved and orphaned are in the group", () => {
  const { c, open, resolved, both } = seeded();
  const r = classify(c.doc);
  expect(r.open.map((v) => v.thread.handle)).toEqual([open]);
  expect(r.group.map((v) => v.thread.handle).sort()).toEqual([resolved, both].sort());
});

// THE NON-OBVIOUS ONE. A thread that is resolved AND orphaned is listed ONCE and counted in
// BOTH numbers. Under a partition with resolved winning, the real record's line would read
// "0 orphaned" while an orphan sat in the list -- the lie of omission the ruling exists to
// prevent.
test("counts are property counts, not a partition", () => {
  const { c } = seeded();
  const r = classify(c.doc);
  expect(r.group.length, "listed once").toBe(2);
  expect(r.counts).toEqual({ resolved: 2, orphaned: 1 });
  expect(groupLine(r.counts)).toBe("2 resolved · 1 orphaned");
});

test("the group line uses the published word", () => {
  expect(groupLine({ resolved: 3, orphaned: 1 })).toBe("3 resolved · 1 orphaned");
  for (const banned of ["detached", "dead", "lost", "broken"]) {
    expect(groupLine({ resolved: 1, orphaned: 1 })).not.toContain(banned);
    expect(ORPHAN_SENTENCE).not.toContain(banned);
  }
});

test("only open, anchored threads paint — a zero-width anchor paints nothing", () => {
  const { c, open } = seeded();
  const decs = decorationsFor(c.doc);
  expect(decs.length).toBe(1);
  expect(decs[0]!.className).toContain(`zthread-${open}`);
  expect(decs[0]!.to).toBeGreaterThan(decs[0]!.from);
});

test("a retracted thread is in neither list", () => {
  const { c, open } = seeded();
  c.retractThread(open, "test", 1_785_000_000_006);
  const r = classify(c.doc);
  expect(r.open).toEqual([]);
  expect(r.group.some((v) => v.thread.handle === open)).toBe(false);
});

// Ruling 4 / Pin 3: the rail (this pane's list) must never present its render order as time.
// `readThreads` (packages/marginalia) already carries the ordering property -- unplaced rows
// with a tied anchor sort by `pidCompare(handle)`, never by which one was filed first -- but
// nothing in this package pinned that the rail's own read path (`classify`, with its lineage
// cache sitting in front of `readThreads`) actually delivers that order to a reader rather than
// silently reshuffling or memoizing around it. File the HIGHER-sorting agent's thread FIRST: if
// either layer trusted filing order instead of the tiebreak, this thread would render first.
test("Ruling 4 / Pin 3: two threads anchored to one span render in pidCompare(handle) order, not filing order", () => {
  const allocSeed = createAllocator("seed", 0);
  const ids = allocSeed.alloc(2); // 1 paragraph marker + 1 text run: "hello world"
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));

  const allocZ = createAllocator("z", 0); // higher-sorting agent name
  const { txn: txnZ, handle: handleZ } = buildComment(base, "z", allocZ, 1, 6); // "hello"
  const afterZ = apply(base, txnZ);

  const allocA = createAllocator("a", 0); // lower-sorting agent name, filed SECOND
  const { txn: txnA, handle: handleA } = buildComment(afterZ, "a", allocA, 1, 6); // same "hello" span
  const afterA = apply(afterZ, txnA);

  const rows = classify(afterA).open;
  expect(rows.map((v) => v.thread.handle)).toEqual([handleA, handleZ]);
});

test("G18: a record thread is open and never orphaned; a real orphan beside it still is", () => {
  const { c, open, both } = seeded();
  const record = c.recordThread("post", 1_785_000_000_010).handle;
  const r = classify(c.doc);
  const rec = [...r.open, ...r.group].find((v) => v.thread.handle === record)!;
  expect(rec.scope).toBe("record");
  expect(rec.orphaned).toBe(false);
  expect(rec.open).toBe(true);
  expect(r.open.map((v) => v.thread.handle)).toContain(record);
  expect(r.group.find((v) => v.thread.handle === both)!.orphaned).toBe(true);
  expect(r.counts.orphaned).toBe(1);
  // POSITIVE CONTROL: the anchored open thread's handle IS present in some decoration's
  // className, so the negative assertion below is checking absence, not a predicate that can
  // never be true. (The earlier form of this assertion stripped `\W` from the handle before
  // searching, which strips the `.` `classFor` never strips -- the predicate could not match
  // any handle, ever, and the assertion was vacuous.)
  expect(decorationsFor(c.doc).some((d) => d.className.includes(open))).toBe(true);
  expect(decorationsFor(c.doc).some((d) => d.className.includes(record))).toBe(false);
});

test("G18b: a pure prose edit after a record thread exists still translates (no forced full read)", () => {
  const { c } = seeded();
  c.recordThread("post", 1_785_000_000_010);
  classify(c.doc);
  const seen: string[] = [];
  const restore = debugSetFallbackSinkForTest((f) => seen.push(f.reason));
  c.insertText(8, "X", "test", 1_785_000_000_011); // one-character insert inside "Zettel is…", a pure edit
  classify(c.doc);
  restore();
  expect(seen).toEqual([]);
});

// §3.3 forged-mark guard, ungated until now: `translateClassification` (threads.ts:353-355)
// declines to resolve a record-scoped row's cached view through its `anchorMarksByHandle` even
// when a forged anchor mark exists for that handle -- `!mark || view.thread.deleted ||
// view.thread.scope === "record"` short-circuits on the scope check and pushes the view
// unchanged instead. Build the forged mark the way record-thread.test.ts's G5 does (anchorAt +
// COMMENT_MARK, applied at the c.doc level -- never through Client, which has no API for
// planting a hostile mark), then exercise the incremental path with a one-character insert and
// confirm neither a fallback fired nor the record thread's view grew an anchor.
test("G18c / §3.3: a forged comment mark on a record thread's handle never resolves into a live anchor", () => {
  const { c } = seeded();
  const record = c.recordThread("post", 1_785_000_000_010).handle;
  classify(c.doc); // seed the cache before the forgery

  const forgeAlloc = createAllocator("hostile", 0);
  const forged: MarkOp = {
    id: forgeAlloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add",
    start: anchorAt(c.doc, 1, "before"), end: anchorAt(c.doc, 6, "after"), value: record,
  };
  const forgedDoc = apply(c.doc, tx({ origin: "hostile", agent: "hostile" }, { op: "mark", markOp: forged }));
  classify(forgedDoc); // seed the cache WITH the forged mark present, so the next edit below
                        // exercises translateClassification rather than a full read

  const seen: string[] = [];
  const restore = debugSetFallbackSinkForTest((f) => seen.push(f.reason));
  const editAlloc = createAllocator("test", 0);
  const editedDoc = apply(forgedDoc, tx({ origin: "insert", agent: "test" },
    spliceAt(forgedDoc, 8, 0, [text(editAlloc.alloc(1)[0]!, "X")]))); // one-character insert, a pure edit
  const r = classify(editedDoc);
  restore();

  expect(seen, "no fallback reason announced").toEqual([]);
  const row = [...r.open, ...r.group].find((v) => v.thread.handle === record)!;
  expect(row.thread.anchor).toBeNull();
});
