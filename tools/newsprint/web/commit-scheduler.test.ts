// @vitest-environment jsdom
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { doc, marker, pid, text, materialize, serialize, spliceAt, tx, positionCount, type Doc } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { nextCounterFor } from "@zettel/collaboration";
import { writeTxn } from "../../zettel-cli/src/doc-io.ts";
import { createCommitScheduler, isBlockBoundary } from "./commit-scheduler.ts";

// M1 acceptance amendment ("coalesce commits in the newsprint surface") -- gate coverage.
// Reuses mount.undo.test.ts's real-dispatched-beforeinput convention (jsdom's InputEvent
// never populates getTargetRanges, so every dispatch here goes through the valve's
// getSelection fallback -- expected, not a gap). Each `typeChar` call is its OWN
// `dispatchEvent`, exactly one beforeinput per keystroke -- proven against a real browser
// (Playwright, manual diagnosis session) to be the thing that actually distinguishes "typed
// one keystroke at a time" from a single batched multi-char insert: Playwright's own `type()`
// action fires ONE native text-insertion event for a whole string, which would trivially
// "pass" gate 1 without ever exercising the scheduler.

let root: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  root.remove();
});

const fireBeforeInput = (charOffset: number, inputType: string, data: string | null = null): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  const range = document.createRange();
  range.setStart(textNode, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true }));
};

const typeChar = (offset: number, ch: string): void => fireBeforeInput(offset, "insertText", ch);

const fireCmdZ = (): void => {
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, cancelable: true, bubbles: true }));
};

// A deterministic, manually-advanced timer harness -- no real setTimeout waits, so gate 4
// ("the flush timer does NOT fire [a post]" during composition) can be pinned by literally
// firing the timer mid-composition and asserting no POST happened, rather than racing a real
// 500ms clock.
const fakeClock = () => {
  let nextId = 1;
  const timers = new Map<number, () => void>();
  return {
    setTimer: (fn: () => void, _ms: number): number => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimer: (id: unknown): void => {
      timers.delete(id as number);
    },
    // Fires every currently-scheduled timer once, in registration order (mirrors a single
    // real setTimeout tick elapsing) -- callbacks that reschedule land in a FRESH batch,
    // not re-fired within this same advance().
    advance: (): void => {
      const due = [...timers.entries()];
      for (const [id] of due) timers.delete(id);
      for (const [, fn] of due) fn();
    },
    scheduledCount: (): number => timers.size,
  };
};

// Wires a real @zettel/editor mount to a real collab-proto Client the same way
// tools/newsprint/web/main.ts's load() does: the Client's OWN doc seeds the editor, and every
// local commit folds into the Client's wire ledger via commitLocal -- here routed through the
// commit-scheduler under test instead of main.ts's unbatched call.
const wireSurface = (agent: string, clock = fakeClock()) => {
  const emptyBase = serialize(doc());
  const client = new Client(agent, emptyBase);
  // Birth marker, same shape zettel-cli's init.ts writes.
  client.edit((d, alloc) => tx({ origin: "init", agent }, spliceAt(d, 0, 0, [marker(alloc.alloc(1)[0]!, "paragraph")])), "test");

  let nextCounter = nextCounterFor(client.files().map((f) => f.name), agent);
  const alloc = {
    agent,
    alloc: (n: number) => Array.from({ length: n }, () => ({ agent, counter: nextCounter++ })),
    observe: (id: { agent: string; counter: number }) => {
      if (id.agent === agent && id.counter >= nextCounter) nextCounter = id.counter + 1;
    },
  };

  editor = createEditor({ agent, doc: client.doc, alloc }).mount(root);
  const posted: { name: string; json: string }[] = [];
  const scheduler = createCommitScheduler({
    commitLocal: (t, door) => client.commitLocal(t, door),
    post: (f) => posted.push(f),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  editor.onCommit((t, meta) => scheduler.onCommit(t, meta));
  return { client, scheduler, posted, clock, editorRef: () => editor! };
};

test("continuous typing reaches peers every 100ms without waiting for the writer to pause", () => {
  vi.useFakeTimers();
  try {
    const clock = { setTimer: (f: () => void, ms: number) => window.setTimeout(f, ms), clearTimer: (h: unknown) => window.clearTimeout(h as number), advance: () => {}, scheduledCount: () => vi.getTimerCount() };
    const { client, posted, scheduler } = wireSurface("julian", clock);
    for (let i = 0; i < 30; i++) {
      typeChar(i, "x");
      vi.advanceTimersByTime(40); // No idle gap, for 1.2 seconds.
      if (i >= 2) expect(posted.length).toBeGreaterThan(0);
    }
    expect(posted.length).toBeGreaterThanOrEqual(10);
    expect(posted.length).toBeLessThan(30);
    scheduler.flush();
    expect(materialize(client.doc)).toBe(` ${"x".repeat(30)}`);
    editor!.undo();
    expect(materialize(client.doc)).toBe(" "); // wire cadence never splits local undo history
  } finally {
    vi.useRealTimers();
  }
});

// ---------------------------------------------------------------------------
// Gate 1: a typed sentence lands as a handful of txns, not one per character.
// ---------------------------------------------------------------------------

test("Gate 1: typing 10 characters produces <= 2 txn files in the record dir", () => {
  const { client, scheduler, clock } = wireSurface("julian");
  const word = "helloworld";
  for (let i = 0; i < word.length; i++) typeChar(i, word[i]!);
  // Nothing hits the wire until the idle timer (or another flush trigger) fires -- the whole
  // point of the amendment.
  expect(client.files().length).toBe(1); // just the birth marker so far
  clock.advance(); // the 500ms-idle timer fires once, after the last keystroke
  scheduler.flush(); // idempotent no-op if advance() already drained it; belt-and-suspenders

  const tmp = mkdtempSync(join(tmpdir(), "coalesce-gate1-"));
  try {
    writeFileSync(join(tmp, "base.json"), serialize(doc()));
    for (const f of client.files()) writeTxn(tmp, f);
    const count = readdirSync(join(tmp, "txns")).length;
    // 1 birth marker + <=2 burst-flush files (the "burst-boundary heuristic tolerance" the
    // task explicitly allows for) -- nowhere near "one file per keystroke" (which would be 11).
    expect(count).toBeLessThanOrEqual(3);
    expect(materialize(client.doc)).toBe(" helloworld");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Gate 2: Cmd+Z after a typing run removes the run, not one letter.
// ---------------------------------------------------------------------------

test("Gate 2: Cmd+Z after a typing run removes the whole run, not one letter", () => {
  const { editorRef } = wireSurface("julian");
  for (let i = 0; i < 5; i++) typeChar(i, "hello"[i]!);
  expect(root.querySelector("p")!.textContent).toBe("hello");

  fireCmdZ();

  // The whole burst is ONE undo unit at the mount level (unaffected by whether the network
  // side has flushed yet) -- one Cmd+Z must restore the pre-run text, not peel one letter.
  expect(root.querySelector("p")!.textContent).toBe("");
  expect(materialize(editorRef().doc)).toBe(" ");
});

// ---------------------------------------------------------------------------
// Gate 3: an external txn arriving mid-burst still converges.
// ---------------------------------------------------------------------------

test("Gate 3: an external agent's txn applied mid-burst converges, ids never collide", () => {
  const { client, scheduler, clock, editorRef } = wireSurface("julian");

  // Half a burst, still unflushed (buffered in the scheduler).
  typeChar(0, "h");
  typeChar(1, "i");
  expect(scheduler.pendingCount()).toBe(2);

  // A second agent's independently-authored txn arrives (e.g. via SSE -> applyExternal in
  // the real surface) BEFORE this burst flushes -- appends a whole new paragraph at doc END
  // so it never disturbs the local caret's own block/offsets (isolates "does convergence
  // hold" from "does the local DOM caret survive a foreign edit", a separate, already-covered
  // concern -- see mount.applyExternal.test.ts).
  const preDoc = editorRef().doc;
  const external = tx(
    { origin: "user", agent: "advisor" },
    spliceAt(preDoc, positionCount(preDoc), 0, [marker(pid("advisor", 0), "paragraph"), text(pid("advisor", 1), "ext")]),
  );
  expect(() => editorRef().applyExternal(external)).not.toThrow();

  // The burst continues and then flushes.
  typeChar(2, "!");
  clock.advance();

  // No id collision: exactly the birth marker (counter 0) + one flushed batch covering the
  // local burst's own 3 counters (1-3, "h"/"i"/"!") land in the LOCAL agent's own wire ledger
  // -- the foreign agent's ids never appear there and never perturbed the local allocator's
  // sequence (ids are agent-scoped -- @zettel/model's PositionId is always (agent, counter),
  // so two agents can never mint the same id; asserted concretely here per the task's "the
  // allocator already guarantees it, assert it anyway", not just argued from the type).
  expect(client.files().map((f) => f.name)).toEqual(["julian.0.json", "julian.1-3.json"]);

  // Convergence: the local doc carries BOTH the just-typed "hi!" burst AND the foreign
  // agent's appended "ext" paragraph -- nothing was lost, duplicated, or corrupted by the
  // interruption landing mid-burst.
  const materialized = materialize(editorRef().doc);
  expect(materialized).toContain("hi!");
  expect(materialized).toContain("ext");
});

// ---------------------------------------------------------------------------
// Gate 4: a flush races composition correctly -- never flush mid-composition.
// ---------------------------------------------------------------------------

test("Gate 4: the idle timer firing mid-composition does not POST; compositionend drains it", () => {
  const { scheduler, clock, posted } = wireSurface("julian");
  typeChar(0, "a"); // schedules the idle timer
  expect(clock.scheduledCount()).toBe(1);

  scheduler.setComposing(true); // compositionstart
  clock.advance(); // the idle timer fires WHILE composing
  expect(posted.length).toBe(0); // gate 4: no POST went out

  scheduler.setComposing(false); // compositionend -- the guaranteed drain point
  expect(posted.length).toBe(1);
});

// ---------------------------------------------------------------------------
// isBlockBoundary heuristic (Enter flush trigger)
// ---------------------------------------------------------------------------

test("isBlockBoundary: true for a splice that inserts a marker run, false for a plain char insert", () => {
  const seed: Doc = doc(marker(pid("julian", 0), "paragraph"));
  const splitTxn = tx(
    { origin: "user", agent: "julian" },
    spliceAt(seed, 0, 0, [marker(pid("julian", 1), "paragraph")]),
  );
  const charTxn = tx({ origin: "user", agent: "julian" }, spliceAt(seed, 0, 0, [text(pid("julian", 1), "a")]));
  expect(isBlockBoundary(splitTxn)).toBe(true);
  expect(isBlockBoundary(charTxn)).toBe(false);
});

// ---------------------------------------------------------------------------
// Gate 5: a non-"edit" commit flushes the burst before it, so the wire sees the
// same order the document did.
//
// The scheduler has always done this -- `onCommit`'s non-"edit" branch flushes
// first and says why in a comment -- but nothing gated it, which was found while
// wiring M2.5's input rules: the plan for that task had the SURFACE call
// `scheduler.flush()` before dispatching, on the belief that the batching would
// otherwise blur the conversion. The surface does not need to, and now cannot
// quietly start needing to: a structural `dispatch` (an input-rule conversion, a
// table op) landing on the wire BEFORE the keystrokes that preceded it would hand
// a peer a list conversion for text it has not been told about yet.
// ---------------------------------------------------------------------------

test("Gate 5: a dispatch-origin commit posts AFTER the typing burst it followed", () => {
  const { scheduler, posted, editorRef } = wireSurface("julian");

  // Three keystrokes buffer; nothing has reached the wire yet.
  for (let i = 0; i < 3; i++) typeChar(i, "abc"[i]!);
  expect(posted.length).toBe(0);
  expect(scheduler.pendingCount()).toBe(3);

  // A real structural dispatch — the shape an M2.5 input-rule conversion takes —
  // arrives while that burst is still buffered. Ids well clear of the burst's own.
  const e = editorRef();
  e.dispatch(spliceAt(e.doc, positionCount(e.doc), 0, [text(pid("julian", 9000), "Z")]));

  // Two posts, in document order: the burst drained first, then the discrete action.
  expect(posted.length).toBe(2);
  expect(scheduler.pendingCount()).toBe(0);
  expect(materialize(e.doc)).toBe(" abcZ");
});

test("stopping a scheduler drops the pending burst and refuses every later commit or flush", () => {
  const clock = fakeClock();
  const posted: unknown[] = [];
  const scheduler = createCommitScheduler({
    commitLocal: () => { throw new Error("stopped scheduler minted a file"); },
    post: (file) => posted.push(file),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const txn = tx({ agent: "julian", origin: "edit" });
  scheduler.onCommit(txn, { origin: "edit" });
  expect(scheduler.pendingCount()).toBe(1);
  scheduler.stop();
  scheduler.onCommit(txn, { origin: "dispatch" });
  scheduler.onCommit(txn, { origin: "edit" });
  scheduler.setComposing(false);
  scheduler.flush();
  expect(scheduler.pendingCount()).toBe(0);
  expect(posted).toEqual([]);
});
