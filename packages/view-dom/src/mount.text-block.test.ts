// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import {
  apply, createAllocator, createSchema, defineBlock, doc, docAtPath, island, marker, pid, text,
  type Doc,
} from "@zettel/model";
import { figureView, registerFigureIsland } from "@zettel/island-figure";
import { mount, type MountHandle } from "./mount.js";
import { planEdit } from "./input.js";

// The blocks the view creates on its own -- the new block of a plain split, and the first block
// of an empty editable slot -- are the schema's text block, not a fixed type.

const lines = createSchema({ name: "lines", version: 1, textBlock: "line", use: defineBlock("line") });

const liveMarkerTypes = (d: Doc): string[] => {
  const out: string[] = [];
  for (const r of d.store.runs()) if (r.kind === "marker" && !r.deleted) out.push(r.markerType);
  return out;
};

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  registerFigureIsland();
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

test("a plain split makes a block of the schema's text block", () => {
  const d = doc(marker(pid("a", 0), "line"), text(pid("a", 1), "abcd"));
  const plan = planEdit(d, createAllocator("user", 5), { kind: "split", lo: 3, hi: 3 }, undefined, undefined, 1, lines);
  expect(liveMarkerTypes(apply(d, plan!.txn))).toEqual(["line", "line"]);
});

test("a plain multi-line paste makes its new blocks of the schema's text block", () => {
  handle = mount(root, doc(marker(pid("a", 0), "line"), text(pid("a", 1), "hello")), { schema: lines });
  const p = root.querySelector("p")!;
  const range = document.createRange();
  range.setStart(p.firstChild!, 5);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/plain" ? "\none" : "" } });
  root.dispatchEvent(event);
  expect(liveMarkerTypes(handle.getDoc())).toEqual(["line", "line"]);
  expect(handle.escapes()).toBe(0);
});

test("a mount over a doc with no block repairs it with the schema's text block", () => {
  handle = mount(root, doc(), { schema: lines });
  expect(liveMarkerTypes(handle.getDoc())).toEqual(["line"]);
});

test("an empty editable slot is seeded with the schema's text block", () => {
  const FIG = pid("f", 0);
  const d = doc(marker(pid("p", 0), "line"), island(FIG, "figure", { asset: `assets/${"a".repeat(64)}.png`, alt: "x" }, {}));
  handle = mount(root, d, { schema: lines, views: { figure: figureView } });
  const cap = root.querySelector<HTMLElement>('figcaption[data-z-slot="f:0|caption"]')!;
  cap.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  expect(liveMarkerTypes(docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "caption" }]))).toEqual(["line"]);
});
