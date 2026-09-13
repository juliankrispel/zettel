import { test } from "node:test";
import assert from "node:assert/strict";
import { addMark, apply, doc, marker, pid, text, tx } from "@zettel/model";
import { bodyReadings, blockReading } from "../src/reading.ts";

// BOARD ROW 44. `blockReading` is a `find` over `bodyReadings`, so reading ONE block cost a
// full-document reading and nothing remembered it: 36 blocks read one at a time cost 1278 ms on
// `docs/newsprint-lifetime.zettel`, against 58 ms for the single reading they each rebuilt.
//
// The memo is keyed on the `(store, markOps)` PAIR by identity. Both halves are load-bearing and
// each has its own gate below — a mark changes `markOps` while leaving `store` identical, so a
// memo that trusted the store alone would serve a stale reading with no splice in sight, and
// serve it silently.

// marker(0) "alpha"(1-5) marker(6) "bravo"(7-11) — `checked` is a mark over the MARKER, so the
// offset matters and getting it wrong makes this gate pass for the wrong reason.
const LIST_MARKER = 6;

const seeded = () => doc(
  marker(pid("w", 0), "paragraph"),
  text(pid("w", 1), "alpha"),
  marker(pid("w", 20), "list-item"),
  text(pid("w", 21), "bravo"),
);

test("the memo is live: a second reading of the same doc is the same object", () => {
  const d = seeded();
  const once = bodyReadings(d);
  assert.equal(bodyReadings(d), once, "identity, so removing the memo reds this rather than merely slowing it");
  // And the door everything else goes through must ride on it.
  assert.equal(blockReading(d, once[0]!.handle), once[0]);
});

test("a splice invalidates it — new text is read, not the cached text", () => {
  const d = seeded();
  assert.deepEqual(bodyReadings(d).map((r) => r.text), ["alpha", "bravo"]);
  const after = apply(d, tx({ agent: "w", origin: "insert" }, {
    op: "splice",
    deleteIds: [],
    insert: { after: { agent: "w", counter: 5 }, content: [text(pid("w", 40), "-two")] },
  }));
  const rows = bodyReadings(after);
  assert.deepEqual(rows.map((r) => r.text), ["alpha-two", "bravo"], "a stale hit would still say alpha");
  assert.notEqual(rows, bodyReadings(d), "and the old doc keeps its own reading");
});

test("a MARK invalidates it, though the store is untouched", () => {
  const d = seeded();
  const before = bodyReadings(d);
  assert.equal(before[1]!.checked, undefined);

  const ticked = apply(d, tx({ agent: "w", origin: "mark" }, addMark(d, LIST_MARKER, LIST_MARKER + 1, "checked", pid("w", 90), true)));
  // The precondition this gate exists for: a mark leaves the store object IDENTICAL, so a memo
  // keyed on the store alone would hit and return the unticked reading.
  assert.equal(ticked.store, d.store, "if this ever stops holding, the markOps check is no longer the thing being tested");
  assert.notEqual(ticked.markOps, d.markOps);

  const rows = bodyReadings(ticked);
  assert.equal(rows[1]!.checked, true, "a store-only memo would have served the stale, unticked row");
  assert.match(rows[1]!.rendered, /\[x\]/);
});

test("two docs do not share one entry", () => {
  const a = seeded();
  const b = doc(marker(pid("z", 0), "paragraph"), text(pid("z", 1), "other"));
  assert.deepEqual(bodyReadings(a).map((r) => r.text), ["alpha", "bravo"]);
  assert.deepEqual(bodyReadings(b).map((r) => r.text), ["other"]);
  assert.deepEqual(bodyReadings(a).map((r) => r.text), ["alpha", "bravo"], "reading b must not evict or corrupt a");
});

// ── READING A DOCUMENT DOES NOT RE-SCAN IT ONCE PER BLOCK ───────────────────────────────────────
//
// `computeBodyReadings` asked `authorship(doc, span.from - 1, span.from)` for each block's byline
// -- a ONE-CHARACTER question answered by a function that walks EVERY run in the document, because
// that is what `authorship` is for (its own doc comment says "exact and O(runs)", and the
// playground's whole-document call is the usage it was built for). One character times 157 blocks
// times 6,017 runs came to ~945,000 run visits per keystroke on the held record `meki`, measured
// 2026-09-01 at 28.5ms of a 43ms reading.
//
// The answer was already in hand. `attribution.ts` opens by saying so: "The address IS the byline:
// a PositionId's agent is its author, a field read that cannot drift." A block's address is its
// marker, `blockSpans` keys each span by that marker's own id, and the old line even fell back to
// `block.id.agent` -- the same value it had just spent a document scan computing.
//
// THIS GATE MEASURES SCALING, NOT A CONSTANT. A budget number ("at most 3 scans") ages badly and
// says nothing about why. Doubling the blocks while holding the runs-per-block fixed states the
// defect itself: reading must not be O(blocks x runs).
test("reading a document scans its runs a fixed number of times, not once per block", () => {
  const build = (blocks: number) => {
    const nodes = [];
    for (let i = 0; i < blocks; i++) {
      nodes.push(marker(pid("writer", i * 2), "paragraph"), text(pid("writer", i * 2 + 1), `block ${i}`));
    }
    return doc(...nodes);
  };

  const scansFor = (blocks: number): number => {
    const d = build(blocks);
    let scans = 0;
    const realRuns = d.store.runs.bind(d.store);
    // A shallow copy, not a Proxy: the store is frozen and `runs` is a read-only own property, so
    // a proxy's `get` trap may not return anything but the real function.
    const counting = { ...d, store: { ...d.store, runs: () => { scans += 1; return realRuns(); } } } as typeof d;
    bodyReadings(counting);
    return scans;
  };

  const small = scansFor(10);
  const large = scansFor(40);
  assert.equal(
    small, large,
    `reading 40 blocks scanned the run list ${large} times against ${small} for 10 blocks — `
    + "the per-block cost is walking the whole document again",
  );
});

// A named read must keep the block's fold even when its current absolute address moves.
test("a block reading survives typing elsewhere and rebases its live offsets", async () => {
  const { scopedFoldCounts, spliceAt } = await import("@zettel/model");
  const before = seeded();
  const rows = bodyReadings(before);
  const target = rows[1]!;
  const counts = scopedFoldCounts();
  const after = apply(before, tx({ agent: "w", origin: "typing" },
    spliceAt(before, 2, 0, [text(pid("w", 100), "new")])));
  const row = blockReading(after, target.handle)!;
  assert.equal(row.text, target.text);
  assert.equal(row.from, target.from + 3);
  assert.equal(row.to, target.to + 3);
  assert.deepEqual(scopedFoldCounts(), counts, "an untouched named block folded again");
});
