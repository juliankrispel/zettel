// @vitest-environment jsdom
// Undoing a pasted todo list builds no trial document. Each pasted item's `checked` is a mark both
// of whose anchors name the item's own marker, which the paste inserted, so the inverse (delete what
// was pasted) needs no mark op, and `invert` has no reason to apply the paste and its inverse to
// whole documents only to diff marks. Counted in trie nodes made (id-hamt.ts), which a document
// apply makes in proportion to its size and the shortcut makes none of.
import { expect, test } from "vitest";
import { createAllocator, invert, marker, pid, sumTree, text, type Doc, type Transaction } from "@zettel/model";
import { createEditor, schemaOf } from "@zettel/editor";
import { debugNodeAllocCount, debugResetNodeAllocCount } from "../../model/src/id-hamt.js";
import { fromMarkdown, kit } from "./index.js";

const N = 1_000;

const pasted = (seed: Doc, caretType: string): { txn: Transaction; before: Doc } => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const editor = createEditor({ ...kit, doc: seed }).mount(root);
  const caret = [...seed.store.runs()].find((r) => r.kind === "marker" && !r.deleted && r.markerType === caretType);
  if (caret === undefined || caret.kind !== "marker") throw new Error(`no ${caretType}`);
  editor.select({ anchor: { block: caret.id, offset: 1 } });
  const before = editor.doc;
  const txns: Transaction[] = [];
  editor.onCommit((txn) => { txns.push(txn); });
  const source = Array.from({ length: N }, (_, i) => `- [ ] item ${i}`).join("\n");
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => (type === "text/plain" ? source : "") } });
  root.dispatchEvent(event);
  editor.destroy();
  root.remove();
  expect(txns).toHaveLength(1);
  return { txn: txns[0]!, before };
};

const cases: readonly [string, () => Doc, string][] = [
  ["a paragraph", () => ({ store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a")]), markOps: [] }), "paragraph"],
  ["a todo item", () => fromMarkdown("- [ ] a"), "list-item"],
];

for (const [where, seed, caretType] of cases) {
  test.fails(`undoing ${N} todo items pasted into ${where} applies no trial document`, () => {
    const { txn, before } = pasted(seed(), caretType);
    // Into a todo item the first pasted item joins it, so one fewer item is made.
    const marks = txn.ops.flatMap((op) => (op.op === "mark" ? [op.markOp] : []));
    expect(marks.length).toBeGreaterThanOrEqual(N - 1);
    const inserted = new Set(txn.ops.flatMap((op) => (op.op === "splice" ? op.insert?.content ?? [] : []))
      .flatMap((r) => (r.kind === "text" ? [] : [`${r.id.peer}:${r.id.counter}`])));
    const ref = (a: (typeof marks)[number]["start"]): string => (typeof a.ref === "string" ? a.ref : `${a.ref.peer}:${a.ref.counter}`);
    expect(marks.filter((m) => ref(m.start) !== ref(m.end) || !inserted.has(ref(m.start)))).toEqual([]);
    debugResetNodeAllocCount();
    const inverse = invert(txn, before, createAllocator("u", 1_000_000), schemaOf(kit));
    expect(debugNodeAllocCount()).toBe(0);
    expect(inverse.ops.every((op) => op.op === "splice")).toBe(true);
  });
}
