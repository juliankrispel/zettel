// @vitest-environment jsdom
//
// THE FLOATING CARD LAYER RETIRES; THE ANCHOR STAYS. That is the subtraction this file guards.
// A thread lives where its words are, so the inline anchor in the prose is the thread's address;
// what goes is the layer of cards floating over the document, which had to be positioned against
// measured anchor rects (`rail.ts`'s `measureAnchors` + `placeCards`) and therefore had to be a
// surface. The popover PREVIEWS -- who, when, the first line, and one control -- and the right
// pane READS. Everything below is a property of "previews, never becomes a second reading
// surface": it cannot take the caret, it cannot move the prose, and it cannot go quiet when the
// anchored text is damaged.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ANCHOR_PREVIEW_HOST_ID,
  anchorPreviewHost,
  attachAnchorPreview,
  type AnchorPreviewState,
  type AnchorLiveness,
} from "./anchor-preview.tsx";
import { classFor } from "./thread-class.ts";
import { ORPHAN_SENTENCE } from "./threads.ts";

// Real handles, in the record's own grammar (`${counter}.${base64url(agent)}`, ADR 014). Built
// through `classFor` below rather than hand-written class strings, so the hit test these gates
// exercise is the SAME mechanism `renderThreadDecorations` paints with -- a test that spelled
// `class="zthread-..."` by hand would keep passing through an encoding change that broke the app.
const LIVE = "379.anVsaWFu";
const PARTIAL = "412.anVsaWFu";
const GONE = "431.anVsaWFu";
const UNKNOWN = "999.anVsaWFu";

const NOW = 1_700_000_000_000;
const FIVE_HOURS_AGO = NOW - 5 * 60 * 60 * 1000;

const previews = new Map<string, AnchorPreviewState>();

const stateFor = (handle: string, liveness: AnchorLiveness, over: Partial<AnchorPreviewState> = {}): AnchorPreviewState => ({
  handle,
  author: "julian",
  claimedTime: FIVE_HOURS_AGO,
  firstLine: `the first line of ${handle}`,
  liveness,
  ...over,
});

interface Fixture {
  readonly editor: HTMLElement;
  readonly host: HTMLElement;
  readonly opened: string[];
  readonly teardown: () => void;
}

let live: Fixture | null = null;

const anchorFor = (handle: string): HTMLElement => {
  const el = live!.editor.querySelector<HTMLElement>(`[data-fixture-anchor="${handle}"]`);
  if (el === null) throw new Error(`fixture has no anchor for ${handle}`);
  return el;
};

// jsdom ships no PointerEvent constructor (attention-panel.test.ts hit the same wall), so the
// events are MouseEvents wearing the one field the module reads. `pointerType` is defined rather
// than passed because MouseEventInit has no slot for it.
const pointer = (
  type: string,
  over: { readonly pointerType?: string; readonly relatedTarget?: EventTarget | null } = {},
): MouseEvent => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    ...(over.relatedTarget === undefined ? {} : { relatedTarget: over.relatedTarget as EventTarget }),
  });
  Object.defineProperty(event, "pointerType", { value: over.pointerType ?? "mouse" });
  return event;
};

const hover = (el: HTMLElement): void => { el.dispatchEvent(pointer("pointerover")); };
const leave = (el: HTMLElement, relatedTarget: EventTarget | null = null): void => {
  el.dispatchEvent(pointer("pointerout", { relatedTarget }));
};
const tap = (el: HTMLElement): void => {
  el.dispatchEvent(pointer("pointerover", { pointerType: "touch" }));
  el.dispatchEvent(pointer("pointerdown", { pointerType: "touch" }));
  el.dispatchEvent(pointer("pointerup", { pointerType: "touch" }));
};

const mount = (opts: { readonly hostInsideEditor?: boolean } = {}): Fixture => {
  const editor = document.createElement("div");
  editor.id = "editor";
  // The real editor is contenteditable; jsdom's focus() will not move activeElement onto a bare
  // div, and a caret gate that can never see a focused editor asserts nothing.
  editor.tabIndex = -1;
  editor.innerHTML = `
    <p>Before <span class="${classFor(LIVE)}" data-fixture-anchor="${LIVE}">anchored words</span> after.</p>
    <p>Second <span class="${classFor(PARTIAL)}" data-fixture-anchor="${PARTIAL}">damaged words</span> here.</p>
    <p>Third <span class="${classFor(GONE)}" data-fixture-anchor="${GONE}"></span> gone.</p>
    <p>Fourth <span class="${classFor(UNKNOWN)}" data-fixture-anchor="${UNKNOWN}">no thread</span> here.</p>
    <p id="plain-prose">plain prose, no anchor at all</p>`;
  document.body.append(editor);

  const chrome = document.createElement("div");
  document.body.append(chrome);
  const host = document.createElement("div");
  (opts.hostInsideEditor === true ? editor : chrome).append(host);

  const opened: string[] = [];
  const teardown = attachAnchorPreview({
    editorEl: editor,
    hostEl: host,
    previewFor: (handle) => previews.get(handle) ?? null,
    onOpen: (handle) => { opened.push(handle); },
    now: NOW,
  });
  live = { editor, host, opened, teardown };
  return live;
};

afterEach(() => {
  // Fake timers are per-test state, and a file where one test leaves them on is a file where a
  // later test's timing means something different from what it says. Restored centrally rather
  // than trusted to every `finally`.
  vi.useRealTimers();
  live?.teardown();
  live = null;
  document.body.replaceChildren();
  previews.clear();
  previews.set(LIVE, stateFor(LIVE, "live"));
  previews.set(PARTIAL, stateFor(PARTIAL, "partially-removed"));
  previews.set(GONE, stateFor(GONE, "removed"));
});

previews.set(LIVE, stateFor(LIVE, "live"));
previews.set(PARTIAL, stateFor(PARTIAL, "partially-removed"));
previews.set(GONE, stateFor(GONE, "removed"));

// COUNTS, NOT PRESENCE, and searched from the DOCUMENT rather than from the host: `querySelector`
// hands back the first match, so a module that rendered a second popover on every hover -- or one
// that leaked one into the prose -- would satisfy every `not.toBeNull()` ever written about it.
const popovers = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("[data-popover='anchor-preview']")];
const popover = (): HTMLElement => {
  const found = popovers();
  expect(found).toHaveLength(1);
  return found[0]!;
};

const selectionSnapshot = (): string => {
  const sel = document.getSelection();
  if (sel === null || sel.rangeCount === 0) return "none";
  return JSON.stringify({
    anchor: sel.anchorNode?.textContent ?? null,
    anchorOffset: sel.anchorOffset,
    focusOffset: sel.focusOffset,
    collapsed: sel.isCollapsed,
  });
};

const putCaretInProse = (editor: HTMLElement): void => {
  const text = editor.querySelector("#plain-prose")!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 4);
  range.collapse(true);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

describe("gate 7 — the popover previews without taking the caret or moving the prose", () => {
  test("hovering an anchor leaves focus, selection and the prose exactly where they were", () => {
    const { editor, host } = mount();
    editor.focus();
    putCaretInProse(editor);
    const caretBefore = selectionSnapshot();
    const proseNodesBefore = editor.querySelectorAll("*").length;
    const proseTextBefore = editor.textContent;

    hover(anchorFor(LIVE));

    expect(popovers()).toHaveLength(1);
    // OUT OF FLOW, ASSERTED STRUCTURALLY. jsdom does no layout, so "does not reflow the prose"
    // cannot be a height comparison here -- every rect is zero and the assertion would hold for a
    // popover injected straight into the paragraph. The two facts that actually make reflow
    // impossible are: the element is not in the editor's subtree at all, and it is positioned
    // `fixed` (taken out of normal flow) rather than laid out among its siblings.
    expect(host.contains(popover())).toBe(true);
    expect(editor.contains(popover())).toBe(false);
    expect(popover().style.position).toBe("fixed");
    expect(editor.querySelectorAll("*").length).toBe(proseNodesBefore);
    expect(editor.textContent).toBe(proseTextBefore);

    expect(document.activeElement).toBe(editor);
    expect(selectionSnapshot()).toBe(caretBefore);
  });

  test("a mousedown on the popover is cancelled, so the caret cannot follow the pointer", () => {
    // preventDefault ON MOUSEDOWN is the whole mechanism. A click on the button still fires (the
    // default that is cancelled is focus-and-caret-move, not activation), so the one control keeps
    // working while the reader's place in the prose survives reaching for it.
    mount();
    hover(anchorFor(LIVE));
    const down = pointer("mousedown");
    popover().querySelector("button")!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  test("nothing in the popover is focused on hover", () => {
    const { editor } = mount();
    editor.focus();
    hover(anchorFor(LIVE));
    expect(document.activeElement).toBe(editor);
    expect(popover().contains(document.activeElement)).toBe(false);
  });
});

describe("gate 7b — liveness is stated, never a reason to hide", () => {
  test("a partially-removed anchor still previews, and says so in words", () => {
    mount();
    hover(anchorFor(PARTIAL));
    expect(popover().textContent).toContain("partly removed");
    expect(popover().dataset["liveness"]).toBe("partially-removed");
    expect(popover().querySelectorAll("button")).toHaveLength(1);
  });

  test("a wholly removed anchor still previews, and says which words are gone", () => {
    mount();
    hover(anchorFor(GONE));
    expect(popover().textContent).toContain(ORPHAN_SENTENCE);
    expect(popover().dataset["liveness"]).toBe("removed");
    expect(popover().querySelectorAll("button")).toHaveLength(1);
  });

  test("a live anchor says nothing about damage", () => {
    mount();
    hover(anchorFor(LIVE));
    expect(popover().dataset["liveness"]).toBe("live");
    expect(popover().textContent).not.toContain("partly removed");
    expect(popover().textContent).not.toContain(ORPHAN_SENTENCE);
  });
});

describe("what the preview says", () => {
  test("who, when and the first line — with the claimed time formatted, never fabricated", () => {
    mount();
    hover(anchorFor(LIVE));
    expect(popover().textContent).toContain("julian");
    expect(popover().textContent).toContain("5h ago");
    expect(popover().textContent).toContain(`the first line of ${LIVE}`);
  });

  test("an unclaimed time says it is unclaimed", () => {
    // The envelope carries the clock the writer felt like carrying and nothing verifies it, so an
    // absent claim is a fact about the record. `formatClaimedTime` already refuses to fill the gap;
    // this gate exists so a future edit cannot substitute "just now" at this surface instead.
    previews.set(LIVE, stateFor(LIVE, "live", { claimedTime: undefined }));
    mount();
    hover(anchorFor(LIVE));
    expect(popover().textContent).toContain("time unclaimed");
  });

  test("exactly one control, and it opens the thread in the pane", () => {
    const fixture = mount();
    hover(anchorFor(LIVE));
    const buttons = popover().querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    buttons[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(fixture.opened).toEqual([LIVE]);
  });
});

describe("when the popover appears and when it goes", () => {
  // LEAVING ASKS; IT DOES NOT PERFORM. The card outlives the pointer by a grace period, because
  // every route to it that is not a straight line downward leaves the anchor first -- so hiding on
  // the first `pointerout` made the one control reachable only by a movement nobody makes.
  test("moving off the anchor hides it, once the grace period has run out", () => {
    vi.useFakeTimers();
    try {
      const { editor } = mount();
      hover(anchorFor(LIVE));
      expect(popovers()).toHaveLength(1);

      leave(anchorFor(LIVE), editor.querySelector("#plain-prose"));
      // Still there: this is the window in which a hand corrects its aim.
      expect(popovers()).toHaveLength(1);

      vi.advanceTimersByTime(1_000);
      expect(popovers()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("coming back to the anchor within the grace cancels the hide it started", () => {
    vi.useFakeTimers();
    try {
      const { editor } = mount();
      hover(anchorFor(LIVE));
      leave(anchorFor(LIVE), editor.querySelector("#plain-prose"));
      hover(anchorFor(LIVE));

      // A pending hide that survived re-entry would tear the card away mid-reach -- the exact
      // complaint, one indirection later.
      vi.advanceTimersByTime(1_000);
      expect(popovers()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("arriving at the card cancels the hide, however indirect the route there was", () => {
    vi.useFakeTimers();
    try {
      const { editor } = mount();
      hover(anchorFor(LIVE));

      // The journey the bridge cannot help with: off the anchor sideways, across bare prose, and
      // only then onto the card. `relatedTarget` names the prose, so nothing about this departure
      // says where the pointer was heading -- only its arrival does.
      leave(anchorFor(LIVE), editor.querySelector("#plain-prose"));
      popover().dispatchEvent(pointer("pointerover"));

      vi.advanceTimersByTime(1_000);
      expect(popovers()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("moving from the anchor onto the popover keeps it, so the control is reachable", () => {
    // The plan sketched `pointer-events: none` on the shell. That makes the one control
    // unreachable in a real browser: the pointer has to cross the shell to get to the button, and
    // the anchor's own pointerout tears the popover down on the way. The shell stays hit-testable
    // and the hide rule reads `relatedTarget` instead.
    vi.useFakeTimers();
    mount();
    hover(anchorFor(LIVE));
    leave(anchorFor(LIVE), popover());
    expect(popovers()).toHaveLength(1);
    leave(popover(), document.body);
    expect(popovers()).toHaveLength(1); // the grace applies leaving the card too
    vi.advanceTimersByTime(1_000);
    expect(popovers()).toHaveLength(0);
  });

  test("hovering a second anchor replaces the first preview rather than stacking one on it", () => {
    mount();
    hover(anchorFor(LIVE));
    hover(anchorFor(PARTIAL));
    expect(popovers()).toHaveLength(1);
    expect(popover().dataset["thread"]).toBe(PARTIAL);
  });

  test("prose that is not an anchor previews nothing", () => {
    const { editor } = mount();
    hover(editor.querySelector<HTMLElement>("#plain-prose")!);
    expect(popovers()).toHaveLength(0);
  });

  test("an anchor with no thread behind it is silence, not an error", () => {
    // `previewFor` returning null is the honest answer for a handle the classification does not
    // know about -- a decoration painted from a doc one txn ahead of the thread list, say. Absence
    // refuses; it never substitutes an empty card.
    mount();
    expect(() => hover(anchorFor(UNKNOWN))).not.toThrow();
    expect(popovers()).toHaveLength(0);
  });
});

describe("touch has no hover", () => {
  test("a tap opens the thread directly and shows no popover", () => {
    const fixture = mount();
    tap(anchorFor(LIVE));
    expect(popovers()).toHaveLength(0);
    expect(fixture.opened).toEqual([LIVE]);
  });

  test("a tap that starts on one anchor and lifts on another opens neither", () => {
    const fixture = mount();
    anchorFor(LIVE).dispatchEvent(pointer("pointerdown", { pointerType: "touch" }));
    anchorFor(PARTIAL).dispatchEvent(pointer("pointerup", { pointerType: "touch" }));
    expect(fixture.opened).toEqual([]);
    expect(popovers()).toHaveLength(0);
  });
});

describe("the seams the wiring depends on", () => {
  test("a host inside the editor is refused at attach, not tolerated", () => {
    // The one way to reflow the prose is to be part of it. Refusing here makes that
    // unconstructible rather than a rule the next caller has to remember.
    expect(() => mount({ hostInsideEditor: true })).toThrow(/editor/i);
  });

  test("the host helper makes one host and hands the same one back", () => {
    // Same defect `comments-root.tsx` names: `render(vnode, parent)` claims a container\'s existing
    // children as excess DOM, so a helper that minted a second host on every call would let two
    // layers eat each other. Counted, not merely found -- a duplicate host is exactly what a
    // presence check cannot see.
    const chrome = document.createElement("div");
    document.body.append(chrome);
    const first = anchorPreviewHost(chrome);
    expect(first.id).toBe(ANCHOR_PREVIEW_HOST_ID);
    expect(anchorPreviewHost(chrome)).toBe(first);
    expect(chrome.querySelectorAll(`#${ANCHOR_PREVIEW_HOST_ID}`)).toHaveLength(1);
  });

  test("teardown unmounts the popover and stops listening", () => {
    const fixture = mount();
    hover(anchorFor(LIVE));
    fixture.teardown();
    expect(popovers()).toHaveLength(0);
    hover(anchorFor(LIVE));
    expect(popovers()).toHaveLength(0);
    live = null;
  });
});

// THE HOVER BRIDGE, and why it is a gate rather than a stylesheet detail.
//
// The hide rule reads `relatedTarget` so that moving the pointer ONTO the popover keeps it. That
// exception was written for a transition that could not happen: the card is placed GAP_PX below
// the anchor, so a pointer travelling down from the anchor crosses bare prose, `relatedTarget` is
// a paragraph, and the card is torn away before the reader reaches its one button. Reported from a
// real record -- "the popover disappears as soon as I reach for it with my mouse cursor".
//
// The fix spans that distance with a transparent strip belonging to the card (`.anchor-preview::before`
// in the sheet). jsdom applies no stylesheet, so the geometry itself is not assertable here -- what
// IS assertable, and what actually rots, is the number: the sheet sizes the bridge from
// `--anchor-preview-gap`, and this pins that the popover still hands that measurement over. Delete
// the custom property and the bridge silently falls back to a literal that no longer matches.
test("the popover publishes the gap it opened, so the bridge cannot drift from it", () => {
  const m = mount();
  hover(m.editor.querySelector<HTMLElement>(`[data-fixture-anchor="${LIVE}"]`)!);

  const gap = popover().style.getPropertyValue("--anchor-preview-gap");
  expect(gap).not.toBe("");
  expect(Number.parseFloat(gap)).toBeGreaterThan(0);

  // NOT ASSERTED HERE: that the card sits exactly `gap` below the anchor. jsdom gives every
  // element a zero rect, so `top` is `0 + GAP_PX` and an equality against the gap would pass for
  // reasons that have nothing to do with the popover being placed correctly. The geometry belongs
  // to a browser gate; what this file can honestly hold is that the measurement is published.
});
