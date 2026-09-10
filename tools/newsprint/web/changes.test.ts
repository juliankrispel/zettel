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
import { actInk, buildChangeActs, actsForBlock, changesView, createInkCache, groupActs, groupInk, headingResolver, inkSegments, sectionCounts, sectionLabel, type ChangesSource, type TxnFileRef, type ChangeAct } from "./changes.ts";
import { buildAttention, type ArrivalEvent } from "./attention.ts";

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

test("a sealed placeholder carries its epoch as absence, not a writer's message", () => {
  const acts = buildChangeActs([file("julian.1.json", {
    agent: "julian", range: "1", seq: 2, meta: { origin: "sealed", message: "julian.0.json" },
  })], bareSource);
  expect(acts[0]?.sealedEpoch).toBe("julian.0.json");
  expect(acts[0]?.message).toBeUndefined();
});

test("a signed (tv:1) file still yields its act", () => {
  // Signed records hold tv:1 envelopes. The ledger's parse-or-skip guard (pin (2)) is for
  // UNDECODABLE files; a dialect this build speaks must not be skipped, or every signed
  // record shows an empty Changes pane.
  const acts = buildChangeActs([{
    name: "julian.0.json",
    json: JSON.stringify({ tv: 1, agent: "julian", range: "0", seq: 1, meta: { origin: "insert" }, ops: [], key: "MCowTESTKEY" }),
  }], bareSource);

  expect(acts).toHaveLength(1);
  expect(acts[0]?.seat).toBe("julian");
});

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
  blocks: handles.map((handle) => ({ key: handle, handle, text: `text of ${handle}` })),
});

test("scoping to a block keeps every act that touched it, in the order given", () => {
  const acts = [withBlocks("c.json", ["H2"]), withBlocks("b.json", ["H1", "H2"]), withBlocks("a.json", ["H1"])];
  expect(actsForBlock(acts, "H1").map((a) => a.file)).toEqual(["b.json", "a.json"]);
});

test("scoping to a block nothing touched yields nothing rather than everything", () => {
  const acts = [withBlocks("a.json", ["H1"])];
  expect(actsForBlock(acts, "H9")).toEqual([]);
});

// ---------------------------------------------------------------------------------------------
// FINDING 2: an act is not a transaction.
// ---------------------------------------------------------------------------------------------
const runAct = (fileName: string, over: Partial<ChangeAct> = {}): ChangeAct => ({
  file: fileName,
  seat: "agent/terradon",
  agentShaped: true,
  kind: "reply",
  thread: "T1",
  logIndex: 0,
  blocks: [],
  ...over,
});

describe("a row is an act, not a transaction", () => {
  test("consecutive replies by one hand in one thread become one row", () => {
    const groups = groupActs([runAct("d.json"), runAct("c.json"), runAct("b.json"), runAct("a.json")]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.acts.map((a) => a.file)).toEqual(["d.json", "c.json", "b.json", "a.json"]);
    expect(groups[0]?.key).toBe("d.json"); // the newest member names the row
  });

  // THE GATE THAT SEPARATES A RUN FROM A BUCKET, and the reason it needs TWO bursts.
  //
  // "Collect every act with this seat and thread" and "collect consecutive acts with this seat
  // and thread" return the SAME answer for a single burst -- which is why a one-burst fixture
  // proves nothing about which one was implemented. It takes a second burst by the same hand,
  // with somebody else's act between them, before the two disagree: the bucket folds them into
  // one row and silently reorders the ledger; the run keeps them apart because somebody else
  // spoke in between. (Same shape as the two-mention-burst lesson in attention-panel.test.ts.)
  test("two bursts by one hand, separated by another hand, stay two rows", () => {
    const groups = groupActs([
      runAct("d.json"),
      runAct("c.json", { seat: "julian", agentShaped: false }),
      runAct("b.json"),
      runAct("a.json"),
    ]);

    expect(groups.map((g) => g.acts.map((a) => a.file)))
      .toEqual([["d.json"], ["c.json"], ["b.json", "a.json"]]);
  });

  test("two hands never collapse", () => {
    const groups = groupActs([runAct("b.json"), runAct("a.json", { seat: "julian" })]);
    expect(groups).toHaveLength(2);
  });

  test("two threads never collapse", () => {
    const groups = groupActs([runAct("b.json"), runAct("a.json", { thread: "T2" })]);
    expect(groups).toHaveLength(2);
  });

  test("two kinds never collapse", () => {
    const groups = groupActs([runAct("b.json"), runAct("a.json", { kind: "resolve" })]);
    expect(groups).toHaveLength(2);
  });

  // CLAIMED TIME IS NOT IN THE PREDICATE. A wrong clock on a peer's envelope must not be able to
  // change the SHAPE of this reader's ledger.
  test("a wild claimed time does not split a run", () => {
    const groups = groupActs([
      runAct("b.json", { claimedTime: 1_700_000_000_000 }),
      runAct("a.json", { claimedTime: 8_000_000_000_000 }),
    ]);
    expect(groups).toHaveLength(1);
  });

  test("a row's blocks are the union of its members', each named once", () => {
    const block = (key: string) => ({ key, handle: key, text: `text of ${key}` });
    const groups = groupActs([
      runAct("b.json", { blocks: [block("s:1"), block("s:2")] }),
      runAct("a.json", { blocks: [block("s:2")] }),
    ]);

    expect(groups[0]?.blocks.map((b) => b.key)).toEqual(["s:1", "s:2"]);
  });

  // The laziness `ChangeAct.blocks` exists for must survive grouping: the lane's lit set walks
  // only UNREAD acts, and grouping the whole ledger must not resolve a single footprint.
  test("grouping the whole ledger resolves no blocks at all", () => {
    let touched = 0;
    const acts: ChangeAct[] = Array.from({ length: 50 }, (_, i) => ({
      ...runAct(`f${i}.json`),
      get blocks() { touched++; return []; },
    }));

    groupActs(acts);
    expect(touched).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// FINDING 1: the excerpt is derived from the record, on both sides.
// ---------------------------------------------------------------------------------------------
describe("the derived excerpt", () => {
  const join = (segments: readonly { kind: string; text: string }[], kinds: readonly string[]) =>
    segments.filter((s) => kinds.includes(s.kind)).map((s) => s.text).join("");

  test("an insertion reads as an insertion and nothing else", () => {
    const segments = inkSegments("alpha", "alpha beta");
    expect(join(segments, ["ins"])).toBe(" beta");
    expect(join(segments, ["del"])).toBe("");
  });

  test("a kill reads as a kill and nothing else", () => {
    const segments = inkSegments("alpha beta", "alpha");
    expect(join(segments, ["del"])).toBe(" beta");
    expect(join(segments, ["ins"])).toBe("");
  });

  // THE PROPERTY. Whatever the diff calls a hunk, the segments must reconstruct both versions
  // exactly -- which is what makes this an excerpt of the RECORD rather than a description of it.
  test("the segments reconstruct both sides exactly", () => {
    const before = "Evidence status: pending review by the desk";
    const after = "Evidence status: confirmed by the desk";
    const segments = inkSegments(before, after);

    expect(join(segments, ["same", "del"])).toBe(before);
    expect(join(segments, ["same", "ins"])).toBe(after);
  });

  // WHY THIS SLICE REUSES `@zettel/text-diff` INSTEAD OF TRIMMING COMMON EDGES ITSELF. A single
  // common-affix span -- the first implementation here -- reports an act that edited two ends of
  // a sentence as ONE change swallowing the untouched clause between them. Multi-hunk output is
  // what that package calls load-bearing, and this is the case that can tell the difference.
  test("an edit at both ends leaves the untouched middle reading as untouched", () => {
    const segments = inkSegments("one two three four five", "ONE two three four FIVE");
    const kept = join(segments, ["same"]);

    expect(kept).toContain("three");
    expect(join(segments, ["same", "del"])).toBe("one two three four five");
    expect(join(segments, ["same", "ins"])).toBe("ONE two three four FIVE");
  });

  test("a block that did not change reads as one unchanged segment", () => {
    const segments = inkSegments("alpha beta", "alpha beta");
    expect(segments.map((s) => s.kind)).toEqual(["same"]);
  });

  // No segment may carry half a character: an affix boundary landing inside a surrogate pair
  // backs off rather than splitting it.
  test("a surrogate pair is never cut in half", () => {
    const segments = inkSegments("a😀b", "a😀c");
    for (const segment of segments) {
      expect(segment.text).toBe([...segment.text].join(""));
    }
    expect(join(segments, ["same", "del"])).toBe("a😀b");
    expect(join(segments, ["same", "ins"])).toBe("a😀c");
  });
});

// ---------------------------------------------------------------------------------------------
// SPEC GATE 1: one ledger, two consumers.
// ---------------------------------------------------------------------------------------------
describe("one ledger, two consumers", () => {
  const reader = "me/seat";

  // A mention, an ordinary revision, and a LATE-MERGED transaction: it arrives last and carries
  // the OLDEST log position, which is exactly the case a sequence watermark gets wrong.
  const events: readonly ArrivalEvent[] = [
    { kind: "txn", file: "old.json", seat: "cc/one", activity: "revision" },
    { kind: "mention", file: "mention.json", seat: "cc/one", to: reader },
    { kind: "txn", file: "late.json", seat: "julian", activity: "revision" },
  ];
  const acts: readonly ChangeAct[] = [
    { file: "late.json", seat: "julian", agentShaped: false, kind: "revision", logIndex: 0, blocks: [] },
    { file: "mention.json", seat: "cc/one", agentShaped: true, kind: "comment", logIndex: 2, blocks: [] },
    { file: "old.json", seat: "cc/one", agentShaped: true, kind: "revision", logIndex: 1, blocks: [] },
  ];

  const bellUnread = (readFiles: ReadonlySet<string>) =>
    buildAttention(events, { reader, watermark: -1, readFiles }).unreadCount;
  const paneUnread = (readFiles: ReadonlySet<string>) =>
    changesView(acts, readFiles, null).since.acts;

  test("with nothing acknowledged, both consumers see everything as unread", () => {
    const readFiles = new Set<string>();
    expect(paneUnread(readFiles)).toBe(3);
    expect(bellUnread(readFiles)).toBe(3);
  });

  // The late-merged transaction is unread in BOTH, on file identity alone. A private watermark
  // in either consumer shows up here as a disagreement.
  test("acknowledging one file clears it from both, and only it", () => {
    const readFiles = new Set(["late.json"]);

    expect(paneUnread(readFiles)).toBe(2);
    expect(bellUnread(readFiles)).toBe(2);
    expect(changesView(acts, readFiles, null).acts.filter((a) => !readFiles.has(a.file)).map((a) => a.file))
      .toEqual(["mention.json", "old.json"]);
  });

  // THE NEGATIVE ARM the spec names: answering a mention is not a claim about the document's
  // other acts, and neither consumer may treat it as one.
  test("acknowledging a mention leaves the document's other acts unread in both", () => {
    const readFiles = new Set(["mention.json"]);

    expect(paneUnread(readFiles)).toBe(2);
    expect(bellUnread(readFiles)).toBe(2);
  });

  // THE FIXTURE THAT SEPARATES READING THE LEDGER FROM COUNTING IT, and the reason the tests
  // above cannot do it alone. With one transaction per row and one acknowledgement,
  // `rows - readFiles.size` returns the RIGHT answer by accident -- which is precisely how the
  // attention panel's count-arithmetic bug survived its first two gates. It takes a row holding
  // SEVERAL transactions, only partly acknowledged, before the two answers diverge: the ledger
  // still owes the reader that row because a member is unread, while the arithmetic has already
  // subtracted both acknowledged files and reports nothing new at all.
  test("a partly acknowledged burst is still one unread row, where arithmetic says none", () => {
    const burst = (f: string): ChangeAct => ({
      file: f, seat: "agent/terradon", agentShaped: true, kind: "reply", thread: "T1",
      logIndex: 0, blocks: [],
    });
    const solo: ChangeAct = {
      file: "b1.json", seat: "julian", agentShaped: false, kind: "revision", logIndex: 0, blocks: [],
    };
    const readFiles = new Set(["a1.json", "a2.json"]);
    const view = changesView([burst("a3.json"), burst("a2.json"), burst("a1.json"), solo], readFiles, null);

    expect(view.groups).toHaveLength(2);
    expect(view.since.acts).toBe(2);   // `groups.length - readFiles.size` would say 0
    expect(view.since.hands).toBe(2);
  });

  // THE ARITHMETIC ARM, RE-AIMED. The summary counts ACTS now (amendment 2: the header and the
  // cards must measure one unit), and for acts the naive subtraction `acts.length -
  // readFiles.size` is right *whenever the read set happens to be a subset of what is on
  // screen*. It is not, in the two cases that matter: a SCOPED view shows a slice of the ledger
  // while the read set covers the whole record, and the read set outlives acts the reader can no
  // longer see. So the fixture puts files in the read set that are not among these acts, where
  // the subtraction goes NEGATIVE against a ledger that is simply read per file.
  test("the summary reads the set per file, and is not arithmetic on its size", () => {
    const mine: ChangeAct = {
      file: "here.json", seat: "julian", agentShaped: false, kind: "revision", logIndex: 0, blocks: [],
    };
    const readFiles = new Set(["elsewhere-1.json", "elsewhere-2.json", "elsewhere-3.json"]);
    const view = changesView([mine], readFiles, null);

    expect(view.since.acts).toBe(1);          // `1 - 3` would say -2
    expect(view.since.hands).toBe(1);
  });

  // `hands` counts the hands behind what is NEW, not every hand in the ledger. A seat whose acts
  // you have all read is not somebody you have yet to catch up with.
  test("a hand whose acts are all read is not counted among the new ones", () => {
    const one: ChangeAct = { file: "x.json", seat: "cc/one", agentShaped: true, kind: "revision", logIndex: 0, blocks: [] };
    const two: ChangeAct = { file: "y.json", seat: "julian", agentShaped: false, kind: "revision", logIndex: 1, blocks: [] };
    const view = changesView([one, two], new Set(["x.json"]), null);

    expect(view.since.acts).toBe(1);
    expect(view.since.hands).toBe(1);
  });

  test("acknowledging everything empties both", () => {
    const readFiles = new Set(["late.json", "mention.json", "old.json"]);
    expect(paneUnread(readFiles)).toBe(0);
    expect(bellUnread(readFiles)).toBe(0);
  });

  // The lane's amber and the pane's rows are ONE derivation, not two that agree.
  test("the lane's lit set is emptied by the same acknowledgement that clears the rows", () => {
    const lit = (readFiles: ReadonlySet<string>) => changesView(
      [{ file: "x.json", seat: "julian", agentShaped: false, kind: "revision", logIndex: 0,
         blocks: [{ key: "s:1", handle: "h1", text: "a block" }] }],
      readFiles,
      null,
    ).lit;

    expect([...lit(new Set())]).toEqual(["s:1"]);
    expect([...lit(new Set(["x.json"]))]).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The ink's cost, pinned by CALL COUNT -- a bound asserted in prose is a comment, not a contract.
// ---------------------------------------------------------------------------------------------
describe("what a row's ink costs", () => {
  const countingSource = (): { source: ChangesSource; asked: number[] } => {
    const asked: number[] = [];
    const d = article();
    return {
      asked,
      source: {
        doc: d,
        logKeys: () => [],
        docAt: (count) => { asked.push(count); return d; },
        logTxnAt: () => null,
      },
    };
  };

  const burst = (size: number): ChangeAct[] => Array.from({ length: size }, (_, i) => ({
    file: `f${i}.json`,
    seat: "julian",
    agentShaped: false,
    kind: "revision" as const,
    logIndex: size - 1 - i, // newest first, as the ledger orders them
    blocks: [{ key: "seed:20", handle: "h", text: "first" }],
  }));

  // TWO REPLAYS PER ROW, NOT PER TRANSACTION. This is the second reason grouping earns its
  // place: a burst of twelve keystroke transactions on one block costs what a single act costs.
  // Resolving each member separately would make this twenty-four.
  test("a row's ink costs two replays however many transactions the row holds", () => {
    const { source, asked } = countingSource();
    const groups = groupActs(burst(12));

    expect(groups).toHaveLength(1);
    groupInk(groups[0]!, source);
    expect(asked).toHaveLength(2);
  });

  // ...and the two it asks for SPAN the run: the document before its oldest act and after its
  // newest. What a reader wants from "12 revisions" is the passage before the burst and the
  // passage after it, not an intermediate state nobody typed on purpose.
  test("the two replays span the run, oldest before to newest after", () => {
    const { source, asked } = countingSource();
    groupInk(groupActs(burst(12))[0]!, source);

    expect([...asked].sort((a, b) => a - b)).toEqual([0, 12]);
  });

  test("a repaint that changed nothing replays nothing", () => {
    const { source, asked } = countingSource();
    const cache = createInkCache();
    const group = groupActs(burst(4))[0]!;

    cache(group, source);
    const first = asked.length;
    cache(group, source);
    cache(group, source);

    expect(first).toBe(2);
    expect(asked).toHaveLength(2);
  });

  // THE CACHE KEY IS THE LOG SPAN, NOT THE ROW'S NAME, and this is the case that needs it.
  // `applyExternal` can splice a late-merged transaction into the MIDDLE of the log, shifting
  // every index after it. The row keeps its filename; the positions its excerpt was read from do
  // not. A cache keyed on identity alone would keep serving an excerpt taken at a position that
  // act no longer occupies -- stale in the one direction nobody would think to look.
  test("a shifted log position is a miss, not a stale excerpt", () => {
    const { source, asked } = countingSource();
    const cache = createInkCache();
    const before = groupActs(burst(4))[0]!;
    cache(before, source);

    // The same files, one position later -- exactly what a late merge below them produces.
    const shifted = groupActs(burst(4).map((a) => ({ ...a, logIndex: (a.logIndex ?? 0) + 1 })))[0]!;
    expect(shifted.key).toBe(before.key); // same row identity...
    cache(shifted, source);

    expect(asked).toHaveLength(4); // ...and it replayed again anyway
  });
});

// A CHARACTER-minimal diff is the right answer for ops and the wrong one for reading: it turns
// one reworded word into a scatter of one-character spans. The bridge puts the word back, and
// the reconstruction property is what proves it did so without inventing or losing a character.
test("a reworded word reads as one change, not a scatter of characters", () => {
  const before = "The desk hasn't confirmed the source.";
  const after = "The desk has not confirmed the source.";
  const segments = inkSegments(before, after);
  const join = (kinds: readonly string[]) =>
    segments.filter((s) => kinds.includes(s.kind)).map((s) => s.text).join("");

  expect(segments.filter((s) => s.kind !== "same")).toHaveLength(2);
  expect(join(["del"])).toBe("n'");
  expect(join(["ins"])).toBe(" no");
  expect(join(["same", "del"])).toBe(before);
  expect(join(["same", "ins"])).toBe(after);
});

// -------------------------------------------------------------------------------------------
// AMENDMENT 2: what an act card says.
//
// Observed on `hosted-workspace.zettel`: one card rendered the section title "Architecture: the
// easiest thing that is also the right t…" EIGHT times in one comma-joined paragraph, each copy
// truncated at the same character count. Roughly four hundred characters spent to say *four
// revisions, mostly in the Architecture section*. The where-list groups by section instead.
// -------------------------------------------------------------------------------------------

describe("a section label", () => {
  test("is cut at its first colon, and never mid-word", () => {
    expect(sectionLabel("Architecture: the easiest thing that is also the right thing"))
      .toBe("Architecture");
    // Headings in these records are overwhelmingly `Topic: elaboration`, but a dash is the same
    // shape and must be cut the same way.
    expect(sectionLabel("Presence — who is here")).toBe("Presence");
    expect(sectionLabel("Presence - who is here")).toBe("Presence");
    // No punctuation to cut at: a WORD boundary. `the right t…` is worse than omitting the item,
    // which is exactly what the shipped rendering did.
    expect(sectionLabel("a very long heading with no punctuation at all in it whatsoever"))
      .toBe("a very long heading with no punctuation…");
    // A block standing under no heading is not nameless; it is elsewhere.
    expect(sectionLabel(undefined)).toBe("elsewhere");
  });
});

describe("the where-list", () => {
  const block = (key: string, heading: string | undefined) => ({
    key,
    handle: key,
    text: `block ${key}`,
    ...(heading === undefined ? {} : { heading }),
  });

  test("groups by section with a count, ordered by count descending", () => {
    const blocks = [
      block("p1", "Presence: who is here"),
      ...Array.from({ length: 8 }, (_, i) => block(`a${i}`, "Architecture: the easiest thing")),
    ];
    // Document order puts Presence first; WHERE THE WORK HAPPENED is the signal, so count wins.
    expect(sectionCounts(blocks)).toEqual([
      { label: "Architecture", count: 8 },
      { label: "Presence", count: 1 },
    ]);
  });

  test("ties break on the label, so the order is stable across repaints", () => {
    expect(sectionCounts([block("a", "Beta"), block("b", "Alpha")]))
      .toEqual([{ label: "Alpha", count: 1 }, { label: "Beta", count: 1 }]);
  });

  test("two headings that differ only past the colon are ONE section", () => {
    // This is the defect in one assertion: the shipped card treated these as distinct because it
    // never labelled them at all -- it printed the full heading, truncated, once per block.
    expect(sectionCounts([
      block("a", "Architecture: the easiest thing that is also the right thing"),
      block("b", "Architecture: a second elaboration entirely"),
    ])).toEqual([{ label: "Architecture", count: 2 }]);
  });
});
