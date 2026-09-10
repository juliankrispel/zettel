// @vitest-environment jsdom
// tools/newsprint/web/writes.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, serialize, materialize, positionCount, type Doc, type Allocator, type IslandRun } from "@zettel/model";
import { createEditor, walkBlocks } from "@zettel/editor";
import { isBodyBlock, mentionedSeats, readThreads, type ReplyBlock, type ReplyInputBlock } from "@zettel/marginalia";
import { liveColIds, liveRowIds } from "@zettel/island-table";
// Needed only by the reopen gate below, which reads a thread's `resolved` state back through
// `readThreads` -- without this, `applyOp` (packages/model/src/ops.ts) silently drops the
// island op no facet is registered for (`if (!facet) return doc;`), and `resolved` would read
// as though the resolve/reopen never happened rather than actually proving the write door.
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import { nextCounterFor } from "@zettel/collaboration";
import { createWriter, MintRefusedError } from "./writes.ts";
import { createPeerRenderBoundary, type PeerRenderBoundary } from "./boundary-render.ts";

registerCommentIsland();

const blocks = (text: string): ReplyInputBlock[] => [{ text, spans: [] }];
const editable = (saved: readonly ReplyBlock[]): ReplyInputBlock[] => saved.map(({ marks, caption, ...block }) => ({
  ...block,
  spans: marks,
  ...(caption === undefined ? {} : { caption: editable(caption) }),
}));

// Task 8 fix round 1, Finding 1: `createWriter` now routes its render through a
// `PeerRenderBoundary` (writes.ts's `boundary.writeArrived()`) instead of calling
// `editor.setDoc` directly. None of the gates in THIS file are about the boundary's own
// composing/expedite policy (that lives in boundary-render.test.ts and live-sync.test.ts) --
// they need a real, working boundary that renders immediately (never composing, nothing ever
// pending), so `editor.doc` keeps reflecting `client.doc` exactly as it did when `postAndApply`
// called `setDoc` straight through.
const immediateBoundary = (editor: ReturnType<typeof createEditor>, client: Client): PeerRenderBoundary =>
  createPeerRenderBoundary({
    pendingLocalEdits: () => 0,
    composing: () => false,
    flush: () => {},
    render: () => { editor.setDoc(client.doc); },
  });

// THE COLLISION CLASS. Under M1 only the editor minted ids for the seat. M2 makes the Client
// mint too (thread islands, reply blocks, mark ids) -- two allocators, one agent. The editor's
// allocator learns about the Client's ids ONLY through applyExternal's clock advance, so a
// write path that posts without applying is a duplicate-id generator with a latency fuse.

// A per-call counting allocator seeded from the ledger's own txn FILE NAMES via
// `nextCounterFor` -- the EXACT shape main.ts's own `seatAllocator` uses, never a doc walk.
// Mounting `createEditor({ agent: "julian", doc: client.doc, ... })` with NO `alloc` starts a
// FRESH default allocator at counter 1 (`@zettel/editor`'s own createEditor doc comment names
// this footgun explicitly), which collides with the seed doc's own julian-authored ids the
// first time the editor mints ANYTHING locally -- a real bug, but a DIFFERENT one from the
// cross-allocator hazard this file exists to gate. Seeding the editor's allocator here, the
// same way production does, is what lets the ACTUAL hazard (the client mints an id the editor
// never observes) surface on its own, instead of being masked by this unrelated footgun. See
// Task 8 fix round 1: an earlier version of this file mounted bare and the mutation check
// (deleting `applyExternal`) went red on THIS footgun instead of the real one.
const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

// A record shaped the way production's actually is: an (almost) empty base doc, with every
// character of prose arriving through a COMMITTED transaction -- never baked directly into the
// base -- so `client.files()` really does carry a txn file recording those ids, which is the
// only thing `nextCounterFor` (and therefore `seatAllocator` above) can see. A base doc with
// text baked directly into it (this file's previous shape) has no such file: `nextCounterFor`
// over an empty file list returns 0, seeding the editor's allocator BELOW the seed's own ids --
// worse than not seeding it at all. `Client`'s own internal allocator doesn't share this
// problem (`createStore` walks its `base` doc once at construction -- packages/editor-core/src/
// store.ts's `highestCounter` -- so the Client side was always safe); the editor's is the one
// that needs a real, file-backed seed.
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

// EVERY position id `agent` has minted in `d`. A TextRun carries `startId` and spans one
// counter PER CHARACTER (packages/model/src/runs.ts:10) -- expanding it is what keeps this from
// crashing on text and, worse, from comparing only a run's first counter and missing the very
// overlap this file's gates exist to catch. ALSO walks `d.unplaced` (spec unplaced-islands
// §1.2): a freshly-filed comment thread's island id lives there, never in `d.store.runs()` --
// `writer.comment` mints no store position at all anymore, so a scan that skipped this map
// would see the mint as a no-op.
const idsUnder = (d: Doc, agent: string): string[] => {
  const out: string[] = [];
  for (const r of d.store.runs()) {
    if (r.kind === "text") {
      if (r.startId.agent !== agent) continue;
      for (let i = 0; i < r.text.length; i++) out.push(`${agent}/${r.startId.counter + i}`);
    } else if (r.id.agent === agent) out.push(`${agent}/${r.id.counter}`);
  }
  for (const [, island] of d.unplaced) if (island.id.agent === agent) out.push(`${agent}/${island.id.counter}`);
  return out;
};

const highestCounter = (d: Doc, agent: string): number =>
  idsUnder(d, agent).reduce((hi, s) => Math.max(hi, Number(s.split("/")[1])), -1);

// A content fingerprint per counter -- "what is actually AT this id" -- so two docs can be
// compared for a genuine collision (the SAME id claimed by DIFFERENT content) without being
// confused by ordinary, correct sync overlap (the SAME id, same content, present in both docs
// because `applyExternal` replayed it into both). A plain concatenate-and-Set-dedupe over
// `idsUnder` from both docs would flag every correctly-synced id as a false "duplicate" --
// client.doc and editor.doc are SUPPOSED to share ids for content applyExternal folded across.
const fingerprintsOf = (d: Doc, agent: string): Map<number, string> => {
  const m = new Map<number, string>();
  for (const r of d.store.runs()) {
    if (r.kind === "text") {
      if (r.startId.agent !== agent) continue;
      for (let i = 0; i < r.text.length; i++) m.set(r.startId.counter + i, `text:${r.text[i]}`);
    } else if (r.id.agent === agent) {
      m.set(r.id.counter, r.kind === "marker" ? `marker:${r.markerType}` : r.kind === "island" ? `island:${r.islandType}` : r.kind);
    }
  }
  // Unplaced islands (spec unplaced-islands §1.2) are outside the store entirely -- an id
  // collision inside one is exactly as real as a collision in a placed run, so this walk sees
  // them the same way `idsUnder` (above) does.
  for (const [, island] of d.unplaced) if (island.id.agent === agent) m.set(island.id.counter, `island:${island.islandType}`);
  return m;
};

// THE CROSS-DOC GATE: no position id may denote two DIFFERENT pieces of content across
// client.doc and editor.doc combined. Only counters present in BOTH maps are compared -- a
// counter unique to one side (client content not yet folded into the editor, or an editor-local
// edit the client hasn't seen) is not, by itself, a collision.
const assertNoCrossDocCollision = (a: Doc, b: Doc, agent: string): void => {
  const fa = fingerprintsOf(a, agent);
  const fb = fingerprintsOf(b, agent);
  for (const [counter, fp] of fa) {
    const other = fb.get(counter);
    if (other === undefined) continue;
    expect(other, `julian/${counter} is BOTH "${fp}" (client.doc) and "${other}" (editor.doc) -- one id, two positions`).toBe(fp);
  }
};

test("minting a thread advances the editor's own allocator past every id the client just spent", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  // Fixture check FIRST (a gate against a no-op verb passing this test vacuously): capture the
  // client's high-water mark before minting, then assert the comment really moved it.
  const beforeCommentHighest = highestCounter(client.doc, "julian");

  writer.comment(1, 7);

  const afterCommentHighest = highestCounter(client.doc, "julian");
  expect(afterCommentHighest, "writer.comment did not mint any new ids -- the fixture proves nothing").toBeGreaterThan(beforeCommentHighest);

  // A real caret, INTERIOR to the visible prose, before typing -- not incidental setup.
  // `editor.type()`'s no-selection fallback inserts at the model doc's raw end
  // (positionCount), which after the mint above sits inside the hidden marginalia region
  // (showBlock hides it from the DOM entirely, so offsetToDomPoint has nowhere to put a caret
  // there -- see marginalia-invisible.test.ts's own caretAtEndOf, which every one of its
  // typing-near-the-hidden-region gates establishes for the same reason). An INTERIOR offset
  // (not the end-of-prose boundary) is unaffected by an append at doc end and survives
  // applyExternal's anchor-based caret preservation untouched, so `editor.type("!")` resolves a
  // real selection instead of falling back.
  const p = document.querySelector("p")!;
  const r = document.createRange();
  r.setStart(p.firstChild!, 0);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);

  editor.type("!");

  // THE GATE THIS TASK EXISTS FOR: the editor's own allocator must have observed every id the
  // client just minted (via `editor.applyExternal` feeding `alloc.observe`,
  // packages/view-dom/src/mount.ts:114) -- its own NEXT local mint (the typed "!") must land
  // STRICTLY ABOVE the client's high-water mark, never reuse one of the client's ids.
  // `highestCounter(editor.doc, ...)` after exactly one fresh single-character insert IS that
  // new id's own counter (nothing else in editor.doc changed), so comparing it directly to the
  // client's high-water mark is comparing "the editor's newest mint" to "the client's newest
  // mint" without needing to separately diff which run is new.
  const editorHighestAfterType = highestCounter(editor.doc, "julian");
  expect(editorHighestAfterType, "the editor re-minted an id the client already spent").toBeGreaterThan(afterCommentHighest);

  // Belt and suspenders: no id denotes two different things across the two docs combined.
  assertNoCrossDocCollision(client.doc, editor.doc, "julian");

  expect(posted.length, "the write reached the wire").toBe(1);
  expect(materialize(editor.doc)).toContain("!");
  editor.destroy();
});

// The other half of the same seam: a write built against a STALE client doc anchors the wrong
// text. The scheduler batches local edits for ~500ms, so the client's doc can lag the editor's
// by a burst of typing -- the writer must flush before it mints.
test("a pending local burst is flushed before a thread is minted", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  let flushed = 0;
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  writer.comment(1, 7);
  expect(flushed, "flush precedes every mint").toBe(1);
  editor.destroy();
});

test("the write door reports its exact transaction against the post-write document", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const applied: Array<{ readonly opCount: number; readonly doc: Doc }> = [];
  const writer = createWriter({
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    editorReady: () => true,
    onApplied: (txn, postDoc) => applied.push({ opCount: txn.ops.length, doc: postDoc }),
  });

  writer.image(`assets/${"a".repeat(64)}.png`, "marker sample");

  expect(applied).toHaveLength(1);
  expect(applied[0]!.opCount).toBeGreaterThan(0);
  expect(applied[0]!.doc).toBe(client.doc);
  editor.destroy();
});

test("a mint is refused while an IME composition is open, rather than anchored against a stale doc", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    // flush() is a deliberate no-op while composing (commit-scheduler.ts), so pending work
    // survives the flush -- which is exactly the signal that the doc is not safe to anchor to.
    scheduler: { flush: () => {}, pendingCount: () => 1, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  expect(() => writer.comment(1, 7)).toThrow(/composition|pending/i);
  editor.destroy();
});

// FINDING 2 (final whole-branch review, M2): main.ts catches this refusal by TYPE
// (`err instanceof MintRefusedError`), not by sniffing the message, so an unrelated throw
// elsewhere in a verb's call chain is never mistaken for "an IME composition is open" and
// shown the wrong banner text. This pins the type itself, independent of main.ts's own
// (untestable -- it runs fetch/EventSource at module top level) wiring.
test("the refusal is a MintRefusedError, not a bare Error -- callers can catch it by type", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 1, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  let caught: unknown;
  try {
    writer.comment(1, 7);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(MintRefusedError);
  editor.destroy();
});

// TIME MACHINE FIX ROUND 1, CRITICAL: the editor can be legitimately absent -- there is no
// editor object to hand ids to at all, not merely a busy one, in the window between
// `editor.destroy()` and the next mount (boot's first mount, or any future remount). The
// original discovery route was the newsprint time machine's scrub mode, which tore the `Editor`
// down entirely for the whole of a scrub session; Task 8 retired scrub, but the absence it
// exposed is structural, not scrub-specific, so this gate stays. Before this gate, a write
// during that absence reached `postAndApply`: `client.<verb>()` minted AND `post()` wrote the
// txn to the wire, and only THEN did `editor.observeIds` throw on the missing `MountHandle` --
// a HALF-COMPLETED write, the record having learned something the local allocator never would.
// `editorReady` must refuse BEFORE any of that runs, atomically: nothing minted
// (client.files() unchanged), and nothing posted (the wire never sees a file).
test("editorReady() === false refuses BEFORE minting: nothing is minted, nothing is posted", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    editorReady: () => false,
  });

  const filesBefore = client.files().length;
  expect(() => writer.comment(1, 7)).toThrow(MintRefusedError);
  expect(client.files().length, "the client minted a comment despite editorReady() === false").toBe(filesBefore);
  expect(posted.length, "a txn reached the wire despite editorReady() === false").toBe(0);
  editor.destroy();
});

// The OTHER direction of the same gate, and the reason it is still worth a test of its own now
// that `editorReady` is REQUIRED (final whole-branch review, F -- it shipped optional, so a second
// production site that forgot it would have got no refusal and no compiler complaint; forgetting is
// now a `tsc` error). The refusal must be genuinely CONDITIONAL: a guard that refuses whatever the
// predicate answers would pass the test above while breaking every write in the surface, which is
// a worse defect than the one it exists to catch.
test("editorReady() === true mints normally -- the guard refuses on the predicate, not on principle", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    editorReady: () => true,
  });
  expect(() => writer.comment(1, 7)).not.toThrow();
  expect(posted.length).toBe(1);
  editor.destroy();
});

// FINDING 5 (final whole-branch review, M2): `buildReopen` was gated in marginalia.test.ts, but
// `Client.reopen`/`writer.reopen` -- the write-door verb main.ts's own Study pane calls when a
// resolved thread's action button reads "Reopen" -- had no test at any level. Same shape as
// this file's `resolve`-adjacent gates above: flush, mint, post, applyExternal (the two-
// allocators-one-seat gate every verb here exists to close), and the doc actually reads
// unresolved afterwards.
test("writer.reopen flushes, mints through the write door, posts, applies externally, and the doc reads unresolved", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);

  let flushed = 0;
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  // A thread to reopen -- minted and resolved through THIS SAME writer (not the Client
  // directly), so both `client.doc` and `editor.doc` already agree on it before the verb under
  // test runs (each writer call folds its own txn into the editor via `postAndApply`, exactly
  // as production does when a peer's comment/resolve arrives before this session ever mounted).
  const handle = writer.comment(1, 7);
  writer.resolve(handle);
  expect(readThreads(client.doc).find((t) => t.handle === handle)?.resolved, "fixture check: starts resolved").toBe(true);
  expect(readThreads(editor.doc).find((t) => t.handle === handle)?.resolved, "fixture check: the editor agrees, before reopen").toBe(true);

  flushed = 0;
  posted.length = 0;

  writer.reopen(handle);

  expect(flushed, "flush precedes the mint, same as every other verb").toBe(1);
  expect(posted.length, "the reopen reached the wire").toBe(1);

  // THE GATE writes.test.ts's OWN header comment names: skipping `editor.applyExternal` fails
  // as a duplicate-id generator, not loudly -- so this checks the editor's allocator actually
  // observed the op id `client.reopen` just minted, the same way the `comment`/`type` gate
  // above does for a content id.
  assertNoCrossDocCollision(client.doc, editor.doc, "julian");

  // The doc actually reads unresolved afterwards -- on the CLIENT's own doc (what `writer.
  // reopen` anchors against and what the wire now carries) and, since `postAndApply` folds the
  // same txn back in, on the editor's doc too.
  expect(readThreads(client.doc).find((t) => t.handle === handle)?.resolved, "the client's own doc reads unresolved").toBe(false);
  expect(readThreads(editor.doc).find((t) => t.handle === handle)?.resolved, "the editor's doc (applyExternal folded the same txn in) reads unresolved").toBe(false);

  editor.destroy();
});

// FINAL WHOLE-BRANCH REVIEW, C1 -- the permanent id-clock miss. Two individually-correct Task 8
// fixes compose into a record-corrupting regression: fix 1 keeps the editor's doc STALE while a
// composition is open (the render defers), and fix 2 resolves an `op:"island"` change's target
// island type against the editor's own doc. A stale doc does not contain the thread island, so
// `islandTypeAt` returns undefined, `idsInChange` never runs, and the resolve's freshly-minted
// `c.id` is never observed. `setDoc` is a bare doc-replace and never re-walks, so the miss is
// PERMANENT: the editor's next local mint comes back at a counter the record already spent.
//
// The invariant this pins: an arriving transaction's ids are observed exactly once, AT ARRIVAL,
// regardless of composition state or render deferral. Measured red before the fix (the editor's
// next mint was 3 while the record already held `julian.3.json`); the no-composition control
// below is the fixture check that the sequence really does spend a counter inside an island
// payload, so a green here cannot be vacuous.
const mintDuringComposition = (open: boolean): { editorNextMint: number; spentByRecord: number } => {
  const client = seedRecord("Zettel is different.");
  const root = document.createElement("div");
  document.body.append(root);
  const alloc = seatAllocator("julian", client.files().map((f) => f.name));
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock, alloc }).mount(root);
  const boundary = createPeerRenderBoundary({
    pendingLocalEdits: () => 0,
    composing: () => editor.isComposing(), // the real gate, exactly as live-sync.ts wires it
    flush: () => {},
    render: () => { editor.setDoc(client.doc); },
  });
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary,
  });

  if (open) root.dispatchEvent(new Event("compositionstart"));
  const handle = writer.comment(1, 7);
  writer.resolve(handle); // an `op:"island"` CHANGE -- its `c.id` lives inside the island payload

  // `nextCounterFor` reads the ledger's own filename range tokens (`julian.3.json`), which is
  // the only witness to a counter spent INSIDE an island payload -- a doc walk cannot see it.
  const spentByRecord = nextCounterFor(client.files().map((f) => f.name), "julian");
  const editorNextMint = alloc.alloc(1)[0]!.counter;
  editor.destroy();
  root.remove();
  return { editorNextMint, spentByRecord };
};

test("an island change minted mid-composition still advances the editor's id clock (C1)", () => {
  const control = mintDuringComposition(false);
  expect(
    control.editorNextMint,
    "fixture check: with no composition the editor's clock already keeps up -- if this fails the sequence spends nothing and the gate below is vacuous",
  ).toBeGreaterThanOrEqual(control.spentByRecord);
  expect(control.spentByRecord, "fixture check: the record really spent counters inside an island payload").toBeGreaterThan(0);

  const composing = mintDuringComposition(true);
  expect(
    composing.editorNextMint,
    `the editor's next mint is ${composing.editorNextMint}, a counter the record already spent (next free is ${composing.spentByRecord}) -- an id the record holds was never observed, and setDoc never re-walks`,
  ).toBeGreaterThanOrEqual(composing.spentByRecord);
});

test("writer.replyBlocks computes the mentionable set at send time and mints real mention objects", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  let seats: readonly string[] = [];
  const posted: { name: string; json: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor,
    post: (f) => posted.push(f),
    mentionableSeats: () => seats,
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  seats = ["cc/never-written"];
  writer.replyBlocks(handle, blocks("@cc/never-written please look"));

  expect(mentionedSeats(JSON.parse(posted.at(-1)!.json))).toEqual(["cc/never-written"]);
  editor.destroy();
});

// Task 8 fix round 1, Finding 1 (found in the wild): a mid-IME Resolve/Reply click. Before this
// fix, `postAndApply` called `editor.setDoc` straight through with no composition check --
// `ensureFlushed`'s `pendingCount() > 0` refusal cannot catch this case, because a FRESH
// composition can be open with the scheduler already clean (IME input commits nothing until
// compositionend). The gate: composition survives uninterrupted, the DOM rebuild is deferred to
// compositionend, and bytes are identical to the Store afterwards.
//
// Wires `writes.ts` + `boundary-render.ts` (both real, importable modules) together exactly the
// way `main.ts`'s `load()` does -- `main.ts` itself cannot be imported by a test.
test("a mid-IME Resolve click does not interrupt composition -- the render defers to compositionend", () => {
  const client = seedRecord("Zettel is different.");
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
  }).mount(root);

  // A thread minted BEFORE any composition is open -- an ordinary write, boundary drains
  // immediately (composing() reads false), so `editor.doc` already reflects it.
  const boundary = createPeerRenderBoundary({
    pendingLocalEdits: () => 0, // the scheduler stub below is always "clean" -- see the header
    composing: () => editor.isComposing(), // THE REAL GATE mount owns, not a tracker of our own
    flush: () => {},
    render: () => { editor.setDoc(client.doc); },
  });
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    // A clean scheduler throughout: the defect this gate proves is NOT "pending work survived
    // a flush" (writes.test.ts's separate IME-refusal gate already covers that) -- it is that
    // `pendingCount() === 0` is not proof composition is closed.
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary,
  });
  const handle = writer.comment(1, 7);
  expect(readThreads(editor.doc).find((t) => t.handle === handle)?.resolved, "fixture: starts unresolved").toBe(false);

  // Composition opens -- mount's OWN gate (composition.ts), the one authority. Nothing has been
  // typed into it yet (a fresh IME sequence), so the scheduler genuinely has nothing pending.
  root.dispatchEvent(new Event("compositionstart"));
  expect(editor.isComposing(), "fixture: composition is really open").toBe(true);
  const domBeforeResolve = root.innerHTML;

  // THE MID-IME CLICK.
  writer.resolve(handle);

  // Composition survives uninterrupted: still open, and the DOM was never touched by this call.
  expect(editor.isComposing(), "composition must not be interrupted by a write-door mint").toBe(true);
  expect(root.innerHTML, "the DOM rebuild must be deferred, not run mid-composition").toBe(domBeforeResolve);

  // Learning is decoupled from rendering (ADR 023 amendment): the Store already has the
  // resolve -- only the SCREEN is behind.
  expect(readThreads(client.doc).find((t) => t.handle === handle)?.resolved, "the Store learns immediately").toBe(true);
  expect(readThreads(editor.doc).find((t) => t.handle === handle)?.resolved, "the screen has not caught up yet").toBe(false);

  // compositionend: mount's own internal gate closes first (same registration-order guarantee
  // main.ts's real listener relies on), then main.ts's own listener drains the boundary -- both
  // reproduced by hand here since main.ts cannot be imported by this test.
  root.dispatchEvent(new Event("compositionend"));
  boundary.compositionEnded();

  expect(editor.isComposing()).toBe(false);
  // Bytes identical to the Store afterwards.
  expect(materialize(editor.doc)).toBe(materialize(client.doc));
  expect(readThreads(editor.doc).find((t) => t.handle === handle)?.resolved, "the deferred render finally lands").toBe(true);
  editor.destroy();
});

test("writer.replyBlocks shows the new reply locally before the wire post settles", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  let posted = 0;
  const writer = createWriter({
    editorReady: () => true,
    client, editor,
    // Production posting is asynchronous. This deliberately does not acknowledge anything:
    // the local editor must still receive the reply during this synchronous write call.
    post: () => { posted++; },
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("visible immediately"));

  expect(posted).toBe(2);
  expect(readThreads(editor.doc).find((thread) => thread.handle === handle)?.replies)
    .toMatchObject([{ text: "visible immediately" }]);
  editor.destroy();
});

// Task 9 (reply-branches slice): the pane's per-turn "Reply" control sets a target the send
// path is supposed to forward as `replyTo` -- this is the finding the task brief named by name
// ("verify the writer wrapper's actual arity... if `writer` is a facade over `Client`, thread
// the param through the facade"). Before this task `Writer.replyBlocks` took exactly two
// parameters and silently dropped a third if a caller tried to pass one -- a TypeScript error at
// the call site, not a runtime absence, but main.ts could not compile `writer.replyBlocks(handle,
// blocks, replyTarget ?? undefined)` until this door grew the parameter. Proves BOTH halves: an
// explicit target reaches the record as the carrier mark's value, and OMITTING it (the
// thread-bottom composer's `replyTarget ?? undefined` when nothing is targeted) leaves the reply
// exactly as every top-level reply has always landed -- no `inReplyTo` at all.
test("writer.replyBlocks threads an explicit replyTo through to the carrier mark, and its absence stays absent", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("root turn")); // two-arg call must still compile and behave
  const root = readThreads(editor.doc).find((t) => t.handle === handle)!.replies[0]!;
  expect(root.inReplyTo, "an omitted replyTo must leave the reply exactly as before this task").toBeUndefined();

  writer.replyBlocks(handle, blocks("an answer"), root.handle);
  const answer = readThreads(editor.doc).find((t) => t.handle === handle)!.replies[1]!;
  expect(answer.inReplyTo).toEqual({ value: root.handle, state: "resolved" });
  editor.destroy();
});

test("writer.image inserts after the active block and preserves multi-image order", () => {
  const client = seedRecord("First block.");
  client.append("Second block.", "test");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  const firstBlock = walkBlocks(client.doc).find((block) => block.text === "First block.")!;

  const firstImage = writer.image(`assets/${"a".repeat(64)}.png`, "First image", firstBlock.key);
  const secondImage = writer.image(`assets/${"b".repeat(64)}.png`, "Second image", firstImage);

  const blocks = walkBlocks(client.doc);
  const firstIndex = blocks.findIndex((block) => block.key === firstBlock.key);
  expect(blocks.slice(firstIndex, firstIndex + 4).map((block) => ({ key: block.key, text: block.text })))
    .toEqual([
      { key: firstBlock.key, text: "First block." },
      { key: firstImage, text: "" },
      { key: secondImage, text: "" },
      expect.objectContaining({ text: "Second block." }),
    ]);
  const figures = [...client.doc.store.runs()].filter(
    (run): run is IslandRun => run.kind === "island" && run.islandType === "figure",
  );
  expect(figures).toHaveLength(2);
  expect(figures.every((figure) => positionCount(figure.slots.caption!) === 1)).toBe(true);
  expect(editor.doc).toBeTruthy(); // both optimistic applyExternal calls completed synchronously
  editor.destroy();
});

test("writer inserts a table after the active block through one write door", () => {
  const client = seedRecord("First block.");
  client.append("Second block.", "test");
  const editor = mountSeeded(client);
  const posted: { name: string; json: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (file) => posted.push(file),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  const firstBlock = walkBlocks(client.doc).find((block) => block.text === "First block.")!;

  const inserted = writer.insertTable(2, 3, firstBlock.key);
  const blockOrder = walkBlocks(client.doc).map((block) => block.key);
  expect(blockOrder.indexOf(inserted.block)).toBe(blockOrder.indexOf(firstBlock.key) + 1);

  const table = (): IslandRun => [...client.doc.store.runs()].find(
    (run): run is IslandRun => run.kind === "island" && run.islandType === "table" && run.id.agent === inserted.island.agent && run.id.counter === inserted.island.counter,
  )!;
  expect(liveRowIds(table())).toEqual(inserted.rows);
  expect(liveColIds(table())).toEqual(inserted.columns);
  expect(document.querySelectorAll("table td"), "the optimistic render shows every empty cell").toHaveLength(6);
  expect(posted.map((file) => JSON.parse(file.json).meta.door)).toEqual(["editor/table"]);
  editor.destroy();
});

test("writer can delete the whole table without deleting its block", () => {
  const client = seedRecord("Before.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  const inserted = writer.insertTable(1, 1);

  writer.deleteTable(inserted.island);

  expect([...client.doc.store.liveIslands()].some((run) => run.islandType === "table")).toBe(false);
  expect(walkBlocks(client.doc).some((block) => block.key === inserted.block), "deleting the table leaves an editable paragraph in its place").toBe(true);
  editor.destroy();
});

// ---- the conversation verbs: react, retractReply ------------------------------------------

test("writer.react flushes, mints, posts, and the reaction reads back on the thread", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);

  let flushed = 0;
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  flushed = 0;
  posted.length = 0;

  writer.react(handle, handle, "👍", true);

  expect(flushed, "flush precedes the mint, same as every other verb").toBe(1);
  expect(posted.length, "the reaction reached the wire").toBe(1);
  assertNoCrossDocCollision(client.doc, editor.doc, "julian");

  const summaries = readThreads(client.doc).find((t) => t.handle === handle)?.reactions ?? [];
  expect(summaries.map((s) => ({ emoji: s.emoji, count: s.count })))
    .toEqual([{ emoji: "👍", count: 1 }]);
  expect(summaries[0]!.agents).toEqual(["julian"]);
  editor.destroy();
});

// `value: false` is a retraction, and it must leave NO chip behind rather than a zero-count
// one -- a "👍 0" would read as "somebody nearly reacted".
test("writer.react with value false retracts the reaction entirely", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  writer.react(handle, handle, "👍", true);
  expect(readThreads(client.doc).find((t) => t.handle === handle)?.reactions).toHaveLength(1);

  writer.react(handle, handle, "👍", false);
  expect(readThreads(client.doc).find((t) => t.handle === handle)?.reactions).toHaveLength(0);
  editor.destroy();
});

// A reaction's target is the REPLY's own handle, not the thread's -- that is what makes
// per-reply reactions addressable at all.
test("writer.react targets a reply independently of the thread", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("the first reply"));
  const replyHandle = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!.handle;

  writer.react(handle, replyHandle, "🎉", true);

  const thread = readThreads(client.doc).find((t) => t.handle === handle)!;
  expect(thread.reactions, "the thread itself was not reacted to").toHaveLength(0);
  expect(thread.replies[0]!.reactions.map((r) => r.emoji)).toEqual(["🎉"]);
  editor.destroy();
});

test("writer.retractReply flushes, mints, posts, and the reply reads deleted", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);

  let flushed = 0;
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("a reply that will be retracted"));
  const replyHandle = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  flushed = 0;
  posted.length = 0;

  writer.retractReply(handle, replyHandle);

  expect(flushed).toBe(1);
  expect(posted.length).toBe(1);
  assertNoCrossDocCollision(client.doc, editor.doc, "julian");

  // The DEFAULT reading hides it; asking for deleted replies shows it as retracted rather
  // than vanished -- "no data is lost" is the whole covenant.
  expect(readThreads(client.doc).find((t) => t.handle === handle)!.replies).toHaveLength(0);
  const withDeleted = readThreads(client.doc, { showDeleted: true }).find((t) => t.handle === handle)!;
  expect(withDeleted.replies[0]!.deleted).toBe(true);
  editor.destroy();
});

test("writer.editReplyBlocks rewrites a reply in place, through the write door", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);

  let flushed = 0;
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("lets do it"));
  const replyHandle = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  writer.react(handle, replyHandle, "👍", true);
  flushed = 0;
  posted.length = 0;

  writer.editReplyBlocks(handle, replyHandle, blocks("let's do it"));

  expect(flushed, "flush precedes the mint, same as every other verb").toBe(1);
  expect(posted.length, "the edit reached the wire").toBe(1);
  assertNoCrossDocCollision(client.doc, editor.doc, "julian");

  const thread = readThreads(client.doc).find((t) => t.handle === handle)!;
  expect(thread.replies, "an edit must not add a reply").toHaveLength(1);
  expect(thread.replies[0]!.handle, "identity survives").toBe(replyHandle);
  expect(thread.replies[0]!.blocks.map((b) => b.text)).toEqual(["let's do it"]);
  expect(thread.replies[0]!.reactions.map((r) => r.emoji), "reactions survive").toEqual(["👍"]);
  editor.destroy();
});

// THE MENTION ROUND TRIP, end to end through the write door.
//
// ADR 024's boundary rule with the EDIT BOX as the boundary: a mention crosses as a structural
// reference and every durable id is re-minted by the canonical builder.
test("a mention survives an edit round trip as a mention, not as a glyph", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    mentionableSeats: () => ["cc/reviewer"],
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("ping @cc/reviewer about this"));
  const before = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!;
  expect(before.blocks[0]!.objects?.map((o) => o.seat), "fixture: a real mention object went in")
    .toEqual(["cc/reviewer"]);

  // Edit around the mention, leaving its object alone, and send the blocks back directly.
  writer.editReplyBlocks(handle, before.handle, editable(before.blocks).map((block) => ({
    ...block, text: block.text.replace("about this", "about that"),
  })));

  const after = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!;
  expect(after.handle, "same reply").toBe(before.handle);
  expect(after.blocks[0]!.objects?.map((o) => o.seat), "STILL A MENTION, and the same seat")
    .toEqual(["cc/reviewer"]);
  expect(after.blocks[0]!.text, "text contains characters only").toBe("ping  about that");
  expect(after.blocks[0]!.text).not.toContain("@cc/reviewer");

  // And the record's own mention reader -- the one a wake routes on -- still finds the seat.
  expect(mentionedSeats(JSON.parse(client.files().at(-1)!.json))).toContain("cc/reviewer");
  editor.destroy();
});

// G-9: opening a list reply for edit and saving it UNCHANGED must not retype its blocks.
//
// Same seat as the author, deliberately (Client's own `client`, not a second one): a
// CROSS-seat edit that grows a reply past one block mints continuation markers under the
// EDITOR's agent, and `opensNewReply`'s third arm reads those as a NEW reply -- a pre-existing,
// out-of-scope limit pinned by a characterization test in
// packages/marginalia/src/edit-reply.test.ts. A different seat here would fail this test as an
// extra reply, not as a block-kind failure.
test("G-9: opening a list reply for edit and saving unchanged preserves kinds and boundary", () => {
  const client = seedRecord("Zettel is different.");
  const { handle } = client.comment(1, 7, "test", 1000);
  client.replyMarkdown(handle, "- one\n- two", "test", 1001);
  const before = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!;

  // The edit box is seeded with exactly these blocks, and an untouched save sends them back.
  client.editReplyBlocks(handle, before.handle, editable(before.blocks), "test", 1002);

  const after = readThreads(client.doc).find((t) => t.handle === handle)!;
  expect(after.replies, "boundary intact").toHaveLength(1);
  expect(after.replies[0]!.blocks.map((b) => b.kind)).toEqual(["list-item", "list-item"]);
  expect(after.replies[0]!.blocks.map((b) => b.text)).toEqual(["one", "two"]);
});

// A mention ADDED during an edit must mint like any other, and one REMOVED must actually go.
test("an edit can add and remove mentions", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
    mentionableSeats: () => ["cc/reviewer", "cc/second"],
  });

  const handle = writer.comment(1, 7);
  writer.replyBlocks(handle, blocks("no mentions yet"));
  const replyHandle = readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!.handle;

  writer.editReplyBlocks(handle, replyHandle, blocks("now with @cc/second in it"));
  expect(readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!
    .blocks[0]!.objects?.map((o) => o.seat)).toEqual(["cc/second"]);

  writer.editReplyBlocks(handle, replyHandle, blocks("and now without"));
  expect(readThreads(client.doc).find((t) => t.handle === handle)!.replies[0]!
    .blocks[0]!.objects ?? []).toHaveLength(0);
  editor.destroy();
});

test("both new verbs refuse to mint while a composition is open, like every other verb", () => {
  const client = seedRecord("Zettel is different.");
  const editor = mountSeeded(client);
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 1, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  expect(() => writer.react("0.aa", "0.aa", "👍", true)).toThrow(MintRefusedError);
  expect(() => writer.retractReply("0.aa", "0.bb")).toThrow(MintRefusedError);
  editor.destroy();
});

test("Writer.accept and Writer.reject go through the shared builders at the editor doors and post the file", () => {
  // Same assembly as "minting a thread advances the editor's own allocator" above: a file-backed
  // seed, a mounted editor, a `post` spy. The suggestion arrives from a SECOND client (the agent)
  // and is folded into julian's client the way SSE delivery does -- `applyExternal` on a txn file.
  //
  // DEPARTURE FROM THE TASK BRIEF'S LITERAL CODE: the brief builds the peer as
  // `new Client("cc/bot", serialize(client.doc))` -- a base with no txn history, so its Lamport
  // clock starts at 0 and its own first commit lands at seq 1, TYING julian's own seed commit
  // (also seq 1). `compareOrder` (packages/editor-core/src/store.ts) breaks a seq tie by AGENT
  // NAME, and "cc/bot" < "julian", so the peer's splice-inserts replay BEFORE the julian text
  // they anchor onto -- their anchors do not exist yet, and the inserts land in `doc.unplaced`
  // forever (proven with a throwaway repro: `unplaced.size === 1`, the proposal's own `inserts`
  // spans read back as empty `{from:20,to:20,text:""}`). This is exactly the in-order-vs-straggler
  // hazard thread-cache.test.ts's "peer"/"lagging" fixtures already name and avoid: the peer must
  // `integrate` (or be constructed with) julian's own files FIRST, so its clock accounts for the
  // seq julian already spent and its own commit sorts strictly after. `client.files()` at
  // construction time gives the peer that history without a second `integrate` round trip.
  const client = seedRecord("the quick brown fox");
  const emptyBase = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const bot = new Client("cc/bot", emptyBase, client.files());
  const s = bot.suggest(1, 20, "the slow brown pug", "tighter", "suggest/mcp");
  client.integrate([s.file]);
  const editor = mountSeeded(client);
  const posted: { name: string; json: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  writer.accept(s.handle);
  expect(JSON.parse(posted.at(-1)!.json).meta.door).toBe("editor/accept");
  expect(materialize(client.doc).slice(1, 19)).toBe("the slow brown pug");
  expect(readThreads(client.doc).find((t) => t.handle === s.handle)!.proposal!.status).toBe("accepted");

  const bot2 = new Client("cc/bot", emptyBase, client.files());
  const s2 = bot2.suggest(1, 19, "the slow brown cat", undefined, "suggest/mcp");
  client.integrate([s2.file]);
  writer.reject(s2.handle);
  expect(JSON.parse(posted.at(-1)!.json).meta.door).toBe("editor/reject");
  expect(materialize(client.doc).slice(1, 19)).toBe("the slow brown pug");
  expect(readThreads(client.doc).find((t) => t.handle === s2.handle)!.proposal!.status).toBe("rejected");
});
