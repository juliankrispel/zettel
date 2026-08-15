// @vitest-environment jsdom
import { test, expect } from "vitest";
import { createEditor } from "@zettel/editor";
import { doc, marker, pid } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { serialize } from "@zettel/model";

// Normalizing materializer: strip agent-name suffixes from ids so two docs
// authored by different seats compare structurally.
const shape = (d: import("@zettel/model").Doc) => {
  const runs = [...d.store.runs()].filter((r) => !r.deleted).map((r) =>
    r.kind === "marker" ? `M:${r.markerType}`
    : r.kind === "text" ? `T:${r.text}` : `X:${r.kind}`
  );
  return runs.join("|");
};

// Dispatches a real, cancelable, bubbling beforeinput InputEvent at `root` --
// exactly what a browser fires before it would otherwise mutate contenteditable
// content (mirrors packages/view-dom's own mount.input.test.ts / mount.list-outdent.test.ts
// fireBeforeInput helpers).
const fireBeforeInput = (root: HTMLElement, inputType: string, data: string | null = null): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data }));
};

test("G-G3 full: append('hello') and typing 'hello' produce structurally equivalent docs", () => {
  // Path A: init (one empty paragraph) + append 'hello' -- buildAppendOps appends a NEW
  // marker+text run at doc end, so the seed's own empty paragraph survives untouched
  // ahead of it: shape = M:paragraph (seed, empty) | M:paragraph (appended) | T:hello.
  const baseA = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const clientA = new Client("julian", baseA);
  clientA.append("hello", "test");

  // Path B: init (one empty paragraph) + type 'hello' via the editor. To reach the SAME
  // shape as Path A (marker+marker+text, not just marker+text), split the seed's empty
  // paragraph FIRST (a real dispatched Enter/insertParagraph beforeinput, caret at the
  // block's own start) -- leaving the first paragraph empty and the caret in the new
  // second one -- and only THEN type. Typing straight into the seed paragraph (no split)
  // would produce marker+text alone, a genuinely different shape from append's, which is
  // exactly the cross-modal difference this stronger pin exists to catch.
  const baseB = doc(marker(pid("julian", 0), "paragraph"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const ed = createEditor({ agent: "julian", doc: baseB }).mount(root);
  try {
    const p = root.querySelector("p")!;
    const r = document.createRange();
    r.setStart(p, 0);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    fireBeforeInput(root, "insertParagraph"); // splits the empty paragraph in two
    ed.type("hello"); // caret now rests at the start of the new (second) paragraph

    const shapeA = shape(clientA.doc);
    const shapeB = shape(ed.doc);
    expect(shapeA).toBe("M:paragraph|M:paragraph|T:hello");
    expect(shapeB).toBe(shapeA);
  } finally {
    ed.destroy();
    root.remove();
  }
});
