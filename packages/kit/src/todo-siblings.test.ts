// @vitest-environment jsdom
// The kit's `todoSiblings`: what a paste makes beside a todo item. A mount with no defaults (no
// keys, no views, a paste that knows no box) is in packages/view-dom/src/mount.no-defaults.test.ts.
import { test, expect, beforeEach, afterEach } from "vitest";
import { applyOp, attributesAt, doc, marker, offsetOf, pid, setIslandAttr, text, type Doc } from "@zettel/model";
import { defaultPaste, schemaOf } from "@zettel/editor";
import { mount, type MountHandle } from "@zettel/view-dom";
import { kit, todoSiblings } from "./index.js";

const defaultSchema = schemaOf(kit);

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

test("a host that passes the todo-aware paste gets each pasted line's box, as the default editor does", () => {
  handle = mount(root, listDoc("bb", true), { schema: defaultSchema, paste: [defaultPaste({ siblingAttrs: todoSiblings })] });
  caretIn("a:0", 2);
  paste("p\nq");
  expect(blocks(handle.getDoc())).toEqual([["list", undefined], ["list-item", false], ["list-item", false], ["list-item", undefined]]);
});
