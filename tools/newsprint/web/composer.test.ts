// @vitest-environment jsdom
// tools/newsprint/web/composer.test.ts
import { test, expect } from "vitest";
import { createComposer, mentionTokens } from "./composer.ts";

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

test("formatting buttons wrap the selected draft text without replacing the textarea", () => {
  const { c, ta } = mounted();
  const sameTextarea = c.el.querySelector("textarea");
  ta.value = "make this strong";
  ta.setSelectionRange(5, 9);

  c.el.querySelector<HTMLButtonElement>("[aria-label='Bold']")?.click();

  expect(c.el.querySelector("textarea")).toBe(sameTextarea);
  expect(ta.value).toBe("make **this** strong");
  expect(ta.selectionStart).toBe(7);
  expect(ta.selectionEnd).toBe(11);
  expect(document.activeElement).toBe(ta);
});

test("the link button wraps selected text and selects the href placeholder", () => {
  const { c, ta } = mounted();
  ta.value = "open docs";
  ta.setSelectionRange(5, 9);

  c.el.querySelector<HTMLButtonElement>("[aria-label='Link']")?.click();

  expect(ta.value).toBe("open [docs](https://)");
  expect(ta.value.slice(ta.selectionStart, ta.selectionEnd)).toBe("https://");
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

test("the composer shows minted mentions as chips and unknown @tokens as plain text", () => {
  const c = createComposer({
    mentionableSeats: () => ["codex"],
    onSend: () => {},
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  const ta = c.el.querySelector("textarea")!;
  ta.value = "@codex and @not-here";
  ta.dispatchEvent(new Event("input", { bubbles: true }));

  const chips = [...c.el.querySelectorAll(".composer-mention")];
  expect(chips.map((x) => x.textContent)).toEqual(["@codex", "@not-here"]);
  expect(chips[0]!.classList.contains("minted")).toBe(true);
  expect(chips[1]!.classList.contains("plain")).toBe(true);
});

test("the @ menu consumes Enter instead of sending the draft", () => {
  const { c, sent, ta } = (() => {
    const sent: { handle: string; text: string }[] = [];
    const c = createComposer({
      seats: () => [{ seat: "codex", present: true }],
      mentionableSeats: () => ["codex"],
      onSend: (handle, text) => sent.push({ handle, text }),
    });
    document.body.append(c.el);
    c.setThread("149.anVsaWFu");
    return { c, sent, ta: c.el.querySelector("textarea")! };
  })();

  ta.value = "@co";
  ta.setSelectionRange(3, 3);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(sent).toEqual([]);
  expect(ta.value).toBe("@codex ");
  expect(c.el.querySelector(".composer-mention.minted")?.textContent).toBe("@codex");
});

test("the @ menu matches readable seat tails and lists only active roster seats", () => {
  const c = createComposer({
    seats: () => [{ seat: "cc/fresh-watch", present: true }],
    mentionableSeats: () => ["cc/fresh-watch", "advisor/claude"],
    onSend: () => {},
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  const ta = c.el.querySelector("textarea")!;

  ta.value = "@";
  ta.setSelectionRange(1, 1);
  ta.dispatchEvent(new Event("input", { bubbles: true }));

  let menu = c.el.querySelector(".mention-menu")!;
  expect(menu.getAttribute("role")).toBe("listbox");
  expect(menu.textContent).toContain("cc/fresh-watch");
  expect(menu.textContent).not.toContain("advisor/claude");

  ta.value = "@fresh";
  ta.setSelectionRange(6, 6);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  menu = c.el.querySelector(".mention-menu")!;
  expect(menu.textContent).toContain("cc/fresh-watch");

  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(ta.value).toBe("@cc/fresh-watch ");
  expect(c.el.querySelector(".composer-mention.minted")?.textContent).toBe("@cc/fresh-watch");
});

test("mention token classification is longest-seat and visibly separates misses", () => {
  expect(mentionTokens("ping @cc/fresh and @cc/nope", ["cc/fresh", "cc/fresh-extra"]))
    .toEqual([{ token: "@cc/fresh", seat: "cc/fresh" }, { token: "@cc/nope", seat: null }]);
});
