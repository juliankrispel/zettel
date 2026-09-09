// @vitest-environment jsdom
//
// marks.ts had NO test file before this slice (verified by grep across `.shell`, 2026-09-08) --
// `bindMarks`, `anchorHandles` and `destinationFor` were covered only indirectly, by the browser
// scenes. This file exists because the door's hit test is arithmetic, and arithmetic wants a unit
// test even when the geometry it consumes can only be trusted in a browser.
import { afterEach, expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildSuggestion, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { THREAD_CLASS, classFor } from "../../thread-class.ts";
import { DOOR_HIT, anchorHandles, bindMarks, destinationFor, doorHit, paintDoors } from "./marks.ts";

registerCommentIsland();

const bound: { destroy(): void }[] = [];
afterEach(() => {
  bound.splice(0).forEach((marks) => marks.destroy());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

/** A rect shaped like the ones `getClientRects()` returns; jsdom has no layout, so we supply it. */
const rect = (top: number, bottom: number, right: number) => ({ top, bottom, right });

/** A doc with two threads on the SAME range, so one span carries two handles. */
const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "a discussed sentence"));
  const first = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, first.txn);
  const second = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, second.txn);
  const third = buildComment(current, nik.agent, nik, 2, 8);
  current = apply(current, third.txn);
  return { current, first: first.handle, second: second.handle, third: third.handle };
};

/** The handle-bearing token of `classFor`, without the generic `zthread` that every span carries. */
const token = (handle: string): string => classFor(handle).split(" ")[1]!;

/**
 * A mark span with a supplied geometry. `getClientRects` is defined on the instance because jsdom
 * returns an empty list for every element, which would make every hit test false and every
 * assertion below vacuous.
 */
const markSpan = (
  current: Doc,
  classes: string,
  rects: readonly { top: number; bottom: number; right: number }[],
) => {
  const { host, spans } = markSpans(current, [{ classes, rects }]);
  return { host, span: spans[0]! };
};

/**
 * A run of mark fragments, in document order, with the doors painted by the REAL painter.
 *
 * The door attribute is never hand-written here. A helper that set `data-door` itself would let
 * `paintDoors` and the click path drift apart silently -- the click path refuses a fragment with
 * no door, so a hand-set attribute would keep every routing test green under a painter that had
 * stopped marking anything at all.
 */
const markSpans = (
  current: Doc,
  fragments: readonly {
    readonly classes: string;
    readonly rects: readonly { top: number; bottom: number; right: number }[];
  }[],
) => {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const spans = fragments.map((fragment) => {
    const span = host.appendChild(document.createElement("span"));
    span.className = fragment.classes;
    span.append(document.createTextNode("a discussed"));
    Object.defineProperty(span, "getClientRects", { value: () => fragment.rects, configurable: true });
    return span;
  });
  paintDoors(host, current);
  return { host, spans };
};

/** Which fragments carry a door, in document order. */
const doors = (spans: readonly HTMLElement[]): boolean[] =>
  spans.map((span) => span.dataset["door"] !== undefined);

const collapsedSelection = (): void => {
  vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: true } as unknown as Selection);
};

/** A collapsed selection whose anchor is really inside `node` -- what a caret in a mark looks like. */
const caretIn = (node: Node): void => {
  vi.spyOn(window, "getSelection").mockReturnValue(
    { isCollapsed: true, anchorNode: node } as unknown as Selection,
  );
};

test("doorHit is false inside the mark's own text and true in the ring after it", () => {
  const rects = [rect(100, 120, 300)];
  expect(doorHit(rects, 200, 110)).toBe(false);
  expect(doorHit(rects, 300 - DOOR_HIT - 1, 110)).toBe(false);
  expect(doorHit(rects, 300 - 1, 110)).toBe(true);
  expect(doorHit(rects, 300, 110)).toBe(true);
});

test("doorHit reads the LAST line box, because that is where ::after renders", () => {
  // A mark broken across two lines: the first fragment ends at x=900, the second at x=180.
  const rects = [rect(100, 120, 900), rect(120, 140, 180)];
  expect(doorHit(rects, 899, 110), "the first line's end is text, not a door").toBe(false);
  expect(doorHit(rects, 179, 130), "the last line's end is the door").toBe(true);
});

test("doorHit is false past the right edge, and false above and below the line", () => {
  const rects = [rect(100, 120, 300)];
  expect(doorHit(rects, 301, 110)).toBe(false);
  expect(doorHit(rects, 299, 99)).toBe(false);
  expect(doorHit(rects, 299, 121)).toBe(false);
});

test("doorHit with no rects at all is false, not a throw", () => {
  expect(doorHit([], 10, 10)).toBe(false);
});

test("a click on the mark's TEXT does not navigate -- it is left to place a caret", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(current, classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 200, clientY: 110 }));
  expect(go).not.toHaveBeenCalled();
});

test("a click on the DOOR navigates", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(current, classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(go).toHaveBeenCalledTimes(1);
  expect(go.mock.calls[0]![0]).toEqual({ kind: "conversation", handle: first });
});

test("a door click on a span carrying two threads goes to the passage, not to one of them", () => {
  const { current, first, second } = seeded();
  const { host, span } = markSpan(current, `${classFor(first)} ${token(second)}`, [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(anchorHandles(span)).toEqual([first, second]);
  expect(go.mock.calls[0]![0]).toEqual({ kind: "passage", handle: first });
});

// THE RULE THIS SLICE EXISTS FOR, AND IT HAS TWO HALVES -- BOTH ASSERTED HERE ON PURPOSE.
//
// RULED BY JULIAN 2026-09-08, after the plan was drafted: the Enter door is not deleted, it moves
// to a modifier. A caret can now legitimately rest in marked text (design §2), so a BARE Enter is a
// paragraph split like anywhere else in the prose -- it must not navigate and must not be consumed,
// or marked text is less editable than the sentence beside it. Cmd/Ctrl+Enter keeps a keyboard
// route to the door, which a pseudo-element cannot offer: `::after` is not focusable, not tabbable
// and not activatable by a key.
//
// Asserting only one half is the decorative-gate shape this project keeps meeting: a test that only
// checked the bare Enter would stay green if the modifier door were deleted outright, and a test
// that only checked Cmd+Enter would stay green if the old bare-Enter guard came back.
test("a bare Enter in a mark is a paragraph split; Cmd/Ctrl+Enter is the door", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(current, classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  caretIn(span);

  const bare = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  span.dispatchEvent(bare);
  expect(go, "a bare Enter must reach the editor and split the paragraph").not.toHaveBeenCalled();
  expect(bare.defaultPrevented, "a bare Enter must not be consumed").toBe(false);

  const meta = new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true });
  span.dispatchEvent(meta);
  expect(go, "Cmd+Enter at that same caret opens the conversation").toHaveBeenCalledTimes(1);
  expect(go.mock.calls[0]![0]).toEqual({ kind: "conversation", handle: first });
  expect(meta.defaultPrevented, "the modifier door consumes its key").toBe(true);

  const ctrl = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
  span.dispatchEvent(ctrl);
  expect(go, "Ctrl+Enter is the same door for a seat without a Cmd key").toHaveBeenCalledTimes(2);
  expect(ctrl.defaultPrevented).toBe(true);
});

test("a click that ends a drag is a selection, never a door", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(current, classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false } as unknown as Selection);
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(go).not.toHaveBeenCalled();
});

test("a door click on prose that carries no mark does nothing", () => {
  const { current } = seeded();
  const host = document.body.appendChild(document.createElement("div"));
  const plain = host.appendChild(document.createElement("span"));
  plain.append(document.createTextNode("plain prose"));
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  plain.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(go).not.toHaveBeenCalled();
});

test("destinationFor still drops a handle whose thread is gone", () => {
  const { current, first } = seeded();
  expect(destinationFor(current, ["999.bm9ib2R5"])).toBeNull();
  expect(destinationFor(current, [first])).toEqual({ kind: "conversation", handle: first });
});

// ONE DOOR PER PASSAGE, NOT ONE PER FRAGMENT (defect found by looking at the live record,
// 2026-09-09). view-dom does not give a mark one element: `buildClassAt` merges every covering
// decoration's classes per OFFSET and `render.ts` opens a fresh span each time that merged string
// changes, so a whole-block mark with a narrower mark inside it arrives as THREE spans. The door
// is a `::after` on `.zthread`, so every one of them grew a ring -- two of them mid-sentence,
// where no passage ends.
//
// WHAT A PASSAGE IS, FOR GROUPING: a thread's own marked range. Its door belongs at the END of
// that range, which is the LAST fragment carrying that thread's class token. So a fragment paints
// a ring exactly when it is the last fragment of at least one of the threads it carries.
test("the door goes on the last fragment of each mark, never on the ones in the middle", () => {
  const { current, first, third } = seeded();
  const { spans } = markSpans(current, [
    { classes: classFor(first), rects: [rect(100, 120, 200)] },
    { classes: `${classFor(first)} ${token(third)}`, rects: [rect(100, 120, 300)] },
    { classes: classFor(first), rects: [rect(100, 120, 400)] },
  ]);
  // The nested mark ends at fragment 2 -- mid-sentence, and correctly so. The covering mark ends
  // at fragment 3. Nothing at all ends at fragment 1.
  expect(doors(spans)).toEqual([false, true, true]);
});

// THE COUNTEREXAMPLE THAT PICKED THE RULE. Grouping fragments by their THREAD-SET -- the first
// rule proposed for this fix -- gives the right answer on the nested shape above and the WRONG one
// here: fragment 1's set {T1} is unique among the three, so it would be "the last fragment of its
// group" and would keep a ring in the middle of T1's own mark. Only "the last fragment of each
// THREAD" survives both shapes.
// FOUND BY WALKING THE LIVE PAGE, 2026-09-09. `passage.ts` had learned that a `zettel suggest`
// thread is not a conversation; this file had not. On Insulin's Overview paragraph the span
// carried two accepted proposals plus one real thread, so the door counted three, routed to
// Level 1 ("two or more"), and Level 1 rendered a list of ONE -- addressed, moreover, by a
// PROPOSAL's handle. Both halves are asserted here because they fail independently: a proposal
// must get no door, and must not be counted toward the level decision.
test("a proposal on the span gets no door and does not route to the passage level", () => {
  const { current, first } = seeded();
  const nik = createAllocator("nik", 900);
  const suggestion = buildSuggestion(current, nik.agent, nik, 0, 10, "a DISCUSSED sentence".slice(0, 10));
  const withProposal = apply(current, suggestion.txn);
  // The proposal is genuinely live and genuinely on this span -- otherwise both assertions below
  // would hold for a handle that is nowhere at all.
  expect(readThreads(withProposal).map((t) => t.handle)).toContain(suggestion.handle);

  const { spans } = markSpans(withProposal, [
    { classes: `${classFor(first)} ${token(suggestion.handle)}`, rects: [rect(100, 120, 300)] },
  ]);
  expect(doors(spans), "the fragment still carries a door, for the real conversation").toEqual([true]);
  // ONE conversation on the span, so the door opens it directly rather than stopping at a list.
  expect(destinationFor(withProposal, [first, suggestion.handle]))
    .toEqual({ kind: "conversation", handle: first });
  // And a span carrying ONLY proposals is not a door at all.
  const onlyProposal = markSpans(withProposal, [
    { classes: `zthread ${token(suggestion.handle)}`, rects: [rect(100, 120, 300)] },
  ]);
  expect(doors(onlyProposal.spans), "a proposal alone is not a conversation").toEqual([false]);
  expect(destinationFor(withProposal, [suggestion.handle])).toBeNull();

  // AND THE INK. `document.css` underlines any span carrying a thread class, so a proposal-only
  // fragment stayed dotted -- the whole Overview paragraph read as one conversation. The
  // `data-conversation` attribute is what `zoom.css` reads to take the ink back off; asserted
  // separately from the door because a fragment can carry one and not the other (a conversation
  // underlines EVERY fragment it covers, and gets a door on the last alone).
  expect(onlyProposal.spans[0]!.dataset["conversation"], "a proposal is not underlined here")
    .toBeUndefined();
  expect(spans[0]!.dataset["conversation"], "a real conversation still is").toBe("");
});

test("two overlapping marks put doors at their own ends, not at every change of thread-set", () => {
  const { current, first, second } = seeded();
  const { spans } = markSpans(current, [
    { classes: classFor(first), rects: [rect(100, 120, 200)] },
    { classes: `${classFor(first)} ${token(second)}`, rects: [rect(100, 120, 300)] },
    { classes: classFor(second), rects: [rect(100, 120, 400)] },
  ]);
  expect(doors(spans)).toEqual([false, true, true]);
});

// CLEAR-THEN-MARK, exactly as `paintOwedAnchors` above it and for the same reason: the wrappers
// are rebuilt on every reconcile, but a span can also SURVIVE one (view-dom's reference-skip fast
// path leaves unchanged blocks alone), so a painter that only ADDED would leave a ring on a
// fragment that has since stopped being the end of anything.
test("a door from an earlier paint is cleared before the new one is written", () => {
  const { current, first, third } = seeded();
  const { host, spans } = markSpans(current, [
    { classes: `${classFor(first)} ${token(third)}`, rects: [rect(100, 120, 200)] },
    { classes: classFor(first), rects: [rect(100, 120, 300)] },
  ]);
  expect(doors(spans)).toEqual([true, true]);
  // The nested mark goes away: its fragment is no longer the end of anything.
  spans[0]!.className = classFor(first);
  paintDoors(host, current);
  expect(doors(spans)).toEqual([false, true]);
});

// THE HIT BOX FOLLOWS THE PAINT. A door is ten pixels of geometry, not a node, so a fragment that
// paints no ring must not navigate either -- otherwise the last ten pixels of a mid-sentence
// fragment are a strip of ordinary prose that zooms, which is the defect wearing its other face.
test("a click at the right edge of a fragment with no door places a caret, not a level", () => {
  const { current, first, third } = seeded();
  const { host, spans } = markSpans(current, [
    { classes: classFor(first), rects: [rect(100, 120, 200)] },
    { classes: `${classFor(first)} ${token(third)}`, rects: [rect(100, 120, 300)] },
    { classes: classFor(first), rects: [rect(100, 120, 400)] },
  ]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  spans[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 199, clientY: 110 }));
  expect(go, "the first fragment ends nothing, so its right edge is text").not.toHaveBeenCalled();
  spans[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 399, clientY: 110 }));
  expect(go, "the last fragment's right edge is the door").toHaveBeenCalledTimes(1);
});

test("paintDoors ignores a fragment whose only thread is gone from the record", () => {
  const { current, first } = seeded();
  const { spans } = markSpans(current, [
    { classes: `${THREAD_CLASS} zthread-999.bm9ib2R5`, rects: [rect(100, 120, 200)] },
    { classes: classFor(first), rects: [rect(100, 120, 300)] },
  ]);
  expect(doors(spans)).toEqual([false, true]);
});
