// Snapshot + tail-seq handshake, compaction, and stale-client recovery in `@zettel/sync`.
import { afterEach, expect, test } from "vitest";
import {
  apply, createEditor, decodeTransaction, deserialize, serialize,
  type Doc, type Editor, type PositionId,
} from "@zettel/editor";
import { fromMarkdown, kit } from "@zettel/kit";
import { compactSnapshot, connect, isSnapshotMessage, type Link, type RelaySnapshot } from "./index.js";
import { createRelay } from "./testing.js";

const start: Doc = fromMarkdown("# Title\n\nAlpha paragraph.\n\nBeta paragraph.");
const editors: Editor[] = [];
afterEach(() => {
  for (const e of editors.splice(0)) e.destroy();
});

const openHeadless = (peer: string, doc: Doc = start): Editor => {
  const editor = createEditor({ ...kit, peer, doc });
  editors.push(editor);
  return editor;
};

const blocksOf = (editor: Editor): PositionId[] =>
  [...editor.doc.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));

const caret = (editor: Editor, block: number, offset: number): void =>
  editor.select({ anchor: { block: blocksOf(editor)[block]!, offset } });

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

test("connect({ after }) starts from a snapshot and streams only tail transactions", async () => {
  const relay = createRelay({ snapshot: { seq: 0, doc: serialize(start) } });
  const alice = openHeadless("alice");
  let linkA!: Link;
  const connA = relay.connect((m) => linkA.receive(m));
  linkA = connect(alice, { send: (m) => connA.receive(m) });

  caret(alice, 1, 0);
  alice.type("One ");
  alice.type("Two ");
  await tick();
  expect(linkA.applied).toBe(2);

  // Compact through seq 2 so tail is now empty and baseSeq === 2.
  const compacted = relay.compact();
  expect(compacted.seq).toBe(2);
  expect(relay.baseSeq).toBe(2);
  expect(relay.log).toHaveLength(0);

  // Alice adds one more edit (seq 3) in the tail.
  alice.type("Three ");
  await tick();
  expect(relay.seq).toBe(3);
  expect(relay.log).toHaveLength(1);

  // Bob loads the compacted snapshot at seq 2 and connects with `after: 2`: receives ONLY seq 3.
  const received: string[] = [];
  const bob = openHeadless("bob", deserialize(compacted.doc));
  let linkB!: Link;
  const connB = relay.connect((m) => { received.push(m); linkB.receive(m); });
  linkB = connect(bob, { send: (m) => connB.receive(m), after: compacted.seq });
  await tick();

  expect(received).toHaveLength(1);
  expect(linkB.applied).toBe(3);
  expect(serialize(bob.doc)).toBe(serialize(alice.doc));

  linkA.close();
  linkB.close();
  connA.close();
  connB.close();
});

test("autoCompactEvery keeps tail bounded while live peers stay seamlessly in sync", async () => {
  const snapshots: RelaySnapshot[] = [];
  const relay = createRelay({
    snapshot: { seq: 0, doc: serialize(start) },
    autoCompactEvery: 3,
    onCompact: (s) => snapshots.push(s),
  });

  const alice = openHeadless("alice");
  const bob = openHeadless("bob");
  let linkA!: Link;
  let linkB!: Link;
  const connA = relay.connect((m) => linkA.receive(m));
  const connB = relay.connect((m) => linkB.receive(m));
  linkA = connect(alice, { send: (m) => connA.receive(m) });
  linkB = connect(bob, { send: (m) => connB.receive(m) });
  await tick();

  caret(alice, 1, 0);
  for (let i = 1; i <= 7; i++) {
    alice.type(`w${i} `);
  }
  await tick();

  expect(snapshots.map((s) => s.seq)).toEqual([3, 6]);
  expect(relay.baseSeq).toBe(6);
  expect(relay.seq).toBe(7);
  expect(relay.log).toHaveLength(1);
  expect(serialize(bob.doc)).toBe(serialize(alice.doc));

  // A brand-new late joiner loading `latestSnapshot()` converges with zero log replay.
  const latest = relay.latestSnapshot()!;
  expect(latest.seq).toBe(7);
  expect(latest.doc).toBe(serialize(alice.doc));

  linkA.close();
  linkB.close();
  connA.close();
  connB.close();
});

test("stale client reconnecting after compaction triggers onSnapshot and preserves offline edits", async () => {
  const relay = createRelay({ snapshot: { seq: 0, doc: serialize(start) } });
  const alice = openHeadless("alice");
  const bob = openHeadless("bob");

  let linkA!: Link;
  let linkB!: Link;
  const connA = relay.connect((m) => linkA.receive(m));
  let connB = relay.connect((m) => linkB.receive(m));
  linkA = connect(alice, { send: (m) => connA.receive(m) });
  let gotSnapshot: RelaySnapshot | undefined;
  linkB = connect(bob, {
    send: (m) => connB.receive(m),
    onSnapshot: (snap) => { gotSnapshot = snap; },
  });
  await tick();

  // Bob goes offline and makes a local edit (stays in `linkB.pending`).
  connB.close();
  caret(bob, 2, 0);
  bob.type("OfflineBob ");
  expect(linkB.pending).toHaveLength(1);

  // Meanwhile Alice makes edits and the relay compacts past Bob's `applied` (0 -> 2).
  caret(alice, 1, 0);
  alice.type("OnlineAlice1 ");
  alice.type("OnlineAlice2 ");
  await tick();
  relay.compact();
  expect(relay.baseSeq).toBe(2);

  // Without `onSnapshot`, a stale link throws a clear compaction error.
  const charlie = openHeadless("charlie");
  const linkC = connect(charlie, { send: () => {} });
  expect(() => linkC.receive(JSON.stringify({ snapshot: relay.snapshot()!.doc, seq: 2 }))).toThrow(/compacted through seq 2/);
  linkC.close();

  // Bob reconnects: relay sends the snapshot frame, firing `onSnapshot`.
  connB = relay.connect((m) => linkB.receive(m));
  linkB.reconnect((m) => connB.receive(m));
  await tick();
  expect(gotSnapshot).toBeDefined();
  expect(gotSnapshot!.seq).toBe(2);
  expect(isSnapshotMessage(JSON.stringify({ snapshot: gotSnapshot!.doc, seq: 2 }))).toBe(true);

  // Host recovers Bob by folding any un-echoed local edits onto the snapshot (or re-sending them)
  // and reconnecting a fresh editor from `after: gotSnapshot.seq`.
  const pendingTxns = linkB.pending.map((raw) => decodeTransaction((JSON.parse(raw) as { txn: string }).txn));
  linkB.close();
  connB.close();

  let merged = deserialize(gotSnapshot!.doc);
  for (const txn of pendingTxns) merged = apply(merged, txn);
  const bobRecovered = openHeadless("bob/2", merged);
  let linkB2!: Link;
  const connB2 = relay.connect((m) => linkB2.receive(m));
  linkB2 = connect(bobRecovered, { send: (m) => connB2.receive(m), after: gotSnapshot!.seq });
  await tick();

  // Because Bob's offline edit was already resent during reconnect (and logged as seq 3), both
  // Alice and Bob converge to the exact same bytes containing both Alice's and Bob's edits!
  expect(serialize(bobRecovered.doc)).toBe(serialize(alice.doc));
  expect(serialize(alice.doc)).toContain("OnlineAlice1 ");
  expect(serialize(alice.doc)).toContain("OfflineBob ");

  linkA.close();
  linkB2.close();
  connA.close();
  connB2.close();
});

test("compactSnapshot folds logged transactions idempotently even with duplicate entries", async () => {
  const relay = createRelay();
  const alice = openHeadless("alice");
  let linkA!: Link;
  const connA = relay.connect((m) => linkA.receive(m));
  linkA = connect(alice, { send: (m) => connA.receive(m) });
  caret(alice, 1, 0);
  alice.type("Hello ");
  await tick();

  const base: RelaySnapshot = { seq: 0, doc: serialize(start) };
  const duplicated = [
    relay.log[0]!,
    JSON.stringify({ ...(JSON.parse(relay.log[0]!) as object), seq: 2 }),
  ];
  const folded = compactSnapshot(base, duplicated);
  expect(folded.seq).toBe(2);
  expect(folded.doc).toBe(serialize(alice.doc));

  linkA.close();
  connA.close();
});
