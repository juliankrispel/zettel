// @vitest-environment jsdom
// tools/newsprint/web/composer.test.ts
import { test, expect } from "vitest";
import { createComposer } from "./composer.ts";

const mounted = () => {
  const sent: { handle: string; text: string }[] = [];
  const c = createComposer({ onSend: (handle, text) => sent.push({ handle, text }) });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  return { c, sent, ta: c.el.querySelector("textarea")! };
};

// THE ONE THAT MATTERS. A remote txn arriving mid-compose triggers a full repaint of the
// surface; the composer subtree must be untouched by it, because the draft lives in that node
// and nowhere else. Shape (a) -- refocus after rebuild -- would not have saved the text.
test("a repaint mid-compose does not touch the draft or the caret", () => {
  const { c, ta } = mounted();
  ta.value = "half a thought";
  ta.focus();
  ta.setSelectionRange(4, 4);
  const node = c.el.querySelector("textarea");

  c.setThread("149.anVsaWFu"); // the repaint: same thread, re-rendered surface

  expect(c.el.querySelector("textarea"), "the SAME node, not a replacement").toBe(node);
  expect(ta.value).toBe("half a thought");
  expect(document.activeElement).toBe(ta);
  expect(ta.selectionStart).toBe(4);
});

// This gate was vacuous once (round-1 review, Important): jsdom's synthetic `button.click()`
// does not move focus the way a real browser's click does, so if `ta.focus()` is the last focus
// call before the click, the textarea is STILL focused afterward no matter what `doSend` does --
// deleting `textarea.focus()` from composer.ts left this test green. Fixed by putting focus
// somewhere else (the send button itself) and blurring the textarea BEFORE clicking, so the DOM
// is in the state a real browser would actually produce at the moment of click -- the final
// assertion can then only pass if `doSend` itself moves focus back.
test("after Send the caret is still in the composer and the field is empty", () => {
  const { c, sent, ta } = mounted();
  ta.value = "a reply";
  const send = c.el.querySelector(".composer-send") as HTMLElement;
  send.focus();
  ta.blur();
  expect(document.activeElement, "fixture: the textarea must not already hold focus before Send").not.toBe(ta);
  send.click();
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "a reply" }]);
  expect(ta.value).toBe("");
  expect(document.activeElement, "the next reply costs a word, not a click").toBe(ta);
});

test("drafts are per-thread and survive switching away and back", () => {
  const { c, ta } = mounted();
  ta.value = "draft for A";
  c.setThread("222.anVsaWFu");
  expect(ta.value).toBe("");
  c.setThread("149.anVsaWFu");
  expect(ta.value).toBe("draft for A");
});

test("Enter sends, Shift+Enter makes a newline", () => {
  const { c, sent, ta } = mounted();
  ta.value = "one";
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(sent).toEqual([]);
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "one" }]);
});

test("an empty draft sends nothing", () => {
  const { c, sent, ta } = mounted();
  ta.value = "   ";
  (c.el.querySelector(".composer-send") as HTMLElement).click();
  expect(sent).toEqual([]);
});
