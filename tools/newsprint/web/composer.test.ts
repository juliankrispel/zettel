// @vitest-environment jsdom
// tools/newsprint/web/composer.test.ts
import { beforeEach, test, expect } from "vitest";
import { createComposer, mentionTokens } from "./composer.ts";

beforeEach(() => {
  document.body.replaceChildren();
});

const mounted = () => {
  const sent: { handle: string; text: string }[] = [];
  const c = createComposer({
    onSend: (handle, text) => {
      sent.push({ handle, text });
    },
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  return { c, sent, input: c.el.querySelector<HTMLElement>(".composer-input")! };
};

const selectComposerText = (input: HTMLElement, from: number, to: number): void => {
  const walker = document.createTreeWalker(input, NodeFilter.SHOW_TEXT);
  const text = walker.nextNode() as Text | null;
  if (text === null) throw new Error("fixture: composer has no text node");
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  const sel = window.getSelection();
  if (!sel) throw new Error("fixture: no selection");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("composer mounts a Zettel editor rather than a textarea", () => {
  const { c, input } = mounted();

  expect(c.el.querySelector("textarea")).toBeNull();
  expect(input.getAttribute("contenteditable")).toBe("true");
});

// THE ONE THAT MATTERS. A remote txn arriving mid-compose triggers a full repaint of the
// surface; the composer subtree must be untouched by it, because the draft lives in that node
// and nowhere else. Shape (a) -- refocus after rebuild -- would not have saved the text.
test("a repaint mid-compose does not touch the draft or the caret", () => {
  const { c, input } = mounted();
  c.insertText("half a thought");
  input.focus();
  const node = c.el.querySelector(".composer-input");

  c.setThread("149.anVsaWFu"); // the repaint: same thread, re-rendered surface

  expect(c.el.querySelector(".composer-input"), "the SAME node, not a replacement").toBe(node);
  expect(c.draftOf("149.anVsaWFu")).toBe("half a thought");
  expect(document.activeElement).toBe(input);
});

// This gate was vacuous once (round-1 review, Important): jsdom's synthetic `button.click()`
// does not move focus the way a real browser's click does, so if `ta.focus()` is the last focus
// call before the click, the textarea is STILL focused afterward no matter what `doSend` does --
// deleting `textarea.focus()` from composer.ts left this test green. Fixed by putting focus
// somewhere else (the send button itself) and blurring the textarea BEFORE clicking, so the DOM
// is in the state a real browser would actually produce at the moment of click -- the final
// assertion can then only pass if `doSend` itself moves focus back.
test("after Send the caret is still in the composer and the field is empty", () => {
  const { c, sent, input } = mounted();
  c.insertText("a reply");
  const send = c.el.querySelector(".composer-send") as HTMLElement;
  send.focus();
  input.blur();
  expect(document.activeElement, "fixture: the editor must not already hold focus before Send").not.toBe(input);
  send.click();
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "a reply" }]);
  expect(c.draftOf("149.anVsaWFu")).toBe("");
  expect(document.activeElement, "the next reply costs a word, not a click").toBe(input);
});

test("Send exposes its Cmd/Ctrl+Enter shortcut", () => {
  const { c } = mounted();
  const send = c.el.querySelector<HTMLButtonElement>(".composer-send")!;

  expect(send.textContent).toBe("Send \u2318\u21b5");
  expect(send.getAttribute("aria-label")).toBe("Send reply (Cmd or Ctrl+Enter)");
  expect(send.title).toBe("Send reply (Cmd or Ctrl+Enter)");
});

test("a refused send keeps the draft for button and Cmd/Ctrl+Enter retry", () => {
  const c = createComposer({ onSend: () => false });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  c.insertText("keep this reply");

  (c.el.querySelector(".composer-send") as HTMLButtonElement).click();
  expect(c.draftOf("149.anVsaWFu")).toBe("keep this reply");

  c.el.querySelector<HTMLElement>(".composer-input")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(c.draftOf("149.anVsaWFu")).toBe("keep this reply");
});

test("drafts are per-thread and survive switching away and back", () => {
  const { c } = mounted();
  c.insertText("draft for A");
  c.setThread("222.anVsaWFu");
  expect(c.draftOf("222.anVsaWFu")).toBe("");
  c.insertText("draft for B");
  c.setThread("149.anVsaWFu");
  expect(c.draftOf("149.anVsaWFu")).toBe("draft for A");
  c.setThread("222.anVsaWFu");
  expect(c.draftOf("222.anVsaWFu")).toBe("draft for B");
});

test("formatting buttons run real editor mark commands without replacing the editor host", () => {
  const { c, input } = mounted();
  const sameInput = c.el.querySelector(".composer-input");
  c.insertText("make this strong");
  selectComposerText(input, 5, 9);

  c.el.querySelector<HTMLButtonElement>("[aria-label='Bold']")?.click();

  expect(c.el.querySelector(".composer-input")).toBe(sameInput);
  expect(c.draftOf("149.anVsaWFu")).toBe("make **this** strong");
  expect(document.activeElement).toBe(input);
});

test("the link button runs the editor link command", () => {
  const { c, input } = mounted();
  c.insertText("open docs");
  selectComposerText(input, 5, 9);

  c.el.querySelector<HTMLButtonElement>("[aria-label='Link']")?.click();

  expect(c.draftOf("149.anVsaWFu")).toBe("open [docs](https://)");
});

test("Enter stays with the editor and Cmd/Ctrl+Enter sends", () => {
  const { c, sent, input } = mounted();
  c.insertText("one");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(sent).toEqual([]);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "one" }]);
});

test("an empty draft sends nothing", () => {
  const { c, sent } = mounted();
  (c.el.querySelector(".composer-send") as HTMLElement).click();
  expect(sent).toEqual([]);
});

test("the composer shows minted mentions as chips and unknown @tokens as plain text", () => {
  const c = createComposer({
    mentionableSeats: () => ["codex"],
    onSend: () => {},
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  c.insertText("@codex and @not-here");

  const chips = [...c.el.querySelectorAll(".composer-mention")];
  expect(chips.map((x) => x.textContent)).toEqual(["@codex", "@not-here"]);
  expect(chips[0]!.classList.contains("minted")).toBe(true);
  expect(chips[1]!.classList.contains("plain")).toBe(true);
});

test("the @ menu consumes Enter instead of sending the draft", () => {
  const sent: { handle: string; text: string }[] = [];
  const c = createComposer({
    seats: () => [{ seat: "codex", present: true }],
    mentionableSeats: () => ["codex"],
    onSend: (handle, text) => {
      sent.push({ handle, text });
    },
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  const input = c.el.querySelector<HTMLElement>(".composer-input")!;

  c.insertText("@co");
  c.refreshMentions();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(sent).toEqual([]);
  expect(c.draftOf("149.anVsaWFu")).toBe("@codex");
  expect(c.el.querySelector(".composer-mention.minted")?.textContent).toBe("@codex");
});

test("the @ menu matches readable seat tails and lists only active roster seats", () => {
  const c1 = createComposer({
    seats: () => [{ seat: "cc/fresh-watch", present: true }],
    mentionableSeats: () => ["cc/fresh-watch", "advisor/claude"],
    onSend: () => {},
  });
  document.body.append(c1.el);
  c1.setThread("149.anVsaWFu");

  c1.insertText("@");
  c1.refreshMentions();

  const menu = c1.el.querySelector(".mention-menu")!;
  expect(menu.getAttribute("role")).toBe("listbox");
  expect(menu.textContent).toContain("cc/fresh-watch");
  expect(menu.textContent).not.toContain("advisor/claude");

  const c2 = createComposer({
    seats: () => [{ seat: "cc/fresh-watch", present: true }],
    mentionableSeats: () => ["cc/fresh-watch"],
    onSend: () => {},
  });
  document.body.append(c2.el);
  c2.setThread("222.anVsaWFu");
  c2.insertText("@fresh");
  c2.refreshMentions();
  expect(c2.el.querySelector(".mention-menu")!.textContent).toContain("cc/fresh-watch");

  c2.el.querySelector<HTMLElement>(".composer-input")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(c2.draftOf("222.anVsaWFu")).toBe("@cc/fresh-watch");
  expect(c2.el.querySelector(".composer-mention.minted")?.textContent).toBe("@cc/fresh-watch");
});

test("mention token classification is longest-seat and visibly separates misses", () => {
  expect(mentionTokens("ping @cc/fresh and @cc/nope", ["cc/fresh", "cc/fresh-extra"]))
    .toEqual([{ token: "@cc/fresh", seat: "cc/fresh" }, { token: "@cc/nope", seat: null }]);
});
