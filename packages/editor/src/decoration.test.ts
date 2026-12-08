// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, materialize, pid, type Doc } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "@zettel/view-dom";
import { kit } from "@zettel/kit";
import { createEditor, type Decoration } from "./index.js";

let el: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { el = document.createElement("div"); document.body.append(el); });
afterEach(() => { handle?.destroy(); handle = undefined; el.remove(); });

// Paints every non-overlapping occurrence of "fn" in the document. `materialize` writes one
// character per position (a marker as a space), so its indices are document offsets.
const fnDecorations = (d: Doc): readonly Decoration[] => {
  const out: Decoration[] = [];
  const s = materialize(d);
  let i = 0;
  while ((i = s.indexOf("fn", i)) !== -1) {
    out.push({ from: i, to: i + 2, className: "kw" });
    i += 2;
  }
  return out;
};

test("a) a decorated range renders as a <span class>", () => {
  const e = createEditor({ ...kit, decorations: fnDecorations });
  e.mount(el);
  e.type("fn foo");
  const span = el.querySelector("span.kw");
  expect(span).not.toBeNull();
  expect(span?.textContent).toBe("fn");
  expect(el.textContent).toBe("fn foo");
  e.destroy();
});

test("c) a caret inside a decorated run resolves correctly: typing lands the char, caret stays, escapes()===0", () => {
  handle = mount(el, doc(marker(pid("seed", 0), "paragraph")), { peer: "user", decorations: fnDecorations });
  handle.insertText("fn");
  expect(el.querySelector("span.kw")?.textContent).toBe("fn");
  handle.insertText(" ok"); // caret sits right after the decorated "fn" span when this lands
  expect(el.textContent).toBe("fn ok");
  expect(handle.escapes()).toBe(0);
});
