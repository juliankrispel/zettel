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
import { IDBFactory } from "fake-indexeddb";
import { openAttentionReadLedger, type AttentionReadLedger } from "../../attention-persistence.ts";
import type { Editor } from "@zettel/editor";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { owedSentence } from "./topbar.ts";
import { readSeenState } from "./record-marks.ts";
import { createAllocator, doc, marker, pid, serialize, text } from "@zettel/model";
import { mountConversationPage } from "./conversation/mount.ts";
import { mountPassageHeader } from "./passage-header.ts";
import { withZoomPage } from "./mount.ts";
import { SIDEBAR_KEY } from "./sidebar-state.ts";

// `mountConversationPage`'s `readThreads` decodes comment-thread islands through a registry that
// is empty until this runs -- see conversation/mount.test.ts's own comment for the failure mode
// (every thread reads back with `replies: []`, no throw).
registerCommentIsland();

const pages: { destroy(): void }[] = [];

afterEach(() => {
  pages.splice(0).forEach((page) => page.destroy());
  vi.useRealTimers();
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
const setup = (opts: { readonly net?: typeof fetch; readonly width?: number; readonly openRecord?: (name: string) => void } = {}) => {
  document.body.innerHTML = `<aside id="zoom-sidebar"></aside><div id="zoom-find" hidden></div><header id="topbar"></header><div id="foot"></div><div id="composer"></div><div id="back"></div><div id="footrow"></div>`;
  Object.defineProperty(window, "innerWidth", { value: opts.width ?? 800, configurable: true });
  // `fetchDocuments` (documents.ts) expects the raw JSON body to be a plain ARRAY of
  // `ShelfDocument` -- the butler's own `GET /` shape -- not `{docs: [...]}`; `fetchShelfState`
  // (shelf-state.ts) expects the opposite, an envelope object with a `states` array.
  const net = opts.net ?? (vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url).pathname === "/") return new Response(JSON.stringify([]), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch);
  vi.stubGlobal("fetch", net);

  const page = withZoomPage(neverCalled, {
    openRecord: opts.openRecord,
    topbarHost: document.getElementById("topbar")!,
    footHost: document.getElementById("foot")!,
    seat: "julian",
    composerHost: document.getElementById("composer")!,
    backHost: document.getElementById("back")!,
    footRowHost: document.getElementById("footrow")!,
    go: () => {},
    up: () => {},
    openTrail: () => {},
  });
  pages.push(page);
  return {
    page,
    toggle: document.getElementById("zoom-nav-toggle") as HTMLButtonElement,
    sidebarHost: document.getElementById("zoom-sidebar")!,
    composerHost: document.getElementById("composer")!,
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

test("the sidebar hands the record to the in-page navigator", async () => {
  const openRecord = vi.fn();
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url).pathname === "/") {
      return new Response(JSON.stringify([
        { name: "notes/needs encoding", path: "/r/x.zettel", root: "/r" },
      ]), { status: 200 });
    }
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const { sidebarHost } = setup({ net, width: 1440, openRecord });

  // The sidebar's own paint is async (two fetches via Promise.all); poll rather than guess a
  // fixed number of ticks.
  let row: HTMLButtonElement | null = null;
  for (let i = 0; i < 20 && row === null; i += 1) {
    await flush();
    row = sidebarHost.querySelector<HTMLButtonElement>(".zoom-doc-row");
  }
  expect(row, "the document row must have rendered before this test can click it").not.toBeNull();

  row!.click();

  expect(openRecord).toHaveBeenCalledExactlyOnceWith("notes/needs encoding");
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
  document.body.innerHTML = `<aside id="zoom-sidebar"></aside><div id="zoom-find" hidden></div><header id="topbar"></header><div id="foot"></div><div id="composer"></div><div id="back"></div><div id="footrow"></div>`;
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url).pathname === "/") return new Response(JSON.stringify([]), { status: 200 });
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
  // The passage header is a permanent sibling now (passage-door design §4), so the conversation
  // page has to be handed one. Nothing here asserts against it; what is under test is the commit
  // chain that repaints the TURNS.
  const conversation = mountConversationPage({
    host: convoHost,
    header: mountPassageHeader(document.body.appendChild(document.createElement("div"))),
    doc: () => client.doc,
    files: () => client.files(),
    self: "julian",
    open: () => {},
    answered: () => {},
  });
  conversation.show(thread);
  expect(convoHost.textContent).not.toContain("added later");

  // The fake mount: nothing under test cares what it renders, only that `withZoomPage` subscribes
  // to it and that firing the captured listener is what a live commit does.
  let commit: (() => void) | null = null;
  const fakeCreateMount = ((_session: unknown) => (_record: unknown, _element: HTMLElement, _callbacks: unknown) => ({
    doc: client.doc,
    isComposing: () => false,
    subscribe: (listener: () => void) => { commit = listener; return () => { commit = null; }; },
    destroy: () => {},
  })) as unknown as Parameters<typeof withZoomPage>[0];

  const page = withZoomPage(fakeCreateMount, {
    topbarHost: document.getElementById("topbar")!,
    footHost: document.getElementById("foot")!,
    seat: "julian",
    composerHost: document.getElementById("composer")!,
    backHost: document.getElementById("back")!,
    footRowHost: document.getElementById("footrow")!,
    go: () => {},
    up: () => {},
    openTrail: () => {},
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

// ---- THE COMPOSER'S WIRING (Task 3, composer plan) ----
//
// `mountComposer` itself is unit-tested in `conversation/composer.test.ts`. What is proven HERE is
// the three seams this file owns and no other test can reach: that the composer is built inside
// the per-editor-mount closure (the only place `session.alloc` exists), that `setComposerTarget`
// is a real door from `main.ts`'s level router down to it, and that `opened(name, client)` no
// longer discards its `Client` -- the owed label's claimed time has no other source.

const OWED_PROSE = "Insulin is a peptide hormone produced by the beta cells of the pancreas.";
const T0 = 1_785_000_000_000;

/**
 * The Client's agent is `nik`, and the page's seat is `julian`. That asymmetry is load-bearing:
 * `Client.replyMarkdown(handle, markdown, door, time)` takes a DOOR as its third argument, not an
 * author -- every reply is authored by the client's own agent. A `new Client("julian", ...)` could
 * therefore never produce the state `composerOwed` reads (someone ELSE spoke last, naming you).
 */
const owedFixture = () => {
  const base = serialize(doc(
    marker(pid("nik", 0), "paragraph"),
    text(pid("nik", 1), OWED_PROSE),
  ));
  const client = new Client("nik", base);
  const thread = client.comment(1, 8, "nik", T0).handle;
  return { client, thread };
};

/** Builds a page over a fake editor mount, then mounts it. Returns everything a test reads. */
const composerPage = (opts: { readonly founder?: string; readonly alloc: boolean; readonly onCommit?: () => void; readonly openRecord?: (name: string) => void; readonly net?: typeof fetch }) => {
  document.body.innerHTML = `<aside id="zoom-sidebar"></aside><div id="zoom-find" hidden></div><header id="topbar"></header><div id="foot"></div><div id="composer"></div><div id="back"></div><div id="footrow"></div>`;
  vi.stubGlobal("fetch", opts.net ?? vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url).pathname === "/") return new Response(JSON.stringify([{ name: "r", path: "/r.zettel", root: "/" }]), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch);

  const { client, thread } = owedFixture();
  const composerHost = document.getElementById("composer")!;
  let commit: (() => void) | null = null;
  const fakeCreateMount = ((_session: unknown) => (_record: unknown, _element: HTMLElement, _callbacks: unknown) => ({
    get doc() { return client.doc; },
    agent: "julian",
    dispatchRoot: () => {},
    // CAPTURED, not discarded: the cycle gate below needs to fire what a real commit fires.
    isComposing: () => false,
    subscribe: (listener: () => void) => { commit = listener; return () => { commit = null; }; },
    destroy: () => {},
  })) as unknown as Parameters<typeof withZoomPage>[0];

  const page = withZoomPage(fakeCreateMount, {
    topbarHost: document.getElementById("topbar")!,
    footHost: document.getElementById("foot")!,
    seat: "julian",
    composerHost,
    backHost: document.getElementById("back")!,
    footRowHost: document.getElementById("footrow")!,
    go: () => {},
    up: () => {},
    openTrail: () => {},
    onCommit: opts.onCommit,
    openRecord: opts.openRecord,
  });
  pages.push(page);

  const mount = (): HTMLElement => {
    const editorHost = document.body.appendChild(document.createElement("div"));
    // `session.alloc` is the ONLY thing that decides whether a composer exists at all, exactly as
    // it decides whether the selection float does (mount.ts's own `alloc === undefined ? null`).
    const session = opts.alloc ? { alloc: createAllocator("julian", 900), founder: opts.founder } : {};
    page.mount(session as never)(client.doc, editorHost, {
      onCommit: () => {},
      onPassageArrival: () => {},
      onRefusal: () => {},
    } as never);
    return editorHost;
  };
  return { page, client, thread, composerHost, mount, commit: () => commit };
};

test("the dot follows the shelf's delayed projection, excludes this record, and forgets unreadable storage", async () => {
  const indexedDB = new IDBFactory();
  vi.stubGlobal("indexedDB", indexedDB);
  const names = ["r", "other", "second", "new", "read", "mine", "legacy"];
  const ledgers = new Map<string, AttentionReadLedger>();
  for (const record of names.filter(name => name !== "new")) {
    const ledger = await openAttentionReadLedger({
      indexedDB, record, reader: "julian", initialFiles: record === "read" ? ["nik.1.json"] : [],
    });
    await ledger.flushed();
    ledgers.set(record, ledger);
  }
  let release!: () => void;
  const shelfReady = new Promise<void>(resolve => { release = resolve; });
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === "/") return new Response(JSON.stringify(names.map(name => ({ name, path: `/${name}.zettel`, root: "/" }))));
    if (path === "/.shelf/state") {
      await shelfReady;
      return new Response(JSON.stringify({ states: names.map(record => ({
        record, waiting: false, reason: { rule: "silent" },
        activity: record === "legacy" ? null : {
          edits: [{ file: "nik.1.json", seat: record === "mine" ? "julian" : "nik" }],
          truncated: false, retitledBy: null, createdBy: "nik",
        },
      })) }));
    }
    return new Response(JSON.stringify({ groups: [], archived: [] }));
  }) as typeof fetch;
  const { page, client, thread, mount } = composerPage({ alloc: false, net });
  mount();
  // THIS RECORD MUST HAVE SOMETHING OF ITS OWN TO SAY, or there is no dot for the cross-record
  // clause to ride on: since 2026-09-23 a record with nothing owed and nothing unread shows no
  // dot at all, rather than a disabled one claiming "Caught up" beside a shelf full of marks.
  // A mention is what makes a record wait on you (the shelf's own rule, row 94).
  client.replyMarkdown(thread, "@julian what do you think?", "nik", T0 + 5);
  page.opened("r", client);
  const dot = document.querySelector<HTMLButtonElement>(".zoom-state-dot")!;
  expect(dot.title).not.toContain("records changed");
  // The state answer follows the usable list; no editor commit comes along to repaint the bar.
  release();
  await vi.waitFor(() => expect(dot.title).toBe(`${owedSentence(1)} · 2 records changed`));
  expect(dot.getAttribute("aria-label")).toBe(dot.title);
  // The printed label is this record's OWN state -- here, the one conversation nik left waiting on
  // julian (owedFixture) -- and the cross-record clause rides in the sentence beside it, never in
  // the words. Before 2026-09-23 this printed "Caught up" over that same waiting conversation,
  // because the owed branch was unreachable whenever `unread` was a number, which it always is.
  expect(dot.textContent).toBe("1 waiting on you→");

  page.opened("read", client);
  await vi.waitFor(() => expect(dot.title).toBe(`${owedSentence(1)} · 3 records changed`));
  ledgers.get("other")!.markRead(["nik.1.json"]);
  await ledgers.get("other")!.flushed();
  page.opened("r", client);
  await vi.waitFor(() => expect(dot.title).toBe(`${owedSentence(1)} · 1 record changed`));

  vi.stubGlobal("indexedDB", undefined);
  page.opened("r", client);
  // NO LEDGER, NO CLAIM. With storage unreadable the clause is absent entirely -- the sentence
  // falls back to this record's own state, which is still the waiting conversation. "0 records
  // changed" is a statement about other people's work that nobody was able to check.
  await vi.waitFor(() => expect(dot.title).toBe(owedSentence(1)));
  expect(dot.getAttribute("aria-label")).toBe(owedSentence(1));
});

test("setComposerTarget before any editor mount is a no-op, not a throw", () => {
  const { page, composerHost } = setup();
  expect(() => page.setComposerTarget({ thread: "1.anVsaWFu", replyTo: null, answering: null })).not.toThrow();
  expect(composerHost.children, "no editor, so no composer to build into the host").toHaveLength(0);
});

// The founder's route to Resolve is the composer's send menu now (2026-09-21), and the page must
// hand the composer the founder for `canResolve` to say so -- the wiring this asserts.
test("the record founder reaches the conversation Resolve control", () => {
  const { page, thread, mount } = composerPage({ alloc: true, founder: "julian" });
  mount();
  page.setComposerTarget({ thread, replyTo: null, answering: null });
  expect(document.querySelector<HTMLElement>(".zoom-composer-more")!.hidden).toBe(false);
  document.querySelector<HTMLButtonElement>(".zoom-composer-more")!.click();
  expect(document.querySelector<HTMLElement>('.zoom-composer-menu [data-act="resolve"]')).not.toBeNull();
});

test("setComposerTarget(handle) shows the composer under a mounted editor, and null hides it", () => {
  const { page, thread, composerHost, mount } = composerPage({ alloc: true });
  mount();
  expect(composerHost.hidden, "no thread yet: the composer exists but is hidden").toBe(true);
  expect(composerHost.querySelector(".zoom-composer-input"), "the field is built at mount").not.toBeNull();

  page.setComposerTarget({ thread, replyTo: null, answering: null });
  expect(composerHost.hidden).toBe(false);

  page.setComposerTarget(null);
  expect(composerHost.hidden).toBe(true);
});

// THE `opened(name, client)` GATE. `client` was discarded (`(record, _client) => …`, I8 in the
// conversation plan's ledger) and this is what finally uses it: the owed label's reason names WHEN
// the seat was named, and a claimed time lives only in the txn envelopes `client.files()` exposes.
// Asserting `owed.hidden === false` alone would stay green with the client discarded -- the label
// would still appear, reading "nik named you time unclaimed". The reason text is the assertion.
test("opened(name, client) keeps the client: the owed label names a real claimed time", () => {
  const { page, client, thread, composerHost, mount } = composerPage({ alloc: true });
  mount();
  client.replyMarkdown(thread, "@julian what do you think?", "test", T0 + 5);
  page.opened("notes/insulin", client);
  page.setComposerTarget({ thread, replyTo: null, answering: null });

  // THE LABEL MOVED TO THE FOOT ROW (board 2B8-0), and it PRINTS its reason rather than hiding it
  // in a `title`. The assertion is still the reason rather than the label's visibility, for the
  // reason the comment above gives: with the client discarded the label still appears, reading
  // "nik named you time unclaimed".
  const footRow = document.getElementById("footrow")!;
  const owed = footRow.querySelector<HTMLElement>(".zoom-foot-owed")!;
  expect(owed.hidden, "the last turn names this seat").toBe(false);
  expect(owed.textContent).toBe("waiting on you");
  const reason = footRow.querySelector<HTMLElement>(".zoom-foot-reason")!;
  expect(reason.textContent).toBe("· nik named you 2026-07-25");
  expect(reason.textContent).not.toMatch(/time unclaimed/i);
});

test("a session with no allocator builds no composer at all, and setComposerTarget still cannot throw", () => {
  const { page, thread, composerHost, mount } = composerPage({ alloc: false });
  mount();
  expect(composerHost.children, "no allocator, no composer -- the float's own house answer").toHaveLength(0);
  expect(() => page.setComposerTarget({ thread, replyTo: null, answering: null })).not.toThrow();
});

// A CHROME SETTER IS NOT A COMMIT (Task 5, composer plan) -- and this test IS the cycle, not a
// count of its symptoms.
//
// `main.ts`'s `onCommit` legitimately calls back into this page: `page.setTrail(
// conversation.label())`, so the crumb keeps agreeing with a conversation a peer just changed.
// Every setter here repaints. While `repaint()` ended by firing `opts.onCommit`, those two facts
// were an unbounded cycle:
//
//     repaint -> onCommit -> setConversation -> repaint -> onCommit -> ...
//
// It blew the stack on EVERY conversation a reader opened (`setComposerTarget` -> repaint -> ...),
// and nothing saw it: the conversation's own DOM was already painted by then, and the RangeError
// left a click handler as an uncaught page error no assertion reads. The composer is where it
// stopped being invisible -- `send()` wraps its dispatch in a try/catch, so the overflow arrived as
// "Could not complete that action -- Maximum call stack size exceeded" and the reply never landed.
//
// The `onCommit` below is main.ts's own shape, so a regression does not merely count wrong: it
// overflows the stack, exactly as production did.
test("a chrome setter never announces a commit, so main.ts's own onCommit cannot recurse", () => {
  let built: { setTrail(trail: readonly string[]): void } | null = null;
  let commits = 0;
  const scene = composerPage({
    alloc: true,
    onCommit: () => { commits += 1; built!.setTrail(["a passage"]); },
  });
  built = scene.page;
  scene.mount();

  // Opening a conversation is a chrome change. Nothing committed, so nothing may be announced.
  scene.page.setComposerTarget({ thread: scene.thread, replyTo: null, answering: null });
  expect(commits, "setComposerTarget must not announce a commit").toBe(0);
  scene.page.setTrail(["a passage"]);
  expect(commits, "setTrail must not announce a commit").toBe(0);

  // A REAL commit still reaches main.ts, exactly once -- and the call it makes back into this page
  // does not produce a second.
  scene.commit()!();
  expect(commits, "the editor's own commit signal announces exactly one").toBe(1);
});


test("editor commits refresh the nested outline without refetching the record list", async () => {
  const { page, client, mount, commit } = composerPage({ alloc: false });
  const editorHost = mount();
  editorHost.innerHTML = '<h1 data-z="first">First heading</h1>';
  page.opened("r", client);
  await flush();
  const outline = document.querySelector(".zoom-doc-outline")!;
  expect(outline.textContent).toBe("§01 First heading");
  const requests = vi.mocked(fetch).mock.calls.length;
  editorHost.insertAdjacentHTML("beforeend", '<h2 data-z="second">New heading</h2>');
  commit()!();
  expect(outline.textContent).toBe("§01 First headingNew heading");
  expect(vi.mocked(fetch).mock.calls).toHaveLength(requests);
});


test("sidebar Search opens Finder and closing restores its focus", () => {
  setup();
  const search = document.querySelector<HTMLButtonElement>(".zoom-sidebar-search")!;
  search.focus();
  search.click();
  expect(document.getElementById("zoom-find")!.hidden).toBe(false);
  expect(document.activeElement).toBe(document.querySelector(".zoom-find-input"));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(document.getElementById("zoom-find")!.hidden).toBe(true);
  expect(document.activeElement).toBe(search);
});

test("header and conversation return follow the live title, with folder name as fallback", () => {
  const { page, client, mount } = composerPage({ alloc: false });
  mount();
  page.opened("folder-name", client);
  expect(document.querySelector(".zoom-crumb-here")!.textContent).toBe("folder-name");
  client.append("# Readable title", "test");
  page.setTrail([]);
  expect(document.querySelector(".zoom-crumb-here")!.textContent).toBe("Readable title");
  page.setTrail(["A passage"]);
  expect(document.querySelector(".zoom-crumb-record")!.textContent).toBe("Readable title");
  expect(document.getElementById("back")!.textContent).toBeTruthy();
  expect(document.getElementById("back")!.querySelector("button")!.getAttribute("aria-label")).toContain("Readable title");
});

for (const another of [false, true]) test(`archiving stays in place and offers Undo (${another ? "another active record" : "last record"})`, async () => {
  const opened = vi.fn();
  const { page, client, thread, composerHost, mount } = composerPage({ alloc: true, openRecord: opened });
  let archived = false;
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") { archived = JSON.parse(String(init.body)).archived; return new Response("{}"); }
    const path = new URL(String(input)).pathname;
    if (path === "/") return new Response(JSON.stringify([{ name: "r", path: "/r.zettel", root: "/" }, ...(another ? [{ name: "next", path: "/next.zettel", root: "/" }] : [])]));
    if (path === "/.shelf/arrangement") return new Response(JSON.stringify({ groups: [], unreadable: [], archives: [{ name: "r", archived, at: "2026-09-13" }] }));
    return new Response(JSON.stringify({ states: [] }));
  });
  mount();
  page.opened("r", client);
  page.setComposerTarget({ thread, replyTo: null, answering: null });
  const field = composerHost.querySelector<HTMLElement>(".zoom-composer-input")!;
  field.textContent = "An unfinished reply";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  document.querySelector<HTMLButtonElement>('[data-shortcut-home="archive-record"]')!.click();
  await flush();
  expect(document.querySelector('.zoom-doc-archived-count')?.textContent).toBe("1");
  expect(document.querySelector('[data-shortcut-home="archive-record"]')?.textContent).toContain("Restore");
  expect(document.querySelector('.zoom-archive-notice')?.textContent).toContain("archived");
  expect(opened).not.toHaveBeenCalled();
  expect(composerHost.querySelector(".zoom-composer-input")).toBe(field);
  expect(field.textContent).toBe("An unfinished reply");
  expect(document.querySelector<HTMLElement>(".zoom-record-archived")!.hidden).toBe(false);
  document.querySelector<HTMLButtonElement>('.zoom-archive-notice button')!.click();
  await flush();
  expect(archived).toBe(false);
  expect(opened).not.toHaveBeenCalled();
  expect(composerHost.querySelector(".zoom-composer-input")).toBe(field);
  expect(field.textContent).toBe("An unfinished reply");
  expect(document.querySelector<HTMLElement>(".zoom-record-archived")!.hidden).toBe(true);
  expect(document.querySelector('[data-shortcut-home="archive-record"]')?.textContent).toContain("Archive this record");
  expect(document.querySelector('.zoom-archive-notice')?.textContent).toContain("restored");
});


test("a refused archive is visible and does not navigate away", async () => {
  const opened = vi.fn();
  const { page, client, mount } = composerPage({ alloc: false, openRecord: opened });
  mount();
  page.opened("r", client);
  await flush();
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "The shelf is unavailable." }), { status: 503 }));
  document.querySelector<HTMLButtonElement>('[data-shortcut-home="archive-record"]')!.click();
  await flush();
  expect(document.querySelector('.zoom-archive-notice [role="status"]')?.textContent).toContain("The shelf is unavailable.");
  expect(document.querySelector('[data-shortcut-home="archive-record"]')?.textContent).toContain("Archive this record");
  expect(opened).not.toHaveBeenCalled();
});


test("archive notices dismiss after eight seconds, pause for interaction, and retain errors", async () => {
  const { page, client, mount } = composerPage({ alloc: false });
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    return new Response(JSON.stringify(path === "/"
      ? [{ name: "r", path: "/r.zettel", root: "/" }]
      : path === "/.shelf/arrangement" ? { groups: [], unreadable: [], archives: [] } : { states: [] }));
  });
  mount();
  page.opened("r", client);
  await flush();
  vi.useFakeTimers();
  const archive = document.querySelector<HTMLButtonElement>('[data-shortcut-home="archive-record"]')!;
  const notice = document.querySelector<HTMLElement>('.zoom-archive-notice')!;
  archive.click();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(7_999);
  expect(notice.hidden).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(notice.hidden).toBe(true);

  archive.click();
  await vi.advanceTimersByTimeAsync(0);
  notice.dispatchEvent(new Event("pointerenter"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(notice.hidden).toBe(false);
  const undo = notice.querySelector<HTMLButtonElement>('button')!;
  undo.focus();
  notice.dispatchEvent(new Event("pointerleave"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(notice.hidden).toBe(false);
  undo.blur();
  await vi.advanceTimersByTimeAsync(8_000);
  expect(notice.hidden).toBe(true);

  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Unavailable" }), { status: 503 }));
  archive.click();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(notice.textContent).toContain("Unavailable");
  expect(notice.hidden).toBe(false);
});

// OPENING A RECORD IS HAVING OPENED IT (owner, on screen, 2026-09-23: a record he had open, read,
// and was looking at still wore a ring saying "nik created this", offering only Dismiss).
//
// The zoom shell is its own entry -- it does not go through `main.ts`, which opens the attention
// ledger as part of opening a record -- and here the ledger was opened ONLY inside `startWalk`.
// So `seen.opened` never gained the record, `markFor` answered "new" forever, and because a merely
// new record offers no walk, the only way out was Dismiss. Worse: while it stayed "new", later
// writes by other people could never read as "changed", so the whole walk was unreachable on
// exactly the records someone else had just created and edited.
test("opening a record records it as opened, so the shelf stops calling it new", async () => {
  const indexedDB = new IDBFactory();
  vi.stubGlobal("indexedDB", indexedDB);
  const { page, client, mount } = composerPage({ alloc: false });
  mount();

  page.opened("ops-notes", client);

  await vi.waitFor(async () => {
    const seen = await readSeenState("julian", indexedDB);
    expect(seen?.opened.has("ops-notes")).toBe(true);
  });
});

// AND ONLY THE FIRST OPEN BASELINES. `openAttentionReadLedger` treats history already present as
// read on its FIRST use for a record, which is what makes a first open honest -- you are looking
// at it. A later open must not swallow what arrived since, or a glance would clear the very marks
// the walk exists to show.
test("a second open does not mark what arrived since as read", async () => {
  const indexedDB = new IDBFactory();
  vi.stubGlobal("indexedDB", indexedDB);
  const { page, client, mount } = composerPage({ alloc: false });
  mount();

  page.opened("ops-notes", client);
  await vi.waitFor(async () => expect((await readSeenState("julian", indexedDB))?.opened.has("ops-notes")).toBe(true));

  const ledger = await openAttentionReadLedger({ indexedDB, record: "ops-notes", reader: "julian", initialFiles: ["late.1.json"] });
  await ledger.flushed();
  page.opened("ops-notes", client);

  await vi.waitFor(async () => {
    const seen = await readSeenState("julian", indexedDB);
    expect(seen?.read.get("ops-notes")?.has("late.1.json") ?? false).toBe(false);
  });
});
