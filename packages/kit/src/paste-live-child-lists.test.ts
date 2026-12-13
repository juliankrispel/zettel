// @vitest-environment jsdom
// A paste of many lines never reads a node's live child list (`childNodes` or `children`). In jsdom
// a read caches that list on the node for good, and every later insert or removal under the node
// rebuilds it: after one read of the root's `childNodes`, a paste of n lines costs O(n) per line.
// Reconcile walks children with firstChild/nextSibling instead.
import { test, expect, afterEach } from "vitest";
import { marker, pid, sumTree, text, type Doc } from "@zettel/model";
import { createEditor, type Editor } from "@zettel/editor";
import { fromMarkdown, kit } from "./index.js";

const N = 2_000;

let editor: Editor | undefined;
let root: HTMLElement | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; root?.remove(); });

// Every read of either getter during `f`, by the first frame outside this file and jsdom.
const childListReadsDuring = (f: () => void): string[] => {
  const reads: string[] = [];
  const spy = (proto: object, name: string): (() => void) => {
    const original = Object.getOwnPropertyDescriptor(proto, name)!;
    Object.defineProperty(proto, name, {
      ...original,
      get(this: Node) {
        const at = (new Error().stack ?? "").split("\n").slice(2).find((l) => /packages\//.test(l) && !/node_modules|paste-live-child-lists/.test(l));
        reads.push(`${name} ${at?.trim() ?? "?"}`);
        return original.get!.call(this);
      },
    });
    return () => Object.defineProperty(proto, name, original);
  };
  // `childElementCount` reads `children` inside jsdom, where the spy on the getter cannot see it.
  const restore = [spy(Node.prototype, "childNodes"), spy(Element.prototype, "children"), spy(Element.prototype, "childElementCount")];
  try { f(); } finally { for (const r of restore) r(); }
  return reads;
};

const pasteInto = (seed: Doc, caretType: string, source: string, opts: { html?: string; grouped?: boolean } = {}): { reads: string[]; blocks: number } => {
  root = document.createElement("div");
  document.body.appendChild(root);
  editor = createEditor({ ...kit, doc: seed, ...(opts.grouped === true ? { groups: { size: 100 } } : {}) }).mount(root);
  const caret = [...seed.store.runs()].find((r) => r.kind === "marker" && r.markerType === caretType);
  if (caret === undefined || caret.kind !== "marker") throw new Error(`no ${caretType} to put the caret in`);
  editor.select({ anchor: { block: caret.id, offset: 1 } });
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  const data: Record<string, string> = { "text/plain": source, "text/html": opts.html ?? "" };
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => data[type] ?? "" } });
  const reads = childListReadsDuring(() => root!.dispatchEvent(event));
  return { reads, blocks: root.querySelectorAll("[data-z]").length };
};

const lines = (shape: (i: number) => string): string => Array.from({ length: N }, (_, i) => shape(i)).join("\n");

test("a paste of 2,000 lines into a top-level paragraph reads no live child list", () => {
  const { reads, blocks } = pasteInto({ store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a")]), markOps: [] }, "paragraph", lines((i) => `line ${i}`));
  expect(blocks).toBe(N);
  expect(reads.length, reads.slice(0, 8).join("\n")).toBe(0);
});

const paragraphDoc = (): Doc => ({ store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a")]), markOps: [] });

test("a paste of 2,000 lines into a grouped editor reads no live child list", () => {
  const { reads, blocks } = pasteInto(paragraphDoc(), "paragraph", lines((i) => `line ${i}`), { grouped: true });
  expect(blocks).toBe(N);
  expect(root!.querySelectorAll("[data-z-group]").length).toBeGreaterThan(1);
  expect(reads.length, reads.slice(0, 8).join("\n")).toBe(0);
});

test("an HTML paste of a 2,000-item list, a table and a figure reads no live child list", () => {
  const items = Array.from({ length: N }, (_, i) => `<li><p>item ${i}</p></li>`).join("");
  const html = `<ul>${items}</ul><table><tr><td><p>cell</p></td></tr></table><figure><img alt="x"><figcaption>cap</figcaption></figure><div><p>in a div</p></div>`;
  const { reads, blocks } = pasteInto(paragraphDoc(), "paragraph", "plain", { html });
  expect(blocks).toBeGreaterThan(N);
  expect(reads.length, reads.slice(0, 8).join("\n")).toBe(0);
});

test("a caret the browser puts between the items of a 2,000-item list is read without its live child list", () => {
  root = document.createElement("div");
  document.body.appendChild(root);
  editor = createEditor({ ...kit, doc: fromMarkdown(lines((i) => `- line ${i}`)) }).mount(root);
  const list = [...root.querySelectorAll<HTMLElement>("[data-z]")].find((el) => el.querySelectorAll("[data-z]").length === N);
  if (list === undefined) throw new Error("no list element holding every item");
  const at = { node: list, offset: N / 2 };
  let s: NonNullable<Editor["state"]>["selection"] | undefined;
  const reads = childListReadsDuring(() => {
    window.getSelection()!.collapse(at.node, at.offset);
    document.dispatchEvent(new Event("selectionchange"));
    s = editor!.state?.selection;
  });
  expect(s?.kind === "cursor" ? [s.block.text, s.offset] : s).toEqual([`line ${N / 2}`, 0]);
  expect(reads.length, reads.slice(0, 8).join("\n")).toBe(0);
});

test("a paste of 2,000 todo lines into a todo item reads no live child list", () => {
  const { reads, blocks } = pasteInto(fromMarkdown("- [ ] a"), "list-item", lines((i) => `- [ ] line ${i}`));
  expect(blocks).toBe(N + 1);
  expect(reads.length, reads.slice(0, 8).join("\n")).toBe(0);
});
