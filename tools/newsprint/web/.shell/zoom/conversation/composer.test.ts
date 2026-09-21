// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mountDesktopRename } from "../../desktop-host.ts";
import { keysFor, shortcutFor } from "../../../shortcuts.ts";
import type { Editor } from "@zettel/editor";
import { apply, createAllocator, doc, marker, pid, serialize, spliceAt, positionCount, text, tx, type Op } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { buildRecordThread, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { BLOCK_FEATURE_TO_REPLY_KIND, REPLY_FEATURES, registeredSurfaceCount, resetSurfaceRegistry, surfaceAt } from "../../../surfaces.ts";
import { mountComposer, type ComposerTarget, type ComposerOptions } from "./composer.ts";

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
const composers: ReturnType<typeof mountComposer>[] = [];
afterEach(() => {
  composers.splice(0).forEach((c) => c.destroy());
  host?.remove();
  resetSurfaceRegistry();
  vi.restoreAllMocks();
});

/** The editable field, which is a MOUNTED EDITOR since board 2B8-0, not a textarea. */
const fieldIn = (): HTMLElement => host.querySelector<HTMLElement>(".zoom-composer-input")!;
/** What the field is showing, with the editor's own block structure flattened away. */
const shownText = (): string => fieldIn().textContent ?? "";

const setup = (chooseHire?: ComposerOptions["chooseHire"]) => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  let doc = current;
  const dispatch = vi.fn((_ops: unknown) => { /* the fake editor never applies; each test asserts the call */ });
  const onRefusal = vi.fn();
  const onSent = vi.fn();
  const composer = mountComposer({
    host, editor: () => fakeEditor(() => doc, dispatch), alloc, self: "julian", onRefusal, onSent,
    ...(chooseHire ? { chooseHire } : {}),
  });
  composers.push(composer);
  return { composer, thread, dispatch, onRefusal, onSent, getDoc: () => doc, setDoc: (d: typeof doc) => { doc = d; } };
};

test("the field is a mounted editor, not a textarea", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  expect(host.querySelector("textarea"), "a textarea cannot hold a mark").toBeNull();
  expect(fieldIn().getAttribute("contenteditable")).toBe("true");
});

test("hidden with no thread, shown once one is set", () => {
  const { composer, thread } = setup();
  expect(host.hidden).toBe(true);
  composer.setThread(at(thread));
  expect(host.hidden).toBe(false);
});

test.each(["metaKey", "ctrlKey"] as const)("%s+Enter sends: dispatchRoot is called, the field clears, onSent fires", (modifier) => {
  const { composer, thread, dispatch, onSent } = setup();
  composer.setThread(at(thread));
  composer.insertText("a real reply");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", [modifier]: true, bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(shownText()).toBe("");
  expect(onSent).toHaveBeenCalledTimes(1);
});

test("Shift+Enter does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread));
  composer.insertText("still drafting");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", shiftKey: true, bubbles: true, cancelable: true,
  }));
  expect(dispatch).not.toHaveBeenCalled();
  expect(shownText()).toBe("still drafting");
});

test("an empty or whitespace-only draft does not send", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread));
  composer.insertText("   ");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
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
  composer.setThread(at(thread));
  composer.insertText("typing when a peer's reply lands");
  const liveNode = fieldIn().firstChild;
  composer.setThread(at(thread)); // same handle, simulated repaint
  expect(shownText()).toBe("typing when a peer's reply lands");
  expect(fieldIn().firstChild, "the very same DOM the caret is standing in").toBe(liveNode);
});

test("switching threads saves the outgoing draft and restores the incoming one", () => {
  const { composer, thread: threadA } = setup();
  const { thread: threadB } = seeded(500);
  composer.setThread(at(threadA));
  composer.insertText("draft for A");
  composer.setThread(at(threadB));
  expect(shownText()).toBe("");
  composer.setThread(at(threadA));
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
  composer.setThread(at(threadA));
  composer.insertText("draft for A");
  composer.setThread(at(threadB));
  composer.setThread(at(threadA));

  fieldIn().dispatchEvent(new FocusEvent("focus"));
  const selection = window.getSelection()!;
  expect(selection.isCollapsed).toBe(true);
  expect(selection.focusOffset, "at the end of 'draft for A'").toBe("draft for A".length);

  // And now the pointer form: switch away and back so a restore is pending again, then click
  // first. The click's own caret must survive.
  composer.setThread(at(threadB));
  composer.setThread(at(threadA));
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
  composer.setThread(at(thread));
  composer.insertText("an unsent draft");
  fieldIn().focus();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  fieldIn().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).not.toBe(fieldIn());
  expect(shownText()).toBe("an unsent draft");
});

// THE OWED LABEL'S GATE MOVED WITH THE LABEL (board 2B8-0). It used to be asserted here as W9
// clause 3 -- "the rest state must never signal a draft exists", checked by typing into the field
// and confirming the label stayed hidden. The label now lives in `conversation/foot.ts`, whose own
// tests gate the derivation ("nothing owed prints no debt", "the last turn naming this seat prints
// the debt AND its reason"). The draft-presence half is no longer a property that needs testing:
// the foot cannot see the draft at all, so it cannot be driven by one. That is a stronger
// guarantee than the assertion it replaces, and it is structural rather than checked.

test("destroy empties the host and stops listening", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  composer.destroy();
  expect(host.children).toHaveLength(0);
});

// Expected membership comes from the format-backed feature table, not a second allow-list.
const blockLabels = {
  heading: "Heading 1", "heading-2": "Heading 2", "heading-3": "Heading 3",
  list: "Bulleted list", "ordered-list": "Numbered list", "todo-list": "Todo list",
  blockquote: "Blockquote", "code-block": "Code block", details: "Collapse selection",
};
const markLabels = {
  bold: "Bold", italic: "Italic", underline: "Underline", strikethrough: "Strikethrough",
  code: "Inline code", link: "Edit link",
};
const toolbar = (): HTMLElement => document.querySelector(".floating-toolbar")!;
const tool = (label: string): HTMLButtonElement => toolbar().querySelector(`[aria-label="${label}"]`)!;

test("the floating toolbar offers every REPLY_FEATURES entry and nothing else", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  const expected = [
    ...(REPLY_FEATURES.blocks.size ? ["Paragraph"] : []),
    ...[...REPLY_FEATURES.blocks].map((kind) => blockLabels[kind]),
    ...[...REPLY_FEATURES.marks].map((kind) => markLabels[kind]),
  ];
  expect([...document.querySelectorAll(".floating-toolbar-btn")].map((b) => b.getAttribute("aria-label")).sort())
    .toEqual(expected.sort());
  expect(host.querySelector(".zoom-composer-bar")).toBeNull();
  expect(host.querySelector(".zoom-composer-hint")!.textContent).toBe(keysFor("send"));
});

test("a selection opens the toolbar; every button preserves it", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  composer.insertText("select me");
  selectInField(0, 9);
  expect(toolbar().classList.contains("is-open")).toBe(true);
  const buttons = toolbar().querySelectorAll("button");
  expect(buttons.length).toBeGreaterThan(0);
  for (const button of buttons) {
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
});

test("one registered surface follows draft replacements and cleans up with its toolbar", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  const surface = surfaceAt(fieldIn());
  expect(surface).not.toBeNull();
  expect(surface!.features).toBe(REPLY_FEATURES);
  const first = surface!.editor();
  for (let i = 0; i < 8; i++) composer.setThread(at(`thread-${i}`));
  expect(surface!.editor()).not.toBe(first);
  expect(registeredSurfaceCount()).toBe(1);
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(1);
  composer.destroy();
  composers.pop();
  expect(registeredSurfaceCount()).toBe(0);
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(0);
});

test.each([{}, { shiftKey: true }, { metaKey: true, shiftKey: true }, { ctrlKey: true, altKey: true },
  { metaKey: true, isComposing: true }])("Enter with %j stays in the draft", (modifiers) => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread));
  composer.insertText("still drafting");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true, ...modifiers,
  }));
  expect(dispatch).not.toHaveBeenCalled();
  expect(shownText()).toBe("still drafting");
});

test.each([
  ["-", " ", "list-item"], ["1.", " ", "ordered-list-item"],
  [">", " ", "blockquote"], ["[ ]", " ", "task-list-item"], ["```", "Enter", "code"],
])("Markdown %s converts before sending", (prefix, key, kind) => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread));
  composer.insertText(prefix);
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  fieldIn().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  composer.insertText("item");
  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.blocks.map((b) => ({ kind: b.kind, text: b.text }))).toEqual([{ kind, text: "item" }]);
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
  const onShowDraft = vi.fn();
  const composer = mountComposer({
    host,
    editor: () => ({ get doc() { return client.doc; }, agent: "julian", dispatchRoot: dispatch }) as unknown as Editor,
    // A FRESH ALLOCATOR AT A HIGH COUNTER, not the client's own: the composer mints ids for its
    // reply through whatever it is handed, and re-using a counter the record has already claimed
    // would fail for a reason that has nothing to do with the branch being tested.
    alloc: createAllocator("julian", 9000), self: "julian", onRefusal, onShowDraft,
  });
  composers.push(composer);
  return { composer, client, thread, turn, dispatch, onRefusal, onShowDraft };
};

test("the field names who you are answering at Level 3, and says plain 'Reply…' at Level 2", () => {
  const { composer, client, thread, turn } = withReply();

  composer.setThread({ thread, replyTo: null, answering: null });
  // A contenteditable has no `placeholder` property; the resting sentence is CSS content over this
  // attribute, which is why it is asserted rather than the field's own text.
  expect(fieldIn().dataset["placeholder"]).toBe("Reply…");
  expect(fieldIn().getAttribute("aria-label")).toBe("Reply to this conversation");

  composer.setThread({ thread, replyTo: turn, answering: "archivist" });
  expect(fieldIn().dataset["placeholder"]).toBe("Reply to archivist…");
  // A `title` on a field gives a screen reader nothing here either -- the aria-label is the name.
  expect(fieldIn().getAttribute("aria-label")).toBe("Reply to archivist");
});

// THE WRITE ITSELF. A composer that quietly dropped `replyTo` would send a top-level reply that is
// indistinguishable on screen from a branch one until the page is reloaded -- so this is asserted
// through `buildReplyRich`'s own whole-write refusal, which fires ONLY if the handle reaches it.
test("a Level 3 send carries the reply-to through to buildReplyRich", () => {
  const { composer, client, thread, turn, dispatch, onRefusal } = withReply();

  composer.setThread({ thread, replyTo: turn, answering: "archivist" });
  composer.insertText("answering that turn");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(dispatch, "a valid reply-to must send").toHaveBeenCalledTimes(1);
  expect(onRefusal).toHaveBeenLastCalledWith(undefined);

  // And a target naming no reply in this thread is REFUSED rather than minted as a dangling
  // reference. This is the half that cannot pass with `replyTo` dropped: without it the send would
  // simply succeed.
  composer.setThread({ thread, replyTo: thread, answering: "nobody" });
  composer.insertText("answering a turn that is not one");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(dispatch, "the refused send must mint nothing").toHaveBeenCalledTimes(1);
  expect(onRefusal).toHaveBeenLastCalledWith(expect.stringContaining("names no reply in this thread"));
});

// A DRAFT BELONGS TO WHAT IT ANSWERS, not to the thread it happens to live in. Keying drafts on the
// thread alone would carry a half-typed branch reply up to Level 2 and send it to everybody.
test("a draft written at Level 3 does not follow the reader up to Level 2", () => {
  const { composer, client, thread, turn } = withReply();

  composer.setThread({ thread, replyTo: turn, answering: "archivist" });
  composer.insertText("half a branch reply");
  composer.setThread({ thread, replyTo: null, answering: null });
  expect(shownText(), "the thread's own field is empty").toBe("");
  composer.setThread({ thread, replyTo: turn, answering: "archivist" });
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
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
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
  Object.defineProperty(range, "getBoundingClientRect", { value: () => new DOMRect(100, 100, 90, 20) });
  fieldIn().dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
};

// THE SLICE'S CENTRAL CLAIM. Bold is a `ReplyMarkSpan` on the reply the record holds -- not
// asterisks in its text, and not a class on a DOM node that dies with the page.
test("a bolded word sends as a bold MARK on the reply, with the text left alone", () => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread));
  composer.insertText("make this strong");
  selectInField(10, 16); // "strong"
  tool("Bold").click();

  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.text, "no asterisks anywhere").toBe("make this strong");
  expect(reply.blocks[0]!.marks).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: "bold", from: 10, to: 16 })]),
  );
});

test("a link sends as a link mark carrying its address", () => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread));
  composer.insertText("read the spec");
  selectInField(9, 13); // "spec"
  tool("Edit link").click();
  const url = document.querySelector<HTMLInputElement>(".floating-link-input")!;
  expect(url).not.toBeNull();
  url.focus();
  expect(surfaceAt(url)).toBe(surfaceAt(fieldIn()));
  url.value = "https://example.test/spec";
  url.dispatchEvent(new Event("input", { bubbles: true }));
  url.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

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
  composer.setThread(at(thread));
  composer.insertText("over to @julian now");

  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.blocks[0]!.objects).toEqual([{ offset: 8, seat: "julian" }]);
  expect(reply.blocks[0]!.text, "the token itself is gone from the prose").toBe("over to  now");
});

// The shared toolbar owns dismissal of its URL field.
test("Escape inside the URL field closes only the URL field", () => {
  const { composer, client, thread } = withReply();
  composer.setThread(at(thread));
  composer.insertText("read the spec");
  selectInField(9, 13);
  tool("Edit link").click();
  const url = document.querySelector<HTMLInputElement>(".floating-link-input")!;
  expect(url).not.toBeNull();

  url.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(document.querySelector(".floating-link-input")).toBeNull();
  expect(shownText(), "and the draft is exactly where it was").toBe("read the spec");
});

test.each([...REPLY_FEATURES.blocks])("the %s toolbar command sends a representable block", (feature) => {
  const { composer, client, thread, dispatch } = withReply();
  composer.setThread(at(thread));
  composer.insertText("formatted reply");
  selectInField(0, 15);
  tool(blockLabels[feature]).click();
  const reply = sendAndReadBack(composer, client, thread, dispatch);
  expect(reply.blocks).toHaveLength(1);
  expect(reply.blocks[0]!.kind).toBe(BLOCK_FEATURE_TO_REPLY_KIND[feature as keyof typeof BLOCK_FEATURE_TO_REPLY_KIND]);
  expect(reply.blocks[0]!.text).toBe("formatted reply");
});

test.each([...REPLY_FEATURES.marks].filter((mark) => mark !== "link"))(
  "the %s toolbar command sends a representable mark", (mark) => {
    const { composer, client, thread, dispatch } = withReply();
    composer.setThread(at(thread));
    composer.insertText("marked reply");
    selectInField(0, 6);
    tool(markLabels[mark]).click();
    const reply = sendAndReadBack(composer, client, thread, dispatch);
    expect(reply.blocks[0]!.marks).toContainEqual(expect.objectContaining({ type: mark, from: 0, to: 6 }));
  },
);

test("Enter picks an open mention before either send gesture", () => {
  const { composer, thread, dispatch } = setup();
  composer.setThread(at(thread));
  composer.setPresent(["nik"], []);
  composer.insertText("@n");
  // jsdom lacks Selection.modify; the browser scene checks the completed text too.
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  fieldIn().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
});

test.each(["list-item", "ordered-list-item", "blockquote", "heading", "code", "paragraphs", "whitespace"])(
  "placeholder is absent for an empty %s draft", (kind) => {
    const { composer, thread } = setup();
    composer.setThread(at(thread));
    expect(fieldIn().dataset["empty"]).toBe("true");
    const editor = surfaceAt(fieldIn())!.editor()!;
    // Seed the same model shape produced by the input rules, then run the input notification.
    const blocks = kind === "paragraphs"
      ? [marker(pid("placeholder", 1), "paragraph"), marker(pid("placeholder", 2), "paragraph")]
      : kind === "whitespace"
        ? [marker(pid("placeholder", 1), "paragraph"), text(pid("placeholder", 2), " ")]
        : [marker(pid("placeholder", 1), kind)];
    editor.dispatchRoot(spliceAt(editor.doc, 0, positionCount(editor.doc), blocks, undefined, undefined, pid(editor.agent, 1_000_000)));
    fieldIn().dispatchEvent(new Event("input", { bubbles: true }));
    expect(fieldIn().dataset["empty"]).toBe("false");
  },
);


for (const modifier of ["metaKey", "ctrlKey"] as const) {
  for (const id of ["bold", "italic", "underline", "strikethrough", "inline-code", "link", "heading-1", "heading-2", "heading-3", "paragraph"] as const) {
    test(`advertised ${modifier} ${id} changes the selected document`, () => {
      const { composer, thread } = setup();
  composer.setThread(at(thread));
  composer.insertText("selected wording");
  selectInField(0, 16);
  const host = fieldIn(), editor = surfaceAt(host)!.editor()!, bar = toolbar();
      if (id === "paragraph") { editor.setBlockType("heading"); editor.selectAll(); }
      const before = editor.doc;
      const shortcut = shortcutFor(id);
      expect(bar.querySelector(`[data-shortcut-home="${id}"]`)?.getAttribute("aria-keyshortcuts")).toBe(shortcut.ariaKeyShortcuts);
      host.dispatchEvent(new KeyboardEvent("keydown", { key: shortcut.combo.key, [modifier]: true,
        altKey: shortcut.combo.alt ?? false, shiftKey: shortcut.combo.shift ?? false, bubbles: true, cancelable: true }));
      if (id === "link") {
        const url = bar.querySelector<HTMLInputElement>(".floating-link-input");
        expect(url).not.toBeNull();
        url!.value = "https://example.test/shortcut";
        url!.dispatchEvent(new Event("input", { bubbles: true }));
        url!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
      expect(editor.doc).not.toBe(before);
      editor.selectAll();
      if (id !== "paragraph" && id !== "heading-1" && id !== "heading-2" && id !== "heading-3") {
        const mark = id === "inline-code" ? "code" : id;
        expect(editor.activeMarks()[mark]).toBe(id === "link" ? "https://example.test/shortcut" : true);
      } else {
        expect(editor.activeMarks().blockType).toBe(id === "paragraph" ? undefined : id === "heading-1" ? "heading" : id);
      }
    });
  }
}

test("Alt+F10 focuses the advertised selection tools", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  composer.insertText("selected wording");
  selectInField(0, 16);
  const host = fieldIn(), editor = surfaceAt(host)!.editor()!, bar = toolbar();
  host.focus();
  editor.selectAll();
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", altKey: true, bubbles: true, cancelable: true }));
  expect(bar.contains(document.activeElement)).toBe(true);
});

test("walk 7: completed draft mention is a chip, keeps its full seat through sending", () => {
  const { composer, thread, dispatch, getDoc } = setup();
  composer.setThread(at(thread));
  composer.setPresent(["archivist/claude"], []);
  composer.insertText("@archivist/claude ");
  const chip = fieldIn().querySelector<HTMLElement>(".mention")!;
  expect(chip).not.toBeNull();
  expect(chip.textContent).toBe("@archivist/claude");
  expect(chip.title).toBe("archivist/claude");
  expect(chip.contentEditable).toBe("false");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  const saved = apply(getDoc(), tx({ origin: "test", agent: "julian" }, ...dispatch.mock.calls[0]![0] as Op[]));
  expect(readThreads(saved).find(t => t.handle === thread)!.replies.at(-1)!.blocks[0]!.objects![0]!.seat).toBe("archivist/claude");
});

test("walk 7: two chips preserve surrounding text, undo, redo and draft restore", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread));
  composer.setPresent(["archivist/claude", "nik/phone"], []);
  composer.insertText("Hello @archivist/claude ");
  composer.insertText("and @nik/phone ");
  expect([...fieldIn().querySelectorAll(".mention")].map(el => el.textContent)).toEqual(["@archivist/claude", "@nik/phone"]);
  const editor = surfaceAt(fieldIn())!.editor()!;
  editor.undo();
  fieldIn().dispatchEvent(new KeyboardEvent("keyup", { key: "z", metaKey: true, bubbles: true }));
  expect(fieldIn().querySelectorAll(".mention")).toHaveLength(1);
  expect(shownText()).toContain("and @nik/phone ");
  editor.redo();
  expect(fieldIn().querySelectorAll(".mention")).toHaveLength(2);
  composer.setThread(null);
  composer.setThread(at(thread));
  expect(shownText()).toBe("Hello @archivist/claude and @nik/phone ");
  expect([...fieldIn().querySelectorAll<HTMLElement>(".mention")].map(el => el.dataset["seat"]))
    .toEqual(["archivist/claude", "nik/phone"]);
});

test("rename refuses current and hidden reply drafts before a page reload", () => {
  const { composer, thread } = setup();
  const mayLeave = () => window.dispatchEvent(new CustomEvent("colophon:prepare-rename", { cancelable: true }));
  composer.setThread(at(thread));
  expect(mayLeave()).toBe(true);
  composer.insertText("Keep this unsent reply");
  expect(mayLeave()).toBe(false);
  composer.setThread(null);
  expect(mayLeave()).toBe(false);
  expect(window.dispatchEvent(new CustomEvent("colophon:prepare-rename", { cancelable: true, detail: { preserveDrafts: true } }))).toBe(true);
  composer.setThread(at(thread));
  expect(shownText()).toBe("Keep this unsent reply");
});

test("the updater identifies a hidden branch draft and Show reply restores it without losing other drafts", () => {
  const { composer, thread, turn, onShowDraft } = withReply();
  document.documentElement.dataset["host"] = "desktop";
  const stop = mountDesktopRename(window, () => true);
  const prepare = window.eval(`(${readFileSync("apps/desktop/src/prepare-update.js", "utf8")})`);
  const branch = { thread, replyTo: turn, answering: "julian" };
  onShowDraft.mockImplementation((target) => composer.setThread(target));
  const scroll = vi.fn();
  fieldIn().scrollIntoView = scroll;
  try {
    composer.setThread(branch);
    composer.insertText("Unsent branch reply");
    composer.setThread(at(thread));
    composer.insertText("Unsent top-level reply");
    composer.setThread(null);
    expect(host.hidden).toBe(true);
    expect(prepare(location.href)).toBe("unsent-reply");
    expect(document.body.inert).toBe(false);
    window.dispatchEvent(new Event("colophon:show-unsent-reply"));
    expect(onShowDraft).toHaveBeenLastCalledWith(branch);
    expect(shownText()).toBe("Unsent branch reply");
    expect(document.activeElement).toBe(fieldIn());
    expect(scroll).toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click();
    expect(prepare(location.href)).toBe("unsent-reply");
    window.dispatchEvent(new Event("colophon:show-unsent-reply"));
    expect(onShowDraft).toHaveBeenLastCalledWith(at(thread));
    expect(shownText()).toBe("Unsent top-level reply");
    host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click();
    expect(prepare(location.href)).toBe(true);
  } finally {
    stop();
    delete document.documentElement.dataset["host"];
    delete document.documentElement.dataset["colophonUpdating"];
    document.body.inert = false;
  }
});


test("Send is clickable, refuses empty drafts, and returns focus after sending", () => {
  const { composer, thread, dispatch, onSent } = setup();
  composer.setThread(at(thread));
  const send = host.querySelector<HTMLButtonElement>(".zoom-composer-send")!;
  expect(send.disabled).toBe(true);
  send.click();
  expect(dispatch).not.toHaveBeenCalled();
  composer.insertText("A reply sent with the mouse");
  expect(send.disabled).toBe(false);
  send.focus();
  send.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(onSent).toHaveBeenCalledTimes(1);
  expect(shownText()).toBe("");
  expect(send.disabled).toBe(true);
  expect(document.activeElement).toBe(fieldIn());
});

// A GRANTED SEAT IS MENTIONABLE BEFORE IT SPEAKS (2026-09-14). `setPresent`'s third half is what
// the record has granted; a typed token for such a seat becomes a chip and keeps its full seat
// through sending, exactly like a roster seat does.
test("a granted-but-silent seat completes to a chip and reaches the record as a mention", () => {
  const { composer, thread, dispatch, getDoc } = setup();
  composer.setThread(at(thread));
  composer.setPresent([], [], ["cc/perf"]);
  composer.insertText("@cc/perf ");
  const chip = fieldIn().querySelector<HTMLElement>(".mention")!;
  expect(chip, "the token was lifted into a chip").not.toBeNull();
  expect(chip.textContent, "the chip prints the whole seat, not its namespace").toBe("@cc/perf");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(dispatch).toHaveBeenCalledTimes(1);
  const saved = apply(getDoc(), tx({ origin: "test", agent: "julian" }, ...dispatch.mock.calls[0]![0] as Op[]));
  expect(readThreads(saved).find(t => t.handle === thread)!.replies.at(-1)!.blocks[0]!.objects![0]!.seat).toBe("cc/perf");
});

// ---- ROW 139: Send grants, then writes; a known-but-unlinked name refuses ----------------------

/**
 * A composer whose host knows `cc/rafyo-payments` (introduced, ungranted here) and can grant.
 * `grant` is the injected door: the real page posts to the butler's grant route; here it records
 * the call so the test can assert ORDER against the reply's dispatch.
 */
const withGrantDoor = (grantImpl?: (grantee: string) => Promise<void>) => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  const client = new Client("julian", serialize(current));
  const dispatch = vi.fn((ops: Op[]) => {
    client.commitLocal(tx({ origin: "reply", agent: "julian" }, ...ops), "test", 1_785_000_000_002);
  });
  const onRefusal = vi.fn();
  const order: string[] = [];
  const grant = vi.fn(async (grantee: string) => {
    order.push(`grant ${grantee}`);
    await grantImpl?.(grantee);
  });
  const composer = mountComposer({
    host, editor: () => fakeEditor(() => client.doc, (ops) => { order.push("reply"); dispatch(ops as Op[]); }), alloc, self: "julian", onRefusal,
    knownSeats: async () => [{ seat: "cc/rafyo-payments", purpose: "the VAT briefing" }],
    grant,
  });
  composers.push(composer);
  return { composer, client, thread, dispatch, onRefusal, grant, order };
};

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

test("picking 'grant and mention' keeps the name as text; Send grants FIRST, then writes a reply whose mention links", async () => {
  const { composer, client, thread, onRefusal, grant, order } = withGrantDoor();
  composer.setThread(at(thread));
  composer.insertText("over to @cc/rafyo");
  // The menu learns the host's known seats on the first `@`; let that read land.
  await flush();
  const row = host.querySelector<HTMLElement>(".zoom-mention-row[data-grant]");
  expect(row, "the last row offers the known, ungranted seat").not.toBeNull();
  row!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(shownText(), "a seat name is text until granted").toContain("@cc/rafyo-payments");
  expect(fieldIn().querySelector(".mention"), "no chip before the grant is in the record").toBeNull();

  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  await flush();
  expect(grant).toHaveBeenCalledWith("cc/rafyo-payments");
  expect(order).toEqual(["grant cc/rafyo-payments", "reply"]);
  const reply = readThreads(client.doc).find((t) => t.handle === thread)!.replies.at(-1)!;
  expect(reply.blocks[0]!.objects).toEqual([{ offset: 8, seat: "cc/rafyo-payments" }]);
  expect(onRefusal).toHaveBeenCalledWith(undefined);
});

test("a refused grant refuses the whole send with the door's sentence, and nothing is written", async () => {
  const { composer, client, thread, dispatch, onRefusal, order } = withGrantDoor(async () => {
    throw new Error("grant: nik cannot grant to cc/rafyo-payments — rank");
  });
  composer.setThread(at(thread));
  composer.insertText("over to @cc/rafyo");
  await flush();
  host.querySelector<HTMLElement>(".zoom-mention-row[data-grant]")!
    .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  await flush();
  expect(order).toEqual(["grant cc/rafyo-payments"]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(onRefusal).toHaveBeenCalledWith("grant: nik cannot grant to cc/rafyo-payments — rank");
  expect(readThreads(client.doc).find((t) => t.handle === thread)!.replies).toHaveLength(0);
  expect(shownText(), "the draft is kept for another try").toContain("@cc/rafyo-payments");
});

test("a known seat typed raw and left unlinked refuses the send by name; @nobody stays prose", async () => {
  const { composer, client, thread, dispatch, onRefusal, grant } = withGrantDoor();
  composer.setThread(at(thread));
  composer.insertText("over to @cc/rafyo-payments now");
  await flush();
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  await flush();
  expect(grant).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(onRefusal).toHaveBeenCalledWith(
    'cc/rafyo-payments is known here but holds no grant in this record — pick "grant and mention" from the @ menu, or leave the name out.',
  );

  const prose = withGrantDoor();
  prose.composer.setThread(at(prose.thread));
  prose.composer.insertText("ask @nobody about it");
  await flush();
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  await flush();
  const reply = readThreads(prose.client.doc).find((t) => t.handle === prose.thread)!.replies.at(-1)!;
  expect(reply.blocks[0]!.text).toBe("ask @nobody about it");
  expect(reply.blocks[0]!.objects ?? []).toEqual([]);
  void client;
});


test("a failed send keeps the draft and never acknowledges; success reports the pre-send snapshot and target", () => {
  const { composer, thread, dispatch, onSent, getDoc } = setup();
  const target = at(thread), before = getDoc();
  composer.setThread(target); composer.insertText("Keep this draft");
  dispatch.mockImplementationOnce(() => { throw new Error("Write refused"); });
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click();
  expect(shownText()).toBe("Keep this draft"); expect(onSent).not.toHaveBeenCalled();
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click();
  expect(onSent).toHaveBeenCalledWith(target, before);
});

test.each([false, true])("one branch draft survives quote changes and navigation; remove=%s", (remove) => {
  const { composer, client, thread, turn, dispatch } = withReply();
  client.replyMarkdown(thread, "Specific question", "test", Date.now(), [], turn);
  const member = readThreads(client.doc).find(t => t.handle === thread)!.replies.at(-1)!;
  const parent = { thread, replyTo: turn, answering: "julian" };
  composer.setThread(parent);
  composer.insertText("Keep this draft");
  composer.setThread({ ...parent, reference: { handle: member.handle, author: member.author, text: member.text } });
  expect(shownText()).toBe("Keep this draft");
  composer.setThread(at(thread));
  composer.setThread(parent);
  composer.setThread(parent); // peer refresh after restoring
  expect(shownText()).toBe("Keep this draft");
  expect(host.querySelector(".zoom-composer-reference")?.textContent).toContain("Specific question");
  if (remove) {
    host.querySelector<HTMLButtonElement>('[aria-label="Remove reply reference"]')!.click();
    composer.setThread(parent);
    expect(host.querySelector<HTMLElement>(".zoom-composer-reference")!.hidden).toBe(true);
  }
  const sent = sendAndReadBack(composer, client, thread, dispatch);
  expect(sent.text).toBe("Keep this draft");
  expect(sent.inReplyTo?.value).toBe(remove ? turn : member.handle);
});


test("new bare names stage a hire, and Send prepares it before writing a linked mention", async () => {
  const prepare = vi.fn(async () => {});
  const choose = vi.fn(async () => ({ seat: "edith/session", prepare }));
  const { composer, thread, dispatch, getDoc } = setup(choose);
  composer.setThread(at(thread)); composer.insertText("@edith");
  host.querySelector<HTMLElement>("[data-hire]")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  await flush();
  expect(choose).toHaveBeenCalledWith("edith"); expect(prepare).not.toHaveBeenCalled();
  composer.insertText("keep it plain");
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click(); await flush();
  expect(prepare).toHaveBeenCalledWith("@edith/session keep it plain");
  expect(dispatch).toHaveBeenCalledTimes(1);
  const saved = apply(getDoc(), tx({ origin: "test", agent: "julian" }, ...dispatch.mock.calls[0]![0] as Op[]));
  expect(readThreads(saved).find(t => t.handle === thread)!.replies.at(-1)!.blocks[0]!.objects![0]!.seat).toBe("edith/session");
});

test.each(["cancel", "refuse", "switch", "edit"])("%s during hiring keeps drafts and never sends another conversation", async mode => {
  let finish!: () => void;
  const prepare = vi.fn(() => mode === "refuse" ? Promise.reject(new Error("Setup refused")) : new Promise<void>(resolve => { finish = resolve; }));
  const { composer, thread, dispatch, onRefusal } = setup(async () => mode === "cancel" ? null : { seat: "edith/session", prepare });
  composer.setThread(at(thread)); composer.insertText("@edith");
  host.querySelector<HTMLElement>("[data-hire]")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  await flush();
  if (mode === "cancel") { expect(shownText()).toBe("@edith"); expect(prepare).not.toHaveBeenCalled(); return; }
  composer.insertText("keep it plain"); host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click(); await flush();
  if (mode === "switch") { composer.setThread(at("another-thread")); composer.insertText("Another draft"); finish(); }
  if (mode === "edit") { composer.insertText(" and brief"); finish(); }
  await flush(); expect(dispatch).not.toHaveBeenCalled();
  if (mode === "refuse") expect(onRefusal).toHaveBeenCalledWith("Setup refused");
  if (mode === "switch") { expect(shownText()).toBe("Another draft"); composer.setThread(at(thread)); }
  expect(shownText()).toContain("keep it plain");
});

test("full seat names never offer a hire", () => {
  const { composer, thread } = setup(async () => null);
  composer.setThread(at(thread)); composer.insertText("@someone/session");
  expect(host.querySelector("[data-hire]")).toBeNull();
});


test.each(["@n", "@cc/stranger"])("Escape dismisses %s through keyup, keeping the draft and focus", (query) => {
  const { composer, thread } = setup();
  composer.setThread(at(thread)); composer.setPresent(["nik"], []); composer.insertText(query);
  const menu = host.querySelector<HTMLElement>(".zoom-mention-menu")!;
  expect(menu.hidden).toBe(false);
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  fieldIn().dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
  expect(menu.hidden).toBe(true); expect(document.activeElement).toBe(fieldIn()); expect(shownText()).toBe(query);
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(document.activeElement).not.toBe(fieldIn());
});

test.each(["Enter", "Tab", "ArrowDown", "Escape"])("composing %s leaves mention completion alone", key => {
  const { composer, thread } = setup();
  composer.setThread(at(thread)); composer.setPresent(["nik", "archivist"], []); composer.insertText("@");
  const selected = host.querySelector('[aria-selected="true"]')?.textContent;
  const event = new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
  fieldIn().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false); expect(shownText()).toBe("@");
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe(selected);
});

test("the focused reply editor identifies the selected suggestion and clears it on dismissal", () => {
  const { composer, thread } = setup();
  composer.setThread(at(thread)); composer.setPresent(["nik", "archivist"], []); composer.insertText("@");
  expect(fieldIn().getAttribute("aria-autocomplete")).toBe("list");
  expect(document.getElementById(fieldIn().getAttribute("aria-controls")!)?.getAttribute("role")).toBe("listbox");
  const before = fieldIn().getAttribute("aria-activedescendant");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  const selected = document.getElementById(fieldIn().getAttribute("aria-activedescendant")!);
  expect(selected?.getAttribute("aria-selected")).toBe("true"); expect(selected?.id).not.toBe(before);
  expect(selected?.textContent).toContain("nik"); expect(selected?.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(fieldIn());
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(fieldIn().hasAttribute("aria-activedescendant")).toBe(false);
});

const withPeopleLookup = (knownSeats: NonNullable<ComposerOptions["knownSeats"]>) => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  const dispatch = vi.fn(); const onRefusal = vi.fn();
  const composer = mountComposer({ host, editor: () => fakeEditor(() => current, dispatch), alloc, self: "julian", onRefusal, knownSeats });
  composers.push(composer); composer.setThread(at(thread));
  return { composer, thread, dispatch, onRefusal };
};

test("failed people lookup preserves the draft; Send retries and still refuses a known ungranted name", async () => {
  const knownSeats = vi.fn(async () => [{ seat: "cc/quiet", purpose: "review" }]);
  knownSeats.mockRejectedValueOnce(new Error("offline"));
  const { composer, dispatch, onRefusal } = withPeopleLookup(knownSeats);
  composer.insertText("Please ask @cc/quiet"); await flush();
  expect(host.querySelector(".zoom-mention-menu")?.textContent).toContain("Couldn’t load people");
  knownSeats.mockRejectedValueOnce(new Error("offline"));
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click(); await flush();
  expect(dispatch).not.toHaveBeenCalled(); expect(shownText()).toBe("Please ask @cc/quiet");
  expect(host.querySelector<HTMLElement>(".zoom-composer-refusal")!.hidden).toBe(false);
  expect(host.querySelector<HTMLElement>(".zoom-mention-menu")!.hidden).toBe(true);
  expect(onRefusal).toHaveBeenLastCalledWith("Couldn’t load people. Your reply hasn’t been sent. Try Send again.");
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click(); await flush();
  expect(dispatch).not.toHaveBeenCalled(); expect(onRefusal.mock.lastCall?.[0]).toContain("holds no grant");
  expect(knownSeats).toHaveBeenCalledTimes(3);
});

test.each(["Email me at julian@example.com", "@nik "])("people lookup failure does not block already linkable text: %s", async text => {
  const { composer, dispatch } = withPeopleLookup(async () => { throw new Error("offline"); });
  composer.setPresent([], [], ["nik"]); composer.insertText(text); await flush();
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click(); await flush();
  expect(dispatch).toHaveBeenCalledTimes(1);
});

test("a late people lookup cannot reopen a dismissed menu", async () => {
  let finish!: (seats: []) => void;
  const { composer } = withPeopleLookup(() => new Promise(resolve => { finish = resolve; }));
  composer.setPresent(["nik"], []); composer.insertText("@n");
  fieldIn().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  finish([]); await flush();
  expect(host.querySelector<HTMLElement>(".zoom-mention-menu")!.hidden).toBe(true);
});


test("Send waits for the in-flight people read, and preserves intentional unknown prose after recovery", async () => {
  let finish!: (seats: []) => void;
  const knownSeats = vi.fn(() => new Promise<[]>(resolve => { finish = resolve; }));
  const { composer, dispatch } = withPeopleLookup(knownSeats);
  composer.insertText("Ask @nobody");
  expect(host.querySelector(".zoom-mention-menu")?.textContent).toContain("Loading people");
  host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click();
  expect(knownSeats).toHaveBeenCalledTimes(1); expect(dispatch).not.toHaveBeenCalled();
  finish([]); await flush();
  expect(dispatch).toHaveBeenCalledTimes(1); expect(shownText()).toBe("");
});

test("changing a draft during people lookup does not send the changed draft", async () => {
  let finish!: (seats: []) => void;
  const { composer, dispatch } = withPeopleLookup(() => new Promise(resolve => { finish = resolve; }));
  composer.insertText("Ask @nobody"); host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.click();
  composer.insertText(" later"); finish([]); await flush();
  expect(dispatch).not.toHaveBeenCalled(); expect(shownText()).toBe("Ask @nobody later");
  expect(host.querySelector<HTMLButtonElement>(".zoom-composer-send")!.disabled).toBe(false);
});

// ---- the send menu (2026-09-21) -------------------------------------------------------------
//
// Resolve moved OFF the foot row and into the composer's own send control: one place to act, and
// replying and resolving are one gesture. The rule for who may resolve did not move with it --
// `canResolve` in compose.ts is the one copy, and these tests drive it through the menu.

/** A setup whose editor APPLIES what it is given, so a test can read the thread's real state. */
const applying = (over: Partial<ComposerOptions> = {}) => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  let live = current;
  const dispatch = vi.fn((ops: unknown) => {
    live = apply(live, tx({ origin: "test", agent: "julian" }, ...(ops as Op[])));
  });
  const onRefusal = vi.fn();
  const onResolved = vi.fn();
  const composer = mountComposer({
    host, editor: () => fakeEditor(() => live, dispatch), alloc, self: "julian", onRefusal, onResolved, ...over,
  });
  composers.push(composer);
  return { composer, thread, dispatch, onRefusal, onResolved, doc: () => live };
};

const menuTrigger = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>(".zoom-composer-more")!;
const act = (name: "send-resolve" | "resolve"): HTMLButtonElement =>
  host.querySelector<HTMLButtonElement>(`.zoom-composer-menu [data-act="${name}"]`)!;
const threadState = (live: ReturnType<typeof seeded>["current"], handle: string) =>
  readThreads(live).find((t) => t.handle === handle)!;

test("the send menu is absent for a seat that may not resolve", () => {
  const { composer, thread } = applying({ self: "nik" });
  composer.setThread(at(thread));
  expect(menuTrigger().hidden).toBe(true);
});

test("the send menu is offered to the seat that opened the conversation", () => {
  const { composer, thread } = applying();
  composer.setThread(at(thread));
  expect(menuTrigger().hidden).toBe(false);
  expect(menuTrigger().getAttribute("aria-expanded")).toBe("false");
  menuTrigger().click();
  expect(menuTrigger().getAttribute("aria-expanded")).toBe("true");
});

test("Resolve alone resolves the conversation and writes no reply", () => {
  const { composer, thread, dispatch, doc, onResolved } = applying();
  composer.setThread(at(thread));
  menuTrigger().click();
  act("resolve").click();
  expect(threadState(doc(), thread).resolved).toBe(true);
  expect(threadState(doc(), thread).replies).toHaveLength(0);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(onResolved).toHaveBeenCalled();
});

test("Send and resolve writes the reply FIRST, then resolves", () => {
  const { composer, thread, dispatch, doc } = applying();
  composer.setThread(at(thread));
  composer.insertText("I hand checked and was happy with this");
  menuTrigger().click();
  act("send-resolve").click();
  const state = threadState(doc(), thread);
  expect(state.replies.map((reply) => reply.text ?? "")).toEqual(["I hand checked and was happy with this"]);
  expect(state.resolved).toBe(true);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

test("a refused send resolves nothing and keeps the draft", () => {
  host = document.body.appendChild(document.createElement("div"));
  const { alloc, thread, current } = seeded();
  const dispatch = vi.fn(() => { throw new Error("the door refused this write"); });
  const onRefusal = vi.fn();
  const composer = mountComposer({ host, editor: () => fakeEditor(() => current, dispatch), alloc, self: "julian", onRefusal });
  composers.push(composer);
  composer.setThread(at(thread));
  composer.insertText("this reply will be refused");
  menuTrigger().click();
  act("send-resolve").click();
  expect(dispatch).toHaveBeenCalledTimes(1); // the reply only; no resolve followed it
  expect(onRefusal).toHaveBeenCalledWith("the door refused this write");
  expect(shownText()).toContain("this reply will be refused");
});

test("Escape closes the menu and puts focus back on its trigger", () => {
  const { composer, thread } = applying();
  composer.setThread(at(thread));
  menuTrigger().click();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(menuTrigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(menuTrigger());
});

test("an already-resolved conversation offers no send menu", () => {
  const { composer, thread, doc } = applying();
  composer.setThread(at(thread));
  menuTrigger().click();
  act("resolve").click();
  composer.setThread(at(thread));
  expect(threadState(doc(), thread).resolved).toBe(true);
  expect(menuTrigger().hidden).toBe(true);
});
