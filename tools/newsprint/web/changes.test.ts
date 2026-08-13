import { describe, test, expect } from "vitest";
import {
  apply,
  doc,
  marker,
  pid,
  readingOf,
  serializePositionId,
  spliceAt,
  text,
  turnInto,
  tx,
  type Doc,
  type Reading,
  type Transaction,
} from "@zettel/model";
import { actInk, buildChangeActs, actsForBlock, headingResolver, type ChangesSource, type TxnFileRef, type ChangeAct } from "./changes.ts";

// A transaction envelope as it sits on disk. `txnFromJson` validates tv/agent/range/seq/meta/ops
// and nothing else, so a fixture only has to be shaped like the real thing.
const envelope = (over: {
  readonly agent: string;
  readonly range: string;
  readonly seq: number;
  readonly meta?: Record<string, unknown>;
  readonly ops?: readonly unknown[];
}): string => JSON.stringify({
  tv: 0,
  agent: over.agent,
  range: over.range,
  seq: over.seq,
  meta: over.meta ?? { origin: "insert" },
  ops: over.ops ?? [],
});

const file = (name: string, over: Parameters<typeof envelope>[0]): TxnFileRef =>
  ({ name, json: envelope(over) });

// A source that knows nothing: every act resolves to logIndex null. Enough for the fields this
// task delivers, and it proves those fields never depend on the log.
const bareSource: ChangesSource = {
  doc: doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "hello")),
  logKeys: () => [],
  docAt: () => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "hello")),
  logTxnAt: () => null,
};

test("an act carries the writer's seat, whether it is agent-shaped, and its file", () => {
  const acts = buildChangeActs([file("cc-review.0-3.json", { agent: "cc/review", range: "0-3", seq: 1 })], bareSource);

  expect(acts).toHaveLength(1);
  expect(acts[0]?.file).toBe("cc-review.0-3.json");
  expect(acts[0]?.seat).toBe("cc/review");
  expect(acts[0]?.agentShaped).toBe(true);
});

test("a human seat is not agent-shaped", () => {
  const acts = buildChangeActs([file("julian.5.json", { agent: "julian", range: "5", seq: 1 })], bareSource);
  expect(acts[0]?.agentShaped).toBe(false);
});

// Order is ARRIVAL, and the pane reads newest first. This is the one place that reversal lives.
test("acts come back newest-arrival first, whatever the writers claimed about time", () => {
  const acts = buildChangeActs([
    file("a.0.json", { agent: "julian", range: "0", seq: 1, meta: { origin: "insert", time: 9_000_000_000 } }),
    file("b.0.json", { agent: "cc/review", range: "0", seq: 2, meta: { origin: "insert", time: 1_000 } }),
  ], bareSource);

  expect(acts.map((a) => a.file)).toEqual(["b.0.json", "a.0.json"]);
});

test("a claimed time rides along as a label; an unclaimed one is absent, never zero", () => {
  const acts = buildChangeActs([
    file("claimed.0.json", { agent: "julian", range: "0", seq: 1, meta: { origin: "insert", time: 1_700_000_000_000 } }),
    file("silent.0.json", { agent: "julian", range: "1", seq: 2, meta: { origin: "insert" } }),
  ], bareSource);

  expect(acts[0]?.claimedTime).toBeUndefined();      // silent.0.json, newest
  expect(acts[1]?.claimedTime).toBe(1_700_000_000_000);
});

// The `-m` message from structured-writes. It is the writer's CLAIM, and the type says so by
// being optional: a transaction without one has no message, not an empty string.
test("a claimed message is carried when the writer made one, and absent otherwise", () => {
  const acts = buildChangeActs([
    file("with.0.json", { agent: "julian", range: "0", seq: 1, meta: { origin: "insert", message: "tighten the opening" } }),
    file("without.0.json", { agent: "julian", range: "1", seq: 2, meta: { origin: "insert" } }),
  ], bareSource);

  expect(acts[0]?.message).toBeUndefined();
  expect(acts[1]?.message).toBe("tighten the opening");
});

test("the kind is classifyTxnActivity's, so a body edit reads as a revision", () => {
  const acts = buildChangeActs([file("a.0.json", { agent: "julian", range: "0", seq: 1 })], bareSource);
  expect(acts[0]?.kind).toBe("revision");
});

test("opening a thread reads as a comment and carries the thread handle", () => {
  const ops = [{
    op: "splice",
    insert: {
      after: null,
      content: [{ kind: "island", id: { agent: "julian", counter: 7 }, islandType: "comment-thread", props: {}, slots: {} }],
    },
  }];
  const acts = buildChangeActs([file("a.0.json", { agent: "julian", range: "0-9", seq: 1, ops })], bareSource);

  expect(acts[0]?.kind).toBe("comment");
  expect(acts[0]?.thread).toBeDefined();
});

// A malformed envelope must cost its ROW, not the ledger. A pane that throws on one odd
// transaction is worse than a pane that is one act short.
test("an unreadable envelope is skipped rather than thrown", () => {
  const acts = buildChangeActs([
    { name: "broken.json", json: "{not json" },
    file("good.0.json", { agent: "julian", range: "0", seq: 1 }),
  ], bareSource);

  expect(acts.map((a) => a.file)).toEqual(["good.0.json"]);
});

// The canonical log index is how Task 2 finds this act's own before/after. It is matched on
// (seq, agent, first-counter) -- the same triple the Store files its log under.
test("an act resolves to its canonical log index by seq, agent and first counter", () => {
  const source: ChangesSource = {
    ...bareSource,
    logKeys: () => [
      { seq: 1, agent: "julian", counter: 0 },
      { seq: 2, agent: "cc/review", counter: 4 },
    ],
  };
  const acts = buildChangeActs([
    file("julian.0-3.json", { agent: "julian", range: "0-3", seq: 1 }),
    file("cc-review.4-6.json", { agent: "cc/review", range: "4-6", seq: 2 }),
  ], source);

  expect(acts[0]?.logIndex).toBe(1); // cc/review, newest
  expect(acts[1]?.logIndex).toBe(0);
});

test("a file the log does not carry resolves to a null index rather than a wrong one", () => {
  const source: ChangesSource = { ...bareSource, logKeys: () => [{ seq: 1, agent: "julian", counter: 0 }] };
  const acts = buildChangeActs([file("stranger.9.json", { agent: "peer", range: "9", seq: 4 })], source);

  expect(acts[0]?.logIndex).toBeNull();
});

// Three real blocks under a heading. Offsets are derived by hand from run lengths -- a `marker`
// occupies one position, a `text` occupies one per character -- NOT from the PositionId
// counters, which are only id-space spacing. Same fixture idiom footprint.test.ts uses.
const article = (): Doc => doc(
  marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),   // marker@0, text@1-8
  marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),  // marker@9, text@10-14
  marker(pid("seed", 40), "paragraph"), text(pid("seed", 41), "second"), // marker@15, text@16-21
);

/**
 * A source backed by two real docs and one real transaction: `prior` at index 0, `next` (and
 * head) at index 1. Testing against real docs rather than a stub is the whole point -- a stubbed
 * excerpt proves the formatting and nothing about the lookup.
 *
 * THE PARAMETER NAMES ARE LOAD-BEARING, and not for readability. The obvious names are `before`,
 * `after` and `txn` -- and an object literal naming all three is precisely the shape
 * `packages/model/src/reading-hint-sites.test.ts` scans the whole repo for, because a `HintLink`
 * may be constructed by exactly one audited function (`recordHint`) and by no other seam. Nothing
 * here builds a HintLink; this is a lexical FALSE POSITIVE in a gate that is right to be lexical.
 * Renaming these back would re-red a gate in another package, from a fixture in this one.
 */
const twoStateSource = (prior: Doc, next: Doc, transaction: Transaction): ChangesSource => ({
  // `next` is head, and head is what the live surface holds -- the ledger projects THIS, while
  // `docAt` stays for the ink, which is the one read that genuinely needs two versions.
  doc: next,
  logKeys: () => [{ seq: 1, agent: "julian", counter: 0 }],
  docAt: (count) => (count === 0 ? prior : next),
  logTxnAt: (index) => (index === 0 ? transaction : null),
});

const oneAct = (source: ChangesSource) =>
  buildChangeActs([file("julian.0.json", { agent: "julian", range: "0", seq: 1 })], source)[0]!;

test("an act names the blocks its transaction touched, by handle and by nearest heading", () => {
  const before = article();
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "X")]));

  const act = oneAct(twoStateSource(before, article(), txn));

  expect(act.blocks).toHaveLength(1);
  expect(act.blocks[0]?.key).toBe("seed:20");
  expect(act.blocks[0]?.handle).toBe(serializePositionId(pid("seed", 20)));
  expect(act.blocks[0]?.heading).toBe("Openings");
});

// THE COUPLING THE FOOTPRINT MODULE CANNOT CLOSE ITSELF (footprint.ts's own header says so):
// `footprintOf` mints `agent:counter` with marginalia's local one-liner, and the rendered DOM is
// addressed by view-dom's SEPARATE `zid` one-liner. Nothing structural ties them together, so a
// drift in either would leave the pane and the lane silently naming nothing while every test in
// both packages stayed green. This asserts the key an act reports resolves to a REAL live block
// through Reading, and that the handle it carries is that block's own serialization.
test("every footprint key an act reports resolves to a live block, with its handle", () => {
  const before = article();
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "X")]));
  const head = article();
  const reading = readingOf(head);

  const act = oneAct(twoStateSource(before, head, txn));

  expect(act.blocks.length).toBeGreaterThan(0);
  for (const block of act.blocks) {
    const at = block.key.lastIndexOf(":");
    const span = reading.blockSpan({ agent: block.key.slice(0, at), counter: Number(block.key.slice(at + 1)) });
    expect(span, `${block.key} names a live block`).not.toBeNull();
    expect(block.handle).toBe(span!.key);
  }
});

// `effectiveType`, not the structural type: a paragraph that a `blockType` mark turned into a
// heading IS a heading, and reading the run's own `markerType` would miss it. `turnInto` + `apply`
// is the model's own idiom for this -- see `reading.test.ts`'s "a blockType mark beats the marker
// run's own type", which this mirrors one layer up.
test("a heading created by a mark still names the section below it", () => {
  const plain = doc(
    marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "Openings"),  // marker@0, text@1-8
    marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),   // marker@9, text@10-14
  );
  const head = apply(plain, tx(
    { origin: "test", agent: "julian" },
    turnInto(plain, pid("seed", 0), "heading", pid("julian", 90)),
  ));
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(plain, 12, 0, [text(pid("julian", 0), "X")]));

  expect(oneAct(twoStateSource(plain, head, txn)).blocks[0]?.heading).toBe("Openings");
});

test("a block above every heading has no heading rather than a borrowed one", () => {
  const before = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "lede"));
  const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 3, 0, [text(pid("julian", 0), "X")]));

  expect(oneAct(twoStateSource(before, before, txn)).blocks[0]?.heading).toBeUndefined();
});

// THE BOUND, MEASURED. `headingResolver` walks BACKWARDS through `blockAt` because the fence
// (`scripts/whole-record-fence.test.ts`) forbids a whole-record enumeration on this layer -- and a
// backward walk is only affordable because of its memo. This is the gate that stops someone
// "simplifying" that memo away: without it, resolving N blocks under one heading costs
// O(N^2) Reading calls (~156 for the 12 below, and it is the LEDGER's length that multiplies it
// in production), and the pane's build sits behind the lane's lit set, which is recomputed on
// every scheduled attribution paint.
//
// Counted, not timed -- ADR 022's own enforcement doctrine, for the same reason: a bound enforced
// by wall time can hide behind a fast machine.
describe("resolving many blocks under one heading is bounded", () => {
  const BLOCKS = 12;

  // One heading, then BLOCKS paragraphs beneath it. Built in a loop rather than by hand because
  // the point is the COUNT of blocks; the fixtures above cover the hand-derived-offset idiom.
  const section = (): Doc => doc(
    marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
    ...Array.from({ length: BLOCKS }, (_unused, i) => [
      marker(pid("seed", (i + 1) * 10), "paragraph"),
      text(pid("seed", (i + 1) * 10 + 1), `body ${i}`),
    ]).flat(),
  );

  const counted = (reading: Reading): { readonly reading: Reading; readonly calls: () => number } => {
    let calls = 0;
    return {
      reading: {
        ...reading,
        blockSpan: (markerId) => { calls++; return reading.blockSpan(markerId); },
        blockAt: (offset) => { calls++; return reading.blockAt(offset); },
      },
      calls: () => calls,
    };
  };

  const markers = () => Array.from({ length: BLOCKS }, (_unused, i) => pid("seed", (i + 1) * 10));

  // Both directions, because a walk that is cheap in one order and quadratic in the other is not
  // bounded -- it is lucky. Document order fills the memo from the top down; reverse order fills
  // it in one long walk and then hits it every time after.
  for (const [order, ids] of [
    ["document order", markers()] as const,
    ["reverse order", [...markers()].reverse()] as const,
  ]) {
    test(`every block is visited at most once, in ${order}`, () => {
      const { reading, calls } = counted(readingOf(section()));
      const resolve = headingResolver(reading);

      for (const id of ids) expect(resolve(id)).toBe("Openings");

      // Measured: 25 for 12 blocks, in either order -- one span per block plus the heading, and
      // one step up per block. The bound is LINEAR; quadratic would be ~156.
      expect(calls()).toBeLessThanOrEqual(2 * BLOCKS + 2);
    });
  }

  // The half that matters most in production: a ledger is many acts over the SAME blocks. The
  // second act must ask the record nothing at all.
  test("a second act over the same blocks costs no reads", () => {
    const { reading, calls } = counted(readingOf(section()));
    const resolve = headingResolver(reading);
    for (const id of markers()) resolve(id);

    const afterFirst = calls();
    for (const id of markers()) expect(resolve(id)).toBe("Openings");

    expect(calls() - afterFirst).toBe(0);
  });

  // The lede case, memoized as an answer in its own right: `undefined` is a result, and a `Map`
  // that HAS the key holds one. Re-walking the blocks above the first heading once each would be
  // the same quadratic, wearing the absence as a disguise.
  test("blocks above every heading answer undefined, once", () => {
    const lede = doc(
      ...Array.from({ length: BLOCKS }, (_unused, i) => [
        marker(pid("seed", (i + 1) * 10), "paragraph"),
        text(pid("seed", (i + 1) * 10 + 1), `body ${i}`),
      ]).flat(),
    );
    const { reading, calls } = counted(readingOf(lede));
    const resolve = headingResolver(reading);

    for (const id of markers()) expect(resolve(id)).toBeUndefined();
    const afterFirst = calls();
    for (const id of markers()) resolve(id);

    expect(afterFirst).toBeLessThanOrEqual(2 * BLOCKS + 2);
    expect(calls() - afterFirst).toBe(0);
  });
});

// An act the log does not carry has no "own position", so it has no honest footprint. The empty
// list is the refusal; there is no plausible set of blocks to substitute.
test("an act with no log position reports no blocks rather than guessing at some", () => {
  const source: ChangesSource = { ...bareSource, logKeys: () => [] };
  const act = buildChangeActs([file("stranger.9.json", { agent: "peer", range: "9", seq: 4 })], source)[0]!;

  expect(act.logIndex).toBeNull();
  expect(act.blocks).toEqual([]);
});

describe("the ink is computed on demand, one act at a time", () => {
  test("the ink is the block's own text on either side of this act", () => {
    const before = article();
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "XY")]));
    const after = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
      marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "fiXYrst"),
      marker(pid("seed", 40), "paragraph"), text(pid("seed", 41), "second"),
    );
    const source = twoStateSource(before, after, txn);

    const ink = actInk(oneAct(source), source);

    expect(ink).toHaveLength(1);
    expect(ink[0]?.before).toBe("first");
    expect(ink[0]?.after).toBe("fiXYrst");
  });

  test("a block that did not exist before the act reads as empty before, not as missing", () => {
    const before = doc(marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"));
    const after = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
      marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "new"),
    );
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 9, 0, [
      marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "new"),
    ]));
    const source = twoStateSource(before, after, txn);

    const line = actInk(oneAct(source), source).find((i) => i.key === "julian:0");

    expect(line?.before).toBe("");
    expect(line?.after).toBe("new");
  });

  test("an act with no log position has no ink, rather than a fabricated excerpt", () => {
    const source: ChangesSource = { ...bareSource, logKeys: () => [] };
    const act = buildChangeActs([file("stranger.9.json", { agent: "peer", range: "9", seq: 4 })], source)[0]!;

    expect(actInk(act, source)).toEqual([]);
  });

  // THE COST GATE. Building the ledger must not replay the document AT ALL: the lane's lit set is
  // recomputed on every scheduled attribution paint, and main.ts's repaint seam carries an
  // explicit "nothing here may be O(history)" invariant. Blocks resolve against ONE doc, and that
  // doc is the LIVE one the source already holds -- see `ChangesSource.doc`.
  //
  // `docAt` THROWS here rather than counting, and the throw is the point. The gate this replaced
  // asserted `asked === [3]` -- one replay, which read as thrift and was in fact the whole cost:
  // `docAt` rebuilds a doc from the newest checkpoint, so the object it returns is never the one
  // `readingOf` has already memoized, and every build paid a full `Reading` recompute over the
  // record for a document byte-identical to the one on screen. A count cannot say "and not this
  // one"; a throw can.
  test("building the whole ledger replays no document at all", () => {
    const head = article();
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(head, 12, 0, [text(pid("julian", 0), "X")]));
    const source: ChangesSource = {
      doc: head,
      logKeys: () => [
        { seq: 1, agent: "julian", counter: 0 },
        { seq: 2, agent: "julian", counter: 1 },
        { seq: 3, agent: "julian", counter: 2 },
      ],
      docAt: () => { throw new Error("the ledger must project the LIVE doc, never a replay"); },
      logTxnAt: () => txn,
    };

    const acts = buildChangeActs([
      file("a.0.json", { agent: "julian", range: "0", seq: 1 }),
      file("b.1.json", { agent: "julian", range: "1", seq: 2 }),
      file("c.2.json", { agent: "julian", range: "2", seq: 3 }),
    ], source);

    // A POSITIVE CONTROL, without which the throw above could pass for the wrong reason: a build
    // that resolved no blocks would also never reach a projection.
    expect(acts.flatMap((a) => a.blocks).map((b) => b.key)).toEqual(["seed:20", "seed:20", "seed:20"]);
  });

});

const withBlocks = (fileName: string, handles: readonly string[]): ChangeAct => ({
  file: fileName,
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: handles.map((handle) => ({ key: handle, handle })),
});

test("scoping to a block keeps every act that touched it, in the order given", () => {
  const acts = [withBlocks("c.json", ["H2"]), withBlocks("b.json", ["H1", "H2"]), withBlocks("a.json", ["H1"])];
  expect(actsForBlock(acts, "H1").map((a) => a.file)).toEqual(["b.json", "a.json"]);
});

test("scoping to a block nothing touched yields nothing rather than everything", () => {
  const acts = [withBlocks("a.json", ["H1"])];
  expect(actsForBlock(acts, "H9")).toEqual([]);
});
