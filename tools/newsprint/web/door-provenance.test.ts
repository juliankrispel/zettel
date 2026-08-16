// @vitest-environment jsdom
// tools/newsprint/web/door-provenance.test.ts
//
// Task 6: the browser stamps `meta.door` naming the surface a transaction came through, the
// same additive fact Task 5 stamped at every CLI write path. Task 6b retired the post-hoc
// stamper (`withTxnDoor`, tools/zettel-cli/src/doc-io.ts) as the mechanism: every write path,
// browser included, now stamps its door at BIRTH through `envelopeOf`'s required `door`
// parameter (tools/collab-proto/src/txn-io.ts), threaded here through `commitLocal`
// (commit-scheduler.ts) and each `Writer` verb (writes.ts). `withTxnDoor` survives only as a
// unit-test seam (meta-tolerance.test.ts) with zero production callers. Absence of `door` must
// mean pre-instrument, structurally -- the browser is the largest single write source in the
// system, and if it stayed silent "no door" would forever mean "pre-instrument OR browser",
// exactly the ambiguity the additive field exists to remove.
//
// TEN PATHS, not one -- fine grain only where the MECHANISM itself distinguishes:
//   - commit-scheduler.ts's `flush()` (a coalesced "edit"-origin burst) -> "editor/commit"
//   - commit-scheduler.ts's `onCommit`'s non-"edit" branch (dispatch/undo/redo, sent
//     immediately) -> "editor/dispatch"
//   - writes.ts's `createWriter` -- eight verbs, each stamping its own "editor/<verb>":
//     comment, replyBlocks, resolve, reopen, image, react, retractReply, editReplyBlocks.
// Verified against the shipping code (not assumed from the brief): commit-scheduler.ts has
// exactly one production wiring point (main.ts:2018-2020, `editor.onCommit((txn, meta) =>
// scheduler.onCommit(txn, meta))`), so "edit" vs "not edit" really is the only branch a real
// commit can take; `Writer` (writes.ts) declares exactly eight methods. 2 + 8 = 10.
import { test, expect } from "vitest";
import {
  doc, marker, pid, text, serialize, spliceAt, tx, type Doc, type Allocator, type Transaction,
} from "@zettel/model";
import { createEditor } from "@zettel/editor";
import { isBodyBlock, readThreads, type ReplyInputBlock } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { createCommitScheduler } from "./commit-scheduler.ts";
import { createWriter } from "./writes.ts";
import { createPeerRenderBoundary, type PeerRenderBoundary } from "./boundary-render.ts";

registerCommentIsland();

// ---------------------------------------------------------------------------
// The scheduler's two paths.
// ---------------------------------------------------------------------------

const seed: Doc = doc(marker(pid("julian", 0), "paragraph"));

// A fake `commitLocal` standing in for `Client.commitLocal`: it does not apply anything (these
// gates are about which door lands in `meta`, not about doc convergence -- commit-scheduler.test.ts
// already covers the real wiring end to end), it just serializes the merged Transaction's meta
// PLUS the door the scheduler passed as its own argument (Task 6b: `commitLocal` now takes
// `door` as a real parameter, mirroring `Client.commitLocal`, rather than reading it off a
// pre-stamped `meta.door`) so the test can read it back exactly as a wire file would carry it.
const fakeCommitLocal = (t: Transaction, door: string): { name: string; json: string } => ({
  name: "julian.0.json",
  json: JSON.stringify({ meta: { ...t.meta, door }, opCount: t.ops.length }),
});

const doorOf = (file: { readonly json: string }): unknown => (JSON.parse(file.json) as { meta: { door?: unknown } }).meta.door;

test("a coalesced edit burst posts as editor/commit", () => {
  const posted: { name: string; json: string }[] = [];
  const scheduler = createCommitScheduler({
    commitLocal: fakeCommitLocal,
    post: (f) => posted.push(f),
    // No-op timers: these gates drive the burst by calling onCommit/flush directly, never by
    // waiting out the idle timer (that race is commit-scheduler.test.ts's Gate 1, not this
    // file's concern).
    setTimer: () => 0,
    clearTimer: () => {},
  });

  for (let i = 1; i <= 3; i++) {
    scheduler.onCommit(
      tx({ origin: "edit", agent: "julian" }, spliceAt(seed, 0, 0, [text(pid("julian", i), "a")])),
      { origin: "edit" },
    );
  }
  expect(posted, "nothing should reach the wire before flush").toHaveLength(0);
  scheduler.flush();

  expect(posted).toHaveLength(1);
  expect(JSON.parse(posted[0]!.json).opCount, "the three buffered commits really did merge into one").toBe(3);
  expect(doorOf(posted[0]!)).toBe("editor/commit");
});

test("a dispatched gesture posts as editor/dispatch", () => {
  const posted: { name: string; json: string }[] = [];
  const scheduler = createCommitScheduler({
    commitLocal: fakeCommitLocal,
    post: (f) => posted.push(f),
    setTimer: () => 0,
    clearTimer: () => {},
  });

  const dispatched = tx(
    { origin: "dispatch", agent: "julian" },
    spliceAt(seed, 0, 0, [text(pid("julian", 50), "Z")]),
  );
  scheduler.onCommit(dispatched, { origin: "dispatch" });

  expect(posted, "a non-'edit' origin posts immediately, not on a later flush").toHaveLength(1);
  expect(doorOf(posted[0]!)).toBe("editor/dispatch");
});

test("a dispatch flushes whatever burst preceded it under its OWN door first", () => {
  // Gate 5 (commit-scheduler.test.ts) already pins the ordering; this pins that the FLUSHED
  // burst and the immediate dispatch carry two DIFFERENT doors, not one door bleeding into
  // both -- the exact distinction a flat single-door mutation (Step 5) would erase.
  const posted: { name: string; json: string }[] = [];
  const scheduler = createCommitScheduler({
    commitLocal: fakeCommitLocal,
    post: (f) => posted.push(f),
    setTimer: () => 0,
    clearTimer: () => {},
  });

  scheduler.onCommit(
    tx({ origin: "edit", agent: "julian" }, spliceAt(seed, 0, 0, [text(pid("julian", 1), "a")])),
    { origin: "edit" },
  );
  const dispatched = tx(
    { origin: "dispatch", agent: "julian" },
    spliceAt(seed, 0, 0, [text(pid("julian", 2), "Z")]),
  );
  scheduler.onCommit(dispatched, { origin: "dispatch" });

  expect(posted).toHaveLength(2);
  expect(doorOf(posted[0]!)).toBe("editor/commit");
  expect(doorOf(posted[1]!)).toBe("editor/dispatch");
});

// ---------------------------------------------------------------------------
// The writer's eight verbs. Same fixture shape as writes.test.ts.
// ---------------------------------------------------------------------------

const blocks = (text: string): ReplyInputBlock[] => [{ text, spans: [] }];

const immediateBoundary = (editor: ReturnType<typeof createEditor>, client: Client): PeerRenderBoundary =>
  createPeerRenderBoundary({
    pendingLocalEdits: () => 0,
    composing: () => false,
    flush: () => {},
    render: () => { editor.setDoc(client.doc); },
  });

const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

const seedRecord = (prose: string): Client => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.insertText(1, prose, "test", 1_785_000_000_000);
  return client;
};

const mountSeeded = (client: Client): ReturnType<typeof createEditor> => {
  const root = document.createElement("div");
  document.body.append(root);
  return createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
  }).mount(root);
};

test("each writer verb stamps editor/<verb>", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const posted: { name: string; json: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    mentionableSeats: () => [],
  });

  const lastDoor = (): unknown => doorOf(posted.at(-1)!);
  const expected: Record<string, unknown> = {};

  const handle = writer.comment(1, 7);
  expected["comment"] = lastDoor();

  writer.replyBlocks(handle, blocks("a reply"));
  expected["replyBlocks"] = lastDoor();
  const replyHandle = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!.handle;

  writer.resolve(handle);
  expected["resolve"] = lastDoor();

  writer.reopen(handle);
  expected["reopen"] = lastDoor();

  writer.react(handle, handle, "\u{1F44D}", true);
  expected["react"] = lastDoor();

  writer.editReplyBlocks(handle, replyHandle, blocks("an edited reply"));
  expected["editReplyBlocks"] = lastDoor();

  writer.retractReply(handle, replyHandle);
  expected["retractReply"] = lastDoor();

  writer.image(`assets/${"a".repeat(64)}.png`, "alt text");
  expected["image"] = lastDoor();

  expect(expected).toEqual({
    comment: "editor/comment",
    replyBlocks: "editor/replyBlocks",
    resolve: "editor/resolve",
    reopen: "editor/reopen",
    react: "editor/react",
    editReplyBlocks: "editor/editReplyBlocks",
    retractReply: "editor/retractReply",
    image: "editor/image",
  });
  expect(posted).toHaveLength(8);
  editor.destroy();
});
