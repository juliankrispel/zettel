// @vitest-environment jsdom
// A paste of many blocks among a todo item's siblings: each block it makes gets the siblings'
// attributes where it brings none, and finding whether it brings one reads the paste's marks a
// linear number of times, not every mark for every block.
import { test, expect, afterEach } from "vitest";
import { applyOp, doc, marker, pid, setIslandAttr, text, type Run } from "@zettel/model";
import { landPaste, schemaOf, type PasteHandler, type PasteMark } from "@zettel/editor";
import { mount, type MountHandle } from "@zettel/view-dom";
import { kit } from "./index.js";

const N = 2_000;
const LIST = pid("l", 0), A = pid("a", 0);

let handle: MountHandle | undefined;
let root: HTMLElement | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; root?.remove(); });

test.fails("a paste of 2,000 blocks beside a todo item reads its marks a linear number of times", () => {
  let reads = 0;
  let landed = false;
  // N list items, each with one bold character: the marks carry no `checked`, so every block the
  // paste makes gets the siblings' box.
  const handler: PasteHandler = (_clipboard, state) => {
    const edit = landPaste(state, true, (alloc, at, parent) => {
      const ids = alloc.alloc(2 * N);
      const content: Run[] = [];
      const marks: PasteMark[] = [];
      for (let i = 0; i < N; i++) {
        content.push(marker(ids[2 * i]!, "list-item", {}, parent), text(ids[2 * i + 1]!, "x"));
        const from = at + 2 * i + 1;
        marks.push(Object.defineProperties({ to: from + 1, type: "bold", value: true }, { from: { get: () => (reads++, from), enumerable: true } }) as PasteMark);
      }
      return { content, marks };
    }, { checked: false });
    landed = edit !== null;
    return null; // the reads are what is measured; committing the edit would only render it
  };
  root = document.createElement("div");
  document.body.appendChild(root);
  const start = applyOp(doc(marker(LIST, "list"), marker(A, "list-item", {}, LIST), text(pid("a", 1), "aa")), setIslandAttr(A, "checked", false, pid("m", 0)));
  handle = mount(root, start, { schema: schemaOf(kit), paste: [handler] });
  const range = document.createRange();
  range.setStart(root.querySelector('[data-z="a:0"]')!.firstChild!, 2);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => (type === "text/plain" ? "x" : "") } });
  root.dispatchEvent(event);
  expect(landed).toBe(true);
  expect(reads).toBeLessThanOrEqual(10 * N);
});
