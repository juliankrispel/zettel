// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@zettel/collaboration";
import { createEditor, type Editor } from "@zettel/editor";
import { doc, marker, pid, serialize, text, tx, spliceAt, positionCount } from "@zettel/model";
import { beforeEach, expect, test, vi } from "vitest";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { bootShell, type ShellEventSource } from "./boot.ts";
import { bindAttachmentStatus } from "@zettel/island-figure";
import type { IndexAnswer, ShelfMount } from "./shelf.ts";

const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/index.html"), "utf8");
const base = serialize(doc(
  marker(pid("seed", 0), "heading"),
  text(pid("seed", 1), "Routed heading"),
));

class FakeEvents implements ShellEventSource {
  readonly listeners = new Map<string, Set<EventListener>>();
  closed = false;

  addEventListener(type: string, listener: EventListener): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  emit(type: string, data = ""): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data }));
    }
  }

  close(): void { this.closed = true; }
}

const fakeEditor = (overrides: Partial<Editor> = {}): Editor => ({
  doc: doc(),
  isComposing: () => false,
  observeIds: () => {},
  setDoc: () => {},
  refresh: () => {},
  selectionOffsets: () => null,
  destroy: () => {},
  ...overrides,
} as Editor);

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

const network = (opts: {
  readonly txns?: readonly { readonly name: string; readonly content: unknown }[];
  readonly posts?: { url: string; body: string }[];
  /** `/doc`'s `granted` for a signed record; omitted = an unsigned record (no field at all). */
  readonly granted?: readonly string[];
  readonly founder?: string;
  /** What a POST answers: default 201; a `{ status, body }` refuses every write the way the door does. */
  readonly postAnswer?: { readonly status: number; readonly body: string };
  /** Transactions `/doc` reports as the record's own (already landed when the page opens). */
  readonly docTxns?: readonly { readonly name: string; readonly content: unknown }[];
} = {}): typeof fetch => vi.fn(async (input, init) => {
  const url = String(input);
  if (init?.method === "POST") {
    opts.posts?.push({ url, body: String(init.body) });
    if (opts.postAnswer !== undefined) return new Response(opts.postAnswer.body, { status: opts.postAnswer.status });
    return new Response("", { status: 201 });
  }
  if (url === "https://example.test/") {
    return json([{ name: "notes/demo", path: "/tmp/notes/demo.zettel", root: "/tmp" }]);
  }
  if (/https:\/\/example\.test\/notes\/(?:demo|next)\/doc/.test(url)) {
    return json({ base: JSON.parse(base), txns: opts.docTxns ?? [], ...(opts.founder === undefined ? {} : { founder: opts.founder }), ...(opts.granted === undefined ? {} : { granted: opts.granted }) });
  }
  if (/https:\/\/example\.test\/notes\/(?:demo|next)\/backlinks/.test(url)) return json({ backlinks: [] });
  if (/https:\/\/example\.test\/notes\/(?:demo|next)\/txns/.test(url)) return json({ txns: opts.txns ?? [] });
  return new Response("missing", { status: 404 });
}) as typeof fetch;

const setup = (): void => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.replaceWith(document.importNode(parsed.documentElement, true));
};

beforeEach(() => {
  setup();
  localStorage.clear();
});

test("attachment arrivals and reconnects retry failed images; a closed record ignores them", async () => {
  const stream = new FakeEvents();
  const shell = await bootShell(() => editable(), {
    document, url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network(), openEventSource: () => stream,
  });
  try {
    const asset = `assets/${"a".repeat(64)}.png`;
    const body = document.body.appendChild(document.createElement("div"));
    body.innerHTML = `<div class="fig-media"><img src="${asset}"></div>`;
    bindAttachmentStatus(body);
    const image = body.querySelector("img")!;
    image.dispatchEvent(new Event("error"));
    const original = image.src;
    stream.emit("asset", JSON.stringify({ path: "assets/../outside.png" }));
    stream.emit("asset", "malformed");
    expect(image.src).toBe(original);
    stream.emit("asset", JSON.stringify({ path: asset }));
    expect(image.src).toContain("ready=");
    image.dispatchEvent(new Event("error"));
    const first = image.src;
    stream.emit("open");
    expect(image.src).not.toBe(first);
    image.dispatchEvent(new Event("error"));
    shell?.destroy();
    const closed = image.src;
    stream.emit("asset", JSON.stringify({ path: asset }));
    expect(image.src).toBe(closed);
  } finally { shell?.destroy(); }
});

test("a seatless route names the record and quietly explains how Colophon works without starting work", async () => {
  const doFetch = network();
  const createMount = vi.fn((_session: EditorMountSession): EditorMount => vi.fn());
  const openEventSource = vi.fn(() => new FakeEvents());

  await bootShell(createMount, {
    document,
    url: new URL("https://example.test/notes/demo/?as=%20%20"),
    fetch: doFetch,
    openEventSource,
  });

  expect(doFetch).not.toHaveBeenCalled();
  expect(createMount).not.toHaveBeenCalled();
  expect(openEventSource).not.toHaveBeenCalled();
  expect(document.getElementById("record-name")?.textContent).toBe("notes/demo");
  expect(document.getElementById("boot-status")?.textContent).toBe(
    "Reading as a seat is how Colophon works. Add ?as=<seat> to this URL.",
  );
  expect(document.getElementById("boot-status")?.hidden).toBe(false);
  expect(document.getElementById("refusal")?.hidden).toBe(true);
  expect(document.getElementById("connection")?.hidden).toBe(true);
  expect(document.querySelector("[contenteditable]")) .toBeNull();
  expect(localStorage.getItem("newsprint:last-record")).toBeNull();
});

test("mounts the loaded Doc once through the injected seam and posts its commits", async () => {
  const posts: { url: string; body: string }[] = [];
  const stream = new FakeEvents();
  const mounted: { record?: unknown; element?: HTMLElement; callbacks?: Parameters<EditorMount>[2] } = {};
  let session: EditorMountSession | undefined;
  const editor = fakeEditor();
  const mount: EditorMount = vi.fn((record, element, callbacks) => {
    mounted.record = record;
    mounted.element = element;
    mounted.callbacks = callbacks;
    element.innerHTML = '<h1 data-z="heading">Rendered title</h1>';
    return editor;
  });
  const createMount = vi.fn((value: EditorMountSession): EditorMount => {
    session = value;
    return mount;
  });

  const doFetch = network({ posts, founder: "nik" });
  const shell = await bootShell(createMount, {
    document,
    url: new URL("https://example.test/notes/demo/?as=cc%2Fshell"),
    fetch: doFetch,
    openEventSource: () => stream,
  });

  expect(createMount).toHaveBeenCalledOnce();
  expect(session?.agent).toBe("cc/shell");
  expect(session?.founder).toBe("nik");
  expect(mount).toHaveBeenCalledOnce();
  expect(mounted.record).toBe(shell?.client.doc);
  expect(mounted.element).toBe(document.getElementById("editor"));
  expect(mounted.callbacks).toEqual({
    onCommit: expect.any(Function),
    onPassageArrival: expect.any(Function),
    onRefusal: expect.any(Function),
  });
  expect(document.getElementById("record-name")?.textContent).toBe("notes/demo");
  expect(document.getElementById("record-path")?.textContent).toBe("Path unavailable.");
  expect(document.getElementById("seat-value")?.textContent).toBe("C");
  expect(document.getElementById("seat")?.getAttribute("aria-label")).toBe("Seat: cc/shell");
  expect(document.getElementById("boot-status")?.hidden).toBe(true);
  expect(localStorage.getItem("newsprint:last-record")).toBe("notes/demo");
  expect(doFetch).toHaveBeenCalledTimes(2);
  expect(String(vi.mocked(doFetch).mock.calls[0]?.[0])).toBe("https://example.test/notes/demo/doc");
  expect(String(vi.mocked(doFetch).mock.calls[1]?.[0])).toBe("https://example.test/notes/demo/backlinks");

  stream.emit("open");
  expect(document.getElementById("connection")?.dataset["state"]).toBe("connected");

  const beforeCommit = Date.now();
  const id = session!.alloc!.alloc(1)[0]!;
  mounted.callbacks!.onCommit(
    tx({ agent: "cc/shell", origin: "test" }, spliceAt(shell!.client.doc, 0, 0, [text(id, "x")])),
    { origin: "dispatch" },
  );
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.url).toMatch(/^https:\/\/example\.test\/notes\/demo\/txn\?name=cc%2Fshell\./);
  expect(JSON.parse(posts[0]!.body)).toMatchObject({ agent: "cc/shell", meta: { door: "editor/dispatch" } });
  const claimedTime = JSON.parse(posts[0]!.body).meta.time;
  expect(claimedTime).toBeGreaterThanOrEqual(beforeCommit);
  expect(claimedTime).toBeLessThanOrEqual(Date.now());
  expect(JSON.parse(shell!.client.files().at(-1)!.json).meta.time).toBe(claimedTime);
  shell!.destroy();
});

test("cold boot paints the route's record name while its only blocking read is still pending", async () => {
  const stages: string[] = [];
  let answer: ((response: Response) => void) | undefined;
  const doFetch = vi.fn((input: RequestInfo | URL) => {
    if (String(input) !== "https://example.test/notes/demo/doc") return network()(input);
    return new Promise<Response>((resolve) => { answer = resolve; });
  }) as typeof fetch;
  const boot = bootShell(() => () => fakeEditor(), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: doFetch,
    onLoadStage: stage => stages.push(stage),
    openEventSource: () => new FakeEvents(),
  });

  expect(document.getElementById("record-name")?.textContent).toBe("notes/demo");
  expect(document.getElementById("record-path")?.textContent).toBe("Path unavailable.");
  expect(doFetch).toHaveBeenCalledOnce();
  expect(stages).toEqual(["fetching"]);
  answer!(json({ base: JSON.parse(base), txns: [] }));
  const shell = await boot;
  expect(stages).toEqual(["fetching", "received", "replayed", "mounted"]);
  shell?.destroy();
});

test("a later shelf reading supplies path and decorations, while arrivals invalidate that same reading", async () => {
  let publish: ((index: IndexAnswer) => void) | undefined;
  let publishWaiting: ((count: number | null) => void) | undefined;
  const invalidate = vi.fn();
  const openWaiting = vi.fn();
  const refreshShelf = vi.fn(async () => {});
  const shelf: ShelfMount = {
    currentIndex: () => null,
    onIndex: (listener) => { publish = listener; return () => {}; },
    onWaiting: (listener) => { publishWaiting = listener; return () => {}; },
    openWaiting,
    refresh: refreshShelf,
    invalidate,
    setCurrent: vi.fn(),
    setRecordClick: vi.fn(),
    close: vi.fn(),
    destroy: vi.fn(),
  };
  const stream = new FakeEvents();
  const refresh = vi.fn();
  const shell = await bootShell(() => () => fakeEditor({ refresh }), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network(),
    openEventSource: () => stream,
    shelf,
  });

  expect(document.getElementById("record-path")?.textContent).toBe("Path unavailable.");
  publish!({ docs: [{
    name: "notes/demo", title: "A proper title", path: "/tmp/notes/demo.zettel", root: "/tmp", seat: null, active: null,
  }] });
  expect(document.getElementById("record-name")?.textContent).toBe("A proper title");
  expect(document.getElementById("record-path")?.textContent).toBe("/tmp/notes/demo.zettel");
  expect(refresh).toHaveBeenCalledOnce();
  expect(refreshShelf).toHaveBeenCalledOnce();

  publishWaiting!(2);
  const obligations = document.getElementById("obligations-host")!;
  expect(obligations.textContent).toBe("●2 waiting on you");
  expect(obligations.querySelector("button")?.title).toBe("2 waiting on you");
  expect(obligations.hidden).toBe(false);
  (obligations.querySelector("button") as HTMLButtonElement).click();
  expect(openWaiting).toHaveBeenCalledOnce();
  publishWaiting!(0);
  expect(obligations.hidden).toBe(true);
  expect(obligations.childElementCount).toBe(0);
  expect(obligations.title).toBe("Nothing waiting on you");

  publishWaiting!(null);
  expect(obligations.hidden).toBe(false);
  expect(obligations.querySelector("button")?.title).toBe("Colophon isn't reachable");
  expect(obligations.textContent).toBe("●Colophon isn't reachable");

  stream.emit("mention");
  await vi.waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
  shell?.destroy();
});

test("a stream interruption says it will retry and names the server remedy", async () => {
  const stream = new FakeEvents();
  const onPresence = vi.fn();
  await bootShell(() => () => fakeEditor(), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network(),
    openEventSource: () => stream,
    onPresence,
  });

  stream.emit("error");
  expect(onPresence).toHaveBeenLastCalledWith([]);
  expect(document.getElementById("refusal")?.textContent).toContain("Live updates interrupted");
  expect(document.getElementById("refusal")?.textContent).toContain("Reconnecting automatically");
  expect(document.getElementById("refusal")?.textContent).toContain("record server");

  stream.emit("open");
  expect(document.getElementById("refusal")?.hidden).toBe(true);
  expect(document.getElementById("connection")?.dataset["state"]).toBe("connected");
});

test("integrates peer refresh immediately but defers repaint until composition ends", async () => {
  const remote = new Client("peer", base).insertText(2, "!", "test/peer");
  const stream = new FakeEvents();
  let composing = true;
  const observed: unknown[] = [];
  const painted: unknown[] = [];
  const editor = fakeEditor({
    isComposing: () => composing,
    observeIds: (txn, opts) => { observed.push({ txn, opts }); },
    setDoc: (next) => { painted.push(next); },
  });
  const mount: EditorMount = () => editor;

  const shell = await bootShell(() => mount, {
    document,
    url: new URL("https://example.test/notes/demo/?as=cc%2Fshell"),
    fetch: network({ txns: [{ name: remote.name, content: JSON.parse(remote.json) }] }),
    openEventSource: () => stream,
  });

  stream.emit("txn", JSON.stringify({ name: remote.name }));
  await vi.waitFor(() => expect(shell?.client.files()).toHaveLength(1));
  expect(observed).toHaveLength(1);
  expect(painted).toHaveLength(0);

  composing = false;
  document.getElementById("editor")!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  expect(painted).toEqual([shell?.client.doc]);
});

test("a failed mount leaves the document non-editable and raises the refusal", async () => {
  const mount: EditorMount = (_record, element) => {
    element.contentEditable = "true";
    throw new Error("mount broke");
  };

  await bootShell(() => mount, {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network(),
    openEventSource: () => new FakeEvents(),
  });

  expect(document.querySelector("[contenteditable]")) .toBeNull();
  expect(document.querySelector("#refusal")?.textContent).toMatch(/mount broke/i);
  expect(document.getElementById("boot-status")?.hidden).toBe(false);
});

test("a failed target stays recoverable and a late superseded document mounts nothing", async () => {
  let slow: ((response: Response) => void) | undefined;
  const doFetch = vi.fn((input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/missing/doc")) return Promise.resolve(json({ error: "gone" }, 404));
    if (path.endsWith("/slow/doc")) return new Promise<Response>((resolve) => { slow = resolve; });
    if (path.endsWith("/doc")) return Promise.resolve(json({ base: JSON.parse(base), txns: [] }));
    if (path.endsWith("/txns")) return Promise.resolve(json({ txns: [] }));
    return Promise.resolve(new Response("missing", { status: 404 }));
  }) as typeof fetch;
  const mount = vi.fn((_record: unknown, host: HTMLElement) => {
    host.contentEditable = "true";
    host.textContent = "mounted";
    return fakeEditor();
  });
  const shell = await bootShell(() => mount, {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: doFetch,
    openEventSource: () => new FakeEvents(),
  });

  shell!.navigate(new MouseEvent("click", { cancelable: true, button: 0 }), "notes/missing");
  await vi.waitFor(() => expect(document.getElementById("refusal")?.textContent).toContain("answered 404"));
  expect(document.getElementById("documents")).not.toBeNull();
  expect(document.querySelector("[contenteditable]")).toBeNull();
  expect(document.getElementById("editor")?.childNodes).toHaveLength(0);

  shell!.navigate(new MouseEvent("click", { cancelable: true, button: 0 }), "notes/slow");
  shell!.navigate(new MouseEvent("click", { cancelable: true, button: 0 }), "notes/final");
  await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
  expect(document.getElementById("record-name")?.textContent).toBe("notes/final");
  slow!(json({ base: JSON.parse(base), txns: [] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mount).toHaveBeenCalledTimes(2);
  expect(document.getElementById("record-name")?.textContent).toBe("notes/final");
  shell!.destroy();
});

test("a plain record hop swaps one session in-page, preserves the seat, and Back swaps it home", async () => {
  window.history.replaceState(null, "", "/notes/demo/?as=julian");
  const editors = [fakeEditor({ destroy: vi.fn() }), fakeEditor({ destroy: vi.fn() }), fakeEditor({ destroy: vi.fn() })];
  const streams: FakeEvents[] = [];
  const callbacks: Parameters<EditorMount>[2][] = [];
  const posts: { url: string; body: string }[] = [];
  const mount = vi.fn((_record: unknown, _host: HTMLElement, bound: Parameters<EditorMount>[2]) => {
    callbacks.push(bound);
    return editors[mount.mock.calls.length - 1]!;
  });
  const shell = await bootShell(() => mount, {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network({ posts }),
    openEventSource: () => { const stream = new FakeEvents(); streams.push(stream); return stream; },
  });
  expect((document.getElementById("go-back") as HTMLButtonElement).hidden).toBe(true);

  const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true });
  expect(shell?.navigate(modified, "notes/next")).toBe(false);
  expect(modified.defaultPrevented).toBe(false);

  callbacks[0]!.onCommit(
    tx({ agent: "julian", origin: "test" }, spliceAt(shell!.client.doc, 0, 0, [text(pid("julian", 1), "x")])),
    { origin: "edit" },
  );
  expect(posts).toHaveLength(0);
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  expect(shell?.navigate(click, "notes/next")).toBe(true);
  expect(click.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(document.getElementById("record-name")?.textContent).toBe("notes/next"));
  expect(window.location.pathname).toBe("/notes/next/");
  expect(window.location.search).toBe("?as=julian");
  expect(editors[0]!.destroy).toHaveBeenCalledOnce();
  expect(streams[0]!.closed).toBe(true);
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.url).toMatch(/\/notes\/demo\/txn\?/);
  expect((document.getElementById("go-back") as HTMLButtonElement).hidden).toBe(false);

  (document.getElementById("go-back") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(window.location.pathname).toBe("/notes/demo/"));
  await vi.waitFor(() => expect(document.getElementById("record-name")?.textContent).toBe("notes/demo"));
  expect(mount).toHaveBeenCalledTimes(3);
  shell?.destroy();
});

test("pagehide flushes a pending edit from the record navigated away from", async () => {
  window.history.replaceState(null, "", "/notes/demo/?as=julian");
  const fallback = network();
  const doFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST" ? new Promise<Response>(() => {}) : fallback(input, init),
  ) as typeof fetch;
  const sendBeacon = vi.fn((_url: string | URL, _data?: BodyInit | null) => true);
  Object.defineProperty(window.navigator, "sendBeacon", { configurable: true, value: sendBeacon });
  const callbacks: Parameters<EditorMount>[2][] = [];
  const shell = await bootShell(() => (_record, _host, bound) => {
    callbacks.push(bound);
    return fakeEditor();
  }, {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: doFetch,
    openEventSource: () => new FakeEvents(),
  });
  try {
    callbacks[0]!.onCommit(
      tx({ agent: "julian", origin: "test" }, spliceAt(shell!.client.doc, 0, 0, [text(pid("julian", 1), "x")])),
      { origin: "edit" },
    );
    shell!.navigate(new MouseEvent("click", { cancelable: true, button: 0 }), "notes/next");
    await vi.waitFor(() => expect(callbacks).toHaveLength(2));
    window.dispatchEvent(new Event("pagehide"));

    expect(sendBeacon).toHaveBeenCalledOnce();
    expect(String(sendBeacon.mock.calls[0]![0])).toMatch(/\/notes\/demo\/txn\?/);
  } finally {
    shell!.destroy();
    Reflect.deleteProperty(window.navigator, "sendBeacon");
  }
});

test("working snapshots clear on disconnect and cannot leak across record navigation", async () => {
  const streams: FakeEvents[] = [];
  const onWorking = vi.fn();
  const shell = await bootShell(() => () => fakeEditor(), {
    document, url: new URL("https://example.test/notes/demo/?as=reader"), fetch: network(),
    openEventSource: () => { const stream = new FakeEvents(); streams.push(stream); return stream; },
    onWorking,
  });
  const claim = { seat: "agent/a", thread: "thread", file: "a.json", since: 1, branch: "root", reply: "wake" };
  streams[0]!.emit("working", JSON.stringify([claim, null, { seat: 1 }]));
  expect(onWorking).toHaveBeenLastCalledWith([claim]);
  streams[0]!.emit("error");
  expect(onWorking).toHaveBeenLastCalledWith([]);
  streams[0]!.emit("working", "broken json");
  expect(onWorking).toHaveBeenLastCalledWith([]);
  streams[0]!.emit("working", JSON.stringify([claim]));
  await shell!.navigate(new MouseEvent("click", { cancelable: true }), "notes/next");
  expect(onWorking).toHaveBeenLastCalledWith([]);
  const count = onWorking.mock.calls.length;
  streams[0]!.emit("working", JSON.stringify([claim]));
  expect(onWorking).toHaveBeenCalledTimes(count);
  await vi.waitFor(() => expect(streams).toHaveLength(2));
  streams[1]!.emit("working", JSON.stringify([claim]));
  expect(onWorking).toHaveBeenLastCalledWith([claim]);
  shell!.destroy();
  expect(onWorking).toHaveBeenLastCalledWith([]);
});


const editableMount = (session: EditorMountSession): EditorMount => (record, host, callbacks) => {
  const editor = createEditor({ agent: session.agent, alloc: session.alloc, doc: record }).mount(host);
  editor.onCommit(callbacks.onCommit);
  return editor;
};

const typeIntoEditor = (data: string): void => {
  const host = document.getElementById("editor")!;
  const text = host.querySelector("h1")!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 0);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true }));
};

test("the browser stream explicitly opts into shared claims", async () => {
  const openEventSource = vi.fn((_url: string) => new FakeEvents());
  const shell = await bootShell(editableMount, {
    document, url: new URL("https://example.test/notes/demo/?as=julian"), fetch: network(), openEventSource,
  });
  try {
    const url = new URL(openEventSource.mock.calls[0]![0]!);
    expect(url.searchParams.get("as")).toBe("julian");
    expect(url.searchParams.get("shared")).toBe("1");
  } finally { shell!.destroy(); }
});

test("a stale write freezes editing and composers, names the loss, and keeps reading", async () => {
  const stream = new FakeEvents();
  const fallback = network();
  let posts = 0;
  let peerFiles: { name: string; content: unknown }[] = [];
  const doFetch: typeof fetch = async (input, init) => {
    if (String(input).includes("/txn?")) { posts++; return new Response("stale", { status: 412 }); }
    if (String(input).endsWith("/txns")) return json({ txns: peerFiles });
    return fallback(input, init);
  };
  const composer = document.createElement("div");
  composer.id = "zoom-composer";
  composer.innerHTML = '<textarea></textarea><button>Send</button>';
  document.body.append(composer);
  const margin = document.getElementById("margin")!;
  margin.innerHTML = '<p>Conversation reading</p><textarea></textarea><button>Send</button>';
  const shell = await bootShell(editableMount, {
    document, url: new URL("https://example.test/notes/demo/?as=julian"), fetch: doFetch, openEventSource: () => stream,
  });
  try {
    stream.emit("open");
    typeIntoEditor("unsaved");
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => expect(document.getElementById("editor")!.hasAttribute("contenteditable")).toBe(false));
    expect(composer.inert).toBe(true);
    expect(margin.inert).not.toBe(true); // read-only conversation prose stays accessible
    expect(margin.querySelector("button")!.inert).toBe(true);
    expect(document.getElementById("refusal")!.textContent).toBe(
      "This tab fell behind — Another tab (or the CLI) wrote as julian first. The last burst typed here was not saved. Reload to keep writing.",
    );
    expect(stream.closed).toBe(false);
    typeIntoEditor("blocked");
    window.dispatchEvent(new Event("pagehide"));
    expect(posts).toBe(1);
    const peer = new Client("peer", base);
    const file = peer.edit((d, a) => tx({ agent: "peer", origin: "test" }, spliceAt(d, positionCount(d), 0, [text(a.alloc(4)[0]!, "live")])), "test");
    peerFiles = [{ name: file.name, content: JSON.parse(file.json) }];
    stream.emit("txn");
    await vi.waitFor(() => expect(document.getElementById("editor")!.textContent).toContain("live"));
    stream.emit("error");
    stream.emit("open");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.getElementById("editor")!.hasAttribute("contenteditable")).toBe(false);
    expect(document.getElementById("refusal")!.textContent).toContain("This tab fell behind");
  } finally { shell!.destroy(); }
});

for (const wake of ["reconnect", "visible"] as const) {
  test(`${wake} holds input until the delayed catch-up has integrated same-seat counters`, async () => {
    const stream = new FakeEvents();
    const fallback = network();
    const answers: ((response: Response) => void)[] = [];
    const posts: string[] = [];
    const doFetch: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/txns")) return new Promise<Response>((resolve) => answers.push(resolve));
      if (String(input).includes("/txn?")) posts.push(String(init!.body));
      return fallback(input, init);
    };
    const shell = await bootShell(editableMount, {
      document, url: new URL("https://example.test/notes/demo/?as=julian"), fetch: doFetch, openEventSource: () => stream,
    });
    try {
      stream.emit("open");
      expect(answers).toHaveLength(0); // first open is not a reconnect
      if (wake === "reconnect") { stream.emit("error"); stream.emit("open"); }
      else {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      }
      expect(document.getElementById("editor")!.hasAttribute("contenteditable")).toBe(false);
      const before = shell!.client.files().length;
      typeIntoEditor("blocked");
      window.dispatchEvent(new Event("pagehide"));
      expect(posts).toEqual([]);
      expect(shell!.client.files()).toHaveLength(before);
      expect(document.getElementById("editor")!.textContent).not.toContain("blocked");
      const peer = new Client("julian", base);
      const file = peer.edit((d, a) => tx({ agent: "julian", origin: "test" }, spliceAt(d, positionCount(d), 0, [text(a.alloc(4)[0]!, "peer")])), "test");
      expect(answers).toHaveLength(1);
      answers[0]!(json({ txns: [{ name: file.name, content: JSON.parse(file.json) }] }));
      await vi.waitFor(() => expect(document.getElementById("editor")!.hasAttribute("contenteditable")).toBe(true));
      expect(document.getElementById("editor")!.textContent).toContain("peer");
      expect(document.getElementById("refusal")!.hidden).toBe(true);
      typeIntoEditor("saved");
      window.dispatchEvent(new Event("pagehide"));
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(JSON.parse(posts[0]!).range).not.toEqual(JSON.parse(file.json).range);
    } finally { vi.restoreAllMocks(); shell!.destroy(); }
  });
}

test("overlapping catch-ups cannot reopen a newer hold, and a failure stays read-only until a successful retry", async () => {
  const stream = new FakeEvents();
  const fallback = network();
  const answers: ((response: Response) => void)[] = [];
  const shell = await bootShell(editableMount, {
    document, url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: async (input, init) => String(input).endsWith("/txns")
      ? new Promise<Response>((resolve) => answers.push(resolve)) : fallback(input, init),
    openEventSource: () => stream,
  });
  const host = document.getElementById("editor")!;
  try {
    stream.emit("open");
    stream.emit("open");
    stream.emit("open");
    expect(answers).toHaveLength(2);
    answers[0]!(json({ txns: [] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.hasAttribute("contenteditable")).toBe(false);
    answers[1]!(json({}, 503));
    await vi.waitFor(() => expect(document.getElementById("refusal")!.textContent).toContain("Live updates stopped"));
    expect(host.hasAttribute("contenteditable")).toBe(false);
    stream.emit("open");
    answers[2]!(json({ txns: [] }));
    await vi.waitFor(() => expect(host.hasAttribute("contenteditable")).toBe(true));
  } finally { shell!.destroy(); }
});

test.each([false, true])("record departure precedes teardown and mounting, but never waits for the fetch (fast=%s)", async (fast) => {
  window.history.replaceState(null, "", "/notes/demo/?as=julian");
  let depart!: () => void;
  let deliver!: (response: Response) => void;
  const destroy = vi.fn();
  const mount = vi.fn((_doc: unknown, host: HTMLElement) => {
    host.innerHTML = '<p>The actual mounted record</p>';
    return fakeEditor({ destroy });
  });
  const net = network();
  const fetchRecord = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith("/next/doc") ? new Promise<Response>((resolve) => { deliver = resolve; }) : net(input, init));
  const leave = vi.fn(() => new Promise<void>((resolve) => { depart = resolve; }));
  const arrive = vi.fn();
  const shell = await bootShell(() => mount, {
    document, url: new URL("https://example.test/notes/demo/?as=julian"), fetch: fetchRecord,
    openEventSource: () => new FakeEvents(), recordTravel: { leave, arrive, fail: vi.fn(), destroy: vi.fn() },
  });
  const original = document.querySelector("#editor p");
  shell!.navigate(new MouseEvent("click", { cancelable: true }), "notes/next");
  expect(leave).toHaveBeenCalledWith("notes/next", "forward");
  expect(deliver, "the network starts during departure").toBeTypeOf("function");
  expect(original?.isConnected).toBe(true);
  expect(destroy).not.toHaveBeenCalled();
  if (fast) {
    deliver(json({ base: JSON.parse(base), txns: [] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mount).toHaveBeenCalledTimes(1);
    expect(original?.isConnected).toBe(true);
  }
  depart();
  await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce());
  expect(original?.isConnected).toBe(false);
  if (!fast) {
    expect(mount).toHaveBeenCalledTimes(1);
    deliver(json({ base: JSON.parse(base), txns: [] }));
  }
  await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
  expect(arrive).toHaveBeenCalledOnce();
  shell!.destroy();
});

// The real mount makes `#editor` the editing host (view-dom mount.ts:877); the hold under test
// removes that attribute, so the fake has to set it for the removal to be observable.
const editable = (): EditorMount => (_record, element) => { element.setAttribute("contenteditable", "true"); return fakeEditor(); };

// ── Refusals are said in the page (row 145's class, widened to the whole record) ─────────────
//
// 2026-09-14: a sealed record born by `cc/perf` through MCP had `cc/perf` as its only member.
// The page let `julian` type; every burst came back 403 "holds no granted key"; the only visible
// signal was the word "Degraded" in the top bar. A record you cannot write in must read that way
// before the first keystroke, and a refused write must be said where the reader looks.

test("a signed record whose grant excludes this seat opens read-only and says who can grant it", async () => {
  const stream = new FakeEvents();
  const readOnly: ({ members: readonly string[] } | null)[] = [];
  const shell = await bootShell(() => editable(), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network({ granted: ["cc/perf"] }),
    openEventSource: () => stream,
    onReadOnly: (state) => { readOnly.push(state); },
  });
  stream.emit("open");
  expect(readOnly).toEqual([{ members: ["cc/perf"] }]);
  // Read-only is the editor's REAL hold: no editing host, and the composer inert.
  expect(document.getElementById("editor")?.getAttribute("contenteditable")).toBeNull();
  // Catching up on the stream (which normally releases a hold) does not make it writable.
  await vi.waitFor(() => expect(document.getElementById("connection")?.dataset["state"]).toBe("connected"));
  expect(document.getElementById("editor")?.getAttribute("contenteditable")).toBeNull();
  shell?.destroy();
});

test("a grant landing for this seat makes the record writable and says so", async () => {
  const { mintKeypair, signTxnFile } = await import("@zettel/collaboration");
  const stream = new FakeEvents();
  const readOnly: ({ members: readonly string[] } | null)[] = [];
  // The grant is a real signed file: a member's write carrying `grant: { seat: "julian" }`.
  const member = mintKeypair();
  const plain = new Client("cc/perf", base).insertText(2, "!", "test/grant");
  const grant = signTxnFile(plain, { key: member.publicKey, grant: { seat: "julian", keys: [member.publicKey] } }, member.privateKeyPem);
  const shell = await bootShell(() => editable(), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network({ granted: ["cc/perf"], txns: [{ name: grant.name, content: JSON.parse(grant.json) }] }),
    openEventSource: () => stream,
    onReadOnly: (state) => { readOnly.push(state); },
  });
  expect(readOnly).toEqual([{ members: ["cc/perf"] }]);
  stream.emit("txn", JSON.stringify({ name: grant.name }));
  await vi.waitFor(() => expect(readOnly).toEqual([{ members: ["cc/perf"] }, null]));
  expect(document.getElementById("editor")?.getAttribute("contenteditable")).toBe("true");
  shell?.destroy();
});

test("an unsigned record is never read-only by this rule, and a member's own record is writable", async () => {
  const readOnly: unknown[] = [];
  const shell = await bootShell(() => editable(), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network(),
    openEventSource: () => new FakeEvents(),
    onReadOnly: (state) => { readOnly.push(state); },
  });
  expect(readOnly).toEqual([]);
  expect(document.getElementById("editor")?.getAttribute("contenteditable")).toBe("true");
  shell?.destroy();
  setup();
  const mine: unknown[] = [];
  const own = await bootShell(() => editable(), {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network({ granted: ["julian", "cc/perf"] }),
    openEventSource: () => new FakeEvents(),
    onReadOnly: (state) => { mine.push(state); },
  });
  expect(mine).toEqual([]);
  expect(document.getElementById("editor")?.getAttribute("contenteditable")).toBe("true");
  own?.destroy();
});

test("a refused write is reported with the door's sentence and the count, and healing clears it", async () => {
  const stream = new FakeEvents();
  const mounted: { callbacks?: Parameters<EditorMount>[2] } = {};
  const editor = fakeEditor();
  const failures: [string, number][] = [];
  let healthy = 0;
  const shell = await bootShell(() => (_record, element, callbacks) => { element.setAttribute("contenteditable", "true"); mounted.callbacks = callbacks; return editor; }, {
    document,
    url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network({ postAnswer: { status: 403, body: "julian holds no granted key in this record; ask a member to zettel_grant one" } }),
    openEventSource: () => stream,
    onWriteFailure: (reason, pending) => { failures.push([reason, pending]); },
    onWriteHealthy: () => { healthy += 1; },
  });
  const client = shell!.client;
  const alloc = (n: number) => Array.from({ length: n }, (_, i) => pid("julian", 1000 + i));
  mounted.callbacks!.onCommit(
    tx({ origin: "user", agent: "julian" }, spliceAt(client.doc, positionCount(client.doc), 0, [text(alloc(1)[0]!, "x")])),
    { origin: "edit" },
  );
  await vi.waitFor(() => expect(failures).toHaveLength(1));
  expect(failures[0]![0]).toContain("403");
  expect(failures[0]![0]).toContain("julian holds no granted key in this record");
  expect(failures[0]![1]).toBe(1);
  expect(healthy).toBe(0);
  shell?.destroy();
});

test("row 145: a delete that did not take is announced with its holders, and cleared when a holder writes again", async () => {
  // `julian` appends a sentence and lays a liveness watermark over it (a delete immediately
  // undone -- the text is untouched, the stamps are julian's for the life of the record).
  const author = new Client("julian", base);
  const appended = author.append("the paragraph under test", "test", 1);
  const struck = author.deleteRange(positionCount(author.doc) - "the paragraph under test".length, "the paragraph under test".length, "test", 2);
  const undone = author.undo("test", 3);
  if (undone === null || "barrier" in undone) throw new Error("fixture: the delete must be undoable");
  const seeded = [appended, struck, undone.file].map((f) => ({ name: f.name, content: JSON.parse(f.json) }));
  const ids = [...author.doc.store.runs()]
    .flatMap((r) => r.kind === "text" && r.startId.agent === "julian"
      ? Array.from({ length: r.text.length }, (_, i) => pid("julian", r.startId.counter + i)) : []);
  expect(ids).toHaveLength("the paragraph under test".length);

  const stream = new FakeEvents();
  const mounted: { callbacks?: Parameters<EditorMount>[2] } = {};
  const heard: (readonly { heldBy: string }[] | null)[] = [];
  const repair = author.insertText(2, "!", "test/repair");
  const shell = await bootShell(() => (_record, element, callbacks) => { element.setAttribute("contenteditable", "true"); mounted.callbacks = callbacks; return fakeEditor(); }, {
    document,
    url: new URL("https://example.test/notes/demo/?as=advisor%2Fclaude"),
    fetch: network({ docTxns: seeded, txns: [...seeded, { name: repair.name, content: JSON.parse(repair.json) }] }),
    openEventSource: () => stream,
    onLostDeletes: (lost) => { heard.push(lost); },
  });
  // `advisor/claude` sorts below `julian`, so this delete cannot take; the editor path lands it
  // anyway (a keystroke cannot afford a refusal) and the client announces the divergence.
  mounted.callbacks!.onCommit(
    tx({ origin: "delete", agent: "advisor/claude" }, { op: "splice", deleteIds: ids, livenessId: pid("advisor/claude", 0) }),
    { origin: "edit" },
  );
  await vi.waitFor(() => expect(heard).toHaveLength(1));
  expect(heard[0]).toHaveLength(ids.length);
  expect([...new Set(heard[0]!.map((b) => b.heldBy))]).toEqual(["julian"]);
  // The holder writes again: the region is theirs to repair, and the line goes.
  stream.emit("txn", JSON.stringify({ name: repair.name }));
  await vi.waitFor(() => expect(heard).toHaveLength(2));
  expect(heard[1]).toBeNull();
  shell?.destroy();
});


test("availability follows the record stream and is cleared when the connection is lost", async () => {
  const stream = new FakeEvents();
  const heard = vi.fn();
  const shell = await bootShell(() => () => fakeEditor(), {
    document, url: new URL("https://example.test/notes/demo/?as=julian"),
    fetch: network(), openEventSource: () => stream, onAvailability: heard,
  });
  const rows = [{ seat: "cc/advisor", available: false, lastListening: 123 }];
  stream.emit("availability", JSON.stringify(rows));
  expect(heard).toHaveBeenLastCalledWith(rows);
  stream.emit("availability", "not json");
  expect(heard).toHaveBeenCalledTimes(1);
  stream.emit("error");
  expect(heard).toHaveBeenLastCalledWith(null);
  shell?.destroy();
});

test("Rename keeps the mounted editor, draft and scroll; subsequent writes and reconnects use the new name", async () => {
  window.history.replaceState(null, "", "/notes/demo/zoom/?as=julian#c/thread");
  document.documentElement.dataset["host"] = "desktop";
  const posts: { url: string; body: string }[] = [];
  const streams: FakeEvents[] = [], addresses: string[] = [];
  const mount = vi.fn(editableMount);
  const doFetch = vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => network({ posts })(String(input).replace(window.location.origin, "https://example.test"), init));
  const shell = await bootShell(mount, {
    document, url: new URL(`/notes/demo/?as=julian`, window.location.origin),
    routePath: path => path.replace(/zoom\/$/, ""), fetch: doFetch,
    openEventSource: address => { addresses.push(address); const stream = new FakeEvents(); streams.push(stream); return stream; },
  });
  try {
    const original = document.getElementById("editor")!.firstChild;
    const draft = document.createElement("textarea"); draft.value = "My unfinished reply"; document.body.append(draft);
    const scroller = document.getElementById("editor")!.parentElement!; scroller.scrollTop = 127;
    document.body.inert = true;
    window.dispatchEvent(new CustomEvent("colophon:renamed", { detail: {
      changes: [["notes/demo", "notes/next"]], url: `${window.location.origin}/notes/next/zoom/?as=julian#c/thread`,
    } }));
    await vi.waitFor(() => expect(document.getElementById("editor")!.getAttribute("contenteditable")).toBe("true"));
    expect(mount).toHaveBeenCalledOnce();
    expect(document.getElementById("editor")!.firstChild).toBe(original);
    expect(draft.value).toBe("My unfinished reply"); expect(scroller.scrollTop).toBe(127);
    expect(document.body.inert).toBe(false);
    expect(window.location.pathname).toBe("/notes/next/zoom/"); expect(window.location.hash).toBe("#c/thread");
    expect(window.history.state.record).toBe("notes/next");
    expect(localStorage.getItem("newsprint:last-record")).toBe("notes/next");
    expect(streams[0]!.closed).toBe(true); expect(addresses[1]).toContain("/notes/next/events?");
    streams[0]!.emit("error");
    expect(document.getElementById("refusal")!.textContent).not.toContain("Reconnecting");
    typeIntoEditor("Still typing ");
    await vi.waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]!.url).toContain("/notes/next/txn?");
    expect(doFetch.mock.calls.filter(([url]) => String(url).endsWith("/doc"))).toHaveLength(1);
  } finally {
    shell?.destroy(); delete document.documentElement.dataset["host"];
    window.history.replaceState(null, "", "/");
  }
});
