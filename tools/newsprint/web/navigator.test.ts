// @vitest-environment jsdom
import { test, expect } from "vitest";
import { createRecordNavigator } from "./navigator.ts";

const clickOn = (over: Partial<MouseEvent> = {}): MouseEvent =>
  new MouseEvent("click", { button: 0, bubbles: true, cancelable: true, ...over });

const harness = () => {
  const went: string[] = [];
  const restored: string[] = [];
  const armed: (string | null)[] = [];
  let mounted = "meki";
  const nav = createRecordNavigator({
    browser: window,
    mounted: () => mounted,
    go: async (name) => { went.push(name); mounted = name; },
    restorePassage: (h) => { restored.push(h); },
    suppressNextHashChange: (h) => { armed.push(h); },
  });
  nav.start();
  return { nav, went, restored, armed, mountedNow: () => mounted };
};

test("a plain left-click is handled here, and the page is not asked to reload", () => {
  const h = harness();
  const event = clickOn();
  expect(h.nav.clicked(event, "margin")).toBe(true);
  expect(event.defaultPrevented, "the browser must not also navigate").toBe(true);
  expect(h.went).toEqual(["margin"]);
  h.nav.destroy();
});

// THE HALF THAT BREAKS SILENTLY. A naive interception swallows every click, and nobody notices
// until they middle-click a row a month later and get nothing. One assertion per modifier, so a
// failure names which one regressed.
test.each([
  ["meta", { metaKey: true }],
  ["ctrl", { ctrlKey: true }],
  ["shift", { shiftKey: true }],
  ["alt", { altKey: true }],
  ["middle button", { button: 1 }],
])("a %s click is left to the browser", (_label, over) => {
  const h = harness();
  const event = clickOn(over);
  expect(h.nav.clicked(event, "margin")).toBe(false);
  expect(event.defaultPrevented).toBe(false);
  expect(h.went).toEqual([]);
  h.nav.destroy();
});

test("the pushed URL carries the seat, asserted on the URL itself", () => {
  window.history.replaceState(null, "", "/meki/?as=julian");
  const h = harness();
  h.nav.clicked(clickOn(), "margin");
  // ASSERTED ON THE STRING, not on downstream behaviour: a dropped `?as=` re-seats the reader
  // silently, and a behavioural check passes against a default that happens to match.
  expect(window.location.pathname).toBe("/margin/");
  expect(window.location.search).toBe("?as=julian");
  h.nav.destroy();
});

// THE GATE THAT JUSTIFIES THIS SLICE GOING FIRST. The same handle string is live in two records,
// so a Back that crosses a record boundary must not restore the previous record's fragment into
// the new one -- it would resolve, and it would be the wrong paragraph.
test("a Back across records does not restore the other record's passage", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#12.anVsaWFu");
  const h = harness();
  h.nav.clicked(clickOn(), "margin");
  await Promise.resolve();
  h.restored.length = 0;

  // Back to meki, whose URL still carries #12.anVsaWFu -- a handle that also exists in margin.
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#12.anVsaWFu");
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  await Promise.resolve(); await Promise.resolve();

  expect(h.mountedNow(), "Back must land on the record it came from").toBe("meki");
  expect(h.restored, "and only then may the fragment be restored, into its own record")
    .toEqual(["12.anVsaWFu"]);
  h.nav.destroy();
});

// THE SECOND HALF OF THE SAME RULE, AND THE ONLY THING THAT COVERS THE `mounted() === name`
// CHECK. The test above proves the ORDER (restore after the swap, never before) and passes with
// or without that check, because its `go` always arrives where it was sent. This one takes the
// case the check exists for: a swap that is overtaken. The pop asks for `meki`, a faster
// navigation lands `other` first, and the fragment sitting on the URL is `meki`'s -- a handle
// that resolves in `other` too, and is the wrong paragraph there.
test("a swap that was overtaken restores nothing -- the fragment belongs to the record that lost", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#12.anVsaWFu");
  const restored: string[] = [];
  let mounted = "margin";
  const nav = createRecordNavigator({
    browser: window,
    mounted: () => mounted,
    // The swap runs, and something faster replaces it before this resolves.
    go: async (name) => { mounted = name; await Promise.resolve(); mounted = "other"; },
    restorePassage: (h) => { restored.push(h); },
    suppressNextHashChange: () => {},
  });
  nav.start();
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  expect(restored, "meki's fragment must not land in the record that replaced meki").toEqual([]);
  nav.destroy();
});

// AND THE ORDER ITSELF, which neither test above can see. Both of them observe only the handle
// that came back, and a restore hoisted above the swap pushes the same string -- so the record it
// was aimed at is recorded beside it.
test("the fragment is restored after the swap, into the record that arrived", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#12.anVsaWFu");
  const seen: string[] = [];
  let mounted = "margin";
  const nav = createRecordNavigator({
    browser: window,
    mounted: () => mounted,
    go: async (name) => { mounted = name; },
    restorePassage: (h) => { seen.push(`${h} into ${mounted}`); },
    suppressNextHashChange: () => {},
  });
  nav.start();
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  await Promise.resolve(); await Promise.resolve();
  expect(seen, "restored before the swap, this reads `into margin` -- the record being left")
    .toEqual(["12.anVsaWFu into meki"]);
  nav.destroy();
});

test("a popstate naming the mounted record restores in place, without swapping", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#7.anVsaWFu");
  const h = harness();
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  await Promise.resolve();
  expect(h.went, "same record: nothing to swap").toEqual([]);
  expect(h.restored).toEqual(["7.anVsaWFu"]);
  h.nav.destroy();
});

// THE PROTOCOL BETWEEN THE TWO OWNERS (ruling R4). Task 1 took `popstate` away from
// `passage-hash.ts` but the paired `hashchange` still lands there, and unarmed it is read as a
// fresh arrival and acted on twice.
test("taking a popstate arms the passage coordinator against the hashchange that follows it", () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#7.anVsaWFu");
  const h = harness();
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  expect(h.armed, "the guard is armed with the fragment the traversal landed on")
    .toEqual(["7.anVsaWFu"]);
  h.nav.destroy();
});

test("canGoBack is false at the start of a session and true after a navigation", () => {
  const h = harness();
  expect(h.nav.canGoBack()).toBe(false);
  h.nav.clicked(clickOn(), "margin");
  expect(h.nav.canGoBack()).toBe(true);
  h.nav.destroy();
});

// RULING R10. THREE WRITERS PUSH ONTO THIS STACK AND TWO OF THEM PUSHED `null`:
// `passage-hash.ts`'s `followLink` and `main.ts`'s `navigateToPassage` on a notification -- and
// the boot entry carries no state at all. Reading "no record in this state" as "the record on
// screen" is the exact wrong-paragraph restore this file exists to prevent, arrived at from the
// other side: boot `/meki/`, follow a passage link, click the `margin` row, press Back, and the
// entry underneath is null-state at `/meki/#7.x` while `margin` is mounted.
test("a popstate with no record in its state is attributed by the URL, not assumed to be mounted", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian");
  const h = harness();
  h.nav.clicked(clickOn(), "margin");
  await Promise.resolve();
  h.restored.length = 0;

  // Back onto a null-state entry: a passage link's push, or the boot entry itself.
  window.history.replaceState(null, "", "/meki/?as=julian#7.anVsaWFu");
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  await Promise.resolve(); await Promise.resolve();

  expect(h.mountedNow(), "the URL names meki, so meki is what must be on screen").toBe("meki");
  expect(h.restored, "and only then is the fragment restored, into the record it belongs to")
    .toEqual(["7.anVsaWFu"]);
  h.nav.destroy();
});

// THE OTHER HALF OF R10: stamp the entry that is already there, so the first Back is
// attributable without having to fall back to the URL at all.
test("start() stamps the record onto an entry that carries none", () => {
  window.history.replaceState(null, "", "/meki/?as=julian");
  const h = harness();
  expect((window.history.state as { record?: string } | null)?.record).toBe("meki");
  h.nav.destroy();
});

test("start() leaves an entry that already names a record alone", () => {
  window.history.replaceState({ record: "elsewhere" }, "", "/meki/?as=julian");
  const h = harness();
  expect(
    (window.history.state as { record?: string } | null)?.record,
    "the stamp fills a gap; it does not overrule an entry that has already been attributed",
  ).toBe("elsewhere");
  h.nav.destroy();
});

// AND THE ENTRY THAT CANNOT BE ATTRIBUTED AT ALL -- pushed by whatever the tab was showing
// before this page. There is nothing to swap to, and the fragment on it belongs to nobody this
// page can name, so it is no ground for a restore either.
test("a pop onto an entry that names no record restores nothing", () => {
  const h = harness();
  window.history.replaceState(null, "", "/?as=julian#7.anVsaWFu");
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  expect(h.went, "nothing to swap to").toEqual([]);
  expect(h.restored, "an entry this cannot attribute is no ground for a restore").toEqual([]);
  h.nav.destroy();
});

// WHAT A UNIT TEST CAN HONESTLY ASSERT. An earlier draft of this compared a page-lifetime object
// to itself -- `expect(pageFurniture).toBe(pageFurniture)` -- which cannot fail and therefore
// proves nothing while reading as covered. The navigator's side of "does not reload" is that it
// never asks the browser to leave, so the browser is a FAKE here and the assertion is on it.
// A spy-or-throw proof fails under jsdom's unimplemented navigation for reasons unrelated to the
// assertion; this fake makes the failure mean what it says.
test("a navigation swaps the record and never asks the browser to leave", async () => {
  const left: string[] = [];
  const fakeBrowser = {
    location: {
      href: "http://x/meki/?as=julian",
      get hash() { return ""; },
      assign: (url: string) => { left.push(url); },
    },
    history: {
      state: null,
      pushState: () => {},
      replaceState: () => {},
      back: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Window;

  const built: object[] = [];
  let mounted = "meki";
  let recordSession = {};
  const nav = createRecordNavigator({
    browser: fakeBrowser,
    mounted: () => mounted,
    go: async (name) => { mounted = name; recordSession = {}; built.push(recordSession); },
    restorePassage: () => {},
    suppressNextHashChange: () => {},
  });
  nav.start();
  const sessionBefore = recordSession;

  nav.clicked(new MouseEvent("click", { button: 0, cancelable: true }), "margin");
  await Promise.resolve();

  expect(mounted, "the record swapped").toBe("margin");
  expect(recordSession, "and its session was rebuilt").not.toBe(sessionBefore);
  expect(built.length, "exactly one new session, not one per listener").toBe(1);
  expect(left, "a reload was never requested -- this is the whole claim of the slice").toEqual([]);
  nav.destroy();
});
