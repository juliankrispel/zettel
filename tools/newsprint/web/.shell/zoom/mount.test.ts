// @vitest-environment jsdom
//
// FINDING 3 (Task 5 fix round 1). The riskiest new mechanism in this task shipped untested:
// `withZoomPage`'s `body[data-nav]` MutationObserver/`syncNav` sync and its `openRecord` URL
// builder. `topbar.test.ts`'s new test only proves the toggle button exists and calls
// `onToggleNav` -- nothing here exercised the observer on a real click path, proved it captures
// the INITIAL state before it starts watching, proved `destroy()` actually disconnects it, or
// proved `openRecord` builds the URL production would send a reader to.
//
// Real `mountSidebar` throughout (not mocked): the toggle's click behaviour, the aria bookkeeping,
// and the document-row click that reaches `openRecord` are all sidebar.ts's own committed code,
// and the point of these tests is that mount.ts's NEW wiring around it behaves correctly against
// the real thing, not a stand-in for it.

import { afterEach, expect, test, vi } from "vitest";
import type { Editor } from "@zettel/editor";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { mountConversationPage } from "./conversation/mount.ts";
import { withZoomPage } from "./mount.ts";
import { SIDEBAR_KEY } from "./sidebar-state.ts";

// `mountConversationPage`'s `readThreads` decodes comment-thread islands through a registry that
// is empty until this runs -- see conversation/mount.test.ts's own comment for the failure mode
// (every thread reads back with `replies: []`, no throw).
registerCommentIsland();

const pages: { destroy(): void }[] = [];

afterEach(() => {
  pages.splice(0).forEach((page) => page.destroy());
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * `withZoomPage`'s first argument is never called by any test here -- every mechanism under test
 * (the sidebar mount, the toggle wiring, the nav observer, `openRecord`) is built synchronously
 * inside `withZoomPage` itself, before `page.mount(...)` is ever invoked. `Parameters<...>[0]`
 * borrows the (unexported) `CreateEditorMount` type without needing to name it.
 */
const neverCalled: Parameters<typeof withZoomPage>[0] =
  (() => { throw new Error("the editor mount is not exercised by these tests"); }) as never;

/**
 * `#zoom-sidebar` must exist before `withZoomPage` runs -- it looks it up with a non-null
 * assertion, matching how `main.ts` guarantees it via static markup in `index.html`. `net`
 * defaults to an empty shelf so the sidebar's own immediate `paintDocuments()` (it paints on
 * mount regardless of whether `mount.ts` ever calls `.render()` again) has something harmless to
 * resolve against -- every test that needs real rows overrides it.
 */
const setup = (opts: { readonly net?: typeof fetch; readonly width?: number } = {}) => {
  document.body.innerHTML = `<aside id="zoom-sidebar"></aside><header id="topbar"></header><div id="foot"></div>`;
  Object.defineProperty(window, "innerWidth", { value: opts.width ?? 800, configurable: true });
  // `fetchDocuments` (documents.ts) expects the raw JSON body to be a plain ARRAY of
  // `ShelfDocument` -- the butler's own `GET /` shape -- not `{docs: [...]}`; `fetchShelfState`
  // (shelf-state.ts) expects the opposite, an envelope object with a `states` array.
  const net = opts.net ?? (vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/")) return new Response(JSON.stringify([]), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch);
  vi.stubGlobal("fetch", net);

  const page = withZoomPage(neverCalled, {
    topbarHost: document.getElementById("topbar")!,
    footHost: document.getElementById("foot")!,
    seat: "julian",
    go: () => {},
    title: () => "Test",
  });
  pages.push(page);
  return {
    page,
    toggle: document.getElementById("zoom-nav-toggle") as HTMLButtonElement,
    sidebarHost: document.getElementById("zoom-sidebar")!,
  };
};

/** MutationObserver callbacks are queued as microtasks; a macrotask flush clears all of them. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("clicking the real toggle flips body[data-nav] between open and closed", async () => {
  const { toggle } = setup();
  expect(document.body.dataset["nav"], "starts closed on a narrow window with no stored preference")
    .toBe("closed");

  toggle.click();
  await flush();
  expect(document.body.dataset["nav"]).toBe("open");

  toggle.click();
  await flush();
  expect(document.body.dataset["nav"]).toBe("closed");
});

test("syncNav captures the initial state before the observer starts, not just future mutations", () => {
  // A page that loads already open (stored preference) must read as "open" IMMEDIATELY -- no
  // click, no flush, no mutation for the observer to have caught. If `syncNav()` were only wired
  // as the observer's callback and never called up front, this would read undefined/"closed" and
  // stay wrong until the first toggle.
  localStorage.setItem(SIDEBAR_KEY, "open");
  setup();
  expect(document.body.dataset["nav"]).toBe("open");
});

test("destroy() disconnects the observer: a hidden mutation after destroy no longer moves body[data-nav]", async () => {
  const { page, toggle, sidebarHost } = setup();
  toggle.click();
  await flush();
  expect(document.body.dataset["nav"], "open before destroy").toBe("open");

  page.destroy();
  // Mutate the exact attribute the observer watches, the same way sidebar.ts's own click handler
  // would -- but bypassing the toggle (whose listeners `sidebar.destroy()` has already removed)
  // so this isolates the OBSERVER's disconnection from the toggle's own teardown.
  sidebarHost.hidden = true;
  await flush();
  expect(document.body.dataset["nav"], "must not have moved after destroy()").toBe("open");
});

test("openRecord(name) navigates to /<name>/zoom/ on this origin, encoding a segment that needs it", async () => {
  // jsdom's `Location.prototype.assign` is an own, non-writable, non-configurable property --
  // `vi.spyOn(window.location, "assign")` throws `Cannot redefine property: assign` against it
  // (confirmed empirically). `vi.stubGlobal("location", ...)` replaces the whole binding instead,
  // which vitest's environment does permit; reusing the real href/origin keeps `openRecord`'s own
  // `new URL(win.location.href)` behaving exactly as it would against the unstubbed page. This
  // MUST run before `setup()`, since `mountSidebar` captures `win.location.origin` at mount time.
  const assign = vi.fn();
  const realHref = window.location.href;
  const realOrigin = window.location.origin;
  vi.stubGlobal("location", { assign, href: realHref, origin: realOrigin });

  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/")) {
      return new Response(JSON.stringify([
        { name: "notes/needs encoding", path: "/r/x.zettel", root: "/r" },
      ]), { status: 200 });
    }
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const { sidebarHost } = setup({ net, width: 1440 });

  // The sidebar's own paint is async (two fetches via Promise.all); poll rather than guess a
  // fixed number of ticks.
  let row: HTMLButtonElement | null = null;
  for (let i = 0; i < 20 && row === null; i += 1) {
    await flush();
    row = sidebarHost.querySelector<HTMLButtonElement>(".zoom-doc-row");
  }
  expect(row, "the document row must have rendered before this test can click it").not.toBeNull();

  row!.click();

  expect(assign).toHaveBeenCalledTimes(1);
  const expected = new URL(realHref);
  expected.pathname = "/notes/needs%20encoding/zoom/";
  expect(assign.mock.calls[0]![0]).toBe(expected.toString());
});

// LIVE REFRESH (review finding, task 4's own report flagged this as a deliberately deferred gap:
// "nothing in main.ts currently calls conversation.refresh() when a different peer commits while
// the same conversation stays open"). `made.subscribe(repaint)` (mount.ts) already fires on every
// commit the editor sees, local OR remote -- what was missing was telling a conversation page
// that is already open. This test exercises the real wire: a fake editor mount stands in for the
// real one (this whole file never exercises a real editor -- see the header comment), and its
// `subscribe` callback is the SAME one `mount.ts`'s wrapper registers internally, so invoking it
// is exactly what a real remote commit does (`applyExternal` -> the mount's own subscribers).
test("a reply that arrives after the conversation is open shows up without re-navigating", () => {
  document.body.innerHTML = `<aside id="zoom-sidebar"></aside><header id="topbar"></header><div id="foot"></div>`;
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/")) return new Response(JSON.stringify([]), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  vi.stubGlobal("fetch", net);

  const base = serialize(doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), "Insulin is a hormone."),
  ));
  const client = new Client("julian", base);
  const thread = client.comment(1, 8, "julian", 1_785_000_000_000).handle;

  const convoHost = document.createElement("div");
  document.body.append(convoHost);
  const conversation = mountConversationPage({
    host: convoHost,
    doc: () => client.doc,
    files: () => client.files(),
    self: "julian",
  });
  conversation.show(thread);
  expect(convoHost.textContent).not.toContain("added later");

  // The fake mount: nothing under test cares what it renders, only that `withZoomPage` subscribes
  // to it and that firing the captured listener is what a live commit does.
  let commit: (() => void) | null = null;
  const fakeCreateMount = ((_session: unknown) => (_record: unknown, _element: HTMLElement, _callbacks: unknown) => ({
    doc: client.doc,
    subscribe: (listener: () => void) => { commit = listener; return () => { commit = null; }; },
    destroy: () => {},
  })) as unknown as Parameters<typeof withZoomPage>[0];

  const page = withZoomPage(fakeCreateMount, {
    topbarHost: document.getElementById("topbar")!,
    footHost: document.getElementById("foot")!,
    seat: "julian",
    go: () => {},
    title: () => "Test",
    onCommit: () => conversation.refresh(),
  });
  pages.push(page);

  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const editorMount = page.mount({} as never);
  editorMount(client.doc, editorHost, {
    onCommit: () => {},
    onPassageArrival: () => {},
    onRefusal: () => {},
  } as never);

  expect(commit, "withZoomPage must subscribe to the editor's own commit stream").not.toBeNull();

  // A PEER writes, and the reply lands in the doc `conversation` reads through `opts.doc()` --
  // but nothing has told the already-open conversation page yet. Firing the captured subscriber
  // is what applyExternal's own notification would do for a real remote commit.
  client.replyMarkdown(thread, "added later", "nik", 1_785_000_000_010);
  expect(convoHost.textContent, "must not have refreshed on its own before the commit signal").not.toContain("added later");
  commit!();

  expect(convoHost.textContent).toContain("added later");
});
