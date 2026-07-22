// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { createEditor } from "./index.js";
import type { TokenRange } from "./editor.js";

let el: HTMLElement;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { el.remove(); });

// Highlights every non-overlapping occurrence of "fn" in `text` -- the shared
// tokenizer fixture for every test below.
const tokenizeFn = (text: string): TokenRange[] => {
  const out: TokenRange[] = [];
  let i = 0;
  while ((i = text.indexOf("fn", i)) !== -1) {
    out.push({ from: i, to: i + 2, className: "kw" });
    i += 2;
  }
  return out;
};

test("a) decorated keyword renders as a <span class>", () => {
  const e = createEditor();
  e.decorate("paragraph", tokenizeFn);
  e.mount(el);
  e.type("fn foo");
  const span = el.querySelector("span.kw");
  expect(span).not.toBeNull();
  expect(span?.textContent).toBe("fn");
  expect(el.textContent).toBe("fn foo");
});

test("b) retokenized() rises by exactly 1 per edited block", () => {
  const e = createEditor();
  e.decorate("paragraph", tokenizeFn);
  e.mount(el); // the seed's one empty paragraph is itself tokenized once here
  const before = e.retokenized();
  e.type("fn"); // one edit, one (the only) block dirtied
  expect(e.retokenized()).toBe(before + 1);
  const afterFirst = e.retokenized();
  e.type(" more fn text"); // a second edit to the SAME single block
  expect(e.retokenized()).toBe(afterFirst + 1);
});

test("c) a caret inside a decorated run resolves correctly: typing lands the char, caret stays, escapes()===0", () => {
  const e = createEditor();
  e.decorate("paragraph", tokenizeFn);
  e.mount(el);
  e.type("fn");
  e.type(" ok"); // caret sits right after the decorated "fn" span when this lands
  expect(el.textContent).toBe("fn ok");
  expect(e.escapes()).toBe(0);
});

test("d) a block whose type has no registered tokenizer is never tokenized", () => {
  const e = createEditor();
  e.decorate("heading", tokenizeFn); // registered for "heading" -- the seed block is "paragraph"
  e.mount(el);
  const before = e.retokenized();
  e.type("fn hello world");
  expect(e.retokenized()).toBe(before);
});

test("e) a re-project that doesn't change a decorated block's text reuses the memo (no retokenize)", () => {
  const e = createEditor();
  e.decorate("paragraph", tokenizeFn);
  e.mount(el);
  e.type("fn foo");
  const afterType = e.retokenized();

  // A pure undo/redo no-op: nothing to redo yet -- syncDom never runs, so this
  // can't possibly retokenize anything.
  e.redo();
  expect(e.retokenized()).toBe(afterType);

  // A real re-project that changes MARKS, not text: selectAll + bold triggers
  // a fresh syncDom -> project() call, but the block's own text is untouched,
  // so the memo must hit and retokenized must NOT rise.
  e.selectAll();
  e.bold();
  expect(e.retokenized()).toBe(afterType);
  expect(el.querySelector("strong")).not.toBeNull(); // sanity: the mark actually applied
});
