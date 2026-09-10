// @vitest-environment jsdom
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRecordNavigator, type RecordNavigator } from "./navigator.ts";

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
    historyMoved: () => {},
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
    historyMoved: () => {},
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
    historyMoved: () => {},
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
    historyMoved: () => {},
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

// ---- the control, and the signal it is painted from ------------------------
//
// The window this page runs in has NO BROWSER CHROME -- no address bar, no Back button -- which
// is why "I click a graph link in a doc and I can't easily go back to where I came from" was a
// real report even while the history stack was being written correctly the whole time. The
// masthead control is the only way back a reader has, so what it says has to be true at every
// instant, not merely at the instants something happens to repaint it.

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 20); });

// A COUNTER CANNOT ANSWER THIS, and the first version tried. `canGoBack` was `depth > 0` with
// `depth` decremented on every `popstate` -- and a `popstate` is the same event whether the
// reader went back or forward, so one Back followed by one Forward read as two steps back. The
// control then vanished at exactly the moment Back was available again. The answer has to come
// from WHERE IN THE STACK the current entry sits, which only the entry itself can carry: this
// traverses for real (jsdom implements `back`/`forward` and fires `popstate` for both) rather
// than hand-dispatching an event, because the direction is the whole subject.
test("Back then Forward leaves the control offered -- a pop is not always a step backwards", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian");
  const h = harness();
  expect(h.nav.canGoBack(), "nothing behind us at the start of a session").toBe(false);

  h.nav.clicked(clickOn(), "margin");
  await settle();
  expect(h.nav.canGoBack(), "one navigation deep, back is available").toBe(true);

  window.history.back();
  await settle();
  expect(h.mountedNow(), "the traversal swapped the record").toBe("meki");
  expect(h.nav.canGoBack(), "back at the entry this session started on").toBe(false);

  window.history.forward();
  await settle();
  expect(h.mountedNow(), "and forward swapped it back").toBe("margin");
  expect(h.nav.canGoBack(), "forward put an entry behind us again").toBe(true);
  h.nav.destroy();
});

// PAINTED WHEREVER THE ANSWER CAN CHANGE, WHICH IS NOT WHERE THE RECORD CHANGES. A paint hung off
// the swap alone misses the pop that lands on the same record (clicking the row you are already
// in pushes an entry, and the Back off it swaps nothing), so the navigator says when the stack
// moved and the page decides what to draw.
test("the back control appears only when there is somewhere to go, and is painted without being asked", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian");
  const host = document.createElement("button");
  document.body.append(host);
  let mounted = "meki";
  const nav: RecordNavigator = createRecordNavigator({
    browser: window,
    mounted: () => mounted,
    go: async (name) => { mounted = name; },
    restorePassage: () => {},
    suppressNextHashChange: () => {},
    historyMoved: () => { host.hidden = !nav.canGoBack(); },
  });
  nav.start();
  host.hidden = !nav.canGoBack();
  expect(host.hidden, "nothing to go back to at the start of a session").toBe(true);

  nav.clicked(clickOn(), "margin");
  expect(host.hidden, "one navigation deep, back is offered -- painted by the push itself").toBe(false);

  window.history.back();
  await settle();
  expect(host.hidden, "and taken away again by the traversal, with nothing else asking").toBe(true);

  nav.destroy();
  host.remove();
});

// THE MARKUP, AND THE ONE RULE THAT MAKES `hidden` MEAN ANYTHING. `.masthead-back` sets a
// `display`, and an author `display` at equal specificity beats the user-agent sheet's
// `[hidden] { display: none }` -- so without the `[hidden]` rule of its own the control is
// painted at every instant and the `hidden` property everything above sets is decorative.
test("the back control sits in the masthead's local controls and honours `hidden`", () => {
  const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");
  const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

  const controls = /<div class="masthead-local-controls">[\s\S]*?<\/div>\s*<\/header>/.exec(html)?.[0] ?? "";
  expect(controls, "the masthead's local controls must be findable in index.html").not.toBe("");
  expect(controls, "the control belongs beside the other reader-local chrome").toContain('id="go-back"');
  expect(controls, "and ships hidden: at boot there is nowhere to go")
    .toMatch(/id="go-back"[\s\S]{0,200}?\shidden\b/);
  expect(controls, "the glyph is an arrow, so the control needs a name of its own")
    .toContain('aria-label="Back to the previous record"');

  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const button = document.createElement("button");
  button.className = "masthead-back";
  button.hidden = true;
  document.body.append(button);
  expect(getComputedStyle(button).display, "`hidden` must actually take the control off the page")
    .toBe("none");
  button.hidden = false;
  expect(getComputedStyle(button).display, "and offered, it is the flex box the glyph is centred in")
    .toBe("inline-flex");
  style.remove();
  button.remove();
});

// ---- the stamp and the URL are one name, not two ---------------------------
//
// FINAL WHOLE-BRANCH REVIEW, F2. This file's own header records the URL half of this bug being
// fixed by adopting `hrefFor`; the state stamp beside it kept the RAW name, which is the same bug
// one line over. `hrefFor` filters empty segments and `currentDocumentName` filters them again,
// so for the one name shape this repo designs for -- an absolute path, which `candidatesFor`
// produces as its last-resort candidate and which `backlinks-view.test.ts` and
// `documents-pane.test.ts` both gate -- `/a/m` goes in and `a/m` comes back.
//
// `main.ts`'s `mounted()` is that round trip (`requireDocumentName(new URL(base).pathname)`), so
// a raw stamp can never equal it, and every comparison downstream fails silently: the pop takes
// the SWAP branch for a record already mounted, and `goToRecord`'s `attentionRecord !== name`
// fires on every navigation to such a record.
test("a name that is an absolute path is stamped in the same form the page will report", () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian");
  const h = harness();
  h.nav.clicked(clickOn(), "/Users/j/deep/margin");

  // The URL is what it always was -- no leading empty segment, no protocol-relative row.
  expect(window.location.pathname).toBe("/Users/j/deep/margin/");
  // THE STAMP MATCHES IT. This is the assertion the branch was missing: the two used to be
  // `/Users/j/deep/margin` and `Users/j/deep/margin`, which compare unequal forever.
  expect((window.history.state as { record?: string } | null)?.record).toBe("Users/j/deep/margin");
  // AND `go` IS TOLD THE SAME NAME, which is what makes `goToRecord`'s own identity check --
  // `attentionRecord !== name` -- answer true for the record it just mounted.
  expect(h.went).toEqual(["Users/j/deep/margin"]);
  h.nav.destroy();
});

test("a pop back onto such a record restores in place instead of swapping to itself", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian");
  const h = harness();
  h.nav.clicked(clickOn(), "/Users/j/deep/margin");
  await Promise.resolve();
  expect(h.mountedNow()).toBe("Users/j/deep/margin");

  // The entry's own state, popped back onto: `target === mounted()` must hold, or the fragment is
  // never restored and the swap branch runs against the record already on screen.
  window.history.replaceState(
    { record: "Users/j/deep/margin" },
    "",
    "/Users/j/deep/margin/?as=julian#7.anVsaWFu",
  );
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "Users/j/deep/margin" } }));
  await Promise.resolve();
  expect(h.went, "the record is already mounted: nothing to swap").toEqual(["Users/j/deep/margin"]);
  expect(h.restored, "and the fragment is restored in place").toEqual(["7.anVsaWFu"]);
  h.nav.destroy();
});

// ---- an arm that is never consumed -----------------------------------------
//
// FINAL WHOLE-BRANCH REVIEW, F8. `onPopState` arms unconditionally, because it cannot know
// whether a `hashchange` is coming; `passage-hash.ts` clears the arm only when one actually
// arrives. A traversal that changes the PATH fires no `hashchange` at all, so the arm survives
// holding the popped fragment -- and the next unpaired `hashchange` carrying that same handle is
// swallowed: a passage the reader asked for, and nothing on screen to say why it did not move.
test("a traversal that changes the path does not leave the guard armed for the next navigation", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian");
  const h = harness();
  // Standing on a `margin` entry that carries a fragment, popped back to from somewhere else.
  window.history.replaceState({ record: "margin" }, "", "/margin/?as=julian#7.anVsaWFu");
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "margin" } }));
  await Promise.resolve();
  expect(h.armed, "the pop arms with the fragment it landed on -- no hashchange is coming")
    .toEqual(["7.anVsaWFu"]);

  h.nav.follow("roadmap");
  expect(h.armed.at(-1), "and the next navigation disarms it rather than leaving it loaded")
    .toBe(null);
  h.nav.destroy();
});

test("record direction follows history depth, including browser Forward and same-record entries", async () => {
  window.history.replaceState({ record: "a", depth: 0 }, "", "/a/");
  const journeys: string[] = [];
  let mounted = "a";
  const nav = createRecordNavigator({ browser: window, mounted: () => mounted,
    go: async (name, direction) => { mounted = name; journeys.push(`${name}:${direction}`); },
    restorePassage: () => {}, suppressNextHashChange: () => {}, historyMoved: () => {},
  });
  nav.start();
  nav.follow("b");
  const pop = (record: string, depth: number) => {
    const state = { record, depth };
    window.history.replaceState(state, "", `/${record}/`);
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  };
  pop("b", 1);
  pop("a", 0);
  pop("b", 1);
  expect(journeys).toEqual(["b:forward", "a:back", "b:forward"]);
  nav.destroy();
});
