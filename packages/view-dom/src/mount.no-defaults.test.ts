// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { applyOp, attributesAt, doc, marker, offsetOf, pid, setIslandAttr, text, type Doc } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit, todoSiblings } from "@zettel/kit";
import { mount, type MountHandle } from "./mount.js";
import { defaultPaste } from "./default-paste.js";

const defaultSchema = schemaOf(kit);

// A mount given only a schema takes no vocabulary of its own: no keys, no views, and a paste that
// knows nothing of a todo item's box.

const LIST = pid("l", 0), A = pid("a", 0), B = pid("b", 0);
// list > [A "aa" (a todo when `todo`), B "bb"]
const listDoc = (b = "bb", todo = false): Doc => {
  const d = doc(marker(LIST, "list"), marker(A, "list-item", {}, LIST), text(pid("a", 1), "aa"), marker(B, "list-item", {}, LIST), ...(b ? [text(pid("b", 1), b)] : []));
  return todo ? applyOp(d, setIslandAttr(A, "checked", false, pid("m", 0))) : d;
};

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const caretIn = (id: string, offset: number): void => {
  const el = root.querySelector(`[data-z="${id}"]`)!;
  const range = document.createRange();
  const t = [...el.childNodes].find((n) => n instanceof Text);
  if (t) range.setStart(t, offset); else range.setStart(el, 0);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};
const paste = (plain: string, html = ""): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" } });
  root.dispatchEvent(event);
};
// Each live block: its type and its `checked`, in document order.
const blocks = (d: Doc): [string, unknown][] => [...d.store.runs()].flatMap((r) =>
  r.kind === "marker" && !r.deleted ? [[attributesAt(d, offsetOf(d, r.id)!)["blockType"] as string ?? r.markerType, attributesAt(d, offsetOf(d, r.id)!)["checked"]] as [string, unknown]] : []);

test("Tab in a list item runs no list command: nothing is written and the browser keeps the key", () => {
  handle = mount(root, listDoc(), { schema: defaultSchema });
  caretIn("b:0", 1);
  const before = handle.getDoc();
  const event = new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  expect([event.defaultPrevented, handle.getDoc()]).toEqual([false, before]);
});

test("Enter in an empty list item splits it as core does: the item stays, and the new block is the schema's text block", () => {
  handle = mount(root, listDoc(""), { schema: defaultSchema });
  caretIn("b:0", 0);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
  expect(blocks(handle.getDoc()).map(([type]) => type)).toEqual(["list", "list-item", "list-item", "paragraph"]);
});

test("a list and its items are drawn with no built-in view: core's div per block", () => {
  handle = mount(root, listDoc(), { schema: defaultSchema });
  expect(root.innerHTML).toBe(
    '<div data-block-type="list" data-z="l:0" id="0.bA"><div data-block-type="list-item" data-z="a:0" id="0.YQ">aa</div><div data-block-type="list-item" data-z="b:0" id="0.Yg">bb</div></div>');
});

test("pasting a <ul>, and lines of text, into a todo item writes no box", () => {
  handle = mount(root, listDoc("bb", true), { schema: defaultSchema });
  caretIn("a:0", 2);
  paste("x\ny", "<ul><li>x</li><li>y</li></ul>");
  caretIn("a:0", 2);
  paste("p\nq");
  expect(blocks(handle.getDoc()).filter(([, checked]) => checked !== undefined)).toEqual([["list-item", false]]);
  expect(blocks(handle.getDoc()).length).toBeGreaterThan(3);
});

test("a host that passes the todo-aware paste gets each pasted line's box, as the default editor does", () => {
  handle = mount(root, listDoc("bb", true), { schema: defaultSchema, paste: [defaultPaste({ siblingAttrs: todoSiblings })] });
  caretIn("a:0", 2);
  paste("p\nq");
  expect(blocks(handle.getDoc())).toEqual([["list", undefined], ["list-item", false], ["list-item", false], ["list-item", undefined]]);
});
