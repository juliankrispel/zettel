// @vitest-environment jsdom
// THE INCIDENT, in miniature. On 2026-08-18 five comment threads in weird-machines-thesis.zettel
// reported themselves "[retracted by julian]" after an ordinary prose delete. Nobody ran retract.
//
// The record's comment region -- a `marginalia` marker plus one opaque `comment-thread` island
// per thread -- is appended at the document's TRUE end (`positionCount`). So is `zettel append`.
// The moment an agent appended prose after a comment existed, the region was stranded in the
// MIDDLE of the body while staying invisible on screen (`showBlock: isBodyBlock`). From then on
// any selection crossing that seam resolved to one contiguous [lo, hi) and the delete tombstoned
// the islands along with the prose.
//
// These gates pin the guard against exactly that shape. The fixture is the real one, in offsets:
// " hello ￼ world" is 14 positions -- marker(0), "hello"(1-5), marginalia marker(6), island(7),
// marker(8), "world"(9-13) -- and the gesture is a drag from inside "hello" to inside "world",
// which is [3, 12).
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, island, materialize, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// `isBodyBlock` in @zettel/marginalia is the real predicate; the property that matters here is
// that one top-level block type is filtered OUT of the rendered tree.
const isBody = (blockType: string): boolean => blockType !== "marginalia";

// The stranded shape: comment region BETWEEN two body blocks, because prose was appended after
// the comment was filed.
const stranded = (): Doc => doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("m", 0), "marginalia"),
  island(pid("t", 0), "comment-thread", {}, { body: doc() }),
  marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
);

// The control: identical document, region at the END -- where `buildComment` puts it when
// nothing is appended afterwards. Position is the ONLY variable between these two fixtures.
const atEnd = (): Doc => doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
  marker(pid("m", 0), "marginalia"),
  island(pid("t", 0), "comment-thread", {}, { body: doc() }),
);

const threadAlive = (d: Doc): boolean => {
  for (const r of d.store.runs())
    if (r.kind === "island" && r.id.agent === "t" && r.id.counter === 0) return r.deleted !== true;
  return false;
};

const paragraphs = (): string[] => [...root.querySelectorAll("p")].map((p) => p.textContent ?? "");

// Drag-select from `startChar` inside the first rendered paragraph to `endChar` inside the
// second, then Backspace. jsdom's InputEvent has no getTargetRanges(), so mount's valve falls
// back to the live Selection -- a genuine non-collapsed span, which is the arm this exercises.
const dragDeleteAcross = (startChar: number, endChar: number): void => {
  const ps = root.querySelectorAll("p");
  if (ps.length < 2) throw new Error(`expected two rendered paragraphs, saw ${ps.length}`);
  const range = document.createRange();
  range.setStart(ps[0]!.firstChild!, startChar);
  range.setEnd(ps[1]!.firstChild!, endChar);
  const sel = window.getSelection();
  if (!sel) throw new Error("no Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
};

test("a delete spanning the seam removes the selected prose and leaves the hidden thread alone", () => {
  handle = mount(root, stranded(), { showBlock: isBody });
  expect(paragraphs()).toEqual(["hello", "world"]); // the region is invisible: blocks look adjacent

  dragDeleteAcross(2, 3);

  expect(threadAlive(handle.getDoc())).toBe(true);
  // Exactly the selected characters are gone: "llo" and "wor". The marginalia marker and the
  // island keep their positions, and so does "world"'s own paragraph marker.
  expect(materialize(handle.getDoc())).toBe(" he ￼ ld");
});

test("the two blocks either side of a hidden region do not merge, because something is between them", () => {
  // Deliberate and stated: an ordinary cross-block delete merges the two blocks into one, and
  // that is impossible here. The reader loses the characters they selected and keeps two blocks.
  handle = mount(root, stranded(), { showBlock: isBody });
  dragDeleteAcross(2, 3);
  expect(paragraphs()).toEqual(["he", "ld"]);
});

test("CONTROL: the same gesture with the region at the doc end still merges the two blocks", () => {
  // Position is the only variable. With nothing hidden inside the selection there is no hole to
  // carve around, so the ordinary merge behaviour must be untouched -- this is what proves the
  // guard is scoped to the seam and is not quietly changing every cross-block delete.
  handle = mount(root, atEnd(), { showBlock: isBody });
  dragDeleteAcross(2, 3);
  expect(threadAlive(handle.getDoc())).toBe(true);
  expect(paragraphs()).toEqual(["held"]);
  expect(materialize(handle.getDoc())).toBe(" held ￼");
});

test("with no view filter installed nothing is hidden, so nothing is carved", () => {
  // A surface that RENDERS the comment region has no hidden region to protect: the reader can
  // see what they selected, and deleting it is their instruction, not an accident. The guard
  // must not fire here -- it keys on what this view hides, never on a block type by name.
  handle = mount(root, stranded());
  const ps = root.querySelectorAll("p");
  const range = document.createRange();
  range.setStart(ps[0]!.firstChild!, 2);
  range.setEnd(ps[ps.length - 1]!.firstChild!, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(materialize(handle.getDoc())).toBe(" held");
});

test("a delete inside one visible block is untouched by the guard", () => {
  handle = mount(root, stranded(), { showBlock: isBody });
  const p = root.querySelector("p")!;
  const range = document.createRange();
  range.setStart(p.firstChild!, 1);
  range.setEnd(p.firstChild!, 4);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(paragraphs()).toEqual(["ho", "world"]);
  expect(threadAlive(handle.getDoc())).toBe(true);
});

test("typing over a seam-spanning selection replaces the prose without sweeping the thread", () => {
  // The replace path splices too. A reader who selects across the seam and types a character
  // must not lose the conversation either -- the payload lands where the selection started.
  handle = mount(root, stranded(), { showBlock: isBody });
  const ps = root.querySelectorAll("p");
  const range = document.createRange();
  range.setStart(ps[0]!.firstChild!, 2);
  range.setEnd(ps[1]!.firstChild!, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));

  expect(threadAlive(handle.getDoc())).toBe(true);
  expect(paragraphs()).toEqual(["heX", "ld"]);
});
