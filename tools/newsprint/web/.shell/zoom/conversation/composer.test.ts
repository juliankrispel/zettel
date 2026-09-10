// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { Editor } from "@zettel/editor";
import { apply, createAllocator, doc, marker, pid, serialize, text, tx, type Op } from "@zettel/model";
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

/** The editable field, which is a MOUNTED EDITOR since board 2B8-0, not a textarea. */
const fieldIn = (): HTMLElement => host.querySelector<HTMLElement>(".zoom-composer-input")!;
/** What the field is showing, with the editor's own block structure flattened away. */
const shownText = (): string => fieldIn().textContent ?? "";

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

test("the field is a mounted editor, not a textarea", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  expect(host.querySelector("textarea"), "a textarea cannot hold a mark").toBeNull();
  expect(fieldIn().getAttribute("contenteditable")).toBe("true");
});

test("hidden with no thread, shown once one is set", () => {
  const { composer, thread } = setup();
  expect(host.hidden).toBe(true);
  composer.setThread(at(thread), seeded().current, () => undefined);
  expect(host.hidden).toBe(false);
});

test("Enter sends: dispatchRoot is called, the field clears, onSent fires", () => {
  const { composer, thread, dispatch, onSent } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.insertText("a real reply");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(shownText()).toBe("");
  expect(onSent).toHaveBeenCalledTimes(1);
});

test("Shift+Enter does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.insertText("still drafting");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", shiftKey: true, bubbles: true, cancelable: true,
  }));
  expect(dispatch).not.toHaveBeenCalled();
  expect(shownText()).toBe("still drafting");
});

test("an empty or whitespace-only draft does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.insertText("   ");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch).not.toHaveBeenCalled();
});

// THE CORE DRAFT-SAFETY GATE. A repaint calling setThread with the SAME handle (a peer's commit,
// not a navigation) must not touch what the reader is mid-typing.
//
// WHAT IT ASSERTS NOW, AND WHY THE ASSERTION HAD TO CHANGE SHAPE. Against the textarea this test
// pinned the CARET (`selectionStart`), because a value-only form stayed green under its own named
// bug: dropping the guard saved the live value and immediately restored it, so the value
// round-tripped unchanged while `setSelectionRange` jumped the cursor to the end on every peer
// commit. The field is a mounted editor now and the same-target path is the difference between
// keeping that editor and DESTROYING it (`reseed` tears the mount down), so the identity of the
// live editor host is the assertion that bites: a `textContent` check would pass over a rebuilt
// field showing the same restored words, with the caret, the undo history and the mount gone.
test("a same-thread setThread call (a peer's commit) does not rebuild the field under the reader", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.insertText("typing when a peer's reply lands");
  const liveNode = fieldIn().firstChild;
  composer.setThread(at(thread), seeded().current, () => undefined); // same handle, simulated repaint
  expect(shownText()).toBe("typing when a peer's reply lands");
  expect(fieldIn().firstChild, "the very same DOM the caret is standing in").toBe(liveNode);
});

test("switching threads saves the outgoing draft and restores the incoming one", () => {
  const { composer, thread: threadA } = setup();
  const { thread: threadB } = seeded(500);
  composer.setThread(at(threadA), seeded().current, () => undefined);
  composer.insertText("draft for A");
  composer.setThread(at(threadB), seeded().current, () => undefined);
  expect(shownText()).toBe("");
  composer.setThread(at(threadA), seeded().current, () => undefined);
  expect(shownText()).toBe("draft for A");
});

// W9 CLAUSE 3'S SECOND HALF: a restored draft "returns with the caret at the end". It cannot be
// done at restore time -- that runs on a repaint, and moving a Selection into a contenteditable
// takes focus with it, so the composer would steal the caret from wherever the reader actually is.
// The promise is kept on the next focus instead, and this pins BOTH halves: the intent survives
// the restore, and a POINTER cancels it, because a reader clicking into the middle of a restored
// draft has just said where the caret goes.
test("a restored draft puts the caret at the end on the next focus, unless a click placed it", () => {
  const { composer, thread: threadA } = setup();
  const { thread: threadB } = seeded(500);
  composer.setThread(at(threadA), seeded().current, () => undefined);
  composer.insertText("draft for A");
  composer.setThread(at(threadB), seeded().current, () => undefined);
  composer.setThread(at(threadA), seeded().current, () => undefined);

  fieldIn().dispatchEvent(new FocusEvent("focus"));
  const selection = window.getSelection()!;
  expect(selection.isCollapsed).toBe(true);
  expect(selection.focusOffset, "at the end of 'draft for A'").toBe("draft for A".length);

  // And now the pointer form: switch away and back so a restore is pending again, then click
  // first. The click's own caret must survive.
  composer.setThread(at(threadB), seeded().current, () => undefined);
  composer.setThread(at(threadA), seeded().current, () => undefined);
  const node = fieldIn().querySelector("p")!.firstChild as Text;
  const range = document.createRange();
  range.setStart(node, 3);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  fieldIn().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  fieldIn().dispatchEvent(new FocusEvent("focus"));
  expect(selection.focusOffset, "a click's caret is not overruled").toBe(3);
});

test("Escape blurs the field, does not clear the draft, and marks the event handled", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.insertText("an unsent draft");
  fieldIn().focus();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  fieldIn().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).not.toBe(fieldIn());
  expect(shownText()).toBe("an unsent draft");
});

test("the owed label is invisible with no draft in the field, and vice versa -- draft presence never drives it", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined); // no mention: label hidden
  const owed = host.querySelector<HTMLElement>(".zoom-composer-owed")!;
  expect(owed.hidden).toBe(true);
  composer.insertText("typing something long");
  composer.setThread(at(thread), seeded().current, () => undefined); // still no mention, non-empty draft
  expect(owed.hidden).toBe(true);
});

test("destroy empties the host and stops listening", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.destroy();
  expect(host.children).toHaveLength(0);
});

// ---- The bar (board 2B8-0) ----

test("the bar draws B, I, link and @, and says Enter to send", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  const bar = host.querySelector<HTMLElement>(".zoom-composer-bar")!;
  expect([...bar.querySelectorAll(".zoom-composer-mark")].map((el) => el.textContent))
    .toEqual(["B", "I", "link", "@"]);
  expect(host.querySelector(".zoom-composer-hint")!.textContent).toBe("Enter to send");
});

// A BUTTON THAT TAKES FOCUS IS A BUTTON THAT UNBOLDS NOTHING. `<button>` focuses on mousedown,
// which collapses the selection inside the field -- so `bold()` would run against a caret rather
// than the selected words, and the reply would come out unbolded with no error anywhere. Every
// control in the bar must preventDefault on mousedown; asserting it on the WHOLE SET rather than on
// the bold button is what makes the fifth control someone adds arrive with the same guard.
test("every bar control refuses the focus that would collapse the selection", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  for (const el of host.querySelectorAll<HTMLElement>(".zoom-composer-mark")) {
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    expect(event.defaultPrevented, `${el.textContent} must not steal the selection`).toBe(true);
  }
});

test("the link button refuses a collapsed caret rather than asking for a URL nothing can wrap", () => {
  const { composer, thread, onRefusal } = setup();
  composer.setThread(at(thread), seeded().current, () => undefined);
  composer.insertText("nothing selected here");
  host.querySelector<HTMLButtonElement>('[data-mark="link"]')!.click();
  expect(host.querySelector<HTMLElement>(".zoom-composer-url")!.hidden).toBe(true);
  expect(onRefusal).toHaveBeenLastCalledWith(expect.stringContaining("Select the words"));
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

  composer.setThread({ thread, replyTo: null, answering: null }, client.doc, () => undefined);
  // A contenteditable has no `placeholder` property; the resting sentence is CSS content over this
  // attribute, which is why it is asserted rather than the field's own text.
  expect(fieldIn().dataset["placeholder"]).toBe("Reply…");
  expect(fieldIn().getAttribute("aria-label")).toBe("Reply to this conversation");

  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  expect(fieldIn().dataset["placeholder"]).toBe("Reply to archivist…");
  // A `title` on a field gives a screen reader nothing here either -- the aria-label is the name.
  expect(fieldIn().getAttribute("aria-label")).toBe("Reply to archivist");
});

// THE WRITE ITSELF. A composer that quietly dropped `replyTo` would send a top-level reply that is
// indistinguishable on screen from a branch one until the page is reloaded -- so this is asserted
// through `buildReplyRich`'s own whole-write refusal, which fires ONLY if the handle reaches it.
test("a Level 3 send carries the reply-to through to buildReplyRich", () => {
  const { composer, client, thread, turn, dispatch, onRefusal } = withReply();

  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  composer.insertText("answering that turn");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch, "a valid reply-to must send").toHaveBeenCalledTimes(1);
  expect(onRefusal).toHaveBeenLastCalledWith();

  // And a target naming no reply in this thread is REFUSED rather than minted as a dangling
  // reference. This is the half that cannot pass with `replyTo` dropped: without it the send would
  // simply succeed.
  composer.setThread({ thread, replyTo: thread, answering: "nobody" }, client.doc, () => undefined);
  composer.insertText("answering a turn that is not one");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(dispatch, "the refused send must mint nothing").toHaveBeenCalledTimes(1);
  expect(onRefusal).toHaveBeenLastCalledWith(expect.stringContaining("names no reply in this thread"));
});

// A DRAFT BELONGS TO WHAT IT ANSWERS, not to the thread it happens to live in. Keying drafts on the
// thread alone would carry a half-typed branch reply up to Level 2 and send it to everybody.
test("a draft written at Level 3 does not follow the reader up to Level 2", () => {
  const { composer, client, thread, turn } = withReply();

  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  composer.insertText("half a branch reply");
  composer.setThread({ thread, replyTo: null, answering: null }, client.doc, () => undefined);
  expect(shownText(), "the thread's own field is empty").toBe("");
  composer.setThread({ thread, replyTo: turn, answering: "archivist" }, client.doc, () => undefined);
  expect(shownText(), "and the branch draft is still where it was left").toBe("half a branch reply");
});

// ---- Marks reach the RECORD, which is the only place they count ----

/**
 * Send whatever is in the field and read the resulting reply back out of the record.
 *
 * ASSERTED THROUGH `readThreads`, NOT THROUGH THE BLOCKS THE COMPOSER BUILT. A test that read the
 * composer's own intermediate would agree with itself: it would pass over a `buildReplyRich` call
 * that dropped every span on the floor, because the spans it checked never went anywhere near the
 * builder. Applying the dispatched ops and reading the thread back is the same round trip a
 * reloading browser makes.
 */
const sendAndReadBack = (
  composer: ReturnType<typeof mountComposer>,
  client: Client,
  thread: string,
  dispatch: ReturnType<typeof vi.fn>,
) => {
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  const ops = dispatch.mock.calls.at(-1)?.[0] as Op[] | undefined;
  expect(ops, "nothing was dispatched").toBeDefined();
  // The composer hands `txn.ops` to `dispatchRoot`, which is what a real mount takes; re-wrapping
  // them is how a test stands in for the mount's own commit without duplicating any of it.
  client.commitLocal(tx({ origin: "reply", agent: "julian" }, ...ops!), "test", 1_785_000_000_002);
  return readThreads(client.doc).find((t) => t.handle === thread)!.replies.at(-1)!;
};

/** Select `[from, to)` of the field's first text node. */
const selectInField = (from: number, to: number): void => {
  const node = fieldIn().querySelector("p")!.firstChild as Text;
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

// THE SLICE'S CENTRAL CLAIM. Bold is a `ReplyMarkSpan` on the reply the record holds -- not
// asterisks in its text, and not a class on a DOM node that dies with the page.
test("a bolded word sends as a bold MARK on the reply, with the text left alone", () => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread), client.doc, () => undefined);
  composer.insertText("make this strong");
  selectInField(10, 16); // "strong"
  host.querySelector<HTMLButtonElement>('[data-mark="bold"]')!.click();

  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.text, "no asterisks anywhere").toBe("make this strong");
  expect(reply.blocks[0]!.marks).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: "bold", from: 10, to: 16 })]),
  );
});

test("a link sends as a link mark carrying its address", () => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread), client.doc, () => undefined);
  composer.insertText("read the spec");
  selectInField(9, 13); // "spec"
  host.querySelector<HTMLButtonElement>('[data-mark="link"]')!.click();
  const url = host.querySelector<HTMLInputElement>(".zoom-composer-url")!;
  expect(url.hidden, "a real selection opens the URL field").toBe(false);
  url.value = "https://example.test/spec";
  url.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.text).toBe("read the spec");
  expect(reply.blocks[0]!.marks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "link", from: 9, to: 13, value: "https://example.test/spec" }),
    ]),
  );
});

// A TYPED MENTION IS A STRUCTURAL OBJECT IN THE RECORD, not the four characters that produced it.
// `julian` has written in this record, so `seatsInDoc` knows the seat -- which is the derivation the
// send path uses, and the reason this asserts a seat that is genuinely in the doc rather than one
// invented for the test.
test("a typed @seat sends as a mention object, and the token leaves the text", () => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread), client.doc, () => undefined);
  composer.insertText("over to @julian now");

  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.blocks[0]!.objects).toEqual([{ offset: 8, seat: "julian" }]);
  expect(reply.blocks[0]!.text, "the token itself is gone from the prose").toBe("over to  now");
});

// THE ESCAPE HANDSHAKE GAINS A CLAUSE, NOT A PARTY. The URL field is a child of the composer and
// its Escape is consumed there, so the composer's own listener never sees it and neither does the
// level router -- the innermost open thing is what an Escape closes, and the draft is untouched.
test("Escape inside the URL field closes only the URL field", () => {
  const { composer, client, thread } = withReply();
  composer.setThread(at(thread), client.doc, () => undefined);
  composer.insertText("read the spec");
  selectInField(9, 13);
  host.querySelector<HTMLButtonElement>('[data-mark="link"]')!.click();
  const url = host.querySelector<HTMLInputElement>(".zoom-composer-url")!;
  expect(url.hidden).toBe(false);

  url.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(url.hidden, "the URL field is dismissed").toBe(true);
  expect(shownText(), "and the draft is exactly where it was").toBe("read the spec");
});
