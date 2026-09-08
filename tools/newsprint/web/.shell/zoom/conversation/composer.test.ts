// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { Editor } from "@zettel/editor";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildRecordThread } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountComposer } from "./composer.ts";

registerCommentIsland();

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
  composer.setThread(thread, seeded().current, () => undefined);
  expect(host.hidden).toBe(false);
});

test("Enter sends: dispatchRoot is called, the field clears, onSent fires", () => {
  const { composer, thread, dispatch, onSent } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "a real reply";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
  expect(onSent).toHaveBeenCalledTimes(1);
});

test("Shift+Enter does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "still drafting";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(dispatch).not.toHaveBeenCalled();
  expect(input.value).toBe("still drafting");
});

test("an empty or whitespace-only draft does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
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
  composer.setThread(thread, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "typing when a peer's reply lands";
  input.setSelectionRange(6, 6); // mid-word, where a reader's caret actually sits
  composer.setThread(thread, seeded().current, () => undefined); // same handle, simulated repaint
  expect(input.value).toBe("typing when a peer's reply lands");
  expect(input.selectionStart).toBe(6);
});

test("switching threads saves the outgoing draft and restores the incoming one, caret at the end", () => {
  const { composer, thread: threadA } = setup();
  const { thread: threadB } = seeded(500);
  composer.setThread(threadA, seeded().current, () => undefined);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "draft for A";
  composer.setThread(threadB, seeded().current, () => undefined);
  expect(input.value).toBe("");
  composer.setThread(threadA, seeded().current, () => undefined);
  expect(input.value).toBe("draft for A");
  expect(input.selectionStart).toBe("draft for A".length);
});

test("Escape blurs the field, does not clear the draft, and marks the event handled", () => {
  const { composer, thread } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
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
  composer.setThread(thread, seeded().current, () => undefined); // no mention: label hidden
  const owed = host.querySelector<HTMLElement>(".zoom-composer-owed")!;
  expect(owed.hidden).toBe(true);
  const input = host.querySelector<HTMLTextAreaElement>(".zoom-composer-input")!;
  input.value = "typing something long";
  composer.setThread(thread, seeded().current, () => undefined); // still no mention, non-empty draft
  expect(owed.hidden).toBe(true);
});

test("destroy empties the host and stops listening", () => {
  const { composer, thread } = setup();
  composer.setThread(thread, seeded().current, () => undefined);
  composer.destroy();
  expect(host.children).toHaveLength(0);
});
