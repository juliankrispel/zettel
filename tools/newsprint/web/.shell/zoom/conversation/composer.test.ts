// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { Editor } from "@zettel/editor";
import { apply, createAllocator, doc, marker, pid, serialize, text } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { buildRecordThread, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountComposer, type ComposerTarget } from "./composer.ts";

registerCommentIsland();

/**
 * The Level 2 target: this thread, answering nobody in particular. `setThread` takes a target
 * rather than a handle since Level 3 (board 22W-0), because a branch reply answers a NAMED turn --
 * `at()` is the shape every test written before that level still means.
 */
const at = (thread: string): ComposerTarget => ({ thread, replyTo: null, answering: null });

// THE COUNTER IS A PARAMETER BECAUSE THIS FUNCTION IS DETERMINISTIC. `buildRecordThread` mints
// its handle from the allocator, so two `seeded()` calls with the same counter produce the SAME
// thread handle (`1.anVsaWFu`, measured) -- and the draft-switch test below would then never
// switch threads at all, passing while measuring nothing. A distinct counter is the whole
// mechanism that makes thread B a different thread.
const seeded = (counter = 1) => {
  const seat = createAllocator("julian", counter);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, seat.agent, seat);
  current = apply(current, opened.txn);
  return { alloc: seat, thread: opened.handle, current };
};

const fakeEditor = (getDoc: () => ReturnType<typeof seeded>["current"], dispatch: (ops: unknown) => void) =>
  ({ get doc() { return getDoc(); }, agent: "julian", dispatchRoot: dispatch }) as unknown as Editor;

let host: HTMLElement;
afterEach(() => { host?.remove(); });

const setup = () => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  let doc = current;
  const dispatch = vi.fn((_ops: unknown) => { /* the fake editor never applies; each test asserts the call */ });
  const onRefusal = vi.fn();
  const onSent = vi.fn();
  const composer = mountComposer({
    host, editor: () => fakeEditor(() => doc, dispatch), alloc, self: "julian", onRefusal, onSent,
  });
  return { composer, thread, dispatch, onRefusal, onSent, getDoc: () => doc, setDoc: (d: typeof doc) => { doc = d; } };
};

test("hidden with no thread, shown once one is set", () => {
  const { composer, thread } = setup();
  expect(host.hidden).toBe(true);
  composer.setThread(at(thread), seeded().current, () => undefined);
  expect(host.hidden).toBe(false);
});

test("Enter sends: dispatchRoot is called, the field clears, onSent fires", () => {
  const { composer, thread, dispatch, onSent } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "a real reply";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
  expect(onSent).toHaveBeenCalledTimes(1);
});

test("Shift+Enter does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "still drafting";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(dispatch).not.toHaveBeenCalled();
  expect(input.value).toBe("still drafting");
});

test("an empty or whitespace-only draft does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "   ";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).not.toHaveBeenCalled();
});

// THE CORE DRAFT-SAFETY GATE. A repaint calling setThread with the SAME handle (a peer's commit,
// not a navigation) must not touch what the reader is mid-typing.
//
// THE CARET IS THE ASSERTION THAT BITES, and the value is the one that does not. Dropping the
// `nextHandle !== handle` guard saves the live value into `drafts` and immediately restores it,
// so `input.value` round-trips unchanged and a value-only assertion passes over the broken code.
// What the guard actually protects is the CARET: the restore path calls `setSelectionRange` to
// the end, which on every peer commit would jump the cursor out from under a mid-sentence
// keystroke. Measured 2026-09-08 -- the value-only form of this test stayed green under exactly
// that mutation.
test("a same-thread setThread call (a peer's commit) does not clobber an in-progress draft", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "typing when a peer's reply lands";
  input.setSelectionRange(6, 6); // mid-word, where a reader's caret actually sits
  composer.setThread(at(thread), seeded().current, () => undefined); // same handle, simulated repaint
  expect(input.value).toBe("typing when a peer's reply lands");
  expect(input.selectionStart).toBe(6);
});

test("switching threads saves the outgoing draft and restores the incoming one, caret at the end", () => {
  const { composer, thread: threadA } = setup();
  const { thread: threadB } = seeded(500);
  composer.setThread(at(threadA), seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "draft for A";
  composer.setThread(at(threadB), seeded().current, () => undefined);
  expect(input.value).toBe("");
  composer.setThread(at(threadA), seeded().current, () => undefined);
  expect(input.value).toBe("draft for A");
  expect(input.selectionStart).toBe("draft for A".length);
});

test("Escape blurs the field, does not clear the draft, and marks the event handled", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "an unsent draft";
  input.focus();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  input.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).not.toBe(input);
  expect(input.value).toBe("an unsent draft");
});

test("the owed label is invisible with no draft in the field, and vice versa -- draft presence never drives it", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined); // no mention: label hidden
  const owed = host.querySelector<HTMLElement>(".zoom-composer-owed")!;
  expect(owed.hidden).toBe(true);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "typing something long";
  composer.setThread(at(thread), seeded().current, () => undefined); // still no mention, non-empty draft
  expect(owed.hidden).toBe(true);
});

test("destroy empties the host and stops listening", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.destroy();
  expect(host.children).toHaveLength(0);
});

// ---- Level 3: the composer names who it answers, and answers them (board 22W-0) ----

/**
 * A thread with a REAL reply in it, so `replyTo` can name a boundary the record actually holds.
 * `buildReplyRich` refuses whole-write on a `replyTo` that names no reply in the thread, and that
 * refusal is what makes the negative test below decisive -- so the positive one has to be built on
 * a handle that genuinely exists rather than a plausible-looking string.
 */
const withReply = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "prose")));
  const client = new Client("julian", base);
  const thread = client.comment(1, 6, "julian", 1_785_000_000_000).handle;
  client.replyMarkdown(thread, "the turn being answered", "test", 1_785_000_000_001);
  const turn = readThreads(client.doc)
    .find((t) => t.handle === thread)!.replies
    .find((r) => r.text.includes("the turn being answered"))!.handle;
  host = document.body.appendChild(document.createElement("div"));
  const dispatch = vi.fn((_ops: unknown) => { /* the fake editor never applies */ });
  const onRefusal = vi.fn();
  const composer = mountComposer({
    host,
    editor: () => ({ get doc() { return client.doc; }, agent: "julian", dispatchRoot: dispatch }) as unknown as Editor,
    // A FRESH ALLOCATOR AT A HIGH COUNTER, not the client's own: the composer mints ids for its
    // reply through whatever it is handed, and re-using a counter the record has already claimed
    // would fail for a reason that has nothing to do with the branch being tested.
    alloc: createAllocator("julian", 9000), self: "julian", onRefusal,
  });
  return { composer, client, thread, turn, dispatch, onRefusal };
};

test("the field names who you are answering at Level 3, and says plain 'Reply…' at Level 2", () => {
  const { composer, client, thread, turn } = withReply();
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;

  composer.setThread({ thread, replyTo: null, answering: null }, client.doc, () => undefined);
  expect(input.placeholder).toBe("Reply…");
  expect(input.getAttribute("aria-label")).toBe("Reply to this conversation");

  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  expect(input.placeholder).toBe("Reply to archivist…");
  // A `title` on a field gives a screen reader nothing here either -- the aria-label is the name.
  expect(input.getAttribute("aria-label")).toBe("Reply to archivist");
});

// THE WRITE ITSELF. A composer that quietly dropped `replyTo` would send a top-level reply that is
// indistinguishable on screen from a branch one until the page is reloaded -- so this is asserted
// through `buildReplyRich`'s own whole-write refusal, which fires ONLY if the handle reaches it.
test("a Level 3 send carries the reply-to through to buildReplyRich", () => {
  const { composer, client, thread, turn, dispatch, onRefusal } = withReply();
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;

  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  input.value = "answering that turn";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch, "a valid reply-to must send").toHaveBeenCalledTimes(1);
  expect(onRefusal).toHaveBeenLastCalledWith();

  // And a target naming no reply in this thread is REFUSED rather than minted as a dangling
  // reference. This is the half that cannot pass with `replyTo` dropped: without it the send would
  // simply succeed.
  composer.setThread({ thread, replyTo: thread, answering: "nobody" }, client.doc, () => undefined);
  input.value = "answering a turn that is not one";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch, "the refused send must mint nothing").toHaveBeenCalledTimes(1);
  expect(onRefusal).toHaveBeenLastCalledWith(expect.stringContaining("names no reply in this thread"));
});

// A DRAFT BELONGS TO WHAT IT ANSWERS, not to the thread it happens to live in. Keying drafts on the
// thread alone would carry a half-typed branch reply up to Level 2 and send it to everybody.
test("a draft written at Level 3 does not follow the reader up to Level 2", () => {
  const { composer, client, thread, turn } = withReply();
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;

  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  input.value = "half a branch reply";
  composer.setThread({ thread, replyTo: null, answering: null }, client.doc, () => undefined);
  expect(input.value, "the thread's own field is empty").toBe("");
  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  expect(input.value, "and the branch draft is still where it was left").toBe("half a branch reply");
});
