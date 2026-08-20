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
import { createEditor, walkBlocks, type Editor } from "@zettel/editor";
import { isBodyBlock } from "@zettel/marginalia";
import { readThreads, RulingRefusedError } from "@zettel/marginalia";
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

// The SAME record, additionally carrying a live `kind=question` mark on the question's own
// marker -- what `seedQuestionRecord` above deliberately omits (it exists only to give
// `writer.rule` two real, offsetOf-resolvable `RulingTarget`s; the write-door tests above never
// touch the rendered DOM). The COMPOSED gates below (fix round 1, Finding 3) click a REAL
// `data-z-option-tap` button, which `decorateQuestion` (packages/view-dom/src/render.ts) only
// ever renders once `kind=question` is live -- without this mark the card never renders and
// there is no button to click.
const seedRuledQuestionRecord = (): Client => {
  const client = seedQuestionRecord();
  const qOffset = offsetOf(client.doc, parsePositionId(walkBlocks(client.doc).find((b) => b.text === "Ship now or wait?")!.key))!;
  client.setMarkerMark(qOffset, "kind", "question", "test", 1_785_000_000_000);
  return client;
};

// `onOptionTap` is threaded through, optionally, so the COMPOSED gates below can wire mount's
// own click handler to a REAL `Writer` -- exactly `main.ts`'s own `mountConversation({...,
// onOptionTap: ...})` call, minus everything this file doesn't need (the rail, the pane).
//
// Returns `root` too (unlike the plain `mountSeeded` below): `document.body` is NOT reset
// between tests in this file (jsdom's environment is per FILE, not per test), so every earlier
// test's mounted root is still sitting in `document.body` -- a bare `document.querySelectorAll`
// counts THEIR leftover buttons too. The composed gates below assert exact counts, so they must
// scope every query to the root THIS test mounted, not the whole document.
const mountSeededWithRoot = (
  client: Client,
  onOptionTap?: (
    question: { markerId: PositionId; markerOffset: number },
    option: { markerId: PositionId; markerOffset: number },
    optionText: string,
  ) => void,
): { editor: Editor; root: HTMLElement } => {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
    ...(onOptionTap === undefined ? {} : { onOptionTap }),
  }).mount(root);
  return { editor, root };
};

const mountSeeded = (
  client: Client,
  onOptionTap?: (
    question: { markerId: PositionId; markerOffset: number },
    option: { markerId: PositionId; markerOffset: number },
    optionText: string,
  ) => void,
): Editor => mountSeededWithRoot(client, onOptionTap).editor;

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
    // `writer.rule` mints the summoned thread through `buildComment`, which files it into
    // `d.unplaced` -- no store position at all (spec unplaced-islands §1.2) -- so a scan of
    // `d.store.runs()` alone would see the ruling's own thread-mint as a no-op.
    for (const [, island] of d.unplaced) if (island.id.agent === agent) hi = Math.max(hi, island.id.counter);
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

test("writer.answerOther appends the custom option and chooses it without replacing the asker's choices", () => {
  const client = seedRuledQuestionRecord();
  const { editor, root } = mountSeededWithRoot(client);
  const { question, option } = rulingTargets(client);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (file) => posted.push(file),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  writer.rule(question, option, "asker", "Ship now");
  posted.length = 0;
  const thread = writer.answerOther(question, "asker", "Try later");
  const found = readThreads(client.doc).find((candidate) => candidate.handle === thread)!;
  expect(posted, "one custom answer is one atomic write").toHaveLength(1);
  expect(found.replies).toHaveLength(1);
  expect(found.replies[0]!.blocks[0]!.text).toContain("Try later");
  expect(found.replies[0]!.blocks[0]!.objects?.[0]?.seat).toBe("asker");
  const blocks = walkBlocks(client.doc);
  expect(blocks.filter((block) => ["Ship now", "Wait", "Try later"].includes(block.text)).map((block) => block.text))
    .toEqual(["Ship now", "Wait", "Try later"]);
  const custom = blocks.find((block) => block.text === "Try later")!;
  const customId = parsePositionId(custom.key);
  expect(attributesAt(client.doc, offsetOf(client.doc, question.markerId)!)["status"]).toBe("decided");
  expect(attributesAt(client.doc, offsetOf(client.doc, option.markerId)!)["chosen"]).toBeUndefined();
  expect(attributesAt(client.doc, offsetOf(client.doc, customId)!)["chosen"]).toBe(true);
  expect(root.querySelector('[data-z-option="true"]:last-child')?.textContent).toContain("Try later");
  expect(root.querySelectorAll('[data-z-chosen="true"]')).toHaveLength(1);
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

// ---- fix round 1, Finding 2: the dead-option refusal must reach the reader -----------------
//
// `buildQuestionRuling` throws `RulingRefusedError` (not a bare `Error`) for exactly this case
// -- a target that names a block the record no longer has. `writer.rule` does nothing special
// with it (no try/catch in writes.ts): it propagates untouched through `Client.rule`, and this
// pins that it keeps its type and its message intact all the way to the write door's own
// caller, which is what lets `main.ts`'s `onOptionTap` catch it BY TYPE (same discipline as
// `MintRefusedError`) rather than rethrowing an unrecognized `Error`.
test("writer.rule refuses with RulingRefusedError, not a bare Error, when the option was deleted", () => {
  const client = seedQuestionRecord();
  const editor = mountSeeded(client);
  const { question, option } = rulingTargets(client);

  client.deleteRange(option.markerOffset, 1, "test", 1_785_000_100_000);

  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  let caught: unknown;
  try { writer.rule(question, option, "cc/asker", "Ship now"); } catch (err) { caught = err; }
  expect(caught).toBeInstanceOf(RulingRefusedError);
  expect((caught as Error).message).toMatch(/removed|never seen/);
  editor.destroy();
});

// ---- fix round 1, Finding 3: the composed gate ---------------------------------------------
//
// Neither this file's own write-door tests (above, no click) nor
// packages/view-dom/src/question-tap.test.ts (a click with no writer) exercise the seam
// between them: `mount.setDoc` (the boundary's `render()`) re-enters `loop.runExclusive` while
// the tap's own frame -- still inside `handleOptionTap`, called from `onClick`'s
// `loop.runExclusive` -- still holds `committing`, so the re-render is QUEUED and actually runs
// AFTER `handleOptionTap` (and therefore `writer.rule`) returns. This wires mount's REAL click
// handler to a REAL `Writer`, exactly the shape `main.ts`'s own `mountConversation({...,
// onOptionTap: (q, o, t) => writer.rule(...)})` call produces, and clicks a REAL button.
const composedHarness = (client: Client): { editor: Editor; root: HTMLElement; writer: import("./writes.ts").Writer; posted: { name: string }[] } => {
  const posted: { name: string }[] = [];
  // `writer` is assigned AFTER `mountSeededWithRoot` returns the editor it closes over -- same
  // construction order `main.ts` uses (`mountConversation` builds `editor` first; `writer` is
  // built afterward, and `onOptionTap`'s closure reads the `writer` MODULE VARIABLE at click
  // time, never a value captured before it existed).
  let writer!: import("./writes.ts").Writer;
  const { editor, root } = mountSeededWithRoot(client, (question, option, optionText) => {
    writer.rule(question, option, question.markerId.agent, optionText);
  });
  writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });
  return { editor, root, writer, posted };
};

const clickFirstOptionTap = (root: HTMLElement): void => {
  const btn = root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')[0]!;
  btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
};

test("COMPOSED: a real click, through a real writer, mutates the record and decorates the card", () => {
  const client = seedRuledQuestionRecord();
  const { editor, root, posted } = composedHarness(client);

  const questionEl = root.querySelector<HTMLElement>("[data-z-question]");
  expect(questionEl, "fixture: the card rendered at all").not.toBeNull();
  expect(questionEl!.getAttribute("data-z-question"), "fixture: starts open").toBe("open");
  const tapButtons = root.querySelectorAll('[data-z-option-tap="true"]');
  expect(tapButtons.length, "fixture: two options, two tap buttons").toBe(2);

  // A real caret, inside the question's own live text, before the click.
  const li = root.querySelector("li")!;
  const range = document.createRange();
  range.setStart(li.firstChild!, 0);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  // CLEARED before the click, same reasoning as the refusal tests below: jsdom never simulates
  // a `<button>` stealing focus on click, so a live Selection left untouched here would pass
  // the caret assertion below whether or not anything actively restored it (measured: for the
  // SUCCESSFUL path specifically, `MountHandle.setDoc`'s own `restoreCaretIfDisturbed` can mask
  // this even further, independently of `handleOptionTap`'s own `writeSelection` call -- so
  // clearing first is what makes this a claim about "the selection ends up live and inside the
  // host after a real ruling", not an accident of what jsdom leaves alone).
  sel.removeAllRanges();

  clickFirstOptionTap(root);

  expect(posted.length, "one tap posts exactly one transaction").toBe(1);
  const decided = root.querySelector<HTMLElement>("[data-z-question]")!;
  expect(decided.getAttribute("data-z-question")).toBe("decided");
  expect(decided.querySelector("[data-z-question-ruled]"), "the ruled span must be present").not.toBeNull();
  expect(readThreads(client.doc)).toHaveLength(1);

  // THE SELECTION IS RESTORED INSIDE THE HOST -- actively, by `handleOptionTap`'s own
  // `writeSelection(before)`, not left dangling outside the DOM `setDoc`'s reconcile just
  // rebuilt (cleared above so this is a claim about active restoration, not an accident of
  // whatever jsdom happened to leave alone).
  const live = window.getSelection()!;
  expect(live.rangeCount, "the selection must have been actively restored, not left empty").toBeGreaterThan(0);
  expect(live.anchorNode, "the caret must still resolve to a live node").not.toBeNull();
  expect(root.contains(live.anchorNode), "the caret must be inside the host").toBe(true);
  expect(editor.doc === client.doc || materialize(editor.doc) === materialize(client.doc),
    "the editor's own doc must reflect the ruling (the queued re-render must have run)").toBe(true);

  editor.destroy();
});

// THE DEAD-OPTION PATH, composed. Mirrors main.ts's exact catch shape (both refusal types
// handled, neither rethrown) so this proves the SAME thing production wiring proves: no
// exception escapes the click, and the caret restore mount.ts's `handleOptionTap` runs AFTER
// the host callback returns still happens even when the write refused.
test("COMPOSED: a tap on a deleted option does not throw, and the caret is restored", () => {
  const client = seedRuledQuestionRecord();

  let refusalMessage: string | undefined;
  let writer!: import("./writes.ts").Writer;
  // MOUNT FIRST, while BOTH options are still live -- decorateQuestion only ever builds a tap
  // button for a LIVE option (it skips `offsetOf === null`... but a TOMBSTONE still resolves a
  // collapse point, not null, so a delete AFTER this render leaves the button in the DOM,
  // stale, exactly the real race this refusal exists for: a peer's delete lands between this
  // reader's render and their click, and `mount`'s own OffsetMap (built at THIS render) still
  // names the now-dead option.
  const { editor, root } = mountSeededWithRoot(client, (q, o, t) => {
    try {
      writer.rule(q, o, q.markerId.agent, t);
    } catch (err) {
      if (err instanceof RulingRefusedError) { refusalMessage = err.message; return; }
      throw err;
    }
  });
  writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const li = root.querySelectorAll("li")[0]!; // the QUESTION's own <li> -- still live
  const range = document.createRange();
  range.setStart(li.firstChild!, 0);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  expect(root.querySelectorAll('[data-z-option-tap="true"]').length, "fixture: two live options rendered before the delete").toBe(2);

  // DELETE DIRECTLY ON THE CLIENT, bypassing `writer`/`editor` entirely -- exactly how a PEER's
  // delete would reach `client.doc` (via `Client.integrate`) without this session's own mount
  // ever reconciling in response until its next paint. The DOM is now stale: the first tap
  // button still names an option `client.doc` no longer has.
  const { option } = rulingTargets(client);
  client.deleteRange(option.markerOffset, 1, "test", 1_785_000_100_000);
  expect(root.querySelectorAll('[data-z-option-tap="true"]').length, "the STALE DOM still shows both buttons").toBe(2);

  // CLEAR THE SELECTION before the click -- jsdom, unlike a real browser, never simulates a
  // `<button>` stealing focus off the contenteditable host on click, so leaving the Selection
  // untouched here would make the caret assertion below pass VACUOUSLY (nothing in this
  // environment would ever disturb it either way). Clearing it is what makes "the caret is
  // restored" a claim this test can actually falsify: a cleared Selection does not
  // spontaneously repopulate itself, so a live anchorNode afterward can only be
  // `handleOptionTap`'s own `writeSelection(before)` having put one there.
  sel.removeAllRanges();
  expect(sel.rangeCount, "fixture: the selection is genuinely empty going into the click").toBe(0);

  expect(() => clickFirstOptionTap(root)).not.toThrow();
  expect(refusalMessage, "the refusal must reach the callback with a real message").toMatch(/removed|never seen/);

  // Nothing was minted: no thread, no chosen mark, no status change.
  expect(readThreads(client.doc)).toHaveLength(0);

  // THE CARET IS RESTORED -- `handleOptionTap`'s `writeSelection(before)` runs unconditionally
  // after the host callback returns; before fix round 1's Finding 2, the predecessor bare
  // `Error` escaped the callback, mount.ts never reached that line, and the caret was stranded
  // wherever the click left it (here: cleared, and never put back).
  const live = window.getSelection()!;
  expect(live.rangeCount, "the selection must have been actively restored, not left empty").toBeGreaterThan(0);
  expect(live.anchorNode, "the caret must resolve to a live node").not.toBeNull();
  expect(root.contains(live.anchorNode), "the caret must be inside the host").toBe(true);

  editor.destroy();
});

// FIX ROUND 1's AMENDMENT: "its gate must assert the caret survives" -- the stranded caret was
// the user-visible half of the ORIGINAL `MintRefusedError` finding, and a gate that only checks
// a notice appeared leaves the part a reader actually feels untested. Mirrors the dead-option
// test above, but for the OTHER refusal type: the editor genuinely not mounted/ready.
test("COMPOSED: a tap while the editor is not ready refuses via MintRefusedError, and the caret is restored", () => {
  const client = seedRuledQuestionRecord();

  let sawMintRefused = false;
  let writer!: import("./writes.ts").Writer;
  const { editor, root } = mountSeededWithRoot(client, (q, o, t) => {
    try {
      writer.rule(q, o, q.markerId.agent, t);
    } catch (err) {
      if (err instanceof MintRefusedError) { sawMintRefused = true; return; }
      throw err;
    }
  });
  writer = createWriter({
    editorReady: () => false, // THE editor-not-mounted refusal, same shape ensureFlushed throws
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  const li = root.querySelectorAll("li")[0]!;
  const range = document.createRange();
  range.setStart(li.firstChild!, 0);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  // CLEARED before the click -- see the dead-option test above's own comment for why: jsdom
  // never disturbs the Selection on a button click the way a real browser can, so leaving it
  // untouched would make "the caret is restored" pass whether or not `writeSelection` runs.
  sel.removeAllRanges();
  expect(sel.rangeCount, "fixture: the selection is genuinely empty going into the click").toBe(0);

  expect(() => clickFirstOptionTap(root)).not.toThrow();
  expect(sawMintRefused, "the refusal must reach the callback").toBe(true);
  expect(readThreads(client.doc)).toHaveLength(0);

  // THE CARET SURVIVES THIS REFUSAL TOO -- not just the dead-option one. Before fix round 1's
  // Finding 2, ANY refusal `main.ts`'s catch could not recognize by type escaped
  // `handleOptionTap` before its own `writeSelection(before)` ran.
  expect(window.getSelection()!.rangeCount, "the selection must have been actively restored, not left empty").toBeGreaterThan(0);
  const live = window.getSelection()!;
  expect(live.anchorNode, "the caret must still resolve to a live node").not.toBeNull();
  expect(root.contains(live.anchorNode), "the caret must be inside the host").toBe(true);

  editor.destroy();
});
