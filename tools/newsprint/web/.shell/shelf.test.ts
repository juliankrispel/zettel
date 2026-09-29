// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mountShelf, type ShelfMount } from "./shelf.ts";

const dir = resolve(process.cwd(), "tools/newsprint/web/.shell");
const html = readFileSync(resolve(dir, "index.html"), "utf8");
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

let mounted: ShelfMount | null = null;

beforeEach(() => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.replaceWith(document.importNode(parsed.documentElement, true));
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    },
  });
});

afterEach(() => {
  mounted?.destroy();
  mounted = null;
});

const network = (posts: { url: string; body: string }[] = []): typeof fetch => vi.fn(async (input, init) => {
  const url = new URL(String(input));
  if (init?.method === "POST") {
    posts.push({ url: url.pathname, body: String(init.body) });
    return json({ name: "notes/new page", keyNote: "Keep this birth key." }, 201);
  }
  if (url.pathname === "/") return json([
    { name: "notes/current", title: "Current title", path: "/tmp/notes/current.zettel", root: "/tmp/notes", seat: null, active: null },
    { name: "notes/owed", title: "waiting work", path: "/tmp/notes/owed.zettel", root: "/tmp/notes", seat: null, active: "2026-09-03T08:00:00Z" },
    { name: "notes/fallback", path: "/tmp/notes/fallback.zettel", root: "/tmp/notes", seat: null, active: null },
    { name: "notes/empty", title: "", path: "/tmp/notes/empty.zettel", root: "/tmp/notes", seat: null, active: null },
  ]);
  if (url.pathname === "/.shelf/arrangement") return json({
    groups: [{
      title: "Working set", level: 1, note: "", root: "/tmp/notes",
      members: [
        { name: "notes/current", outcome: "resolved", record: "notes/current" },
        { name: "notes/owed", outcome: "resolved", record: "notes/owed" },
      ],
    }],
    unreadable: [],
  });
  if (url.pathname === "/.shelf/state") return json({ states: [
    { record: "notes/current", waiting: false, owed: null, reason: { rule: "here", seats: ["cc/shelf"] } },
    { record: "notes/owed", waiting: true, owed: { count: 2, counterpart: "advisor/one" }, reason: { rule: "owed", count: 2, counterpart: "advisor/one", others: 0 } },
    { record: "notes/fallback", waiting: false, owed: null, reason: { rule: "silent" } },
    { record: "notes/empty", waiting: false, owed: null, reason: { rule: "silent" } },
  ] });
  return json({ error: "missing" }, 404);
}) as typeof fetch;

const open = async (doFetch: typeof fetch = network()): Promise<HTMLDialogElement> => {
  mounted = mountShelf({
    document,
    url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"),
    fetch: doFetch,
  });
  document.getElementById("documents")!.click();
  await vi.waitFor(() => expect(document.querySelectorAll(".shelf-record").length).toBeGreaterThan(0));
  return document.getElementById("shelf") as HTMLDialogElement;
};

test("the menu opens one native shelf, titles win, and waiting copy has one phrase", async () => {
  const trigger = document.getElementById("documents") as HTMLAnchorElement;
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve(dir, "shelf.css"), "utf8");
  document.head.append(style);
  const dialog = await open();
  let waitingCount: number | null = -1;
  mounted!.onWaiting((count) => { waitingCount = count; });

  expect(trigger.getAttribute("href")).toBe("/");
  expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(dialog.open).toBe(true);
  expect(document.querySelectorAll("dialog#shelf")).toHaveLength(1);
  expect(dialog.querySelector(".shelf-waiting")?.textContent).toContain("1 waiting on you");
  expect(waitingCount).toBe(2);
  expect(dialog.querySelector(".shelf-waiting summary")?.getAttribute("aria-label")).toBe("1 waiting on you");
  expect(dialog.querySelector('[data-record="notes/owed"]')?.textContent).toContain("2 waiting on you");
  expect(dialog.querySelector('[data-record="notes/owed"]')?.getAttribute("aria-label")).toContain("2 waiting on you");
  expect(dialog.querySelector('[data-record="notes/owed"]')?.getAttribute("title")).toContain("2 waiting on you");
  expect(dialog.querySelector('[data-record="notes/owed"]')?.textContent).toContain("waiting work");
  expect(dialog.querySelector('[data-record="notes/fallback"]')?.textContent).toContain("notes/fallback");
  expect(dialog.querySelector('[data-record="notes/empty"]')?.textContent).toContain("notes/empty");
  expect(dialog.textContent).not.toMatch(/needs you|awaits you/i);

  const owed = dialog.querySelector<HTMLAnchorElement>('a[data-record="notes/owed"]')!;
  expect(owed.getAttribute("href")).toBe("/notes/owed/?as=cc%2Fshelf");
  expect(dialog.querySelector('[data-record="notes/current"]')?.tagName).toBe("SPAN");
  const currentMeta = dialog.querySelector<HTMLElement>('.shelf-results [data-record="notes/current"] .shelf-record-current');
  expect(currentMeta?.textContent).toBe("open now");
  expect(getComputedStyle(currentMeta!).justifySelf).toBe("end");
  const owedMeta = dialog.querySelector<HTMLElement>('.shelf-results [data-record="notes/owed"] .shelf-record-waiting');
  expect(owedMeta?.textContent).toBe("2 waiting on you");
  expect(getComputedStyle(owedMeta!).justifySelf).toBe("end");
  expect(getComputedStyle(dialog).width).toBe("480px");
  // THE ONE LINK ON THE SHELF'S MORE MENU WAS "Staff", and it went with that page (board row 180).
  // What is left there are views of the shelf itself, which is the whole of what this menu now is.
  expect(dialog.querySelector('.shelf-more a')).toBeNull();
  expect([...dialog.querySelectorAll<HTMLElement>('.shelf-more [data-shelf-view]')].map((node) => node.dataset["shelfView"]))
    .toEqual(["arrangement", "activity", "folder"]);

  const find = dialog.querySelector<HTMLInputElement>("#shelf-find")!;
  find.value = "waiting work";
  find.dispatchEvent(new Event("input"));
  expect(owed.hidden).toBe(false);
  expect((dialog.querySelector('[data-record="notes/fallback"]') as HTMLElement).hidden).toBe(true);
  expect(owed.getAttribute("href")).toBe("/notes/owed/?as=cc%2Fshelf");

  dialog.close();
  mounted!.openWaiting();
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector<HTMLDetailsElement>(".shelf-waiting")?.open).toBe(true);

  trigger.click();
  expect(dialog.open).toBe(false);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});

test("backdrop closes the shelf and restores focus", async () => {
  const dialog = await open();
  dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(document.getElementById("documents"));
});

test("new-document dismissal consumes one layer, clears the form, and shelf dismissal resets presentation", async () => {
  const dialog = await open();
  const toggle = document.getElementById("shelf-new-toggle") as HTMLButtonElement;
  const form = document.getElementById("shelf-new-form") as HTMLFormElement;
  const name = document.getElementById("shelf-new-name") as HTMLInputElement;
  const status = document.getElementById("shelf-new-status")!;
  toggle.click();
  name.value = "Unfinished name";
  status.textContent = "A refusal";

  name.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(dialog.open).toBe(true);
  expect(form.hidden).toBe(true);
  expect(name.value).toBe("");
  expect(status.textContent).toBe("");
  expect(document.activeElement).toBe(toggle);

  toggle.click();
  expect(name.value).toBe("");
  name.value = "Also unfinished";
  (document.getElementById("shelf-new-cancel") as HTMLButtonElement).click();
  expect(document.activeElement).toBe(toggle);
  toggle.click();
  expect(name.value).toBe("");

  const find = document.getElementById("shelf-find") as HTMLInputElement;
  find.value = "waiting";
  find.dispatchEvent(new Event("input"));
  (dialog.querySelector(".shelf-more > summary") as HTMLElement).click();
  (dialog.querySelector('[data-shelf-view="activity"]') as HTMLButtonElement).click();
  dialog.close();
  expect(document.activeElement).toBe(document.getElementById("documents"));

  document.getElementById("documents")!.click();
  expect(find.value).toBe("");
  expect(dialog.querySelector<HTMLDetailsElement>(".shelf-more")?.open).toBe(false);
  expect(dialog.querySelector('[data-shelf-view="arrangement"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(form.hidden).toBe(true);
});

test("only a plain record-row click is handed to the in-page navigator and closes the shelf", async () => {
  const navigate = vi.fn((event: MouseEvent) => {
    if (event.metaKey || event.button !== 0) return false;
    event.preventDefault();
    return true;
  });
  mounted = mountShelf({
    document,
    url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"),
    fetch: network(),
    onRecordClick: navigate,
  });
  document.getElementById("documents")!.click();
  await vi.waitFor(() => expect(document.querySelector('a[data-record="notes/owed"]')).not.toBeNull());
  const row = document.querySelector<HTMLAnchorElement>('a[data-record="notes/owed"]')!;
  const plain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  row.dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(true);
  expect(navigate).toHaveBeenLastCalledWith(plain, "notes/owed");
  expect((document.getElementById("shelf") as HTMLDialogElement).open).toBe(false);
});

test("the Paper-approved Command/Control-P chord opens and focuses Quick Find", async () => {
  mounted = mountShelf({ document, url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"), fetch: network() });
  const event = new KeyboardEvent("keydown", { key: "p", metaKey: true, bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect((document.getElementById("shelf") as HTMLDialogElement).open).toBe(true);
  expect(document.activeElement).toBe(document.getElementById("shelf-find"));
});

test.each([
  ["/", "document list"],
  ["/.shelf/arrangement", "arrangement"],
  ["/.shelf/state", "shelf's state"],
])("a failed %s read is spoken in place", async (failed, words) => {
  const doFetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === failed) return json({ error: "no" }, 503);
    return network()(input);
  }) as typeof fetch;
  mounted = mountShelf({ document, url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"), fetch: doFetch });
  document.getElementById("documents")!.click();
  await vi.waitFor(() => expect(document.querySelector(".shelf-refusals")?.textContent).toMatch(new RegExp(words, "i")));
  expect(document.querySelector(".shelf-results")?.textContent).not.toBe("No documents.");
});

test("one page-lifetime read survives close, paints before revalidation, and shares its conditional request", async () => {
  const pending = new Map<string, (response: Response) => void>();
  const calls = new Map<string, number>();
  const reply = (path: string, title: string): Response => {
    if (path === "/") return new Response(JSON.stringify([
      { name: "notes/current", title, path: "/tmp/current.zettel", root: "/tmp", seat: null, active: null },
    ]), { status: 200, headers: { "content-type": "application/json", etag: '"shelf"' } });
    if (path === "/.shelf/arrangement") return json({ groups: [], unreadable: [] });
    return json({ states: [{ record: "notes/current", waiting: false, owed: null, reason: { rule: "silent" } }] });
  };
  const doFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const count = calls.get(path) ?? 0;
    calls.set(path, count + 1);
    if (path === "/" && count === 1) {
      expect(init?.headers).toEqual({ "If-None-Match": '"shelf"' });
    }
    return new Promise<Response>((resolve) => pending.set(`${path}:${count}`, resolve));
  }) as typeof fetch;
  mounted = mountShelf({ document, url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"), fetch: doFetch });
  const trigger = document.getElementById("documents")!;
  trigger.click();
  expect(document.querySelector(".shelf-results")?.textContent).toBe("Reading the shelf…");
  expect([...pending.keys()].sort()).toEqual(["/:0", "/.shelf/arrangement:0", "/.shelf/state:0"].sort());
  const first = mounted!.refresh();
  expect(mounted!.refresh()).toBe(first);
  expect([...calls.values()]).toEqual([1, 1, 1]);
  trigger.click();
  pending.get("/:0")!(reply("/", "Remembered title"));
  pending.get("/.shelf/arrangement:0")!(reply("/.shelf/arrangement", ""));
  pending.get("/.shelf/state:0")!(reply("/.shelf/state", ""));
  await first;
  expect(document.querySelector(".shelf-record-title")).toBeNull();

  trigger.click();
  const remembered = document.querySelector(".shelf-record-title");
  expect(remembered?.textContent).toBe("Remembered title");
  expect(Object.fromEntries(calls)).toEqual({ "/": 2, "/.shelf/arrangement": 1, "/.shelf/state": 1 });
  pending.get("/:1")!(new Response(null, { status: 304, headers: { etag: '"shelf"' } }));
  await vi.waitFor(() => expect(pending.has("/.shelf/state:1")).toBe(true));
  pending.get("/.shelf/state:1")!(reply("/.shelf/state", ""));
  await mounted!.refresh();
  expect(document.querySelector(".shelf-record-title")).toBe(remembered);
});

test("a failed background revalidation keeps the page-lifetime shelf rows", async () => {
  const fallback = network();
  let indexReads = 0;
  const doFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input)).pathname !== "/") return fallback(input, init);
    indexReads++;
    if (indexReads === 1) return Promise.resolve(new Response(JSON.stringify([
      { name: "notes/current", title: "Remembered title", path: "/tmp/current.zettel", root: "/tmp", seat: null, active: null },
    ]), { status: 200, headers: { "content-type": "application/json", etag: '"shelf"' } }));
    expect(init?.headers).toEqual({ "If-None-Match": '"shelf"' });
    return Promise.resolve(json({ error: "offline" }, 503));
  }) as typeof fetch;
  const dialog = await open(doFetch);
  expect(dialog.querySelector(".shelf-record-title")?.textContent).toBe("Remembered title");

  dialog.close();
  document.getElementById("documents")!.click();
  await mounted!.refresh();

  expect(dialog.querySelector(".shelf-record-title")?.textContent).toBe("Remembered title");
  expect(dialog.querySelector(".shelf-refusals")?.textContent).toMatch(/document list answered 503/i);
  expect(mounted!.currentIndex()?.docs[0]?.title).toBe("Remembered title");
});

test("New document uses the existing endpoint, keeps the receipt, and follows a shell URL", async () => {
  const posts: { url: string; body: string }[] = [];
  const navigate = vi.fn();
  const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
  mounted = mountShelf({
    document,
    url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"),
    fetch: network(posts),
    navigate,
    storage,
  });
  document.getElementById("documents")!.click();
  (document.getElementById("shelf-new-toggle") as HTMLButtonElement).click();
  const input = document.getElementById("shelf-new-name") as HTMLInputElement;
  input.value = "Draft";
  (document.getElementById("shelf-new-form") as HTMLFormElement).requestSubmit();
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  expect(posts).toEqual([{
    url: "/.well-known/zettel/records",
    body: JSON.stringify({ name: "Draft", seat: "cc/shelf" }),
  }]);
  expect(storage.setItem).toHaveBeenCalledWith("newsprint:birth-receipt:notes/new page", "Keep this birth key.");
  expect(navigate).toHaveBeenCalledWith("/notes/new%20page/?as=cc%2Fshelf");
});

test("a refused birth stays in the form and re-enables Create", async () => {
  const fallback = network();
  const doFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" ? Promise.resolve(json({ error: "That name is taken." }, 409)) : fallback(input, init),
  ) as typeof fetch;
  const navigate = vi.fn();
  mounted = mountShelf({
    document,
    url: new URL("https://example.test/notes/current/?as=cc%2Fshelf"),
    fetch: doFetch,
    navigate,
  });
  document.getElementById("documents")!.click();
  (document.getElementById("shelf-new-toggle") as HTMLButtonElement).click();
  (document.getElementById("shelf-new-name") as HTMLInputElement).value = "Taken";
  (document.getElementById("shelf-new-form") as HTMLFormElement).requestSubmit();
  await vi.waitFor(() => expect(document.getElementById("shelf-new-status")?.textContent).toBe("That name is taken."));
  expect((document.querySelector('#shelf-new-form button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);
  expect(navigate).not.toHaveBeenCalled();
});

test("the shelf stylesheet uses only the existing semantic tokens", () => {
  const css = readFileSync(resolve(dir, "shelf.css"), "utf8");
  const source = readFileSync(resolve(dir, "shelf.ts"), "utf8");
  const main = readFileSync(resolve(dir, "main.ts"), "utf8");
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  expect([...css.matchAll(/border-radius:\s*([^;]+);/g)].every((m) => m[1]!.trim().startsWith("var("))).toBe(true);
  expect([...css.matchAll(/font-family:\s*([^;]+);/g)].every((m) => m[1]!.trim().startsWith("var("))).toBe(true);
  expect(css).toMatch(/\.shelf-waiting[^}]*var\(--obligation\)/s);
  expect(css).toMatch(/\.shelf-record-title[^}]*var\(--font-document\)/s);
  expect(css).not.toMatch(/\.shelf-group h3,[\s\S]*?text-transform:\s*uppercase/);
  expect(source).toContain('import "./shelf.css"');
  expect(source).not.toMatch(/needs you|awaits you/i);
  expect(main.match(/mountShelf\(\)/g)).toHaveLength(1);
});


test("top-bar debt survives presence and index 304; a failed debt read is unknown", async () => {
  const fallback = network();
  let reads = 0;
  let stateReads = 0;
  const doFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === "/" && reads++ > 0) return new Response(null, { status: 304 });
    if (path === "/.shelf/state") {
      if (stateReads++ === 2) return json({ error: "offline" }, 503);
      return json({ states: [
        { record: "notes/current", waiting: false, reason: { rule: "here", seats: ["cc/reader"] }, owed: { count: 3, counterpart: "advisor/one" } },
        { record: "outside-index", waiting: true, reason: { rule: "owed", count: stateReads, counterpart: "advisor/two", others: 0 }, owed: { count: stateReads, counterpart: "advisor/two" } },
      ] });
    }
    return fallback(input, init);
  }) as typeof fetch;
  const dialog = await open(doFetch);
  let count: number | null = -1;
  mounted!.onWaiting((n) => { count = n; });
  expect(count).toBe(4);
  expect(dialog.querySelector(".shelf-waiting")).toBeNull();
  await mounted!.refresh();
  expect(count).toBe(5);
  await mounted!.refresh();
  expect(count).toBeNull();
});
