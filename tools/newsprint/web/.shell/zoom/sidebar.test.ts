// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountSidebar } from "./sidebar.ts";
import { SIDEBAR_KEY } from "./sidebar-state.ts";

const bars: { destroy(): void }[] = [];
afterEach(() => { bars.splice(0).forEach((b) => b.destroy()); document.body.replaceChildren(); localStorage.clear(); });

const setup = (over: Record<string, unknown> = {}) => {
  // `data-z="h1"` alongside `id="h1"`, NOT the brief's `id` alone: `contentsEntries` (already
  // shipped, table-of-contents.ts:26, not editable by this task) walks `h1[data-z], h2[data-z],
  // h3[data-z]` -- a heading with no `data-z` matches nothing and yields zero entries. A real
  // editor-produced heading always carries both (packages/view-dom/src/render.ts:52), so this
  // fixture now matches production shape rather than the id-only markup the brief's Step 1 gave.
  document.body.innerHTML = `<button id="t"></button><aside id="s"></aside><div id="editor"><h1 id="h1" data-z="h1">The Margin</h1></div>`;
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/")) return new Response(JSON.stringify({ docs: [{ name: "margin", path: "/r/margin.zettel", root: "/r" }] }), { status: 200 });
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

test("it mounts open on a wide window and the toggle says so", () => {
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  const { bar, toggle } = setup();
  expect(bar.isOpen()).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("Navigation");
});

test("toggling flips the state, the attribute and the stored preference", () => {
  const { bar, toggle } = setup();
  bar.toggle();
  expect(bar.isOpen()).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(localStorage.getItem(SIDEBAR_KEY)).toBe("closed");
});

test("clicking the toggle is the same act", () => {
  const { bar, toggle } = setup();
  const before = bar.isOpen();
  toggle.click();
  expect(bar.isOpen()).toBe(!before);
});

test("both tabs exist, Documents is selected first, and switching is remembered", () => {
  const { host } = setup();
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map((t) => t.textContent)).toEqual(["Documents", "Outline"]);
  expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
  tabs[1]!.click();
  expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  expect(localStorage.getItem("newsprint:sidebar-tab")).toBe("outline");
});

// THE MERGE GATE. The sidebar is furniture: it binds no Escape handler and must not join the
// float/router handshake. A third participant would break that the same silent way the listener
// -order bug did in Z1.
test("Escape does not close the sidebar, and the sidebar consumes no Escape", () => {
  const { bar } = setup();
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
test("the outline re-derives from the editor rather than snapshotting it", () => {
  const { bar, host } = setup();
  (host.querySelectorAll<HTMLElement>('[role="tab"]')[1]!).click();
  expect([...host.querySelectorAll(".zoom-outline-row")].map((r) => r.textContent))
    .toEqual(["§01 The Margin"]);

  const editor = document.getElementById("editor")!;
  const h2 = document.createElement("h2");
  h2.id = "h2";
  h2.dataset["z"] = "h2";
  h2.textContent = "Regulation";
  editor.append(h2);
  bar.render();

  expect([...host.querySelectorAll(".zoom-outline-row")].map((r) => r.textContent))
    .toEqual(["§01 The Margin", "Regulation"]);
});

test("the foot carries the theme control, the seat and Staff", async () => {
  const { host } = setup();
  await Promise.resolve();
  expect(host.querySelector("#theme-control-host")).not.toBeNull();
  expect(host.querySelector(".zoom-seat")!.textContent).toContain("julian");
  const staff = host.querySelector<HTMLAnchorElement>(".zoom-staff")!;
  expect(staff.getAttribute("href")).toBe("./staff.html");
});

test("no New document door — the new shell fences that control out", () => {
  const { host } = setup();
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
    if (url.endsWith("/")) return new Response(JSON.stringify({ docs: [] }), { status: 200 });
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
test("activating an outline row scrolls its heading into view, and opens no document", () => {
  const { host, opened } = setup();
  (host.querySelectorAll<HTMLElement>('[role="tab"]')[1]!).click();
  const heading = document.getElementById("h1")!;
  const scrollIntoView = vi.fn();
  heading.scrollIntoView = scrollIntoView;
  host.querySelector<HTMLButtonElement>(".zoom-outline-row")!.click();
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  expect(opened).toEqual([]);
});
