// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { Doc } from "@zettel/model";
import type { bootShell } from "../boot.ts";

// Exercise the real entry, router, staff view, sidebar and finder. Only record boot and editing
// are stand-ins: this scene reads staff and navigates, and never writes a record.
vi.mock("../../editor-mount.ts", () => ({
  createEditorMount: () => (doc: Doc) => ({
    doc, agent: "julian", subscribe: () => () => {}, destroy: () => {},
  }),
}));
vi.mock("../boot.ts", () => ({
  bootShell: vi.fn(async (...[mount, opts]: Parameters<typeof bootShell>) => {
    const { Client } = await import("@zettel/collaboration");
    const { doc, marker, pid, serialize, text } = await import("@zettel/model");
    const client = new Client("archivist/notes", serialize(doc(
      marker(pid("archivist/notes", 0), "paragraph"), text(pid("archivist/notes", 1), "Notes."),
    )));
    const editor = mount({} as never)(client.doc, document.getElementById("editor")!, {} as never);
    window.addEventListener("pagehide", () => editor.destroy(), { once: true });
    opts?.onRecordMounted?.({ name: "r", client });
    return { client, follow: vi.fn(), navigate: vi.fn(), destroy: vi.fn() };
  }),
}));

const shell = resolve("tools/newsprint/web/.shell");
const snapshot = {
  runners: [{ seat: "archivist/notes", machine: { repos: [], egress: "none" }, hasResumeArgv: false }],
  running: [], runs: [], records: [],
};

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("Staff keeps the actual shell mounted, routes the finder, and stops reading on exit", async () => {
  history.replaceState(null, "", "/r/zoom/?as=julian");
  document.body.innerHTML = readFileSync(resolve(shell, "zoom/index.html"), "utf8").split("<body>")[1]!.split("</body>")[0]!;
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  localStorage.setItem("newsprint:sidebar", "open");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const every = vi.spyOn(window, "setInterval");
  const cancel = vi.spyOn(window, "clearInterval");
  let nextReading: Promise<Response> | undefined;
  const staffRead = vi.fn(() => nextReading ?? Promise.resolve(new Response(JSON.stringify(snapshot), { headers: { etag: '"staff"' } })));
  vi.stubGlobal("fetch", vi.fn((url: RequestInfo | URL) => {
    if (String(url).endsWith("/staff")) return staffRead();
    return Promise.resolve(new Response(JSON.stringify(new URL(String(url), location.href).pathname === "/"
      ? [{ name: "r", path: "/r.zettel", root: "/" }] : { states: [] })));
  }));
  await import("./main.ts");
  await vi.waitFor(() => expect(document.querySelector(".zoom-crumb-here")?.textContent).toBe("r"));
  const topbar = document.querySelector("#zoom-topbar .zoom-crumb")!;
  const sidebar = document.querySelector("#zoom-sidebar .zoom-sidebar-body")!;
  const editor = document.getElementById("editor")!;
  const chromeStayed = () => {
    expect(document.querySelector("#zoom-topbar .zoom-crumb")).toBe(topbar);
    expect(document.querySelector("#zoom-sidebar .zoom-sidebar-body")).toBe(sidebar);
    expect(topbar.isConnected && sidebar.isConnected).toBe(true);
    expect(document.getElementById("zoom-sidebar")!.hidden).toBe(false);
    expect(document.getElementById("editor")).toBe(editor);
  };
  // THE HASH IS THE DOOR THIS TEST IS ABOUT. The sidebar's Staff link left the foot with change
  // awareness (slice 1) and ⌘P's "place" row is the door a person uses; both arrive here, at
  // `#staff`, which is what the level itself answers to. The finder's own routing is covered by
  // `shell-zoom-staff.e2e.ts`, end to end, in a browser.
  location.hash = "#staff";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await vi.waitFor(() => expect(document.querySelectorAll("#zoom-page .staff-row")).toHaveLength(1));
  expect(location.hash).toBe("#staff");
  chromeStayed();
  expect(editor.hidden).toBe(true);
  expect(document.getElementById("zoom-foot")!.hidden).toBe(true);
  expect(document.querySelector(".staff-masthead, #staff-back, #staff-crumb")).toBeNull();
  expect(topbar.querySelector(".zoom-crumb-here")?.textContent).toBe("Staff");
  expect(topbar.querySelector<HTMLButtonElement>(".zoom-crumb-record")!.hidden).toBe(true);
  expect(topbar.querySelector<HTMLElement>(".zoom-crumb-sep")!.hidden).toBe(true);
  expect(document.querySelector(".staff-row")?.getAttribute("href")).toBe("#staff/archivist%2Fnotes");
  const pollIndex = every.mock.calls.findIndex(([, delay]) => delay === 5_000);
  expect(pollIndex).toBeGreaterThanOrEqual(0);
  const tick = every.mock.calls[pollIndex]![0] as () => Promise<void>;
  const timer = every.mock.results[pollIndex]!.value;
  await tick();
  expect(staffRead).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith("/.well-known/zettel/staff", { method: "GET", headers: { "If-None-Match": '"staff"' } });

  Reflect.set(window, "staffSentinel", "same page");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "p", metaKey: true, bubbles: true, cancelable: true }));
  expect(document.getElementById("zoom-find")!.hidden).toBe(false);
  const input = document.querySelector<HTMLInputElement>(".zoom-find-input")!;
  input.value = "archivist";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector(".zoom-find-row[data-kind='staff']")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(location.hash).toBe("#staff/archivist%2Fnotes");
  expect(Reflect.get(window, "staffSentinel")).toBe("same page");
  expect(document.getElementById("zoom-find")!.hidden).toBe(true);
  expect(document.querySelector(".staff-seat")?.textContent).toBe("archivist/notes");
  expect(topbar.querySelector(".zoom-crumb-here")?.textContent).toBe("Archivist");
  expect(topbar.querySelector(".zoom-crumb-step")?.textContent).toBe("Staff");
  chromeStayed();
  topbar.querySelector<HTMLButtonElement>(".zoom-crumb-step")!.click();
  expect(location.hash).toBe("#staff");
  expect(every.mock.calls.filter(([, delay]) => delay === 5_000)).toHaveLength(1);

  // A response already in flight may finish after the staff level has closed.
  let finish!: (value: Response) => void;
  nextReading = new Promise(resolve => { finish = resolve; });
  const pending = tick();
  const reads = staffRead.mock.calls.length;
  document.querySelector<HTMLButtonElement>(".zoom-doc-row")!.click();
  expect(location.hash).toBe("");
  expect(editor.hidden).toBe(false);
  expect(document.getElementById("zoom-foot")!.hidden).toBe(false);
  expect(document.getElementById("zoom-staff")!.hidden).toBe(true);
  expect(cancel).toHaveBeenCalledWith(timer);
  const before = document.getElementById("staff-list")!.innerHTML;
  finish(new Response(JSON.stringify({ ...snapshot, runners: [] })));
  await pending;
  await tick();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(staffRead).toHaveBeenCalledTimes(reads);
  expect(document.getElementById("staff-list")!.innerHTML).toBe(before);
  expect(topbar.querySelector(".zoom-crumb-here")?.textContent).toBe("r");
  chromeStayed();
});

test("the retired crumb segment is absent from every shell source, including comments", () => {
  const retired = "Lib" + "rary";
  for (const name of readdirSync(shell, { recursive: true }) as string[]) {
    if (name.split("/").includes("dist") || !/\.(?:[cm]?tsx?|jsx?|css|html)$/.test(name)) continue;
    expect(readFileSync(resolve(shell, name), "utf8"), name).not.toContain(retired);
  }
});
