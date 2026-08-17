// @vitest-environment jsdom
// tools/newsprint/web/question-tap.test.ts
//
// Task 6: `Writer.rule` -- the tap's write, through the SAME one write door
// (writes.ts's six-step shape) every other verb in this file follows. Modelled on
// writes.test.ts (read that file's own header comment for the two-allocators-one-seat
// collision class every gate here is also guarding against): a per-call counting
// allocator seeded from the ledger's own txn file names (`seatAllocator`), a REAL
// `Client` seeded via committed transactions (never baked into the base -- see
// writes.test.ts's own `seedRecord` doc comment for why that under-seeds
// `nextCounterFor`), and a boundary that renders immediately.
import { test, expect } from "vitest";
import { doc, marker, pid, serialize, offsetOf, parsePositionId, attributesAt, materialize, type Allocator, type PositionId } from "@zettel/model";
import { createEditor, walkBlocks } from "@zettel/editor";
import { isBodyBlock } from "@zettel/marginalia";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { createWriter, MintRefusedError } from "./writes.ts";
import { createPeerRenderBoundary, type PeerRenderBoundary } from "./boundary-render.ts";

registerCommentIsland();

// Mirrors writes.test.ts's own `seatAllocator` exactly (same shape production's
// `main.ts` uses): a per-call counting allocator seeded from the ledger's own txn FILE
// NAMES via `nextCounterFor`, never a doc walk.
const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

// A record shaped the way production's actually is (writes.test.ts's own `seedRecord`
// doc comment): the question+options arrive through a COMMITTED transaction
// (`client.append`, the M2.5 list vocabulary -- one level of nesting is exactly a
// question's own two-hop shape) so `client.files()` carries a real txn file --
// otherwise `nextCounterFor` (and therefore `seatAllocator` above) under-seeds the
// editor's allocator below the seed's own ids, worse than not seeding it at all.
const seedQuestionRecord = (): Client => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.append("- Ship now or wait?\n  - Ship now\n  - Wait\n", "test", 1_785_000_000_000);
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

const immediateBoundary = (editor: ReturnType<typeof createEditor>, client: Client): PeerRenderBoundary =>
  createPeerRenderBoundary({
    pendingLocalEdits: () => 0,
    composing: () => false,
    flush: () => {},
    render: () => { editor.setDoc(client.doc); },
  });

// The two `RulingTarget`s `writer.rule` needs, resolved off the SEEDED record's own
// blocks -- `walkBlocks` gives block TEXT + a stable string `key` (`serializePositionId`
// of the block's own marker), so `parsePositionId` + `offsetOf` recover exactly the
// shape a real click handler resolves via mount's OffsetMap (mount.ts's own
// `handleOptionTap`, Task 6).
const rulingTargets = (client: Client): { question: { markerId: PositionId; markerOffset: number }; option: { markerId: PositionId; markerOffset: number } } => {
  const blocks = walkBlocks(client.doc);
  const q = blocks.find((b) => b.text === "Ship now or wait?")!;
  const o = blocks.find((b) => b.text === "Ship now")!;
  const qId = parsePositionId(q.key);
  const oId = parsePositionId(o.key);
  return {
    question: { markerId: qId, markerOffset: offsetOf(client.doc, qId)! },
    option: { markerId: oId, markerOffset: offsetOf(client.doc, oId)! },
  };
};

// EVERY position id `agent` has minted in `d` -- mirrors writes.test.ts's own `idsUnder`/
// `highestCounter` exactly, for the same reason: proving the EDITOR's own allocator
// observed every id the CLIENT just minted (the two-allocators-one-seat gate).
const highestCounter = (client: Client, editor: ReturnType<typeof createEditor>, agent: string): { clientHigh: number; editorHigh: number } => {
  const highOf = (d: typeof client.doc): number => {
    let hi = -1;
    for (const r of d.store.runs()) {
      if (r.kind === "text") {
        if (r.startId.agent !== agent) continue;
        hi = Math.max(hi, r.startId.counter + r.text.length - 1);
      } else if (r.id.agent === agent) hi = Math.max(hi, r.id.counter);
    }
    return hi;
  };
  return { clientHigh: highOf(client.doc), editorHigh: highOf(editor.doc) };
};

test("writer.rule flushes, mints through the write door, posts, and the editor's own allocator observes every id it spent", () => {
  const client = seedQuestionRecord();
  const editor = mountSeeded(client);
  const { question, option } = rulingTargets(client);

  let flushed = 0;
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const before = highestCounter(client, editor, "julian");

  const thread = writer.rule(question, option, "cc/asker", "Ship now");

  expect(flushed, "flush precedes the mint, same as every other verb").toBe(1);
  expect(posted.length, "one tap posts exactly one transaction").toBe(1);

  const afterRule = highestCounter(client, editor, "julian");
  expect(afterRule.clientHigh, "writer.rule did not mint any new ids -- the fixture proves nothing").toBeGreaterThan(before.clientHigh);

  // THE GATE writes.ts's OWN header comment names: skipping `editor.observeIds` fails as a
  // duplicate-id generator, not loudly. `postAndApply`'s `boundary.writeArrived()` folds the
  // SAME txn's CONTENT into the editor (`immediateBoundary`'s render calls
  // `editor.setDoc(client.doc)`), but the editor's own ALLOCATOR only ever learns the ids a
  // write minted by OBSERVING them (`editor.observeIds`) -- `setDoc` is a bare doc-replace with
  // no clock advance beside it. Prove the allocator specifically advanced, not merely that the
  // doc did, by minting a fresh LOCAL id (a real caret, inside the question's own live text,
  // mirroring writes.test.ts's own `editor.type("!")` gate) and checking it lands strictly
  // above everything the client just spent through `rule`.
  const li = document.querySelector("li")!;
  const r = document.createRange();
  r.setStart(li.firstChild!, 0);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  editor.type("!");

  const editorHighestAfterType = highestCounter(client, editor, "julian").editorHigh;
  expect(editorHighestAfterType, "the editor re-minted an id the client already spent through the ruling").toBeGreaterThan(afterRule.clientHigh);
  expect(materialize(editor.doc)).toContain("!");

  // The doc reads back through readThreads: one thread, with a reply mentioning the asker.
  const found = readThreads(client.doc).find((t) => t.handle === thread)!;
  expect(found.replies).toHaveLength(1);
  expect(found.replies[0]!.blocks[0]!.objects?.map((o) => o.seat)).toContain("cc/asker");
  expect(attributesAt(client.doc, option.markerOffset)["chosen"]).toBe(true);
  expect(attributesAt(client.doc, question.markerOffset)["status"]).toBe("decided");

  editor.destroy();
});

// THE WRITE-DOOR GATE (Step 6's mutation target #1): deleting `ensureFlushed()` from
// `rule` must make THIS test fail -- see task-6-report.md for the mutation proof.
test("writer.rule refuses to mint when the editor is not mounted: nothing is minted, nothing is posted", () => {
  const client = seedQuestionRecord();
  const editor = mountSeeded(client);
  const { question, option } = rulingTargets(client);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    editorReady: () => false,
  });

  const filesBefore = client.files().length;
  expect(() => writer.rule(question, option, "cc/asker", "Ship now")).toThrow(MintRefusedError);
  expect(client.files().length, "the client minted a ruling despite editorReady() === false").toBe(filesBefore);
  expect(posted.length, "a txn reached the wire despite editorReady() === false").toBe(0);
  editor.destroy();
});

// A pending local burst (the scheduler's own ~500ms coalescing) must be flushed before the
// ruling anchors -- same shape as every other verb's own gate in writes.test.ts.
test("a pending local burst is flushed before a ruling is minted", () => {
  const client = seedQuestionRecord();
  const editor = mountSeeded(client);
  const { question, option } = rulingTargets(client);
  let flushed = 0;
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  writer.rule(question, option, "cc/asker", "Ship now");
  expect(flushed).toBe(1);
  editor.destroy();
});

test("a mint is refused while an IME composition is open, rather than anchored against a stale doc", () => {
  const client = seedQuestionRecord();
  const editor = mountSeeded(client);
  const { question, option } = rulingTargets(client);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 1, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  expect(() => writer.rule(question, option, "cc/asker", "Ship now")).toThrow(/composition|pending/i);
  expect(posted.length).toBe(0);
  editor.destroy();
});
