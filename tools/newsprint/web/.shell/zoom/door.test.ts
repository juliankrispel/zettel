// @vitest-environment jsdom
//
// The floating passage door (passage-door design §3A). Three things are testable without layout
// and are tested here: the placement arithmetic, what the sheet says, and the raise/lower rules --
// including the one that keeps this float and the selection float from ever being up at once.
//
// WHAT IS NOT HERE, ON PURPOSE: whether the sheet lands where the eye wants it. jsdom reports
// every rect as 0x0, so a geometry assertion against a real mark would be measuring the harness.
// `shell-zoom-page.e2e.ts` does that in Chromium.
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildReply, buildSuggestion } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { classFor } from "../../thread-class.ts";
import { paintConversations } from "./marks.ts";
import { doorLabelOf, doorModelOf, mountPassageDoor, placeDoor } from "./door.ts";

registerCommentIsland();

beforeEach(() => vi.useFakeTimers());

const mounted: { destroy(): void }[] = [];
afterEach(() => {
  mounted.splice(0).forEach((door) => door.destroy());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const SEAT = "reader";

/**
 * Two conversations on one phrase: `first` has an opening turn and three answers, `second` has an
 * opening turn alone.
 *
 * `buildComment` MINTS AN EMPTY THREAD -- it takes a range, never a body -- so a turn is always a
 * `buildReply`, and the OPENING turn is `replies[0]`. That is why `first` needs four of them to
 * read "3 replies". And the reply's author comes from the ALLOCATOR, not from any argument, so
 * the allocator's name is the whole reason this fixture says "archivist" rather than reading as
 * nobody while every assertion still passes.
 */
const seeded = () => {
  const nik = createAllocator("archivist", 100);
  let current: Doc = doc(
    marker(pid("seed", 0), "paragraph"),
    text(pid("seed", 1), "a discussed sentence"),
  );
  const first = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, first.txn);
  for (const line of ["opening", "one", "two", "three"]) {
    current = apply(current, buildReply(current, nik.agent, nik, first.handle, line));
  }
  const second = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, second.txn);
  current = apply(current, buildReply(current, nik.agent, nik, second.handle, "a second question"));
  return { current, first: first.handle, second: second.handle };
};

/** A thread nobody has spoken in at all -- what the page's own `Ask` button mints. */
const unspoken = (current: Doc) => {
  const alloc = createAllocator("archivist", 500);
  const opened = buildComment(current, alloc.agent, alloc, 0, 10);
  return { current: apply(current, opened.txn), handle: opened.handle };
};

const token = (handle: string): string => classFor(handle).split(" ")[1]!;

/** An editor host holding one mark fragment carrying `handles`, grounded by the real painter. */
const editorWith = (current: Doc, handles: readonly string[]) => {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const p = host.appendChild(document.createElement("p"));
  const span = p.appendChild(document.createElement("span"));
  span.className = ["zthread", ...handles.map(token)].join(" ");
  const node = document.createTextNode("a discussed");
  span.append(node);
  // jsdom hands back an empty rect list for everything, which would make `position()` refuse and
  // every raise assertion below vacuous. One rect, so the door has somewhere to go.
  Object.defineProperty(span, "getClientRects", {
    value: () => [{ left: 120, top: 240, width: 90, height: 20 }],
    configurable: true,
  });
  paintConversations(host, current);
  return { host, span, node, plain: p };
};

const caretIn = (node: Node): void => {
  vi.spyOn(window, "getSelection").mockReturnValue(
    { isCollapsed: true, anchorNode: node } as unknown as Selection,
  );
};

const rangeOver = (node: Node): void => {
  vi.spyOn(window, "getSelection").mockReturnValue(
    { isCollapsed: false, anchorNode: node } as unknown as Selection,
  );
};

const sheet = (): HTMLElement => document.querySelector<HTMLElement>(".zoom-door-sheet")!;
const box = (): HTMLElement => document.querySelector<HTMLElement>(".zoom-door")!;

// ---- placement -------------------------------------------------------------------------------

// LEFT-ALIGNED TO WHERE THE MARK BEGINS (§3A), which is the one way this differs from
// `placeToolbar` -- and the reason that function is not reused. A centred door on a whole-block
// mark would sit in the middle of a paragraph, pointing at no particular sentence.
test("the door is left-aligned to the mark and sits directly above it", () => {
  expect(placeDoor({ left: 200, top: 400 }, { width: 160, height: 34 }, { width: 1440, height: 900 }))
    .toEqual({ left: 200, top: 366 });
});

// THE BOX'S BOTTOM EDGE IS THE MARK'S TOP EDGE, with no gap at all -- the visible gap is the
// door's own transparent `padding-bottom`, so the pointer's path from the mark to the sheet is
// contiguous. This is what a hover door needs and a caret door does not, which is why it is
// asserted as arithmetic rather than left to the stylesheet: `top + height === mark.top`.
test("the door's box touches the mark, so a hovering pointer can reach it", () => {
  const size = { width: 160, height: 34 };
  const at = placeDoor({ left: 0, top: 400 }, size, { width: 1440, height: 900 });
  expect(at.top + size.height).toBe(400);
});

test("a door on a mark at the measure's right edge is clamped inside the viewport", () => {
  expect(placeDoor({ left: 1400, top: 400 }, { width: 200, height: 34 }, { width: 1440, height: 900 }))
    .toEqual({ left: 1232, top: 366 });
});

test("a mark near the top of the viewport clamps rather than flipping below it", () => {
  expect(placeDoor({ left: 40, top: 10 }, { width: 160, height: 34 }, { width: 1440, height: 900 }))
    .toEqual({ left: 40, top: 8 });
});

// ---- what the sheet says ---------------------------------------------------------------------

test("one conversation reads as its author and its reply count", () => {
  const { current, first } = seeded();
  const model = doorModelOf(current, [first], SEAT)!;
  expect(model.rows).toHaveLength(1);
  expect(doorLabelOf(model)).toBe("archivist · 3 replies");
});

test("a conversation nobody has answered drops the count and the separator with it", () => {
  const { current, second } = seeded();
  expect(doorLabelOf(doorModelOf(current, [second], SEAT)!)).toBe("archivist");
});

// AND A THREAD NOBODY HAS SPOKEN IN AT ALL still has to say something. This page's own `Ask`
// button mints exactly that (`select.ts` calls `buildComment`, which takes a range and no body),
// and the reader is zoomed straight into it -- so the door is up over an authorless thread the
// moment they come back. A bare "·" or an empty sheet is what a naive template gives here.
test("a thread nobody has spoken in names itself rather than naming nobody", () => {
  const { current: seedDoc } = seeded();
  const { current, handle } = unspoken(seedDoc);
  expect(doorLabelOf(doorModelOf(current, [handle], SEAT)!)).toBe("1 conversation");
});

test("two conversations on one passage read as a count, not as one of their authors", () => {
  const { current, first, second } = seeded();
  const model = doorModelOf(current, [first, second], SEAT)!;
  expect(model.rows).toHaveLength(2);
  expect(doorLabelOf(model)).toBe("2 conversations");
});

// THE LABEL AND THE DESTINATION READ THE SAME SET, and this is the assertion that keeps them
// there. `passage.ts`'s `conversationsOnPassage` unions handles across every fragment carrying a
// passage handle -- right for Level 1, and wrong here: on the nested Insulin shape the last
// fragment carries only the covering thread, so a door built on the union would say
// "2 conversations" and then land on one. Deriving the label from the span's own handles is what
// makes that unconstructible.
test("a proposal sharing the span is neither counted nor named", () => {
  const { current, first } = seeded();
  const alloc = createAllocator("archivist", 900);
  const suggestion = buildSuggestion(current, alloc.agent, alloc, 0, 10, "a proposed");
  const withProposal = apply(current, suggestion.txn);
  const model = doorModelOf(withProposal, [first, suggestion.handle], SEAT)!;
  expect(model.rows).toHaveLength(1);
  expect(doorLabelOf(model)).toBe("archivist · 3 replies");
  expect(doorModelOf(withProposal, [suggestion.handle], SEAT)).toBeNull();
});

test("the obligation dot is a fact about this seat, not about the passage", () => {
  const { current, first } = seeded();
  expect(doorModelOf(current, [first], "archivist")!.owed, "nobody named archivist").toBe(false);
  const alloc = createAllocator("archivist", 700);
  const owing = apply(current, buildReply(current, alloc.agent, alloc, first, `@${SEAT} what do you think?`));
  expect(doorModelOf(owing, [first], SEAT)!.owed, "the last turn names this seat").toBe(true);
});

// ---- raising and lowering --------------------------------------------------------------------

test("a collapsed caret inside a mark raises the door and grounds the passage", () => {
  const { current, first } = seeded();
  const { host, span, node } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  expect(box().hidden).toBe(false);
  expect(sheet().textContent).toContain("archivist · 3 replies");
  expect(span.dataset["doorOpen"], "the ground says which passage the sheet belongs to").toBe("");
});

// THE DISJOINTNESS IS THE MECHANISM (§3A), NOT A Z-INDEX AND NOT A SUPPRESSION. `select.ts`'s
// float shows on a RANGE; this one shows on a COLLAPSED caret. A selection is never a caret, so
// the two raise conditions are disjoint states of one Selection -- there is nothing to order.
// Asserted here rather than arranged: a door that raised on a range would need the other float to
// hide it, and this page has already shipped one silent transient-ordering bug.
test("a range over the very same mark raises nothing -- a selection is never a caret", () => {
  const { current, first } = seeded();
  const { host, node } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  rangeOver(node);
  document.dispatchEvent(new Event("selectionchange"));
  expect(box().hidden, "the selection float owns this state alone").toBe(true);
});

// THE SAME RULE, ON THE OTHER RAISE -- and this is the half a browser found, not a unit test. A
// drag across a mark ENDS with the pointer resting on that mark, so a hover raise that only asked
// "is the pointer over a mark" put the door up underneath the selection float. The disjointness is
// one clause about the Selection, not two conditions that happen to agree.
test("a live range keeps the door down even while the pointer rests on the mark", () => {
  const { current, first } = seeded();
  const { host, span, node } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  rangeOver(node);
  span.dispatchEvent(new Event("pointerover", { bubbles: true }));
  vi.advanceTimersByTime(300);
  expect(box().hidden, "the selection float owns this state alone").toBe(true);
});

test("the door leaves when the caret leaves, and takes the ground with it", () => {
  const { current, first } = seeded();
  const { host, span, node, plain } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  expect(box().hidden).toBe(false);

  caretIn(plain);
  document.dispatchEvent(new Event("selectionchange"));
  expect(box().hidden).toBe(true);
  expect(span.dataset["doorOpen"]).toBeUndefined();
});

test("hovering a mark raises the door with no caret at all", () => {
  const { current, first } = seeded();
  const { host, span } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  span.dispatchEvent(new Event("pointerover", { bubbles: true }));
  vi.advanceTimersByTime(300);
  expect(box().hidden).toBe(false);
});

// THE POINTER'S PATH FROM THE MARK TO THE SHEET. The two are different elements, so a pointer
// crossing between them fires a leave on the first before an enter on the second -- and a handler
// that lowered on every leave would drop the door the instant a reader reached for it.
test("moving the pointer onto the door itself does not lower it", () => {
  const { current, first } = seeded();
  const { host, span } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  span.dispatchEvent(new Event("pointerover", { bubbles: true }));
  vi.advanceTimersByTime(300);
  expect(box().hidden).toBe(false);
  sheet().dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(box().hidden, "the door is where the pointer went, not somewhere it left").toBe(false);
});

test("the pointer moving to unmarked prose lowers a hover-raised door", () => {
  const { current, first } = seeded();
  const { host, span, plain } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  span.dispatchEvent(new Event("pointerover", { bubbles: true }));
  vi.advanceTimersByTime(300);
  expect(box().hidden).toBe(false);
  plain.dispatchEvent(new Event("pointerover", { bubbles: true }));
  vi.advanceTimersByTime(360);
  expect(box().hidden).toBe(true);
});

// THE CARET OUTRANKS THE POINTER, so a reader whose caret is in one passage does not have the
// door yanked to another by a pointer merely passing over it.
test("a caret in a mark holds the door while the pointer wanders off the text", () => {
  const { current, first } = seeded();
  const { host, node, plain } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  plain.dispatchEvent(new Event("pointerover", { bubbles: true }));
  vi.advanceTimersByTime(360);
  expect(box().hidden).toBe(false);
});

test("clicking the door goes where destinationFor says, and the door leaves with the level", () => {
  const { current, first, second } = seeded();
  const { host, node } = editorWith(current, [first, second]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  sheet().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(go).toHaveBeenCalledTimes(1);
  expect(go.mock.calls[0]![0]).toEqual({ kind: "passage", handle: first });
  expect(box().hidden, "the door does not outlive the level it opened").toBe(true);
});

// A HIDDEN EDITOR IS NOT A PLACE FOR A DOOR. At Level 1 and Level 2 `main.ts` hides `#editor`
// while the caret stays exactly where the reader left it -- a state Z2b's own gates never covered
// -- so a door that only watched the Selection would hang in the viewport over a conversation.
test("refresh lowers the door once the editor is hidden under it", () => {
  const { current, first } = seeded();
  const { host, node } = editorWith(current, [first]);
  const go = vi.fn();
  const door = mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go });
  mounted.push(door);

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  expect(door.isOpen()).toBe(true);
  host.hidden = true;
  door.refresh();
  expect(door.isOpen()).toBe(false);
});

test("refresh lowers the door once the editor is inert inside the aperture", () => {
  const { current, first } = seeded();
  const { host, node } = editorWith(current, [first]);
  const go = vi.fn();
  const door = mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go });
  mounted.push(door);

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  expect(door.isOpen()).toBe(true);
  host.inert = true;
  door.refresh();
  expect(door.isOpen()).toBe(false);
});

// ESCAPE IS NOT THIS DOOR'S KEY, AND THE ABSENCE IS THE DECISION (see door.ts's own note). W9
// dismisses one LAYER per press, innermost first -- and a layer is something a reader is acting
// INSIDE. This holds no state and no pending act; it leaves when the caret or the pointer leaves.
// Taking Escape would cost a reader their first press in exactly the state §2 made ordinary: a
// caret resting in marked text. The browser scene asserts the level does not change; this asserts
// the door does not even hear the key.
test("Escape is not the door's key: it neither closes the door nor is consumed", () => {
  const { current, first } = seeded();
  const { host, node } = editorWith(current, [first]);
  const go = vi.fn();
  mounted.push(mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go }));

  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(escape);
  expect(box().hidden, "a hover/caret transient is not a layer").toBe(false);
  expect(escape.defaultPrevented, "and it must not be taken from the level router").toBe(false);
});

test("destroy removes the sheet and stops listening", () => {
  const { current, first } = seeded();
  const { host, node } = editorWith(current, [first]);
  const go = vi.fn();
  const door = mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go });
  door.destroy();
  expect(document.querySelector(".zoom-door")).toBeNull();
  caretIn(node);
  document.dispatchEvent(new Event("selectionchange"));
  expect(document.querySelector(".zoom-door")).toBeNull();
});


test("walk 3: route changes dismiss the door despite an unchanged caret", () => {
  const { current, first } = seeded();
  const { host, node } = editorWith(current, [first]);
  const door = mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go: () => {} });
  mounted.push(door);
  caretIn(node);
  door.refresh();
  expect(door.isOpen()).toBe(true);
  history.pushState(null, "", "#c/walk");
  door.refresh();
  expect(door.isOpen()).toBe(false);
  door.refresh();
  expect(door.isOpen()).toBe(false);
  host.dispatchEvent(new Event("pointermove"));
  expect(door.isOpen()).toBe(true);
  history.replaceState(null, "", "#");
});


test("quick crossings stay quiet and a brief detour keeps the door reachable", () => {
  const { current, first } = seeded();
  const { host, span, plain } = editorWith(current, [first]);
  const door = mountPassageDoor({ editorHost: host, doc: () => current, self: SEAT, go: vi.fn() });
  mounted.push(door);
  const over = (node: Node) => node.dispatchEvent(new Event("pointerover", { bubbles: true }));
  over(span); vi.advanceTimersByTime(200); over(plain); vi.advanceTimersByTime(400);
  expect(box().hidden).toBe(true);
  over(span); vi.advanceTimersByTime(299);
  expect(box().hidden).toBe(true);
  vi.advanceTimersByTime(1);
  expect(box().hidden).toBe(false);
  over(plain); vi.advanceTimersByTime(200); over(sheet()); vi.advanceTimersByTime(400);
  expect(box().hidden).toBe(false);
  over(plain); vi.advanceTimersByTime(360);
  expect(box().hidden).toBe(true);
  over(span); door.destroy(); vi.advanceTimersByTime(400);
  expect(document.querySelector(".zoom-door")).toBeNull();
});
