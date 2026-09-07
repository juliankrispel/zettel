// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import {
  createLevelRouter, depthOf, hashFor, levelForPassage, levelFromHash, type Level,
} from "./levels.ts";

const routers: { destroy(): void }[] = [];
afterEach(() => {
  routers.splice(0).forEach((router) => router.destroy());
  history.replaceState(null, "", "/r/?as=cc%2Fzoom");
});

/**
 * jsdom implements pushState and popstate but never fires popstate for `history.back()` in the
 * same tick, so the router's own listener is driven explicitly here. `back()` is stubbed to move
 * a real stack, which is what makes "Escape at Level 0 does nothing" observable at all: the
 * assertion is that this stub was NOT called.
 */
const harness = () => {
  const stack: string[] = [location.hash || "#"];
  const back = vi.fn(() => {
    if (stack.length <= 1) return;
    stack.pop();
    history.replaceState(null, "", stack[stack.length - 1]);
    win.dispatchEvent(new PopStateEvent("popstate"));
  });
  const win = {
    location, history: { pushState: (_s: unknown, _t: string, url: string) => { stack.push(url); history.replaceState(null, "", url); }, back },
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
  } as unknown as Window;
  const painted: Level[] = [];
  let top = 0;
  const router = createLevelRouter({
    win,
    render: (level) => { painted.push(level); },
    scrollTop: () => top,
    scrollTo: (next) => { top = next; },
  });
  routers.push(router);
  return { router, painted, back, scroll: { get: () => top, set: (n: number) => { top = n; } } };
};

test("a level round-trips through its hash, and an unreadable hash is the document", () => {
  const levels: Level[] = [
    { kind: "document" },
    { kind: "passage", handle: "379.anVsaWFu" },
    { kind: "conversation", handle: "42.YWdlbnQ" },
    { kind: "turn", handle: "7.bmlr" },
  ];
  for (const level of levels) expect(levelFromHash(hashFor(level))).toEqual(level);

  expect(hashFor({ kind: "document" })).toBe("#");
  expect(depthOf(levels[0]!)).toBe(0);
  expect(depthOf(levels[3]!)).toBe(3);

  // Everything unrecognised reads as the document rather than throwing: a reader who lands on a
  // stale or hand-edited fragment must still be shown their text.
  for (const hash of ["", "#", "#nonsense", "#z/9", "#p/", "#block-handle-from-the-old-shell"]) {
    expect(levelFromHash(hash), hash).toEqual({ kind: "document" });
  }
});

test("a handle needing escaping survives the round trip", () => {
  const level: Level = { kind: "conversation", handle: "12.YWdlbnQvc2Vzc2lvbg#/?" };
  expect(levelFromHash(hashFor(level))).toEqual(level);
});

test("one conversation on a passage skips Level 1; several do not; none is not a door", () => {
  expect(levelForPassage("blk", ["only"])).toEqual({ kind: "conversation", handle: "only" });
  expect(levelForPassage("blk", ["a", "b"])).toEqual({ kind: "passage", handle: "blk" });
  expect(levelForPassage("blk", [])).toBeNull();
});

test("going down pushes history and coming back restores that level's scroll offset", () => {
  const { router, painted, scroll } = harness();
  expect(painted).toEqual([{ kind: "document" }]);

  scroll.set(820);
  router.go({ kind: "conversation", handle: "42.YWdlbnQ" });
  expect(location.hash).toBe("#c/42.YWdlbnQ");
  expect(router.current()).toEqual({ kind: "conversation", handle: "42.YWdlbnQ" });
  // A new level starts at the top; inheriting the previous page's offset is how a zoom lands
  // mid-conversation for no reason.
  expect(scroll.get()).toBe(0);

  scroll.set(140);
  expect(router.up()).toBe(true);
  expect(router.current()).toEqual({ kind: "document" });
  expect(scroll.get()).toBe(820);
  expect(painted.at(-1)).toEqual({ kind: "document" });
});

// THE RULING'S MERGE GATE. W9: "Escape dismisses exactly one layer, innermost first, and does not
// reach past it." The float is position:fixed on document.body, so it is NOT a DOM ancestor of the
// focused editor and can never see a bubbling Escape -- it listens on the document instead, and
// the handshake that keeps the two in order is `defaultPrevented`. Both halves are asserted: the
// float consumes the first Escape and the LEVEL DOES NOT CHANGE, then the second changes it.
test("Escape with a transient open closes the transient, not the level", () => {
  const { router } = harness();
  router.go({ kind: "conversation", handle: "42.YWdlbnQ" });

  const closed: string[] = [];
  let floatOpen = true;
  const onFloatEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !floatOpen) return;
    event.preventDefault();
    floatOpen = false;
    closed.push("float");
  };
  const onRouterEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (router.up()) closed.push("level");
  };
  document.addEventListener("keydown", onFloatEscape);
  document.addEventListener("keydown", onRouterEscape);
  try {
    const escape = () => document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );

    escape();
    expect(closed).toEqual(["float"]);
    expect(router.current()).toEqual({ kind: "conversation", handle: "42.YWdlbnQ" });

    escape();
    expect(closed).toEqual(["float", "level"]);
    expect(router.current()).toEqual({ kind: "document" });
  } finally {
    document.removeEventListener("keydown", onFloatEscape);
    document.removeEventListener("keydown", onRouterEscape);
  }
});

// THE INVERSE, ALSO A MERGE GATE. Without this, `up()` at the document would call history.back()
// and walk the reader out of the record entirely -- to whatever page they were on before it.
// Asserting only "the level is still the document" would pass even then, because leaving the
// record does not change this router's idea of the level. So the assertion is on `back` itself.
test("Escape at Level 0 with nothing open does nothing at all", () => {
  const { router, painted, back, scroll } = harness();
  scroll.set(300);

  expect(router.up()).toBe(false);
  expect(back).not.toHaveBeenCalled();
  expect(router.current()).toEqual({ kind: "document" });
  expect(painted).toEqual([{ kind: "document" }]);
  expect(scroll.get()).toBe(300);
});

test("the back button is the same act as Escape, and restores the same offset", () => {
  const { router, back, scroll } = harness();
  scroll.set(500);
  router.go({ kind: "passage", handle: "blk" });
  expect(scroll.get()).toBe(0);

  back();
  expect(router.current()).toEqual({ kind: "document" });
  expect(scroll.get()).toBe(500);
});
