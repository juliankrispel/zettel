import { test, expect } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { buildChangeActs, type ChangesSource, type TxnFileRef } from "./changes.ts";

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
