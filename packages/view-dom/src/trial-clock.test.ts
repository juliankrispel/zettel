// @vitest-environment jsdom
// Two view-side trial applies resolve registers at the clock the commit will carry: the default
// paste's post-paste trial (default-paste.ts, where the pasted marks are placed) and the mount's probe
// chain (`advanceProbe`, where a multi-root batch lets each root see the roots before it). Each
// test sets up registers the engine already stamped, so a trial at clock 0 would lose to them and
// plan against a document the commit never produces.
import { afterEach, beforeEach, expect, test } from "vitest";
import { probe } from "./testing.js";
import {
  apply, doc, highClock, marker, materialize, offsetOf, pid, text, tx,
  type MarkChange, type Op,
} from "@zettel/model";
import { addMark, mount, project } from "@zettel/test-islands/bound";
import { defaultPaste } from "./default-paste.js";
import type { EditorState } from "./commands.js";
import type { MountHandle } from "./mount.js";

test("a paste over text that was deleted and undone anchors its marks on the document the commit produces", () => {
  handle = mount(root, doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "hello world")), { peer: "user" });
  const selectWorld = (): void => {
    const range = document.createRange();
    range.setStart(root.querySelector("p")!.firstChild!, 6);
    range.setEnd(root.querySelector("p")!.firstChild!, 11);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };
  // Delete "world" and undo: its liveness register now holds the undo's clocked stamp.
  selectWorld();
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(materialize(handle.getDoc())).toBe(" hello ");
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello world");
  expect(highClock(handle.getDoc())).toBeGreaterThan(1);

  // The edit `defaultPaste` makes for a bold "X" over "world", read at the live selection.
  selectWorld();
  let state: EditorState | undefined;
  handle.run((s) => { state = s; return null; });
  const before = handle.getDoc();
  const edit = defaultPaste()({ text: "X", html: "<b>X</b>" }, state!);
  if (edit?.ops === undefined) throw new Error("paste planned nothing");
  const clock = highClock(before) + 1;
  const splices = edit.ops.filter((op): op is Exclude<Op, MarkChange> => op.op !== "mark");
  const marks = edit.ops.filter((op): op is MarkChange => op.op === "mark");
  expect(marks).toHaveLength(1);

  // The oracle: the pasted text applied at the commit's clock, and the bold placed over the "X"
  // there. The planner's mark must be exactly this one.
  const committedText = apply(before, tx({ origin: "user", peer: "user", clock }, ...splices));
  expect(materialize(committedText)).toBe(" hello X");
  const insert = splices.find((op) => op.op === "splice" && op.insert !== undefined);
  if (insert === undefined || insert.op !== "splice") throw new Error("no inserted content");
  const x = insert.insert!.content.find((run) => run.kind === "text");
  if (x === undefined || x.kind !== "text") throw new Error("no inserted text");
  const xOff = offsetOf(committedText, x.startId)!;
  const planned = marks[0]!.markOp;
  expect(planned.type).toBe("bold");
  expect(marks[0]).toEqual(addMark(committedText, xOff, xOff + 1, "bold", planned.id, planned.value));

  // And through the surface, the same paste lands bold.
  selectWorld();
  firePaste("X", "<b>X</b>");
  expect(root.innerHTML.replace(/ data-z="[^"]*"/g, "")).toContain("hello <strong>X</strong>");
  expect(materialize(handle.getDoc())).toBe(" hello X");
});

const firePaste = (plain: string, html: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" } });
  root.dispatchEvent(event);
};

// ── the probe chain ───────────────────────────────────────────────────────────────────────────

const forestShape = (d: ReturnType<MountHandle["getDoc"]>): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});
const fireTab = (shiftKey = false): void => {
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true }));
};

test("indenting two items in one batch sees the first item's move, though that item was moved through the loop before", () => {
  const L = pid("s", 0), A = pid("s", 1), B = pid("s", 3), C = pid("s", 5);
  handle = mount(root, doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("s", 2), "a"),
    marker(B, "list-item", {}, L), text(pid("s", 4), "b"),
    marker(C, "list-item", {}, L), text(pid("s", 6), "c"),
  ), { peer: "user" });
  const flat = 'root\n  list\n    list-item "a"\n    list-item "b"\n    list-item "c"';
  expect(forestShape(handle.getDoc())).toBe(flat);
  const bText = offsetOf(handle.getDoc(), pid("s", 4))!;

  // Tab then Shift+Tab on "b" alone: "b" is back where it was, but its parent register now holds
  // the outdent's clocked stamp.
  probe(handle).debugWriteSelection({ lo: bText + 1, hi: bText + 1 });
  fireTab();
  expect(forestShape(handle.getDoc())).not.toBe(flat);
  probe(handle).debugWriteSelection({ lo: offsetOf(handle.getDoc(), pid("s", 4))! + 1, hi: offsetOf(handle.getDoc(), pid("s", 4))! + 1 });
  fireTab(true);
  expect(forestShape(handle.getDoc())).toBe(flat);
  expect(highClock(handle.getDoc())).toBeGreaterThan(1);

  // Select "b" through "c" and Tab once: both become children of "a", as siblings.
  probe(handle).debugWriteSelection({ lo: offsetOf(handle.getDoc(), pid("s", 4))!, hi: offsetOf(handle.getDoc(), pid("s", 6))! + 1 });
  fireTab();
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "a"\n      list\n        list-item "b"\n        list-item "c"');
});
