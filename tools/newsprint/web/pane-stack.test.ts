// @vitest-environment jsdom
//
// THE RIGHT PANE IS ONE NAVIGATION STACK WITH THREE ROOTS.
//
// This is the structural idea the three-pane chrome follows from, and it is worth stating what it
// rules OUT, because that is where the design earns its keep: three panels each inventing their
// own navigation. Under that shape, "a comment in the Comments list opens that thread" and "a
// block clicked in the document scopes the Changes list" are two features with two headers, two
// close controls and two ideas of what going back means. Under this one they are the same
// gesture, and the header is written once.
//
// If a root renders its own title or its own close control, this slice has failed. GATE 2 and
// GATE 3 below are what say so out loud.
import { afterEach, describe, expect, test } from "vitest";
import { h } from "preact";
import {
  CLOSED,
  close,
  openRoot,
  pop,
  push,
  PANE_STACK_HOST_ID,
  renderPaneStackHeader,
  rootOf,
  showRoot,
  titleOf,
  topOf,
  type PaneStackState,
} from "./pane-stack.tsx";

afterEach(() => {
  document.body.replaceChildren();
});

describe("the reducer", () => {
  test("closed is the empty stack, and there is no other closed", () => {
    // A separate `open: boolean` beside the frames is two representations of one fact, and they
    // drift: the pane would be able to be open with nothing in it, or shut with a stack behind
    // it. Depth IS openness.
    expect(CLOSED.frames).toEqual([]);
    expect(rootOf(CLOSED)).toBeNull();
    expect(topOf(CLOSED)).toBeNull();
  });

  test("opening a root replaces the stack, so only one root is ever open", () => {
    const changes = openRoot(CLOSED, "changes");
    expect(rootOf(changes)).toBe("changes");

    const comments = openRoot(changes, "comments");
    expect(rootOf(comments)).toBe("comments");
    // GATE 2's model half: not "comments is on top of changes" -- changes is GONE.
    expect(comments.frames).toHaveLength(1);
  });

  test("opening the root that is already at the bottom closes the pane", () => {
    // The masthead buttons toggle. Pressing Changes while Changes is open is the reader saying
    // "I am done with this", not "show it to me again".
    const open = openRoot(CLOSED, "changes");
    expect(openRoot(open, "changes")).toEqual(CLOSED);
  });

  test("opening the same root from a DEPTH returns to that root rather than closing", () => {
    // The case a naive toggle gets wrong. Two frames deep in Comments, pressing Comments means
    // "back to the list" -- closing the pane there would throw away the reader's place for a
    // gesture that reads like a step, not an exit.
    const deep = push(openRoot(CLOSED, "comments"), { kind: "thread", root: "comments", handle: "c1" });
    expect(deep.frames).toHaveLength(2);
    const back = openRoot(deep, "comments");
    expect(back.frames).toHaveLength(1);
    expect(rootOf(back)).toBe("comments");
  });

  test("push deepens and pop returns, and popping the root closes nothing", () => {
    const list = openRoot(CLOSED, "comments");
    const thread = push(list, { kind: "thread", root: "comments", handle: "c1" });
    expect(topOf(thread)).toEqual({ kind: "thread", root: "comments", handle: "c1" });
    expect(pop(thread)).toEqual(list);
    // A pane at depth 0 has no `back` control at all, so this should never be reached -- and if
    // it is, it must not silently become a close.
    expect(pop(list)).toEqual(list);
    expect(pop(CLOSED)).toEqual(CLOSED);
  });

  test("a pushed frame keeps its root, so the header knows where back goes", () => {
    const thread = push(openRoot(CLOSED, "comments"), { kind: "thread", root: "comments", handle: "c1" });
    expect(rootOf(thread)).toBe("comments");
  });

  test("close empties the stack whatever its depth", () => {
    const deep = push(
      push(openRoot(CLOSED, "comments"), { kind: "thread", root: "comments", handle: "c1" }),
      { kind: "block", root: "comments", handle: "b1", label: "a block" },
    );
    expect(deep.frames).toHaveLength(3);
    expect(close()).toEqual(CLOSED);
  });

  test("pushing the frame already on top is not a second copy of it", () => {
    // Clicking the same comment twice, or a repaint re-issuing the same open, must not build a
    // stack of identical frames the reader then has to `back` through one at a time.
    const thread = push(openRoot(CLOSED, "comments"), { kind: "thread", root: "comments", handle: "c1" });
    expect(push(thread, { kind: "thread", root: "comments", handle: "c1" })).toEqual(thread);
    expect(push(thread, { kind: "thread", root: "comments", handle: "c2" }).frames).toHaveLength(3);
  });
});

describe("showRoot is not a toggle", () => {
  // THE DEFECT THIS EXISTS FOR, found in a browser: clicking a lane mark scopes the Changes pane
  // to that block, and it routed through `openRoot` -- so doing it while Changes was already open
  // CLOSED the pane. A re-scope that dismissed the thing it was re-scoping.
  test("showing the root already showing changes nothing", () => {
    const open = openRoot(CLOSED, "changes");
    expect(showRoot(open, "changes")).toEqual(open);
    expect(rootOf(showRoot(open, "changes"))).toBe("changes");
  });

  test("showing it from a depth returns to the root, so a re-scope lands on the list", () => {
    const deep = push(openRoot(CLOSED, "changes"), {
      kind: "block", root: "changes", handle: "b1", label: "a block",
    });
    expect(showRoot(deep, "changes").frames).toHaveLength(1);
  });

  test("showing another root replaces the stack, exactly as opening one does", () => {
    expect(showRoot(openRoot(CLOSED, "comments"), "changes")).toEqual(openRoot(CLOSED, "changes"));
  });

  test("the toggle still toggles -- the two verbs stay different", () => {
    const open = openRoot(CLOSED, "changes");
    expect(openRoot(open, "changes")).toEqual(CLOSED);
    expect(showRoot(open, "changes")).not.toEqual(CLOSED);
  });
});

describe("the title", () => {
  test("names the root at depth 0 and the destination below it", () => {
    expect(titleOf(openRoot(CLOSED, "changes"))).toBe("Changes");
    expect(titleOf(openRoot(CLOSED, "comments"))).toBe("Threads");
    expect(titleOf(openRoot(CLOSED, "notifications"))).toBe("Notifications");
    expect(titleOf(push(openRoot(CLOSED, "comments"), {
      kind: "block", root: "changes", handle: "b1", label: "the epoch-mismatch row",
    }))).toBe("the epoch-mismatch row");
  });

  test("a thread frame is titled Thread, not by a handle nobody can read", () => {
    expect(titleOf(push(openRoot(CLOSED, "comments"), {
      kind: "thread", root: "comments", handle: "63.anVsaWFu",
    }))).toBe("Thread");
  });

  test("the closed stack has no title to give", () => {
    expect(titleOf(CLOSED)).toBeNull();
  });
});

// -----------------------------------------------------------------------------------------
// THE HEADER. One, for every root and every depth.
// -----------------------------------------------------------------------------------------
const header = (state: PaneStackState, handlers: { onBack?: () => void; onClose?: () => void } = {}) => {
  const host = document.createElement("aside");
  document.body.append(host);
  renderPaneStackHeader(host, state, {
    onBack: handlers.onBack ?? (() => {}),
    onClose: handlers.onClose ?? (() => {}),
  });
  return host;
};

describe("GATE 3: the header is [back] Title [close], once", () => {
  test("depth 0 offers no back control", () => {
    const host = header(openRoot(CLOSED, "comments"));
    expect(host.querySelectorAll("#pane-stack-header")).toHaveLength(1);
    expect(host.querySelector(".pane-stack-title")?.textContent).toBe("Threads");
    expect(host.querySelector(".pane-stack-back")).toBeNull();
    expect(host.querySelector(".pane-stack-close")).not.toBeNull();
  });

  test("a pushed frame gains back, and back names where it returns to", () => {
    const host = header(push(openRoot(CLOSED, "comments"), {
      kind: "thread", root: "comments", handle: "c1",
    }));
    const back = host.querySelector(".pane-stack-back")!;
    expect(back.getAttribute("aria-label")).toBe("Back to Threads");
  });

  test("the same header CHROME serves every root -- there is no per-root header logic", () => {
    // The gate for the one structural idea. If a root ever grows its own header, two of these
    // shapes stop matching, and that is the failure this asserts rather than describes.
    const shapes = (["changes", "comments", "notifications"] as const).map((root) => {
      const host = header(openRoot(CLOSED, root));
      return [...host.querySelectorAll(".pane-stack-bar > *")].map((el) => el.className);
    });
    expect(shapes[0]).toEqual(shapes[1]);
    expect(shapes[1]).toEqual(shapes[2]);
    expect(shapes[0]).toEqual(["pane-stack-title", "pane-stack-close"]);
  });

  test("a frame's slots ADD to the header; they never replace its chrome", () => {
    // Slots are how a thread contributes its resolve control and the Threads root its tabs,
    // WITHOUT drawing a header of its own -- which is what it used to do, leaving the reader
    // looking at two titles and two closes with the stack's own header stranded below the body.
    const host = document.createElement("aside");
    document.body.append(host);
    renderPaneStackHeader(
      host,
      push(openRoot(CLOSED, "comments"), { kind: "thread", root: "comments", handle: "c1" }),
      { onBack: () => {}, onClose: () => {} },
      { actions: h("button", { className: "pane-action" }, "resolve"), tabs: h("span", { className: "t" }, "tabs") },
    );

    expect([...host.querySelectorAll(".pane-stack-bar > *")].map((el) => el.className))
      .toEqual(["pane-stack-back", "pane-stack-title", "pane-stack-actions", "pane-stack-close"]);
    expect(host.querySelectorAll(".pane-stack-tabs")).toHaveLength(1);
    // ONE close and ONE title, whatever a frame hands in. A slot that could displace them would
    // be a header a frame draws, wearing a different name.
    expect(host.querySelectorAll(".pane-stack-close")).toHaveLength(1);
    expect(host.querySelectorAll(".pane-stack-title")).toHaveLength(1);
  });

  test("the header sits FIRST in the pane, however many other hosts prepend themselves", () => {
    // The defect, observed on the real page: `pane.ts`'s `bodyHost` also prepends, so whichever
    // ran last won and the header rendered BELOW the thread body -- reading as a second footer
    // above the composer. The host re-asserts its position instead of hoping about call order.
    const pane = document.createElement("aside");
    document.body.append(pane);
    renderPaneStackHeader(pane, openRoot(CLOSED, "comments"), { onBack: () => {}, onClose: () => {} });
    const body = document.createElement("div");
    body.id = "pane-body";
    pane.prepend(body);
    expect(pane.firstElementChild?.id, "another caller prepended in front of it").toBe("pane-body");

    renderPaneStackHeader(pane, openRoot(CLOSED, "comments"), { onBack: () => {}, onClose: () => {} });
    expect(pane.firstElementChild?.id, "the next render must take the top back").toBe(PANE_STACK_HOST_ID);
    expect(pane.querySelectorAll(`#${PANE_STACK_HOST_ID}`), "and not by minting a second host")
      .toHaveLength(1);
  });

  test("its controls call back and close, and Escape is named on close", () => {
    const calls: string[] = [];
    const host = header(
      push(openRoot(CLOSED, "comments"), { kind: "thread", root: "comments", handle: "c1" }),
      { onBack: () => calls.push("back"), onClose: () => calls.push("close") },
    );
    host.querySelector<HTMLButtonElement>(".pane-stack-back")!.click();
    host.querySelector<HTMLButtonElement>(".pane-stack-close")!.click();
    expect(calls).toEqual(["back", "close"]);
    // GATE 8's home for Escape moves here from the changes pane's own header.
    const close = host.querySelector(".pane-stack-close")!;
    expect(close.getAttribute("aria-keyshortcuts")).toBe("Escape");
    expect(close.getAttribute("data-shortcut-home")).toBe("close");
  });

  test("a closed stack renders no header at all", () => {
    const host = header(CLOSED);
    expect(host.querySelector("#pane-stack-header")).toBeNull();
  });

  test("the header survives a re-render as ONE element, not two", () => {
    // Cardinality on repaint: `querySelector` prefers the first match, so a header that is
    // appended rather than reconciled would go unnoticed by every assertion above.
    const host = header(openRoot(CLOSED, "changes"));
    renderPaneStackHeader(host, openRoot(CLOSED, "comments"), { onBack: () => {}, onClose: () => {} });
    expect(host.querySelectorAll("#pane-stack-header")).toHaveLength(1);
    expect(host.querySelector(".pane-stack-title")?.textContent).toBe("Threads");
  });
});
