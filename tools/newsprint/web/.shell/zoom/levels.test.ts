// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import {
  createLevelRouter, hashFor, levelForPassage, levelFromHash, type Level,
} from "./levels.ts";

const routers: { destroy(): void }[] = [];
afterEach(() => {
  routers.splice(0).forEach((router) => router.destroy());
  history.replaceState(null, "", "/r/?as=cc%2Fzoom");
  // Offsets outlive a router now -- they are in sessionStorage, keyed by record and level, so a
  // later test would inherit an earlier one's position on the same address.
  sessionStorage.clear();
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
    location, history: {
      get scrollRestoration() { return history.scrollRestoration; },
      set scrollRestoration(value) { history.scrollRestoration = value; },
      pushState: (_s: unknown, _t: string, url: string) => { stack.push(url); history.replaceState(null, "", url); }, back },
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    // THE REAL ONE, not a stub. Offsets are stored per record and per level so that leaving a
    // record and coming back restores where you were reading, and a record swap in this shell is
    // a page load -- so the store has to be something that survives one. Handing the fake window
    // the document's own sessionStorage is what lets a test build a SECOND router and read what
    // the first one left, which is exactly the shape of that journey.
    sessionStorage: window.sessionStorage,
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
    { kind: "people" },
    { kind: "passage", handle: "379.anVsaWFu" },
    { kind: "conversation", handle: "42.YWdlbnQ" },
    { kind: "turn", handle: "7.bmlr" },
  ];
  for (const level of levels) expect(levelFromHash(hashFor(level))).toEqual(level);

  expect(hashFor({ kind: "document" })).toBe("#");
  expect(hashFor({ kind: "people" })).toBe("#people");

  // Everything unrecognised reads as the document rather than throwing: a reader who lands on a
  // stale or hand-edited fragment must still be shown their text.
  // `#staff` AND `#staff/<seat>` ARE IN THIS LIST NOW (board row 180, 2026-09-28), not in the
  // round trip above: the staff level retired with the in-app runner, and a link somebody saved to
  // it must open their text rather than an empty page or a throw.
  for (const hash of ["", "#", "#nonsense", "#z/9", "#p/", "#p/%", "#c/%E0%A4", "#t/%GG", "#staff", "#staff/advisor%2Farchivist", "#staff/", "#staff/%", "#staff/%E0%A4", "#staff/%GG", "#staff-other", "#block-handle-from-the-old-shell"]) {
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

/*
 * THE DISTINGUISHING CASE, AND IT IS THE ONLY ONE WORTH GATING.
 *
 * A fixture that opens ONE conversation and climbs back out is green under the old depth key and
 * under the new identity key alike -- with a single sibling there is nothing for a shared slot to
 * collide with, so it proves the map exists and nothing more. This one visits TWO conversations,
 * which are both depth 2, and asserts they do not share a slot: A is left at 800 and B at 120,
 * and climbing back into A must find 800. Under `Map<number, number>` keyed on depth, B's 120
 * overwrote A's 800 and this reads 120.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting only "an offset was restored" passes under the
 * defect (120 is an offset); asserting only that the second level starts at 0 passes too (`go`
 * scrolls to 0 unconditionally). The assertion has to name WHICH offset came back, on the level
 * that did NOT write the most recent one.
 */
test("two conversations are two levels, and neither restores the other's offset", () => {
  const { router, scroll } = harness();

  scroll.set(500);
  router.go({ kind: "conversation", handle: "A.YWdlbnQ" });
  expect(scroll.get()).toBe(0);
  // Read A a long way down.
  scroll.set(800);

  router.go({ kind: "conversation", handle: "B.YWdlbnQ" });
  expect(scroll.get()).toBe(0);
  // ...and B only a little way.
  scroll.set(120);

  // Back into A. Its own offset, not the one B was left at.
  expect(router.up()).toBe(true);
  expect(router.current()).toEqual({ kind: "conversation", handle: "A.YWdlbnQ" });
  expect(scroll.get(), "A must come back to where A was read to").toBe(800);

  // ...and out to the document, which was never confused with either of them.
  expect(router.up()).toBe(true);
  expect(router.current()).toEqual({ kind: "document" });
  expect(scroll.get()).toBe(500);
});

/*
 * THE RECORD IS PART OF THE LEVEL'S IDENTITY, AND THE JOURNEY THAT PROVES IT SPANS A PAGE LOAD.
 *
 * Swapping records in this shell assigns a new URL, so the router that read record A is gone by
 * the time the reader comes back to it -- which is why an in-memory map could never answer
 * Julian's ask ("navigating back to a record ... the scroll position should be same as it was").
 * Two routers, one storage, two pathnames: the second router on `/a/` sees what the first left,
 * and the router on `/b/` at the SAME hash sees nothing at all.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting only that `/a/`'s second router restores 640
 * passes with the pathname left out of the key entirely -- `/b/` would then restore 640 too, and
 * a reader opening a record they have never scrolled would be thrown into the middle of it. The
 * negative half is the half that pins the record into the key.
 */
test("each record keeps its own place, across the load a record swap really is", () => {
  history.replaceState(null, "", "/a/?as=cc%2Fzoom");
  const first = harness();
  first.scroll.set(640);
  // Leaving the level is what writes the offset; `go` is the ordinary way to leave one.
  first.router.go({ kind: "conversation", handle: "42.YWdlbnQ" });
  first.router.destroy();

  // The reader comes back to record A -- a fresh document, a fresh router, the same address.
  history.replaceState(null, "", "/a/?as=cc%2Fzoom");
  const back = harness();
  expect(back.scroll.get(), "nothing is restored until the content that scrolls exists").toBe(0);
  back.router.restore();
  expect(back.scroll.get(), "record A remembers where it was read to").toBe(640);
  back.router.destroy();

  // ...and record B, at the very same level address, has never been read at all.
  history.replaceState(null, "", "/b/?as=cc%2Fzoom");
  const other = harness();
  other.router.restore();
  expect(other.scroll.get(), "record B has its own entry, and it is empty").toBe(0);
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

/*
 * THE MERGE GATE, AGAINST THE REAL WIRING.
 *
 * The test above proves the router's half with hand-written handlers -- useful, but it asserts a
 * PATTERN, not this slice's code. This mounts the actual `mountSelectionFloat` and registers the
 * router's Escape handler exactly as `zoom/main.ts` does, IN THE SAME ORDER: the router first, at
 * module load, and the float afterwards when the editor mounts.
 *
 * That order is the whole point. Listeners on one target fire in registration order, so a
 * bubble-phase float would run SECOND and the router would already have climbed a level. The
 * float therefore listens in the capture phase. Reverse it and this test fails, which is the only
 * reason to trust it.
 */
test("with the real float mounted, one Escape closes it and does not change level", async () => {
  const { mountSelectionFloat } = await import("./select.ts");
  document.body.innerHTML = '<div id="editor" contenteditable="true"><p>Insulin is a peptide hormone.</p></div>';
  const editorHost = document.getElementById("editor")!;
  // jsdom implements the `contenteditable` ATTRIBUTE but not the `isContentEditable` PROPERTY --
  // it reads back `undefined`, so the float's editable clause is falsy and it never opens. Real
  // browsers implement it (the running page opens the float); this is a jsdom gap, not a rule.
  Object.defineProperty(editorHost, "isContentEditable", { value: true, configurable: true });
  // ...and the range must report a box. jsdom lays nothing out, so every rect is 0x0.
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    value: () => ({ x: 10, y: 10, left: 10, top: 10, right: 90, bottom: 30, width: 80, height: 20, toJSON() {} }),
    configurable: true,
  });
  const { router } = harness();

  // The router's listener goes on FIRST, exactly as main.ts does it.
  const climbed: string[] = [];
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (router.up()) climbed.push("level");
  };
  document.addEventListener("keydown", onEscape);

  // ...and the float second, when the editor mounts.
  const float = mountSelectionFloat({
    editorHost,
    editor: () => ({ isComposing: () => false, activeMarks: () => ({}) }) as never,
    alloc: { agent: "cc/zoom", alloc: () => ["1.x"] } as never,
    openConversation: () => {},
    onRefusal: () => {},
  });

  try {
    router.go({ kind: "conversation", handle: "42.YWdlbnQ" });

    // Open the float on a real, non-collapsed selection inside the editor.
    const text = editorHost.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 7);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    expect(float.isOpen(), "the float should be open on a real selection").toBe(true);

    // ONE Escape: the float closes, the level does NOT move.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(float.isOpen()).toBe(false);
    expect(climbed, "the level must not change while a transient was open").toEqual([]);
    expect(router.current()).toEqual({ kind: "conversation", handle: "42.YWdlbnQ" });

    // The NEXT Escape climbs, because nothing is open now.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(climbed).toEqual(["level"]);
    expect(router.current()).toEqual({ kind: "document" });
  } finally {
    document.removeEventListener("keydown", onEscape);
    float.destroy();
  }
});

test("a browser pop during record arrival is painted only when the record has landed", () => {
  window.history.replaceState({ record: "r", depth: 2 }, "", "/r/zoom/#c/87.anVsaWFu");
  let suspended = false;
  const painted: Level[] = [];
  const router = createLevelRouter({ win: window, render: (level) => painted.push(level),
    suspended: () => suspended, scrollTop: () => 0, scrollTo: () => {} });
  suspended = true;
  window.history.replaceState({ record: "r", depth: 2 }, "", "/r/zoom/");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(painted).toEqual([{ kind: "conversation", handle: "87.anVsaWFu" }]);
  suspended = false;
  router.restore();
  expect(painted.at(-1)).toEqual({ kind: "document" });
  router.destroy();
});

test("a record hop leaves the real old level untouched and level pushes retain record direction", () => {
  window.history.replaceState({ record: "r", depth: 3 }, "", "/r/zoom/");
  const painted: Level[] = [];
  const scrolls: number[] = [];
  const router = createLevelRouter({ win: window, render: (level) => painted.push(level),
    scrollTop: () => 321, scrollTo: (top) => scrolls.push(top) });
  router.go({ kind: "conversation", handle: "87.anVsaWFu" });
  expect(window.history.state).toMatchObject({ record: "r", depth: 3 });
  const count = painted.length;
  window.history.replaceState({ record: "other", depth: 4 }, "", "/other/zoom/");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(painted).toHaveLength(count);
  expect(scrolls).toEqual([0]);
  router.destroy();
  expect(window.sessionStorage.getItem("zoom:offset:/r/zoom/ #c/87.anVsaWFu")).toBe("321");
});

for (const branch of [false, true]) test(`returning directly to the record restores its scroll (branch: ${branch})`, () => {
  const { router, scroll } = harness();
  scroll.set(1234);
  router.go({ kind: "conversation", handle: "thread" });
  if (branch) router.go({ kind: "turn", handle: "reply" });
  scroll.set(80);
  router.go({ kind: "document" });
  expect(router.current()).toEqual({ kind: "document" });
  expect(scroll.get()).toBe(1234);
});


test("walk 2: the router owns restoration; browser history cannot overwrite its offset", () => {
  const { router } = harness();
  expect(history.scrollRestoration).toBe("manual");
  router.destroy();
});
for (const [parent, child] of [
  [{ kind: "document" }, { kind: "passage", handle: "p" }],
  [{ kind: "document" }, { kind: "conversation", handle: "c" }],
  [{ kind: "conversation", handle: "c" }, { kind: "turn", handle: "t" }],
] as const) test(`walk 2: ${parent.kind} ↔ ${child.kind} keeps three distinct readings`, () => {
  const { router, scroll } = harness();
  router.go(parent);
  scroll.set(320);
  const before = scroll.get();
  router.go(child);
  scroll.set(730);
  const inside = scroll.get();
  router.up();
  expect([before, inside, scroll.get()]).toEqual([320, 730, 320]);
});


test("unencodable text falls back to the document", () => {
  expect(hashFor({ kind: "passage", handle: "\uD800" })).toBe("#");
  expect(hashFor({ kind: "conversation", handle: "\uD800" })).toBe("#");
});

test("a direct thread link climbs to its conversation without leaving the record", () => {
  history.replaceState(null, "", "/r/#t/child");
  const paint = vi.fn(), scrollTo = vi.fn();
  const router = createLevelRouter({ win: window, render: paint, scrollTop: () => 20, scrollTo });
  routers.push(router);
  router.up({ kind: "conversation", handle: "parent" });
  expect(location.hash).toBe("#c/parent");
  expect(router.current()).toEqual({ kind: "conversation", handle: "parent" });
  expect(scrollTo).toHaveBeenCalledWith(0);
});
