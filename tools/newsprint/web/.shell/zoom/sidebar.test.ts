// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { doc as modelDoc, marker, pid, text } from "@zettel/model";
import { mountSidebar } from "./sidebar.ts";
import { SIDEBAR_KEY } from "./sidebar-state.ts";
import { findCandidates } from "./find-sources.ts";
import { mountQuickFind } from "./find.ts";

const bars: { destroy(): void }[] = [];
afterEach(() => { bars.splice(0).forEach((b) => b.destroy()); document.body.replaceChildren(); localStorage.clear(); });

const setup = (over: Record<string, unknown> = {}) => {
  // `data-z="h1"` alongside `id="h1"`, NOT the brief's `id` alone: `contentsEntries` (already
  // shipped, table-of-contents.ts:26, not editable by this task) walks `h1[data-z], h2[data-z],
  // h3[data-z]` -- a heading with no `data-z` matches nothing and yields zero entries. A real
  // editor-produced heading always carries both (packages/view-dom/src/render.ts:52), so this
  // fixture now matches production shape rather than the id-only markup the brief's Step 1 gave.
  document.body.innerHTML = `<button id="t"></button><aside id="s"></aside><div id="editor"><h1 id="h1" data-z="h1">The Margin</h1></div>`;
  // A BARE ARRAY, NOT `{docs: [...]}`. `fetchDocuments` (documents.ts) requires the raw JSON body
  // to be a plain array -- the butler's own `GET /` shape -- and returns `{docs: [], error}` for
  // anything else, `mount.test.ts`'s own mock gets this right and says so in its comment. This
  // file's old envelope shape made `fetchDocuments` reject every response here, so every test in
  // this file rendered zero document rows without a single assertion catching it.
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url).pathname === "/") return new Response(JSON.stringify([{ name: "margin", path: "/r/margin.zettel", root: "/r" }]), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const opened: string[] = [];
  const bar = mountSidebar({
    host: document.getElementById("s")!,
    toggle: document.getElementById("t") as HTMLButtonElement,
    seat: "julian", origin: "https://x.test", win: window,
    openRecord: (n) => opened.push(n), fetch: net, ...over,
  });
  bars.push(bar);
  return { bar, opened, toggle: document.getElementById("t") as HTMLButtonElement, host: document.getElementById("s")! };
};

test("it mounts closed on a wide window and the toggle says so", () => {
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  const { bar, toggle } = setup();
  expect(bar.isOpen()).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-label")).toBe("Navigation");
});

test("toggling flips the state, the attribute and the stored preference", () => {
  const { bar, toggle } = setup();
  bar.toggle();
  expect(bar.isOpen()).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(localStorage.getItem(SIDEBAR_KEY)).toBe("open");
});

test("clicking the toggle is the same act", () => {
  const { bar, toggle } = setup();
  const before = bar.isOpen();
  toggle.click();
  expect(bar.isOpen()).toBe(!before);
});

test("the stale Outline preference cannot hide the record list or revive tabs", async () => {
  localStorage.setItem("newsprint:sidebar-tab", "outline");
  const { bar, host } = setup();
  bar.setRecord("margin");
  await flush();
  expect(host.querySelectorAll('[role="tab"], [role="tablist"], [role="tabpanel"]')).toHaveLength(0);
  expect(host.querySelectorAll(".zoom-doc-row")).toHaveLength(1);
  // The outline hangs off the ENTRY, not off the row's immediate parent: the row shares a flex
  // line with the archive act, and the outline sits under both.
  expect(host.querySelector('.zoom-doc-row[aria-current="page"]')?.closest(".zoom-doc-entry")?.querySelectorAll(".zoom-outline-row")).toHaveLength(1);
});

test("collapse makes the sidebar inert and hides it from assistive technology", () => {
  // `openFind` gives the panel its search button, which is what this test focuses: it needs SOME
  // focusable descendant to prove focus leaves an inert panel, and the Staff link it used to
  // focus left the foot in slice 1.
  const { bar, host, toggle } = setup({ openFind: () => {} });
  bar.toggle();
  host.querySelector<HTMLButtonElement>(".zoom-sidebar-search")!.focus();
  bar.toggle();
  expect(document.activeElement).toBe(toggle);
  expect(host.inert).toBe(true);
  expect(host.getAttribute("aria-hidden")).toBe("true");
  bar.toggle();
  expect(host.inert).toBe(false);
  expect(host.getAttribute("aria-hidden")).toBe("false");
});

// THE MERGE GATE. The sidebar is furniture: it binds no Escape handler and must not join the
// float/router handshake. A third participant would break that the same silent way the listener
// -order bug did in Z1.
test("Escape does not close the sidebar, and the sidebar consumes no Escape", () => {
  const { bar } = setup();
  bar.toggle();
  expect(bar.isOpen()).toBe(true);
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  expect(bar.isOpen(), "Escape must not close furniture").toBe(true);
  expect(event.defaultPrevented, "the sidebar must not consume the key").toBe(false);
});

// SPEC §8: "outline entries derive from the live editor and update when the document does".
// A snapshot taken once at mount would pass every other test in this file and be wrong the
// moment a heading is typed.
//
// Expected text carries the `§01` ordinal the brief's assertion omitted: `contentsEntries`
// assigns an ordinal to every level-1 heading unconditionally (table-of-contents.ts:58-61), so a
// real `<h1>` reachable by the real `renderOutline` (outline-view.ts) can never render as bare
// "The Margin" -- only as "§01 The Margin". Verified empirically (see task-4-report.md).
test("the outline re-derives from the editor rather than snapshotting it", async () => {
  const { bar, host } = setup();
  bar.setRecord("margin");
  await flush();
  expect([...host.querySelectorAll(".zoom-outline-row")].map((r) => r.textContent))
    .toEqual(["§01 The Margin"]);

  const editor = document.getElementById("editor")!;
  const h2 = document.createElement("h2");
  h2.id = "h2";
  h2.dataset["z"] = "h2";
  h2.textContent = "Regulation";
  editor.append(h2);
  bar.render();
  await flush();

  expect([...host.querySelectorAll(".zoom-outline-row")].map((r) => r.textContent))
    .toEqual(["§01 The Margin", "Regulation"]);
});

// THE FOOT IS THE THEME CONTROL AND THE SEAT, AND NOTHING ELSE. Staff left it with change
// awareness (slice 1): a list of records should hold records, and the door to a different room
// is ⌘P's "place" row -- covered end to end by `shell-zoom-staff.e2e.ts`.
test("the foot carries the theme control and the seat, and no door to another room", async () => {
  const { host, bar } = setup();
  bar.setRecord("notes/r");
  await Promise.resolve();
  expect(host.querySelector("#theme-control-host")).not.toBeNull();
  expect(host.querySelector(".zoom-seat")!.textContent).toContain("julian");
  expect(host.querySelector(".zoom-staff")).toBeNull();
  expect(host.querySelector('.zoom-sidebar-foot a[href^="#"]')).toBeNull();
});

// FINDING I1 (final review). `bootShell` installs the real controller into this exact node,
// LATER (main.ts:79 constructs the sidebar before main.ts:100 calls `bootShell`) -- so this
// module must adopt the node without ever painting it itself. `installThemeControl`'s own
// `paint()` renders a `[data-theme-toggle]` button into its host on install
// (theme.ts/theme-view.tsx); an untouched host stays completely empty. Proven against the
// fallback (freshly created) host, since this fixture has no pre-existing page host to adopt --
// the same absence-of-a-second-installer holds either way, because the module calls
// `installThemeControl` at exactly one place in its source (none, now) rather than conditionally.
test("mounts no theme controller of its own", () => {
  const { host } = setup();
  const themeHost = host.querySelector("#theme-control-host")!;
  expect(themeHost).not.toBeNull();
  expect(themeHost.childElementCount).toBe(0);
  expect(host.querySelector("[data-theme-toggle]")).toBeNull();
});

// FINDING I3 (final review). Documents renders from a REAL response, not the empty list the old
// (wrong-shaped) mock silently produced -- an empty pane proves nothing about whether a "New
// document" door is absent from it. `flush` below drains the two-fetch `Promise.all` inside
// `paintDocuments` before either assertion runs.
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("Documents renders a row for a real document, and no New document door beside it", async () => {
  const { host } = setup();
  await flush();
  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-doc-row")];
  expect(rows).toHaveLength(1);
  expect(rows[0]!.textContent).toBe("margin");
  expect(host.textContent).not.toMatch(/new document/i);
  expect(host.querySelector("#new-document")).toBeNull();
});

test("destroy leaves nothing behind", () => {
  const { bar, host } = setup();
  bar.destroy();
  expect(host.childElementCount).toBe(0);
});

// FINDING 1 (fix round 1). `bootShell` mounts the real theme controller into the page's OWN
// `#theme-control-host` with a non-null assertion (boot.ts:224) -- creating a second element
// with that id here would leave two nodes sharing one id and two live controllers both driving
// `newsprint:theme`. The fixture seeds one already present in the body (outside `#s`, as the
// real page has it under `#zoom-page` rather than inside the sidebar) so a regression that goes
// back to creating a fresh one cannot hide.
test("adopts the page's existing theme-control-host rather than creating a second one", () => {
  document.body.innerHTML = `<button id="t"></button><aside id="s"></aside><div id="theme-control-host"></div>`;
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (new URL(url).pathname === "/") return new Response(JSON.stringify([]), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const bar = mountSidebar({
    host: document.getElementById("s")!,
    toggle: document.getElementById("t") as HTMLButtonElement,
    seat: "julian", origin: "https://x.test", win: window,
    openRecord: () => {}, fetch: net,
  });
  bars.push(bar);
  expect(document.querySelectorAll("#theme-control-host")).toHaveLength(1);
  expect(document.getElementById("s")!.querySelector("#theme-control-host")).not.toBeNull();
});

// FINDING 3 (fix round 1). The outline row's click handler scrolls its heading into view rather
// than opening a document -- correct, because a heading is not a conversation and routing it
// through `openRecord` would be wrong, but an untested fork like that is one an unrelated change
// can silently flip. jsdom ships no `scrollIntoView` at all (`typeof el.scrollIntoView ===
// "undefined"`), so it is stubbed here rather than merely spied on.
test("activating an outline row scrolls its heading into view, and opens no document", async () => {
  const { bar, host, opened } = setup();
  bar.setRecord("margin");
  await flush();
  const heading = document.getElementById("h1")!;
  const scrollIntoView = vi.fn();
  heading.scrollIntoView = scrollIntoView;
  host.querySelector<HTMLButtonElement>(".zoom-outline-row")!.click();
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  expect(opened).toEqual([]);
});


test("polish: only the title-matching H1 is omitted, including after a live repaint", async () => {
  const { bar, host } = setup();
  document.getElementById("editor")!.innerHTML = '<h1 data-z="title">  MARGIN </h1><h1 data-z="other">Other</h1><h2 data-z="h2">margin</h2>';
  bar.setRecord("margin");
  await flush();
  expect([...host.querySelectorAll(".zoom-outline-row")].map(r => r.textContent)).toEqual(["§02 Other", "margin"]);
  document.querySelector('[data-z="title"]')!.textContent = "Different";
  bar.render();
  expect(host.querySelectorAll(".zoom-outline-row")).toHaveLength(3);
});

for (const width of [1099, 1100, 1280]) test(`walk 14: first visit at window width ${width}`, () => {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  const { bar } = setup();
  expect(bar.isOpen()).toBe(false);
  expect(localStorage.getItem(SIDEBAR_KEY)).toBeNull();
});

// The model supplies the title; DOM outline text and a stale shelf response cannot override it.
test("the open row follows the first live H1, including clearing, and survives a shelf refresh", async () => {
  let reading = modelDoc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Body"));
  const { bar, host } = setup({ document: () => reading });
  bar.setRecord("margin");
  await flush();
  expect(bar.rows()[0]!.title).toBe("margin");
  reading = modelDoc(marker(pid("julian", 0), "heading"), text(pid("julian", 1), "Live title"));
  bar.render();
  expect(host.querySelector('.zoom-doc-row[aria-current="page"] .zoom-doc-title')?.textContent).toBe("Live title");
  expect(bar.rows()[0]!.title).toBe("Live title");
  bar.setRecord("margin");
  await flush();
  expect(bar.rows()[0]!.title).toBe("Live title");
  reading = modelDoc(marker(pid("julian", 0), "heading"));
  bar.render();
  expect(bar.rows()[0]!.title).toBe("margin");
});

test("named birth refuses paths and shelf collisions, while empty Enter chooses the free untitled name", async () => {
  const names = ["margin", "untitled", "untitled-2", "archived"];
  const births: string[] = [];
  const net = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      const { name } = JSON.parse(String(init.body)) as { name: string };
      births.push(name);
      names.push(name);
      return new Response(JSON.stringify({ name }), { status: 201 });
    }
    const url = String(input);
    if (new URL(url).pathname === "/") return new Response(JSON.stringify(names.map(name => ({ name, path: `/r/${name}.zettel`, root: "/r" }))));
    return new Response(JSON.stringify({ states: [], archived: [] }));
  });
  const { bar, host, opened } = setup({ fetch: net });
  await flush();
  bar.toggle();
  bar.makeRecord();
  expect(bar.isOpen()).toBe(true);
  const input = host.querySelector<HTMLInputElement>(".zoom-doc-name")!;
  const submit = async (value: string) => {
    input.value = value;
    input.closest("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
  };
  for (const name of ["a/b", "margin", "margin.zettel", "archived"]) {
    await submit(name);
    expect(host.querySelector('[role="alert"]')?.textContent).not.toBe("");
    expect(births).toEqual([]);
  }
  await submit("");
  expect(births).toEqual(["untitled-3"]);
  expect(opened).toEqual(["untitled-3"]);
  expect(host.querySelector(".zoom-doc-name")).toBeNull();
  bar.makeRecord();
  const named = host.querySelector<HTMLInputElement>(".zoom-doc-name")!;
  named.value = "Field notes";
  named.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  await flush();
  expect(births).toEqual(["untitled-3", "Field notes"]);
  expect(opened).toEqual(births);
});

test("a renamed page selects the fresh shelf row without retaining the old name", async () => {
  const net = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(
    new URL(String(input)).pathname === "/" ? [{ name: "insulin-study", path: "/held/insulin-study.zettel", root: "/held" }] : { states: [] },
  ))) as unknown as typeof fetch;
  const { bar, host } = setup({ fetch: net });
  bar.setRecord("insulin-study");
  await vi.waitFor(() => expect(bar.rows().map((row) => row.name)).toEqual(["insulin-study"]));
  expect(host.querySelector('[aria-current="page"]')?.textContent).toContain("insulin-study");
});

test("the archived record is findable from inside itself and from another record", async () => {
  let archived = false;
  let current = "halves";
  let reading = modelDoc(marker(pid("julian", 0), "heading"), text(pid("julian", 1), "Half-lives"));
  const net = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({ record: "halves", archived: true, seat: "julian" });
      archived = true;
      return new Response("{}");
    }
    if (path === "/") return new Response(JSON.stringify([
      { name: "halves", title: "Half-lives", path: "/r/halves.zettel", root: "/r" },
      { name: "r", title: "r", path: "/r/r.zettel", root: "/r" },
    ]));
    if (path === "/.shelf/arrangement") return new Response(JSON.stringify({
      groups: [], unreadable: [], archives: [{ name: "halves", at: "2026-09-13", archived }],
    }));
    return new Response(JSON.stringify({ states: [] }));
  });
  const { bar, host } = setup({ fetch: net, document: () => reading });
  const editor = document.getElementById("editor")!;
  editor.innerHTML = '<h1 data-z="title">Half-lives</h1>';
  bar.setRecord(current);
  await flush();
  bar.setArchived("halves", true);
  await flush();
  expect(host.querySelector(".zoom-doc-archived-count")?.textContent).toBe("1");
  expect(host.querySelectorAll(".zoom-doc-entry")).toHaveLength(1);

  const sheet = document.createElement("div");
  document.body.append(sheet);
  const find = mountQuickFind({
    host: sheet, win: window, go: () => {},
    candidates: () => findCandidates({
      documents: bar.rows(), archived: bar.archived(), record: current,
      title: bar.rows().find(row => row.current)?.title ?? current,
      doc: reading, editor, self: "julian",
    }),
  });
  bars.push(find);
  for (const name of ["halves", "r"]) {
    current = name;
    if (name === "r") {
      reading = modelDoc(marker(pid("julian", 0), "heading"), text(pid("julian", 1), "r"));
      editor.innerHTML = '<h1 data-z="title">r</h1>';
      bar.setRecord(name);
      await flush();
    }
    expect(bar.rows().find(row => row.name === "halves")?.title).toBe("Half-lives");
    find.open();
    expect(sheet.textContent).not.toContain("Half-lives");
    const field = sheet.querySelector<HTMLInputElement>(".zoom-find-input")!;
    field.value = "half";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sheet.querySelectorAll('.zoom-find-row[data-kind="record"]')).toHaveLength(0);
    sheet.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    // The title is also a passage while reading this record. Counting every kind made the
    // archive scene report two matches as a failure; moving to another record hid that mistake.
    const matches = [...sheet.querySelectorAll<HTMLElement>(".zoom-find-row")];
    expect(matches.map(row => row.dataset["kind"])).toEqual(name === "halves" ? ["passage", "record"] : ["record"]);
    const found = matches.filter(row => row.dataset["kind"] === "record");
    expect(found).toHaveLength(1);
    expect(found[0]?.querySelector(".zoom-find-words")?.textContent).toBe("Half-lives");
    expect(found[0]?.querySelector(".zoom-find-where")?.textContent).toBe("archived");
    find.close();
  }
});

// THE PANE'S OWN KEY, and the law the file states at the top: it binds one, and it is not Escape.
test("Cmd/Ctrl+\\ opens and shuts the pane, and every other key passes through untouched", () => {
  const { bar } = setup();
  const press = (key: string, mod = true): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { key, metaKey: mod, bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event;
  };
  const before = bar.isOpen();
  const toggled = press("\\");
  expect(toggled.defaultPrevented).toBe(true);
  expect(bar.isOpen()).toBe(!before);
  press("\\");
  expect(bar.isOpen()).toBe(before);

  // The handshake this module must stay out of: Escape is not its business, and neither is
  // anything else. An untouched event is what lets the float and the level router do their work.
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(false);
  expect(press("b").defaultPrevented).toBe(false);
  expect(bar.isOpen()).toBe(before);
  bar.destroy();
});

test("a destroyed pane leaves its key behind with it", () => {
  const { bar } = setup();
  const before = bar.isOpen();
  bar.destroy();
  const after = new KeyboardEvent("keydown", { key: "\\", metaKey: true, bubbles: true, cancelable: true });
  document.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  expect(bar.isOpen()).toBe(before);
});

test("startup does not load archives, even with an old expanded preference; opening Archived does", async () => {
  localStorage.setItem('newsprint:archived-open', 'open');
  const asked: URL[] = [];
  const net = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input)); asked.push(url);
    if (url.pathname === '/') return new Response(JSON.stringify([
      { name: 'active', title: 'Active', path: '/r/active.zettel', root: '/r' },
      { name: 'old', ...(url.searchParams.get('archived') === '0' ? {} : {title: 'Old notes'}), path: '/r/old.zettel', root: '/r' },
    ]));
    if (url.pathname === '/.shelf/arrangement') return new Response(JSON.stringify({ groups: [], unreadable: [], archives: [{ name: 'old', archived: true, at: '2026-09-13' }] }));
    return new Response(JSON.stringify({ states: [] }));
  }) as typeof fetch;
  const { host } = setup({ fetch: net });
  await flush();
  expect(asked.filter(url => url.pathname !== '/.shelf/arrangement').every(url => url.searchParams.get('archived') === '0')).toBe(true);
  const toggle = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Archived'))!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  toggle.click();
  await vi.waitFor(() => expect(host.textContent).toContain('Old notes'));
  expect(asked.some(url => url.pathname === '/' && !url.searchParams.has('archived'))).toBe(true);
});

test("shows loading feedback, publishes titles before status arrives, and keeps rows on failure", async () => {
  const pending = new Map<string, (response: Response) => void>();
  const net = (input: RequestInfo | URL) => new Promise<Response>(resolve => pending.set(new URL(String(input)).pathname, resolve));
  const { bar, host } = setup({ fetch: net });
  const status = host.querySelector<HTMLElement>('.zoom-sidebar-status')!;
  expect(status?.querySelector('.zoom-loading')?.getAttribute('aria-label')).toBe('Loading records');
  expect(status.textContent).toBe('');
  expect(host.querySelector('#zoom-sidebar-body')?.getAttribute('aria-busy')).toBe('true');
  const docs = [{ name: 'margin', title: 'The Margin', path: '/r/margin.zettel', root: '/r' }];
  pending.get('/')!(new Response(JSON.stringify(docs)));
  pending.get('/.shelf/arrangement')!(new Response(JSON.stringify({ groups: [], unreadable: [], archives: [] })));
  await vi.waitFor(() => expect(bar.rows()[0]?.title).toBe('The Margin'));
  expect(status.hidden).toBe(true);
  expect(host.querySelector('#zoom-sidebar-body')?.getAttribute('aria-busy')).toBe('false');
  const lateState = pending.get('/.shelf/state')!;
  bar.setRecord('margin');
  expect(status.querySelector('.zoom-loading')?.getAttribute('aria-label')).toBe('Updating records');
  pending.get('/')!(new Response(JSON.stringify(docs)));
  pending.get('/.shelf/arrangement')!(new Response(JSON.stringify({ groups: [], unreadable: [], archives: [] })));
  pending.get('/.shelf/state')!(new Response(JSON.stringify({ states: [{ record: 'margin', waiting: true, reason: { rule: 'open', count: 1 } }] })));
  await vi.waitFor(() => expect(bar.rows()[0]?.owed).toBe(true));
  lateState(new Response(JSON.stringify({ states: [] })));
  await flush();
  expect(bar.rows()[0]?.owed).toBe(true);
  const archive = bar.loadArchives();
  expect(status.querySelector('.zoom-loading')?.getAttribute('aria-label')).toBe('Loading archived records');
  pending.get('/')!(new Response('offline', { status: 503 }));
  pending.get('/.shelf/arrangement')!(new Response(JSON.stringify({ groups: [], unreadable: [], archives: [] })));
  pending.get('/.shelf/state')!(new Response(JSON.stringify({ states: [] })));
  await expect(archive).rejects.toThrow(/503/);
  expect(bar.rows()[0]?.title).toBe('The Margin');
  expect(status.hidden).toBe(false);
  expect(status.textContent).toContain('503');
  expect(host.querySelector('#zoom-sidebar-body')?.getAttribute('aria-busy')).toBe('false');
});


test("Cancel closes record creation without writing and returns focus", async () => {
  const { bar, host, opened } = setup();
  await flush();
  bar.makeRecord();
  const input = host.querySelector<HTMLInputElement>(".zoom-doc-name")!;
  input.value = "Unsubmitted name";
  host.querySelector<HTMLButtonElement>('.zoom-doc-create button[type="button"]')!.click();
  expect(host.querySelector(".zoom-doc-name")).toBeNull();
  expect(opened).toEqual([]);
  expect(document.activeElement).toBe(host.querySelector(".zoom-doc-new"));
});
